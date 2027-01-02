import { create } from "zustand";
import type {
    AppSettings,
    DataDirInfo,
    SettingsUpdatePayload,
    SettingsUpdatedEvent,
} from "@taskflow/shared";
import {
    DEFAULT_CHAT_FOLLOW_UP_BEHAVIOR,
    DEFAULT_CHAT_FONT_FAMILY,
    DEFAULT_CHAT_FONT_SIZE,
    DEFAULT_CHAT_HIDE_WORK_DETAILS,
    MSG,
} from "@taskflow/shared";
import { getPrimary, onEvent, sendRequest } from "@/lib/connection-registry";
import { registerBackendReset } from "./store-reset";
import { useUIStore } from "./ui-store";
import { useMarkdownInputStore } from "./markdown-input-store";

interface SettingsStore {
    /** Every attached machine's settings. Read-only except for primary's. */
    byBackend: Record<string, AppSettings>;
    /**
     * Primary's settings: what this app's own surfaces (fonts, layout, editor)
     * follow. A launch payload for another machine reads `settingsFor` instead.
     */
    settings: AppSettings | null;
    dataDirInfo: DataDirInfo | null;
    fetchSettings(backendId: string): Promise<void>;
    /** Only ever sent to primary, which it resolves itself. */
    updateSettings(partial: SettingsUpdatePayload): Promise<void>;
    fetchDataDir(): Promise<void>;
    updateDataDir(path: string, mode?: "overwrite" | "adopt"): Promise<DataDirInfo>;
}

function primaryOrThrow(): string {
    const primary = getPrimary();
    if (!primary) throw new Error("Not connected to a backend");
    return primary;
}

/** What a machine sends: one older than a section leaves that section out. */
type ReceivedSettings = Omit<AppSettings, "chat"> & Partial<Pick<AppSettings, "chat">>;

function withSectionDefaults(settings: ReceivedSettings): AppSettings {
    return {
        ...settings,
        chat: {
            fontFamily: DEFAULT_CHAT_FONT_FAMILY,
            fontSize: DEFAULT_CHAT_FONT_SIZE,
            hideWorkDetails: DEFAULT_CHAT_HIDE_WORK_DETAILS,
            followUpBehavior: DEFAULT_CHAT_FOLLOW_UP_BEHAVIOR,
            ...settings.chat,
        },
    };
}

function publish(byBackend: Record<string, AppSettings>): void {
    const primary = getPrimary();
    useSettingsStore.setState({
        byBackend,
        settings: primary ? (byBackend[primary] ?? null) : null,
    });
}

const inFlightSettingsFetches = new Map<string, Promise<void>>();
const settingsRevisionByBackend = new Map<string, number>();

function bumpSettingsRevision(backendId: string): number {
    const next = (settingsRevisionByBackend.get(backendId) ?? 0) + 1;
    settingsRevisionByBackend.set(backendId, next);
    return next;
}

/** The machine's own settings, for a payload that machine will run; null until fetched. */
export function settingsFor(backendId: string): AppSettings | null {
    return useSettingsStore.getState().byBackend[backendId] ?? null;
}

export const useSettingsStore = create<SettingsStore>((set) => ({
    byBackend: {},
    settings: null,
    dataDirInfo: null,
    fetchSettings(backendId) {
        const existing = inFlightSettingsFetches.get(backendId);
        if (existing) return existing;
        const revision = bumpSettingsRevision(backendId);
        const request = (async () => {
            const settings = withSectionDefaults(
                await sendRequest<ReceivedSettings>(backendId, MSG.SETTINGS_GET),
            );
            if (settingsRevisionByBackend.get(backendId) !== revision) return;
            publish({ ...useSettingsStore.getState().byBackend, [backendId]: settings });
            // Layout and window state are this app's, which only primary's settings drive.
            if (backendId !== getPrimary()) return;
            if (settings.layout?.panels) {
                useUIStore.getState().hydrateLayout(settings.layout.panels);
                useMarkdownInputStore
                    .getState()
                    .hydrateLayout(
                        settings.layout.panels.markdownEditorPosition,
                        settings.layout.panels.markdownEditorSize,
                    );
            }
            window.taskflow?.sendCompactSidebarState(
                settings.layout?.panels?.compactSidebar ?? false,
            );
            window.taskflow?.sendConfirmBeforeExitState(settings.general.confirmBeforeExit);
        })().finally(() => {
            if (inFlightSettingsFetches.get(backendId) === request) {
                inFlightSettingsFetches.delete(backendId);
            }
        });
        inFlightSettingsFetches.set(backendId, request);
        return request;
    },
    async updateSettings(partial) {
        const primary = primaryOrThrow();
        bumpSettingsRevision(primary);
        inFlightSettingsFetches.delete(primary);
        const settings = withSectionDefaults(
            await sendRequest<ReceivedSettings>(primary, MSG.SETTINGS_UPDATE, partial),
        );
        bumpSettingsRevision(primary);
        inFlightSettingsFetches.delete(primary);
        publish({ ...useSettingsStore.getState().byBackend, [primary]: settings });
        if (partial.general && "confirmBeforeExit" in partial.general) {
            window.taskflow?.sendConfirmBeforeExitState(settings.general.confirmBeforeExit);
        }
    },
    async fetchDataDir() {
        const dataDirInfo = await sendRequest<DataDirInfo>(
            primaryOrThrow(),
            MSG.SETTINGS_GET_DATA_DIR,
        );
        set({ dataDirInfo });
    },
    async updateDataDir(path: string, mode?: "overwrite" | "adopt") {
        const primary = primaryOrThrow();
        const dataDirInfo = await sendRequest<DataDirInfo>(primary, MSG.SETTINGS_UPDATE_DATA_DIR, {
            path,
            mode,
        });
        // A change restarts the app, which reloads every list from the new folder.
        if (!dataDirInfo.conflict) {
            set({ dataDirInfo });
        }
        return dataDirInfo;
    },
}));

registerBackendReset("settings-mirror", (backendId) => {
    bumpSettingsRevision(backendId);
    inFlightSettingsFetches.delete(backendId);
    const { [backendId]: _dropped, ...rest } = useSettingsStore.getState().byBackend;
    publish(rest);
});

// Another client saved: launch payloads read these defaults, so a stale copy
// would start agents with the old model. Layout stays this window's own.
const _unsubSettingsUpdated = onEvent(MSG.SETTINGS_UPDATED, (payload, backendId) => {
    const { settings: received } = payload as Partial<SettingsUpdatedEvent>;
    if (!received) return;
    bumpSettingsRevision(backendId);
    inFlightSettingsFetches.delete(backendId);
    const settings = withSectionDefaults(received);
    publish({ ...useSettingsStore.getState().byBackend, [backendId]: settings });
    if (backendId === getPrimary()) {
        window.taskflow?.sendConfirmBeforeExitState(settings.general.confirmBeforeExit);
    }
});

if (import.meta.hot) {
    import.meta.hot.dispose(() => {
        _unsubSettingsUpdated();
    });
}
