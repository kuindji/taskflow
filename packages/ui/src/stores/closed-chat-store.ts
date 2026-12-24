import { create } from "zustand";
import { useSdkSessionStore } from "@taskflow/session-ui";
import { CLOSED_CHATS_OUTDATED, isClosedChatsOutdated, MSG } from "@taskflow/shared";
import type {
    ClosedChat,
    ClosedChatDeletePayload,
    ClosedChatListPayload,
    ClosedChatListResponse,
    ClosedChatRestorePayload,
    ClosedChatRestoreResponse,
    ClosedChatsChangedPayload,
} from "@taskflow/shared";
import {
    getProjectWorkspaceKey,
    getTaskWorkspaceKey,
    workspaceBackendId,
    workspaceOwner,
} from "@/hooks/useActiveWorkspace";
import { onBackendReady } from "@/lib/backend-ready";
import { onEvent, sendRequest } from "@/lib/connection-registry";
import { useMarkdownInputStore } from "./markdown-input-store";
import { useProjectStore } from "./project-store";
import { restoringChats } from "./restoring-chats";
import { isClosedSinceWatched, runningClosesSettled, watchForClose } from "./running-closes";
import { activeWorkspaceKey, baseWorkspaceKey } from "./session-helpers";
import { findSessionTab, useSessionStore } from "./session-store";
import { registerBackendReset } from "./store-reset";
import { useTaskStore } from "./task-store";
import { useUIStore } from "./ui-store";

/** How long a restored chat's tab may take to arrive. */
const TAB_WAIT_MS = 10_000;
/** The machine answers once the agent runs, whose start has several steps of up to 20 seconds. */
const RESTORE_TIMEOUT_MS = 120_000;

interface ClosedChatSlice {
    backendId: string;
    chats: ClosedChat[];
    status: "loading" | "ready" | "outdated" | "error";
    error?: string;
}

/** A row with a restore running, or whose last one failed. */
interface ClosedChatRow {
    backendId: string;
    busy: boolean;
    error?: string;
}

/** Keyed by workspace key. The master workspace has no closed chats. */
interface ClosedChatStore {
    byWorkspace: Partial<Record<string, ClosedChatSlice>>;
    rows: Partial<Record<string, ClosedChatRow>>;
    /** Never rejects: a failure is the slice's status. */
    fetch(workspaceKey: string): Promise<void>;
    /** Puts the chat back as a tab and activates it. Null when it was closed again meanwhile. */
    restore(workspaceKey: string, sessionId: string): Promise<ClosedChatRestoreResponse | null>;
    remove(workspaceKey: string, sessionId: string): Promise<void>;
    /** Restores the newest chat that can be. Rejects with the reason when that fails. */
    restoreLast(workspaceKey: string): Promise<void>;
}

/** The newest list request per workspace; older ones' answers are not shown. */
const latestRequest = new Map<string, symbol>();
const runningRestores = new Map<string, Promise<ClosedChatRestoreResponse | null>>();
/** The last `restoreLast` per workspace: the next one waits for it. */
const lastRestores = new Map<string, Promise<void>>();

function historyOwner(workspaceKey: string): ClosedChatListPayload | null {
    const { taskId, projectId } = workspaceOwner(workspaceKey);
    if (taskId) return { taskId };
    return projectId ? { projectId } : null;
}

function requireBackend(workspaceKey: string): string {
    const backendId = workspaceBackendId(workspaceKey);
    if (!backendId) throw new Error("This workspace has no machine");
    return backendId;
}

function messageOf(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

function setSlice(workspaceKey: string, slice: ClosedChatSlice): void {
    useClosedChatStore.setState((s) => ({
        byWorkspace: { ...s.byWorkspace, [workspaceKey]: slice },
    }));
}

function setRow(sessionId: string, row: ClosedChatRow | null): void {
    useClosedChatStore.setState((s) => {
        const { [sessionId]: _, ...rows } = s.rows;
        return { rows: row ? { ...rows, [sessionId]: row } : rows };
    });
}

/** Without waiting for the backend's broadcast, so the row can't be used again. */
function dropChat(workspaceKey: string, sessionId: string): void {
    const slice = useClosedChatStore.getState().byWorkspace[workspaceKey];
    if (!slice) return;
    setSlice(workspaceKey, {
        ...slice,
        chats: slice.chats.filter((chat) => chat.id !== sessionId),
    });
}

async function load(workspaceKey: string): Promise<ClosedChat[]> {
    const owner = historyOwner(workspaceKey);
    if (!owner) return [];
    const backendId = requireBackend(workspaceKey);
    const request = Symbol();
    latestRequest.set(workspaceKey, request);
    const previous = useClosedChatStore.getState().byWorkspace[workspaceKey];
    const known = previous?.chats ?? [];
    if (previous?.status !== "ready") {
        setSlice(workspaceKey, { backendId, chats: known, status: "loading" });
    }
    try {
        const { chats } = await sendRequest<ClosedChatListResponse>(
            backendId,
            MSG.CLOSED_CHAT_LIST,
            owner,
        );
        if (latestRequest.get(workspaceKey) === request) {
            setSlice(workspaceKey, { backendId, chats, status: "ready" });
        }
        return chats;
    } catch (error) {
        const outdated = isClosedChatsOutdated(error);
        const message = outdated ? CLOSED_CHATS_OUTDATED : messageOf(error);
        if (latestRequest.get(workspaceKey) === request) {
            setSlice(workspaceKey, {
                backendId,
                chats: known,
                status: outdated ? "outdated" : "error",
                error: message,
            });
        }
        throw new Error(message, { cause: error });
    }
}

function activateTab(sessionId: string): boolean {
    const found = findSessionTab(sessionId);
    if (!found) return false;
    const { workspaceKey, tab } = found;
    const base = baseWorkspaceKey(workspaceKey);
    useSessionStore.getState().setActiveTab(workspaceKey, tab.id);
    const ui = useUIStore.getState();
    ui.setActivePane(base, workspaceKey === base ? "left" : "right");
    if (activeWorkspaceKey() === base) ui.setFocusedPanel("workspace");
    return true;
}

/**
 * Tabs follow the machine's task and project records, so the restored one comes
 * before or after the answer, whose agent may take seconds to start. Activates
 * once: whoever goes to another tab after that stays there.
 */
function activateWhenOpen(sessionId: string): { cancel(): void; cancelLater(): void } {
    if (activateTab(sessionId)) return { cancel() {}, cancelLater() {} };
    restoringChats.add(sessionId);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const stop = useSessionStore.subscribe(() => {
        if (!findSessionTab(sessionId)) return;
        cancel();
        activateTab(sessionId);
    });
    let waiting = true;
    function cancel(): void {
        waiting = false;
        restoringChats.delete(sessionId);
        clearTimeout(timer);
        stop();
    }
    return {
        cancel,
        cancelLater() {
            if (waiting) timer = setTimeout(cancel, TAB_WAIT_MS);
        },
    };
}

async function restoreNow(
    workspaceKey: string,
    sessionId: string,
): Promise<ClosedChatRestoreResponse | null> {
    const backendId = requireBackend(workspaceKey);
    setRow(sessionId, { backendId, busy: true });
    const close = watchForClose(sessionId);
    let activation: ReturnType<typeof activateWhenOpen> | undefined;
    try {
        // A close still finishing would take the restored tab away: it has the same id.
        await runningClosesSettled(workspaceKey, sessionId);
        // As when it closes, which this client may have missed. Drafts are not kept. Not for a
        // chat another client has restored meanwhile: it may be in use here.
        if (!findSessionTab(sessionId)) {
            useMarkdownInputStore.getState().cleanup(sessionId);
            useSdkSessionStore.getState().forgetSession(backendId, sessionId);
        }
        const size = useSessionStore.getState().lastTerminalSize;
        const payload: ClosedChatRestorePayload = { sessionId, ...size };
        activation = activateWhenOpen(sessionId);
        const response = await sendRequest<ClosedChatRestoreResponse>(
            backendId,
            MSG.CLOSED_CHAT_RESTORE,
            payload,
            RESTORE_TIMEOUT_MS,
        );
        if (response.outcome === "not-restorable") {
            activation.cancel();
        } else {
            dropChat(workspaceKey, sessionId);
            activation.cancelLater();
            const owner = workspaceOwner(workspaceKey);
            const records = owner.taskId
                ? useTaskStore.getState().fetchTasks(backendId)
                : useProjectStore.getState().fetchProjects(backendId);
            await records.catch(() => {});
            useProjectStore.getState().followOutOfArchive(owner);
        }
        setRow(sessionId, null);
        return response;
    } catch (error) {
        activation?.cancel();
        if (close.closed()) {
            setRow(sessionId, null);
            return null;
        }
        setRow(sessionId, { backendId, busy: false, error: messageOf(error) });
        throw error;
    } finally {
        close.stop();
    }
}

async function restoreNewest(workspaceKey: string): Promise<void> {
    await runningClosesSettled(workspaceKey);
    let chats = await load(workspaceKey);
    // Closed again during its restore, a chat can be restored once that has ended.
    const ending = chats.flatMap(({ id }) =>
        isClosedSinceWatched(id) ? (runningRestores.get(id) ?? []) : [],
    );
    if (ending.length > 0) {
        await Promise.allSettled(ending);
        chats = await load(workspaceKey);
    }
    const newest = chats.find((chat) => chat.restorable && !runningRestores.has(chat.id));
    if (!newest) return;
    const response = await useClosedChatStore.getState().restore(workspaceKey, newest.id);
    if (response?.outcome === "not-restorable") {
        throw new Error(response.reason ?? `"${newest.label}" can't be restored.`);
    }
}

export const useClosedChatStore = create<ClosedChatStore>(() => ({
    byWorkspace: {},
    rows: {},
    async fetch(workspaceKey) {
        if (!workspaceBackendId(workspaceKey)) return;
        await load(workspaceKey).catch(() => {});
    },
    restore(workspaceKey, sessionId) {
        const running = runningRestores.get(sessionId);
        if (running) return running;
        const restoring = restoreNow(workspaceKey, sessionId).finally(() => {
            runningRestores.delete(sessionId);
        });
        runningRestores.set(sessionId, restoring);
        return restoring;
    },
    async remove(workspaceKey, sessionId) {
        const payload: ClosedChatDeletePayload = { sessionId };
        await sendRequest(requireBackend(workspaceKey), MSG.CLOSED_CHAT_DELETE, payload);
        dropChat(workspaceKey, sessionId);
        setRow(sessionId, null);
    },
    restoreLast(workspaceKey) {
        if (!historyOwner(workspaceKey)) return Promise.resolve();
        const previous = lastRestores.get(workspaceKey) ?? Promise.resolve();
        const restoring = previous.catch(() => {}).then(() => restoreNewest(workspaceKey));
        lastRestores.set(workspaceKey, restoring);
        const forget = () => {
            if (lastRestores.get(workspaceKey) === restoring) lastRestores.delete(workspaceKey);
        };
        restoring.then(forget, forget);
        return restoring;
    },
}));

function refetch(backendId: string, workspaceKeys: string[]): void {
    const { byWorkspace, fetch } = useClosedChatStore.getState();
    for (const key of workspaceKeys) {
        if (byWorkspace[key]?.backendId === backendId) void fetch(key);
    }
}

const _unsubClosedChatsChanged = onEvent(MSG.CLOSED_CHATS_CHANGED, (payload, backendId) => {
    const { taskId, projectId } = payload as ClosedChatsChangedPayload;
    if (taskId) refetch(backendId, [getTaskWorkspaceKey(taskId)]);
    else if (projectId) refetch(backendId, [getProjectWorkspaceKey(projectId)]);
});

/** What changed while the socket was down was not broadcast to us. */
const _unsubBackendReady = onBackendReady((backendId) => {
    refetch(backendId, Object.keys(useClosedChatStore.getState().byWorkspace));
});

registerBackendReset("closed-chat-store", (backendId) => {
    useClosedChatStore.setState((s) => ({
        byWorkspace: Object.fromEntries(
            Object.entries(s.byWorkspace).filter(([key, slice]) => {
                if (slice?.backendId !== backendId) return true;
                latestRequest.delete(key);
                return false;
            }),
        ),
        rows: Object.fromEntries(
            Object.entries(s.rows).filter(([, row]) => row?.backendId !== backendId),
        ),
    }));
});
