import type {
    ChatNotifications,
    SdkPendingApprovalRequest,
    SdkPendingAttentionKind,
    SessionMode,
    SessionRef,
} from "@taskflow/shared";
import { isAgentType } from "@taskflow/shared";
import { useTaskStore } from "./task-store";
import { useUIStore } from "./ui-store";
import { getProjectWorkspaceKey, getTaskWorkspaceKey } from "@/hooks/useActiveWorkspace";

interface Tab {
    id: string;
    type:
        | "claude"
        | "codex"
        | "opencode"
        | "pi"
        | "kimi"
        | "antigravity"
        | "shell"
        | "editor"
        | "changes"
        | "history"
        | "browser"
        | "sim"
        | "markdown";
    label: string;
    sessionId?: string;
    sessionMode?: SessionMode;
    /** ISO time the session was created. */
    createdAt?: string;
    filePath?: string;
    url?: string;
    browserTabId?: string;
    simTabId?: string;
    simBackendId?: string;
    agentConnected?: true;
    autoTitle?: boolean;
    trayExclude?: boolean;
    sessionState?: SessionRef["state"];
    resumeAvailable?: boolean;
    /** Why the conversation of a chat restored from history can't be continued. */
    restoreError?: string;
    /** The chat's own setting for phone notifications. */
    notifications?: ChatNotifications;
    /** Agent session tab that can be dragged onto another task or project. */
    movable?: true;
    /** The session's recorded working directory; it does not change when the session moves. */
    cwd?: string;
    /** shell tabs only — the shell's name, as the session record has it. */
    shell?: string;
    /** markdown tabs only — which pane the tab currently shows. Absent means "preview". */
    mode?: "preview" | "edit";
    /** markdown tabs only — scroll offset of the preview pane, restored across pane swaps. */
    previewScrollTop?: number;
    /** markdown tabs only — file paths visited in this tab, oldest first. */
    history?: string[];
    /** markdown tabs only — index into `history` of the currently shown file. */
    historyIndex?: number;
}

/** An SDK session's open requests. */
interface PendingRequests {
    backendId: string;
    count: number;
    /** The kind of the oldest one; null when the backend didn't send it. */
    kind: SdkPendingAttentionKind | null;
    /** ISO time the oldest one was opened; null when the backend didn't send it. */
    since: string | null;
    /** The oldest one, when the Attention list can show it with its buttons. */
    approval?: SdkPendingApprovalRequest;
}

function getDefaultSessionLabel(type: Tab["type"]): string {
    if (type === "claude") return "Claude";
    if (type === "codex") return "Codex";
    if (type === "opencode") return "OpenCode";
    if (type === "pi") return "Pi";
    if (type === "kimi") return "Kimi";
    if (type === "antigravity") return "Antigravity";
    if (type === "editor") return "Editor";
    return `${type} session`;
}

function normalizeSessionLabel(type: Tab["type"], label?: string): string {
    if (!label || label === `${type} session` || (type === "editor" && label === "Editor")) {
        return getDefaultSessionLabel(type);
    }
    return label;
}

const KNOWN_TAB_SESSION_TYPES: ReadonlySet<string> = new Set([
    "claude",
    "codex",
    "opencode",
    "pi",
    "kimi",
    "antigravity",
    "shell",
    "editor",
]);

/** Persisted stores may contain sessions of removed agent types (e.g. "gemini"); skip those. */
function isKnownSessionType(session: SessionRef): boolean {
    return KNOWN_TAB_SESSION_TYPES.has(session.type);
}

/** Flow sessions stay with their flow run; the remote agent belongs to its service. */
function isMovableSession(session: SessionRef): boolean {
    return isAgentType(session.type) && !session.flow && !session.remoteControl;
}

function createSessionTab(session: SessionRef): Tab {
    return {
        id: session.id,
        type: session.type,
        label: normalizeSessionLabel(session.type, session.label),
        sessionId: session.id,
        createdAt: session.createdAt,
        ...(session.mode && { sessionMode: session.mode }),
        sessionState: session.state,
        resumeAvailable: session.state === "interrupted" && Boolean(session.nativeSessionId),
        ...(session.restoreError && { restoreError: session.restoreError }),
        ...(session.notifications && { notifications: session.notifications }),
        ...(session.type === "shell" && { autoTitle: true }),
        ...(session.trayExclude && { trayExclude: true }),
        ...(isMovableSession(session) && { movable: true }),
        ...(session.cwd && { cwd: session.cwd }),
        ...(session.shell && { shell: session.shell }),
    };
}

const exitedSessions = new Set<string>();

function isSessionExited(sessionId: string): boolean {
    return exitedSessions.has(sessionId);
}

/** Whether the Electron/browser window is currently focused. */
let windowFocused = true;

function getWindowFocused(): boolean {
    return windowFocused;
}

function setWindowFocused(value: boolean): void {
    windowFocused = value;
}

/** The open workspace, for code outside a component. */
function activeWorkspaceKey(): string | null {
    const { activeProjectId, masterWorkspaceActive } = useUIStore.getState();
    const { activeTaskId } = useTaskStore.getState();
    if (activeTaskId) return getTaskWorkspaceKey(activeTaskId);
    if (activeProjectId) return getProjectWorkspaceKey(activeProjectId);
    return masterWorkspaceActive ? "master" : null;
}

/**
 * Check whether a session's tab is currently visible (active task + active tab + window focused).
 * Requires a getter for the session store to avoid circular imports.
 */
function isSessionFocused(
    sessionId: string,
    getSessionState: () => {
        activeTabByWorkspace: Record<string, string>;
        tabsByWorkspace: Record<string, Tab[]>;
    },
): boolean {
    if (!windowFocused) return false;
    const workspaceKey = activeWorkspaceKey();
    if (!workspaceKey) return false;
    const store = getSessionState();
    for (const key of [workspaceKey, `${workspaceKey}:right`]) {
        const activeTabId = store.activeTabByWorkspace[key];
        const tabs = store.tabsByWorkspace[key] ?? [];
        const activeTab = tabs.find((t) => t.id === activeTabId);
        if (activeTab?.sessionId === sessionId) return true;
    }
    return false;
}

/** The workspace a pane key belongs to: `task:t1:right` → `task:t1`. */
function baseWorkspaceKey(key: string): string {
    return key.endsWith(":right") ? key.slice(0, -":right".length) : key;
}

function getSessionTab(
    sessionId: string,
    getSessionState: () => { tabsByWorkspace: Record<string, Tab[]> },
): Tab | undefined {
    const store = getSessionState();
    for (const tabs of Object.values(store.tabsByWorkspace)) {
        const tab = tabs.find((entry) => entry.sessionId === sessionId);
        if (tab) return tab;
    }
    return undefined;
}

function usesTerminalActivityStatus(
    sessionId: string,
    getSessionState: () => { tabsByWorkspace: Record<string, Tab[]> },
): boolean {
    const tab = getSessionTab(sessionId, getSessionState);
    if (!tab || tab.sessionMode === "sdk") return false;
    const type = tab.type;
    return (
        type === "claude" ||
        type === "codex" ||
        type === "opencode" ||
        type === "pi" ||
        type === "kimi" ||
        type === "antigravity"
    );
}

function labelForPath(filePath: string): string {
    return filePath.replace(/\\/g, "/").split("/").pop() ?? filePath;
}

/**
 * Move a markdown tab to `filePath`, truncating any forward entries. Returns
 * the original tab unchanged when the target is already shown, so Zustand
 * subscribers do not re-render on a redundant navigation.
 */
function pushHistory(tab: Tab, filePath: string): Tab {
    const history = tab.history ?? (tab.filePath ? [tab.filePath] : []);
    const index = tab.historyIndex ?? history.length - 1;
    if (history[index] === filePath) return tab;
    const nextHistory = [...history.slice(0, index + 1), filePath];
    return {
        ...tab,
        filePath,
        label: labelForPath(filePath),
        history: nextHistory,
        historyIndex: nextHistory.length - 1,
        previewScrollTop: 0,
    };
}

/** Step a markdown tab back (-1) or forward (+1) through its own history. */
function stepHistory(tab: Tab, delta: -1 | 1): Tab {
    const history = tab.history;
    if (!history || history.length === 0) return tab;
    const index = tab.historyIndex ?? history.length - 1;
    const nextIndex = index + delta;
    if (nextIndex < 0 || nextIndex >= history.length) return tab;
    const filePath = history[nextIndex];
    return {
        ...tab,
        filePath,
        label: labelForPath(filePath),
        historyIndex: nextIndex,
        previewScrollTop: 0,
    };
}

/** The tabs that are shown: the ones being closed are not. */
function withoutClosing(tabs: Tab[], closingTabs: Record<string, true>): Tab[] {
    return tabs.filter((tab) => !closingTabs[tab.id]);
}

/** The tab in front of `shown`. A sync knows nothing of closing, and can activate such a tab. */
function frontTab(
    shown: Tab[],
    closingTabs: Record<string, true>,
    activeTabId: string | undefined,
): Tab | undefined {
    if (activeTabId !== undefined && closingTabs[activeTabId]) return shown.at(-1);
    return shown.find((tab) => tab.id === activeTabId);
}

export type { PendingRequests, Tab };
export {
    withoutClosing,
    frontTab,
    pushHistory,
    stepHistory,
    getDefaultSessionLabel,
    normalizeSessionLabel,
    createSessionTab,
    isMovableSession,
    isKnownSessionType,
    exitedSessions,
    isSessionExited,
    isSessionFocused,
    activeWorkspaceKey,
    baseWorkspaceKey,
    getSessionTab,
    usesTerminalActivityStatus,
    getWindowFocused,
    setWindowFocused,
};
