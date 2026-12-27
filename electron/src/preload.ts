import { contextBridge, ipcRenderer, webUtils } from "electron";
import type {
    BackendRecord,
    DesktopUpdateState,
    ForceRestartOptions,
    MenuEntry,
    OpenAtLoginState,
    RestartReason,
    RestartView,
    TunnelFailure,
    UiErrorDetails,
    UiErrorOutcome,
    UnsavedReport,
} from "@taskflow/shared";
import type { Bounds, HostedView } from "./browser-host/tab-host";
import type { NotificationClickPayload } from "./notification-poller";

/** What covers the page before a restart. A page without it has nothing to lose. */
let coverPage: (() => Promise<UnsavedReport>) | null = null;

ipcRenderer.on("freeze-window", (_event, id: number) => {
    const covered = coverPage?.() ?? Promise.resolve({ revision: 0, items: [] });
    covered
        .then((report) => ipcRenderer.send("window-frozen", id, report))
        // Without an answer the restart doesn't go on by itself.
        .catch((error: unknown) => console.error("[restart] Couldn't cover the page:", error));
});

contextBridge.exposeInMainWorld("taskflow", {
    browser: {
        show: (tabId: string, url: string, bounds: Bounds): Promise<void> =>
            ipcRenderer.invoke("browser:show", tabId, url, bounds),
        hide: (tabId: string): Promise<void> => ipcRenderer.invoke("browser:hide", tabId),
        navigate: (tabId: string, url: string): Promise<void> =>
            ipcRenderer.invoke("browser:navigate", tabId, url),
        back: (tabId: string): Promise<void> => ipcRenderer.invoke("browser:back", tabId),
        forward: (tabId: string): Promise<void> => ipcRenderer.invoke("browser:forward", tabId),
        reload: (tabId: string): Promise<void> => ipcRenderer.invoke("browser:reload", tabId),
        freeze: (tabId: string): Promise<string> => ipcRenderer.invoke("browser:freeze", tabId),
        onNavState: (
            callback: (tabId: string, state: ReturnType<HostedView["navState"]>) => void,
        ) => {
            const listener = (
                _event: Electron.IpcRendererEvent,
                tabId: string,
                state: ReturnType<HostedView["navState"]>,
            ) => {
                callback(tabId, state);
            };
            ipcRenderer.on("browser:nav-state", listener);
            return () => {
                ipcRenderer.removeListener("browser:nav-state", listener);
            };
        },
    },
    getBackendPort: () => ipcRenderer.invoke("get-backend-port"),
    selectProjectDirectory: () => ipcRenderer.invoke("select-project-directory"),
    selectThemeFile: () => ipcRenderer.invoke("select-theme-file"),
    selectFile: (): Promise<string | null> => ipcRenderer.invoke("select-file"),
    openExternalUrl: (url: string) => ipcRenderer.invoke("open-external-url", url),
    openExternalFile: (filePath: string, opts?: { line?: number; col?: number; editor?: string }) =>
        ipcRenderer.invoke("open-external-file", filePath, opts),
    showItemInFolder: (filePath: string) => ipcRenderer.send("show-item-in-folder", filePath),
    onNewTask: (callback: () => void) => {
        const listener = () => callback();
        ipcRenderer.on("new-task", listener);
        return () => {
            ipcRenderer.removeListener("new-task", listener);
        };
    },
    onNewTerminal: (callback: () => void) => {
        const listener = () => callback();
        ipcRenderer.on("new-terminal", listener);
        return () => {
            ipcRenderer.removeListener("new-terminal", listener);
        };
    },
    onNewAgent: (callback: () => void) => {
        const listener = () => callback();
        ipcRenderer.on("new-agent", listener);
        return () => {
            ipcRenderer.removeListener("new-agent", listener);
        };
    },
    onCloseTab: (callback: () => void) => {
        const listener = () => callback();
        ipcRenderer.on("close-tab", listener);
        return () => {
            ipcRenderer.removeListener("close-tab", listener);
        };
    },
    onReopenClosedChat: (callback: () => void) => {
        const listener = () => callback();
        ipcRenderer.on("reopen-closed-chat", listener);
        return () => {
            ipcRenderer.removeListener("reopen-closed-chat", listener);
        };
    },
    onOpenSettings: (callback: () => void) => {
        const listener = () => callback();
        ipcRenderer.on("open-settings", listener);
        return () => {
            ipcRenderer.removeListener("open-settings", listener);
        };
    },
    onOpenKeyboardShortcuts: (callback: () => void) => {
        const listener = () => callback();
        ipcRenderer.on("open-keyboard-shortcuts", listener);
        return () => {
            ipcRenderer.removeListener("open-keyboard-shortcuts", listener);
        };
    },
    onOpenCommandPalette: (callback: () => void) => {
        const listener = () => callback();
        ipcRenderer.on("open-command-palette", listener);
        return () => {
            ipcRenderer.removeListener("open-command-palette", listener);
        };
    },
    onOpenAgentOperationsHelp: (callback: () => void) => {
        const listener = () => callback();
        ipcRenderer.on("open-agent-operations-help", listener);
        return () => {
            ipcRenderer.removeListener("open-agent-operations-help", listener);
        };
    },
    onOpenAppearance: (callback: () => void) => {
        const listener = () => callback();
        ipcRenderer.on("open-appearance", listener);
        return () => {
            ipcRenderer.removeListener("open-appearance", listener);
        };
    },
    onOpenFlows: (callback: () => void) => {
        const listener = () => callback();
        ipcRenderer.on("open-flows", listener);
        return () => {
            ipcRenderer.removeListener("open-flows", listener);
        };
    },
    onOpenSchedules: (callback: () => void) => {
        const listener = () => callback();
        ipcRenderer.on("open-schedules", listener);
        return () => {
            ipcRenderer.removeListener("open-schedules", listener);
        };
    },
    onToggleArchive: (callback: () => void) => {
        const listener = () => callback();
        ipcRenderer.on("toggle-archive", listener);
        return () => {
            ipcRenderer.removeListener("toggle-archive", listener);
        };
    },
    sendArchiveState: (showArchive: boolean) => {
        ipcRenderer.send("archive-state-changed", showArchive);
    },
    onToggleArchivedProjects: (callback: () => void) => {
        const listener = () => callback();
        ipcRenderer.on("toggle-archived-projects", listener);
        return () => {
            ipcRenderer.removeListener("toggle-archived-projects", listener);
        };
    },
    sendArchivedProjectsState: (showArchivedProjects: boolean) => {
        ipcRenderer.send("archived-projects-state-changed", showArchivedProjects);
    },
    onToggleCompactSidebar: (callback: () => void) => {
        const listener = () => callback();
        ipcRenderer.on("toggle-compact-sidebar", listener);
        return () => {
            ipcRenderer.removeListener("toggle-compact-sidebar", listener);
        };
    },
    sendCompactSidebarState: (compact: boolean) => {
        ipcRenderer.send("compact-sidebar-changed", compact);
    },
    onToggleFileExplorer: (callback: () => void) => {
        const listener = () => callback();
        ipcRenderer.on("toggle-file-explorer", listener);
        return () => {
            ipcRenderer.removeListener("toggle-file-explorer", listener);
        };
    },
    sendFileExplorerState: (open: boolean) => {
        ipcRenderer.send("file-explorer-state-changed", open);
    },
    onToggleTaskInfo: (callback: () => void) => {
        const listener = () => callback();
        ipcRenderer.on("toggle-task-info", listener);
        return () => {
            ipcRenderer.removeListener("toggle-task-info", listener);
        };
    },
    onOpenBroadcast: (callback: () => void) => {
        const listener = () => callback();
        ipcRenderer.on("open-broadcast", listener);
        return () => {
            ipcRenderer.removeListener("open-broadcast", listener);
        };
    },
    sendBroadcastState: (enabled: boolean) => {
        ipcRenderer.send("broadcast-state-changed", enabled);
    },
    sendTaskInfoState: (open: boolean) => {
        ipcRenderer.send("task-info-state-changed", open);
    },
    onToggleMarkdownInput: (callback: () => void) => {
        const listener = () => callback();
        ipcRenderer.on("toggle-markdown-input", listener);
        return () => {
            ipcRenderer.removeListener("toggle-markdown-input", listener);
        };
    },
    onToggleSplit: (callback: () => void) => {
        const listener = () => callback();
        ipcRenderer.on("toggle-workspace-split", listener);
        return () => {
            ipcRenderer.removeListener("toggle-workspace-split", listener);
        };
    },
    onToggleWordWrap: (callback: () => void) => {
        const listener = () => callback();
        ipcRenderer.on("toggle-word-wrap", listener);
        return () => {
            ipcRenderer.removeListener("toggle-word-wrap", listener);
        };
    },
    sendWordWrapState: (enabled: boolean) => {
        ipcRenderer.send("word-wrap-state-changed", enabled);
    },
    getOpenAtLogin: () =>
        ipcRenderer.invoke("get-open-at-login") as Promise<OpenAtLoginState | null>,
    setOpenAtLogin: (enabled: boolean) =>
        ipcRenderer.invoke("set-open-at-login", enabled) as Promise<OpenAtLoginState | null>,
    sendConfirmBeforeExitState: (enabled: boolean) => {
        ipcRenderer.send("confirm-before-exit-changed", enabled);
    },
    getUpdateState: (): Promise<DesktopUpdateState> => ipcRenderer.invoke("get-update-state"),
    onUpdateStatus: (callback: (state: DesktopUpdateState) => void) => {
        const listener = (_event: Electron.IpcRendererEvent, payload: DesktopUpdateState) =>
            callback(payload);
        ipcRenderer.on("update-status", listener);
        return () => {
            ipcRenderer.removeListener("update-status", listener);
        };
    },
    retryUpdate: () => {
        ipcRenderer.send("retry-update");
    },
    getRestartView: (): Promise<RestartView> => ipcRenderer.invoke("get-restart-view"),
    onRestartView: (callback: (view: RestartView) => void) => {
        const listener = (_event: Electron.IpcRendererEvent, view: RestartView) => callback(view);
        ipcRenderer.on("restart-view", listener);
        return () => {
            ipcRenderer.removeListener("restart-view", listener);
        };
    },
    onOpenRestartDialog: (callback: () => void) => {
        const listener = () => callback();
        ipcRenderer.on("open-restart-dialog", listener);
        return () => {
            ipcRenderer.removeListener("open-restart-dialog", listener);
        };
    },
    beginRestart: (reason: RestartReason) => {
        ipcRenderer.send("begin-restart", reason);
    },
    cancelRestart: () => {
        ipcRenderer.send("cancel-restart");
    },
    forceRestart: (options: ForceRestartOptions) => {
        ipcRenderer.send("force-restart", options);
    },
    setUnsavedWork: (report: UnsavedReport) => {
        ipcRenderer.send("set-unsaved-work", report);
    },
    onFreezeWindow: (handler: () => Promise<UnsavedReport>) => {
        coverPage = handler;
        return () => {
            if (coverPage === handler) coverPage = null;
        };
    },
    reportUiError: (details: UiErrorDetails): Promise<UiErrorOutcome | null> =>
        ipcRenderer.invoke("report-ui-error", details),
    takeUiCrashReport: (): Promise<string | null> => ipcRenderer.invoke("take-ui-crash-report"),
    onReleaseWindow: (handler: () => void) => {
        const listener = () => handler();
        ipcRenderer.on("release-window", listener);
        return () => {
            ipcRenderer.removeListener("release-window", listener);
        };
    },
    onWindowFocusChanged: (callback: (focused: boolean) => void) => {
        const listener = (_event: Electron.IpcRendererEvent, payload: { focused: boolean }) =>
            callback(payload.focused);
        ipcRenderer.on("window-focus-changed", listener);
        return () => {
            ipcRenderer.removeListener("window-focus-changed", listener);
        };
    },
    getWindowFullscreen: () => ipcRenderer.invoke("get-window-fullscreen") as Promise<boolean>,
    onWindowFullscreenChanged: (callback: (fullscreen: boolean) => void) => {
        const listener = (_event: Electron.IpcRendererEvent, payload: { fullscreen: boolean }) =>
            callback(payload.fullscreen);
        ipcRenderer.on("window-fullscreen-changed", listener);
        return () => {
            ipcRenderer.removeListener("window-fullscreen-changed", listener);
        };
    },
    onFocusPanelLeft: (callback: () => void) => {
        const listener = () => callback();
        ipcRenderer.on("focus-panel-left", listener);
        return () => {
            ipcRenderer.removeListener("focus-panel-left", listener);
        };
    },
    onFocusPanelRight: (callback: () => void) => {
        const listener = () => callback();
        ipcRenderer.on("focus-panel-right", listener);
        return () => {
            ipcRenderer.removeListener("focus-panel-right", listener);
        };
    },
    sendTrayState: (status: string | null) => {
        ipcRenderer.send("tray-state-changed", status);
    },
    getPathForFile: (file: File) => webUtils.getPathForFile(file),
    saveArtifact: (opts: { url?: string; text?: string; defaultName?: string }) =>
        ipcRenderer.invoke("save-artifact", opts) as Promise<{ success: boolean; error?: string }>,
    downloadMediaUrl: (url: string) =>
        ipcRenderer.invoke("download-media-url", url) as Promise<boolean>,
    onNotificationClicked: (callback: (payload: NotificationClickPayload) => void) => {
        const listener = (_event: Electron.IpcRendererEvent, payload: NotificationClickPayload) =>
            callback(payload);
        ipcRenderer.on("notification-clicked", listener);
        // A click that reopened the window arrived before this page could listen.
        void (
            ipcRenderer.invoke(
                "take-pending-notification-click",
            ) as Promise<NotificationClickPayload | null>
        ).then((pending) => {
            if (pending) callback(pending);
        });
        return () => {
            ipcRenderer.removeListener("notification-clicked", listener);
        };
    },
    listBackends: () => ipcRenderer.invoke("list-backends") as Promise<MenuEntry[]>,
    getAttached: () =>
        ipcRenderer.invoke("get-attached-backends") as Promise<
            { id: string; origin: string; isLocal: boolean }[]
        >,
    refreshBackendToken: (id: string) =>
        ipcRenderer.invoke("refresh-backend-token", id) as Promise<{ ok: boolean }>,
    getLocalApiToken: () => ipcRenderer.invoke("get-local-api-token") as Promise<string | null>,
    attachBackend: (id: string) =>
        ipcRenderer.invoke("attach-backend", id) as Promise<
            { ok: true; origin: string } | { ok: false; failure: TunnelFailure }
        >,
    detachBackend: (id: string, options?: { keepIntent?: boolean }) =>
        ipcRenderer.invoke("detach-backend", id, options) as Promise<void>,
    confirmBackend: (id: string, info: { backendUid: string; protocolVersion: number }) =>
        ipcRenderer.invoke("confirm-backend", id, info) as Promise<{
            id: string;
            merged: boolean;
        }>,
    probeBackends: () => ipcRenderer.invoke("probe-backends") as Promise<void>,
    addBackend: (input: {
        host: string;
        user?: string;
        sshPort?: number;
        port?: number;
        instanceId?: string;
        token?: string;
    }) => ipcRenderer.invoke("add-backend", input) as Promise<BackendRecord>,
    addDiscoveredBackend: (entryId: string) =>
        ipcRenderer.invoke("add-discovered-backend", entryId) as Promise<BackendRecord | null>,
    updateBackend: (
        id: string,
        patch: { displayName?: string; user?: string; sshPort?: number; token?: string | null },
    ) =>
        ipcRenderer.invoke("update-backend", id, patch) as Promise<{
            ok: boolean;
            reason?: string;
        }>,
    removeBackend: (id: string) =>
        ipcRenderer.invoke("remove-backend", id) as Promise<{ ok: boolean; reason?: string }>,
    trustBackendHost: (id: string) =>
        ipcRenderer.invoke("trust-backend-host", id) as Promise<{ ok: boolean; reason?: string }>,
    getHostFingerprint: (id: string) =>
        ipcRenderer.invoke("get-host-fingerprint", id) as Promise<
            { ok: true; fingerprint: string } | { ok: false; reason: string }
        >,
    attachedRecordIds: () => ipcRenderer.invoke("attached-record-ids") as Promise<string[]>,
    onBackendsChanged: (callback: () => void) => {
        const listener = () => callback();
        ipcRenderer.on("backends-changed", listener);
        return () => {
            ipcRenderer.removeListener("backends-changed", listener);
        };
    },
    onRemoteResume: (callback: () => void) => {
        const listener = () => callback();
        ipcRenderer.on("remote-resume", listener);
        return () => {
            ipcRenderer.removeListener("remote-resume", listener);
        };
    },
    onBackendDropped: (callback: (id: string, failure: TunnelFailure) => void) => {
        const listener = (
            _event: Electron.IpcRendererEvent,
            payload: { id: string; failure: TunnelFailure },
        ) => callback(payload.id, payload.failure);
        ipcRenderer.on("backend-dropped", listener);
        return () => {
            ipcRenderer.removeListener("backend-dropped", listener);
        };
    },
    onBackendSeen: (callback: (id: string) => void) => {
        const listener = (_event: Electron.IpcRendererEvent, payload: { id: string }) =>
            callback(payload.id);
        ipcRenderer.on("backend-seen", listener);
        return () => {
            ipcRenderer.removeListener("backend-seen", listener);
        };
    },
});
