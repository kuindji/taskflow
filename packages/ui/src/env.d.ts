/// <reference types="vite/client" />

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

interface TaskflowBrowserBridge {
    show(
        tabId: string,
        url: string,
        bounds: { x: number; y: number; width: number; height: number },
    ): Promise<void>;
    hide(tabId: string): Promise<void>;
    navigate(tabId: string, url: string): Promise<void>;
    back(tabId: string): Promise<void>;
    forward(tabId: string): Promise<void>;
    reload(tabId: string): Promise<void>;
    freeze(tabId: string): Promise<string>;
    onNavState(
        callback: (tabId: string, state: { canGoBack: boolean; canGoForward: boolean }) => void,
    ): () => void;
}

interface TaskflowBridge {
    browser: TaskflowBrowserBridge;
    getBackendPort(): Promise<number>;
    selectProjectDirectory(): Promise<string | null>;
    selectThemeFile(): Promise<string | null>;
    selectFile(): Promise<string | null>;
    openExternalUrl(url: string): Promise<void>;
    openExternalFile(
        filePath: string,
        opts?: { line?: number; col?: number; editor?: string },
    ): Promise<string>;
    showItemInFolder(filePath: string): void;
    onNewTask(callback: () => void): () => void;
    onNewTerminal(callback: () => void): () => void;
    onNewAgent(callback: () => void): () => void;
    onCloseTab(callback: () => void): () => void;
    onReopenClosedChat(callback: () => void): () => void;
    onOpenSettings(callback: () => void): () => void;
    onOpenKeyboardShortcuts(callback: () => void): () => void;
    onOpenCommandPalette(callback: () => void): () => void;
    onOpenAgentOperationsHelp(callback: () => void): () => void;
    onOpenAppearance(callback: () => void): () => void;
    onOpenFlows(callback: () => void): () => void;
    onOpenSchedules(callback: () => void): () => void;
    onOpenBroadcast(callback: () => void): () => void;
    onToggleArchive(callback: () => void): () => void;
    sendArchiveState(showArchive: boolean): void;
    onToggleArchivedProjects(callback: () => void): () => void;
    sendArchivedProjectsState(showArchivedProjects: boolean): void;
    onToggleCompactSidebar(callback: () => void): () => void;
    sendCompactSidebarState(compact: boolean): void;
    onToggleFileExplorer(callback: () => void): () => void;
    sendFileExplorerState(open: boolean): void;
    onToggleTaskInfo(callback: () => void): () => void;
    sendTaskInfoState(open: boolean): void;
    sendBroadcastState(enabled: boolean): void;
    onToggleSearchPanel(callback: () => void): () => void;
    onToggleMarkdownInput(callback: () => void): () => void;
    onToggleSplit(callback: () => void): () => void;
    onToggleWordWrap(callback: () => void): () => void;
    sendWordWrapState(enabled: boolean): void;
    sendConfirmBeforeExitState(enabled: boolean): void;
    /** Null where the app can't be opened at login: a development build. */
    getOpenAtLogin(): Promise<OpenAtLoginState | null>;
    setOpenAtLogin(enabled: boolean): Promise<OpenAtLoginState | null>;
    onFocusPanelLeft(callback: () => void): () => void;
    onFocusPanelRight(callback: () => void): () => void;
    onWindowFocusChanged(callback: (focused: boolean) => void): () => void;
    getWindowFullscreen(): Promise<boolean>;
    onWindowFullscreenChanged(callback: (fullscreen: boolean) => void): () => void;
    getUpdateState(): Promise<DesktopUpdateState>;
    onUpdateStatus(callback: (state: DesktopUpdateState) => void): () => void;
    retryUpdate(): void;
    getRestartView(): Promise<RestartView>;
    onRestartView(callback: (view: RestartView) => void): () => void;
    onOpenRestartDialog(callback: () => void): () => void;
    /** Waits for the chats to finish, then updates or restarts Taskflow. */
    beginRestart(reason: RestartReason): void;
    cancelRestart(): void;
    /** Restarts without waiting any longer; also tries a restart that got stuck again. */
    forceRestart(options: ForceRestartOptions): void;
    setUnsavedWork(report: UnsavedReport): void;
    /** `handler` stops all input and returns what a restart would lose. */
    onFreezeWindow(handler: () => Promise<UnsavedReport>): () => void;
    onReleaseWindow(handler: () => void): () => void;
    /** Logs an error that took down the page or a part of it; a fatal one reloads the page. */
    reportUiError(details: UiErrorDetails): Promise<UiErrorOutcome | null>;
    /** Why the page was loaded again, if it had crashed. Given once. */
    takeUiCrashReport(): Promise<string | null>;
    sendTrayState(status: string | null): void;
    getPathForFile(file: File): string;
    /** `url` is a file artifact's raw route on the backend that owns the run. */
    saveArtifact(opts: {
        url?: string;
        text?: string;
        defaultName?: string;
    }): Promise<{ success: boolean; error?: string }>;
    /**
     * Streams a minted chat media URL (`<attached backend origin>/api/media/<token>/<name>`) to a
     * download; false when main refuses the URL.
     */
    downloadMediaUrl(url: string): Promise<boolean>;
    onNotificationClicked(
        callback: (payload: {
            id: string;
            /** The machine that raised the notification. */
            backendId: string;
            projectId: string;
            sessionId: string;
            taskId?: string;
        }) => void,
    ): () => void;
    listBackends(): Promise<MenuEntry[]>;
    getAttached(): Promise<{ id: string; origin: string; isLocal: boolean }[]>;
    attachBackend(
        id: string,
    ): Promise<
        { ok: true; origin: string; token?: string } | { ok: false; failure: TunnelFailure }
    >;
    refreshBackendToken(id: string): Promise<{ ok: boolean }>;
    getLocalApiToken(): Promise<string | null>;
    /** `keepIntent`: close the tunnel to redial, leaving the machine attached. */
    detachBackend(id: string, options?: { keepIntent?: boolean }): Promise<void>;
    confirmBackend(
        id: string,
        info: { backendUid: string; protocolVersion: number },
    ): Promise<{ id: string; merged: boolean }>;
    probeBackends(): Promise<void>;
    addBackend(input: {
        host: string;
        user?: string;
        sshPort?: number;
        port?: number;
        instanceId?: string;
        token?: string;
    }): Promise<BackendRecord>;
    addDiscoveredBackend(entryId: string): Promise<BackendRecord | null>;
    updateBackend(
        id: string,
        patch: { displayName?: string; user?: string; sshPort?: number; token?: string | null },
    ): Promise<{ ok: boolean; reason?: string }>;
    removeBackend(id: string): Promise<{ ok: boolean; reason?: string }>;
    trustBackendHost(id: string): Promise<{ ok: boolean; reason?: string }>;
    getHostFingerprint(
        id: string,
    ): Promise<{ ok: true; fingerprint: string } | { ok: false; reason: string }>;
    onBackendsChanged(cb: () => void): () => void;
    onRemoteResume(callback: () => void): () => void;
    onBackendDropped(cb: (id: string, failure: TunnelFailure) => void): () => void;
    onBackendSeen(cb: (id: string) => void): () => void;
    attachedRecordIds(): Promise<string[]>;
}

declare global {
    interface FontData {
        family: string;
        fullName: string;
        postscriptName: string;
        style: string;
    }

    interface WebviewElement extends HTMLElement {
        src: string;
        partition: string;
        useragent: string;
        getURL(): string;
        goBack(): void;
        goForward(): void;
        reload(): void;
        canGoBack(): boolean;
    }

    interface Window {
        taskflow?: TaskflowBridge;
        queryLocalFonts(): Promise<FontData[]>;
    }

    namespace JSX {
        interface IntrinsicElements {
            webview: React.DetailedHTMLProps<
                React.HTMLAttributes<WebviewElement> & {
                    src?: string;
                    partition?: string;
                    useragent?: string;
                },
                WebviewElement
            >;
        }
    }
}

export {};
