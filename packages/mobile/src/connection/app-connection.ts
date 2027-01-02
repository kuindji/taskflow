import {
    exchangeMobilePairCode,
    forgetEndedSdkSession,
    MobileClient,
    useMobileStore,
    type MobileStoreState,
} from "@taskflow/mobile-core";
import { makeSdkSessionKey, useSdkSessionStore } from "@taskflow/session-ui/core";
import {
    MSG,
    type SystemInfo,
    type Task,
    type ThemeListResponse,
    type ThemeRecord,
    type WsEvent,
} from "@taskflow/shared";
import { fetch as expoFetch } from "expo/fetch";

import { createArchiveLoader, type ArchiveLoader } from "../lib/archive-loader";
import {
    createConnectionController,
    type ConnectionController,
    type ConnectionScope,
} from "../lib/connection-controller";
import type { MachineList } from "../lib/machines";
import { forgetPairingKeys } from "../lib/relay-access";
import { themeSelectionNeedsFetch } from "../lib/theme-pick";
import { deviceName } from "../native/device-name";
import { createAppLifecycleSource } from "../native/lifecycle";
import { loadLastMachineId, saveLastMachineId } from "../native/preferences";
import { relayStore } from "../native/relay";
import { loadSavedMachines, saveSavedMachines } from "../native/secure-store";
import { createNativeWebSocket } from "../native/websocket";
import { attachmentDrafts } from "../session/attachment-drafts-store";
import { forgetSessionState } from "../session/forget-session-state";
import { fullscreenHtmlRender } from "../session/html-render/fullscreen-render-store";
import { dismissMediaViewer, resetMediaActions } from "../session/media/media-reset";
import { createSecretSweeper } from "../session/secret-sweeper";
import { sessionUi } from "../session/session-ui-store";
import { createConnectionDrafts } from "./connection-drafts";

const EXCHANGE_DEADLINE_MS = 15_000;

/** What the provider renders from, replaced as a whole on every change. */
export interface AppConnectionSnapshot {
    scope: ConnectionScope | null;
    /** The connected machine's imported themes (THEMES_LIST); kept across a switch until replaced. */
    themeRecords: readonly ThemeRecord[];
    /** The last selected theme id seen from any machine, so a switch doesn't flash the default. */
    themeId: string | undefined;
    resetKey: number;
}

/** Sees each live event before the store applies it (the alert detector). */
export interface EventTap {
    /** `before` is the store as it was before the event. */
    handle(event: WsEvent, before: MobileStoreState): void;
    /** The stores were reset (machine switch, remove, revoke). */
    reset(): void;
    /** A new socket opened after a drop, before any of its events; the stores reload next. */
    reconnected(): void;
}

export interface AppConnection {
    controller: ConnectionController;
    setEventTap(tap: EventTap | null): void;
    getSnapshot(): AppConnectionSnapshot;
    subscribe(listener: () => void): () => void;
    refreshArchived(): Promise<boolean>;
    /** Loads the machine's data and theme again, as on connect (a failed first load's retry). */
    reloadData(): Promise<void>;
    setTaskWorkspaceOpen(open: boolean): void;
    /** A view shows the chat until the returned function runs; then an unsent answer is listed. */
    chatShown(sessionKey: string): () => void;
    /** The owner left the chat although it is still shown: an unsent answer is listed now. */
    chatLeft(sessionKey: string): void;
    /** Settles when every unsent text is stored on this device. */
    flushDrafts(): Promise<void>;
}

function schedule(run: () => void, delayMs: number): () => void {
    const timer = setTimeout(run, delayMs);
    return () => clearTimeout(timer);
}

async function loadMachineList(): Promise<MachineList> {
    const [machines, lastUsedId] = await Promise.all([loadSavedMachines(), loadLastMachineId()]);
    return { machines, lastUsedId };
}

/** The Keychain write is the commit; the last-used preference is best effort. */
async function saveMachineList(list: MachineList): Promise<void> {
    await saveSavedMachines(list.machines);
    try {
        await saveLastMachineId(list.lastUsedId);
    } catch (err) {
        console.warn("[taskflow] couldn't save the last machine", err);
    }
}

/** A parent task restored from the archive: its subtasks come back only with a task refresh. */
function isUnseenActiveParentRestore(event: WsEvent, store: MobileStoreState): boolean {
    if (event.type !== MSG.TASK_UPDATED || !store.initialLoaded) return false;
    const task = event.payload as Partial<Task> | null;
    return (
        typeof task?.id === "string" &&
        !task.parentId &&
        task.status === "active" &&
        !store.tasks.some((t) => t.id === task.id)
    );
}

function selectedThemeId(): string | undefined {
    return useMobileStore.getState().settings?.appearance.theme;
}

/**
 * The app's one connection controller, wired to the real stores, the native socket, the
 * Keychain and the machine's theme. Plain TypeScript; `ConnectionProvider` renders from it.
 */
export function createAppConnection(): AppConnection {
    let snapshot: AppConnectionSnapshot = {
        scope: null,
        themeRecords: [],
        themeId: undefined,
        resetKey: 0,
    };
    const listeners = new Set<() => void>();
    const update = (patch: Partial<AppConnectionSnapshot>) => {
        snapshot = { ...snapshot, ...patch };
        for (const listener of listeners) listener();
    };

    /** Set once a workspace asked for archived tasks; gated reconnects then reload them. */
    let archiveWanted = false;
    const newArchiveLoader = (): ArchiveLoader =>
        createArchiveLoader(() => {
            const scope = snapshot.scope;
            if (!scope?.isCurrent()) return Promise.resolve(false);
            return useMobileStore.getState().loadArchivedTasks(scope.transport);
        });
    let archiveLoader = newArchiveLoader();
    let eventTap: EventTap | null = null;

    const takeThemeId = () => {
        const themeId = selectedThemeId();
        if (themeId !== undefined && themeId !== snapshot.themeId) update({ themeId });
    };

    const onSettingsUpdated = (scope: ConnectionScope) => {
        const previousId = snapshot.themeId;
        takeThemeId();
        const themeId = selectedThemeId();
        if (!themeSelectionNeedsFetch(previousId, themeId, snapshot.themeRecords)) return;
        // Just imported and selected on the desktop: apply the reply only if this machine is
        // still current and the selection held.
        scope.transport.sendRequest<ThemeListResponse>(MSG.THEMES_LIST, {}).then(
            (res) => {
                if (!scope.isCurrent() || selectedThemeId() !== themeId) return;
                update({ themeRecords: res.themes ?? [] });
            },
            () => {},
        );
    };

    const drafts = createConnectionDrafts();
    const lifecycle = createAppLifecycleSource();
    async function loadData(scope: ConnectionScope): Promise<void> {
        await useMobileStore.getState().loadInitialData(scope.transport);
        if (!scope.isCurrent()) return;
        takeThemeId();
        const res = await scope.transport.sendRequest<ThemeListResponse>(MSG.THEMES_LIST, {});
        if (scope.isCurrent()) update({ themeRecords: res.themes ?? [] });
    }

    const controller = createConnectionController({
        load: loadMachineList,
        save: saveMachineList,
        createClient: (target, onUnauthorized) =>
            new MobileClient({
                target,
                createWebSocket: createNativeWebSocket,
                fetch: expoFetch,
                lifecycle,
                onUnauthorized,
            }),
        exchange: async (origin, code) => {
            const abort = new AbortController();
            const deadline = setTimeout(() => abort.abort(), EXCHANGE_DEADLINE_MS);
            try {
                return await exchangeMobilePairCode(origin, code, deviceName(), (url, init) =>
                    expoFetch(url, { ...init, signal: abort.signal }),
                );
            } finally {
                clearTimeout(deadline);
            }
        },
        attach: (scope) => {
            update({ scope });
            const detachDrafts = drafts.attach(scope);
            const secretSweeper = createSecretSweeper({
                backendId: scope.backendId,
                isConnected: () => scope.isCurrent() && scope.client.getStatus() === "connected",
                schedule,
            });
            const offEvents = scope.transport.subscribeEvents((event) => {
                if (!scope.isCurrent()) return;
                const store = useMobileStore.getState();
                const restored = isUnseenActiveParentRestore(event, store);
                eventTap?.handle(event, store);
                store.applyEvent(event);
                const ended = forgetEndedSdkSession(event, scope.backendId);
                if (ended !== null) {
                    forgetSessionState(makeSdkSessionKey(scope.backendId, ended));
                }
                if (restored) void store.refreshTasks(scope.transport);
                if (event.type === MSG.SETTINGS_UPDATED) onSettingsUpdated(scope);
                if (event.type === MSG.SDK_PENDING_REQUESTS_CHANGED) {
                    secretSweeper.requestsChanged();
                }
            });
            // The raw client reports a new socket as it opens, before any of its events; the
            // gated transport reports it after the handshake, when events may already be in.
            const offSocketReopened = scope.client.onReconnect(() => {
                if (scope.isCurrent()) eventTap?.reconnected();
            });
            const offReconnect =
                scope.transport.onReconnect?.(() => {
                    archiveLoader.reconnected(archiveWanted);
                }) ?? (() => {});
            return () => {
                detachDrafts();
                // Teardown runs this first, while the transport is still current: the discards go out
                // on the open client.
                attachmentDrafts.disposeAll();
                secretSweeper.dispose();
                offEvents();
                offSocketReopened();
                offReconnect();
            };
        },
        handshake: (scope) => scope.client.sendRequest<SystemInfo>(MSG.SYSTEM_INFO, {}),
        loadData: async (scope) => {
            // Before any chat shows its input: what is typed there would replace a stored text.
            await drafts.ready();
            if (scope.isCurrent()) await loadData(scope);
        },
        forgetMachine: drafts.forgetMachine,
        keepPairings: (devices) => {
            // Not tried again before the next start: these are the pairings of this moment.
            relayStore.keepOnly(devices).catch((err: unknown) => {
                console.warn("[taskflow] couldn't clear old message keys", err);
            });
        },
        forgetPairing: (device) => {
            forgetPairingKeys(device, { store: relayStore, schedule });
        },
        resetStores: () => {
            const previous = snapshot.scope;
            useMobileStore.getState().reset();
            if (previous) useSdkSessionStore.getState().clearBackend(previous.backendId);
            sessionUi.clearAll();
            attachmentDrafts.disposeAll();
            dismissMediaViewer();
            resetMediaActions();
            fullscreenHtmlRender.close();
            eventTap?.reset();
            archiveWanted = false;
            archiveLoader = newArchiveLoader();
            update({ scope: null, resetKey: snapshot.resetKey + 1 });
        },
        now: Date.now,
        schedule,
    });

    return {
        controller,
        getSnapshot: () => snapshot,
        subscribe(listener) {
            listeners.add(listener);
            return () => {
                listeners.delete(listener);
            };
        },
        refreshArchived() {
            return archiveLoader.refresh();
        },
        async reloadData() {
            const scope = snapshot.scope;
            if (scope) await loadData(scope);
        },
        setTaskWorkspaceOpen(open) {
            archiveWanted = open;
        },
        setEventTap(tap) {
            eventTap = tap;
        },
        chatShown: drafts.shown,
        chatLeft: drafts.left,
        flushDrafts: drafts.flush,
    };
}
