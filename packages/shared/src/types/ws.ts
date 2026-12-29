import type { Notification } from "./notification";
import type { LinkedProject, Project } from "./project";
import type {
    ChatNotifications,
    SessionRef,
    SessionStatus,
    Task,
    TaskLogEntry,
    TaskWorktree,
    TaskWorktreePr,
} from "./task";
import type { FileNode } from "./file";
import type {
    GitStatusResult,
    GitFileStatus,
    ChangeStats,
    GitPrProvider,
    GitPrState,
    GitBranchDeletePreview,
} from "./git";
import type { SystemInfo } from "./system";
import type {
    AgentLaunchOptions,
    AgentAvailability,
    AccountAgentType,
    SessionMode,
    CodexModelInfo,
    CodexAccountStatus,
    OpenCodeModelInfo,
    PiModelInfo,
    KimiModelInfo,
    AntigravityModelInfo,
} from "./agent";
import type { ThemeColors, ThemeRecord, ThemeSource } from "./theme";
import type { SearchFileResult, SearchMatch, SearchResult } from "./search";
import type { Schedule } from "./schedule";
import type { ActionDefinition, FlowDefinition, FlowRun } from "./flow";
import type { BuiltinActionDefinition } from "./builtin-action";

// Base message types
export interface WsRequest<T = unknown> {
    correlationId: string;
    type: string;
    payload: T;
}

export interface WsResponse<T = unknown> {
    correlationId: string;
    type: string;
    payload: T;
    error?: string;
}

export interface WsEvent<T = unknown> {
    type: string;
    payload: T;
}

// Project messages
export interface ProjectListResponse {
    projects: Project[];
}

export interface ProjectAddPayload {
    name?: string;
    path: string;
}

export interface ProjectRemovePayload {
    id: string;
}

/** `null` clears that agent's project override. */
export type ProjectAgentAccountsPatch = Partial<Record<AccountAgentType, string | null>>;

export interface ProjectUpdatePayload {
    id: string;
    name?: string;
    path?: string;
    defaultInitCommand?: string;
    prompt?: string;
    linkedProjects?: LinkedProject[];
    hidden?: boolean;
    agentAccounts?: ProjectAgentAccountsPatch;
}

export interface ProjectForkPayload {
    projectId: string;
    branch: string;
    folderName?: string;
}

export interface ProjectForkResponse {
    project: Project;
    targetPath: string;
    branch: string;
}

export interface ProjectReorderPayload {
    orderedIds: string[];
}

// Task messages
export interface TaskListPayload {
    projectId?: string;
}

export interface TaskListResponse {
    tasks: Task[];
}

export interface TaskCreatePayload {
    projectId: string;
    parentId?: string;
    title?: string;
    description: string;
    worktree?: boolean;
    /** Start on this existing branch instead of a new one. Needs `worktree`. */
    branch?: string;
    initCommand?: string;
    /**
     * Set by the phone. A retry after a lost reply resends the same id, and the backend returns
     * the task the first attempt created instead of creating a second one.
     */
    createId?: string;
}

export interface TaskUpdatePayload {
    id: string;
    title?: string;
    description?: string;
    notes?: string;
    worktree?: TaskWorktree;
    pinned?: boolean;
}

export interface TaskArchivePayload {
    id: string;
}

export interface TaskUnarchivePayload {
    id: string;
}

export interface TaskDeletePayload {
    id: string;
    deleteWorktree?: boolean;
    /** Remove the worktree, keep the branch. Sent without `deleteWorktree`, so an older backend keeps both. */
    deleteWorktreeOnly?: boolean;
}

export interface TaskDeleteResponse {
    success: true;
    cleanupError?: string;
}

export interface TaskDisableFailedWorktreePayload {
    taskId: string;
}

// Task log messages
export interface TaskLogListPayload {
    taskId: string;
}

export interface TaskLogListResponse {
    entries: TaskLogEntry[];
}

export interface TaskLogAddedEvent {
    taskId: string;
    entry: TaskLogEntry;
}

// Attribute messages
export type AttributeOwner =
    { taskId: string; projectId?: never } | { projectId: string; taskId?: never };

export type AttrCreatePayload = AttributeOwner & { name: string; value?: string };

export type AttrUpdatePayload = AttributeOwner & {
    attrId: string;
    name?: string;
    value?: string;
};

export type AttrDeletePayload = AttributeOwner & { attrId: string };

// Session messages
export interface SessionCreatePayload {
    taskId?: string;
    projectId?: string;
    master?: boolean;
    type: "claude" | "codex" | "opencode" | "pi" | "kimi" | "antigravity" | "shell" | "editor";
    mode?: SessionMode;
    /** With `mode: "sdk"`: run as CLI when the agent's options rule SDK out, instead of failing. */
    cliFallback?: boolean;
    label?: string;
    prompt?: string;
    shell?: string; // full path, e.g. "/bin/zsh" — required when type is 'shell'
    cwd?: string; // override working directory for the session
    cols?: number;
    rows?: number;
    agentOptions?: AgentLaunchOptions;
    editorId?: string;
    filePath?: string;
    line?: number;
    /**
     * Client-chosen id for this launch. A retry with the same id (from the same pairing, or
     * from the desktop) returns the session the first attempt created instead of a second one.
     */
    launchId?: string;
    /** What the caller will draw the terminal with. */
    terminalColors?: ThemeColors;
}

export interface SessionCreateResponse {
    sessionId: string;
    mode: SessionMode;
}

export interface SessionResumePayload {
    sessionId: string;
    cols?: number;
    rows?: number;
    /** What the caller will draw the terminal with. */
    terminalColors?: ThemeColors;
}

export interface SessionResumeResponse {
    sessionId: string;
}

export interface SessionClosePayload {
    sessionId: string;
}

export interface SessionRenamePayload {
    sessionId: string;
    label: string;
}

export interface SessionSetNotificationsPayload {
    sessionId: string;
    /** Null goes back to the default. */
    notifications: ChatNotifications | null;
}

export interface SessionInputPayload {
    sessionId: string;
    data: string;
    /** A key press that has the form of an automatic reply. */
    typed?: true;
}

export interface SessionStatusEvent {
    sessionId: string;
    /** `null` means the session has no status now (SDK only): drop the entry. */
    status: SessionStatus | null;
    mode?: SessionMode;
    /** Set when the backend derived the status from terminal output rather than an agent hook. */
    source?: "activity";
    /**
     * SDK only: the id of the session's unseen outcome (a finished turn or an error nobody
     * has viewed), or `null` when none is unseen. Absent from backends that predate visits.
     */
    outcome?: string | null;
    /** When `outcome` was recorded; null without an outcome or when that is unknown. */
    outcomeAt?: string | null;
}

export interface SessionExitedEvent {
    sessionId: string;
    exitCode: number;
}

// Terminal events
export interface TerminalOutputEvent {
    sessionId: string;
    data: string;
    sequence: number;
}

export interface TerminalResyncEvent {
    sessionIds: string[];
}

/** A terminal's size in character cells. */
export interface TerminalGrid {
    cols: number;
    rows: number;
}

export interface TerminalResizePayload extends TerminalGrid {
    sessionId: string;
}

/** Attaches the client or updates it. Without a size it is attached but not showing the terminal. */
export interface TerminalAttachPayload extends Partial<TerminalGrid> {
    sessionId: string;
    colors?: ThemeColors;
}

export interface TerminalAttachResponse {
    /** `null`: no live PTY. */
    grid: TerminalGrid | null;
}

export interface TerminalDetachPayload {
    sessionId: string;
}

/** Applies after the output numbered `sequence`. `revision` goes up by one with every change. */
export interface TerminalGridEvent extends TerminalGrid {
    sessionId: string;
    sequence: number;
    revision: number;
}

/**
 * Where a session lives. As a target, exactly one field is set. The owner
 * lookup (`GET /api/sessions/:id/owner`) also fills `projectId` for a task.
 */
export interface SessionOwnerRef {
    taskId?: string;
    projectId?: string;
    master?: boolean;
}

export interface SessionHistoryPayload extends SessionOwnerRef {
    sessionId: string;
    /** Replays the log and returns the last screen as plain lines of this width, for reading. */
    fit?: TerminalGrid;
}

export interface SessionMovePayload extends SessionOwnerRef {
    sessionId: string;
}

export interface SessionHistoryResponse {
    data: string;
    lastSequence: number;
}

export interface SessionSnapshotPayload {
    sessionId: string;
    /** How many lines above the screen to include. All of them when absent. */
    scrollback?: number;
}

export type MouseEncoding = "x10" | "utf8" | "sgr" | "urxvt" | "sgr-pixels";

export interface SessionSnapshotResponse {
    snapshot: string | null;
    lastSequence: number;
    cursorHidden: boolean;
    /**
     * The child's kitty keyboard protocol stack, outermost first and the flags in
     * force last; empty if it never pushed. The serialized screen does not carry
     * it, and an attaching client needs the whole stack so a later pop restores
     * the flags underneath rather than dropping to legacy.
     */
    kittyStack: (number | null)[];
    /** Mouse report encoding selected by the child; xterm snapshots omit it. */
    mouseEncoding: MouseEncoding;
    /** The size the screen was printed at. Absent from older backends. */
    grid?: TerminalGrid & { revision: number };
}

// Shell detection
export interface ShellInfo {
    name: string;
    path: string;
}

export interface ShellListResponse {
    shells: ShellInfo[];
    systemShellPath: string | null;
}

// Runtime detection
export interface RuntimeInfo {
    name: string;
    path: string;
    version: string;
}

export interface RuntimeListResponse {
    runtimes: RuntimeInfo[];
}

export interface AgentListResponse {
    agents: AgentAvailability[];
}

export interface CodexModelsPayload {
    account?: string;
    projectId?: string;
}

export interface CodexModelsResponse {
    models: CodexModelInfo[];
    account: CodexAccountStatus;
}

export interface OpenCodeModelsResponse {
    models: OpenCodeModelInfo[];
}

export interface PiModelsResponse {
    models: PiModelInfo[];
    defaultModel?: string;
}

export interface KimiModelsResponse {
    models: KimiModelInfo[];
}

export interface AntigravityModelsResponse {
    models: AntigravityModelInfo[];
}

// Wiki messages
export interface WikiIndexPayload {
    root: string;
}

// File messages
export interface FileTreePayload {
    path: string;
}

export interface FileListDirPayload {
    path: string;
}

export interface FileListDirResponse {
    entries: FileNode[];
    gitignorePatterns: string[];
}

export interface FileReadPayload {
    path: string;
}

type FilePreviewUnavailable = { state: "tooLarge" | "binary"; content?: never };

export type FileReadResponse = { content: string; state?: never } | FilePreviewUnavailable;

/** Text read from disk, with a hash of the bytes it was decoded from. */
export interface FileDiskText {
    content: string;
    /** What FILE_WRITE's `expected` names to refuse a write over a changed file. */
    hash: string;
}

/** FILE_READ's answer. */
export type FileDiskReadResponse = (FileDiskText & { state?: never }) | FilePreviewUnavailable;

export interface FileWatchPayload {
    path: string;
}

export interface FileUnwatchPayload {
    path: string;
}

export interface FileWritePayload {
    path: string;
    content: string;
    /**
     * The `hash` of the text this write replaces, as FILE_READ or an earlier
     * write returned it. When the disk no longer matches, the write is refused
     * with a conflict. Absent, the write goes ahead whatever is on disk.
     */
    expected?: string;
}

export type FileWriteResponse =
    { success: true; hash: string } | { success: false; conflict: true };

export interface FileStatPayload {
    path: string;
}

export interface FileStatResponse {
    exists: boolean;
    isDirectory: boolean;
}

export interface FileRenamePayload {
    oldPath: string;
    newPath: string;
}

export interface FilePathPayload {
    path: string;
}

export interface FileMkdirPayload {
    path: string;
}

// Search messages
export interface SearchQueryPayload {
    path: string;
    query: string;
    caseSensitive: boolean;
    wholeWord: boolean;
    useRegex: boolean;
    includePattern: string;
    excludePattern: string;
}

export interface SearchQueryResponse {
    result: SearchResult;
}

export interface SearchCancelPayload {
    searchId: string;
}

export interface SearchReplacePayload {
    path: string;
    filePath: string;
    query: string;
    replacement: string;
    caseSensitive: boolean;
    wholeWord: boolean;
    useRegex: boolean;
    matches: SearchMatch[];
}

export interface SearchReplaceResponse {
    replacedCount: number;
}

export interface SearchReplaceAllPayload {
    path: string;
    query: string;
    replacement: string;
    caseSensitive: boolean;
    wholeWord: boolean;
    useRegex: boolean;
    includePattern: string;
    excludePattern: string;
    filePath?: string;
    /**
     * The results the user still sees. When set, only these files and matches
     * are replaced: dismissed ones, and matches found since, are left alone.
     */
    shown?: SearchFileResult[];
}

export interface SearchReplaceAllResponse {
    replacedCount: number;
    filesModified: number;
}

// Git messages
export interface GitStatusPayload {
    path: string;
}

export interface GitStatusResponse {
    status: GitStatusResult;
}

export interface GitDiffPayload {
    path: string;
}

export interface GitDiffFilePayload {
    repoPath: string;
    filePath: string;
}

export interface GitDiffFileContentPayload {
    repoPath: string;
    filePath: string;
}

export interface GitLogPayload {
    repoPath: string;
    limit?: number;
    skip?: number;
}

export interface GitCommitFilesPayload {
    repoPath: string;
    hash: string;
}

export interface GitCommitDiffFilePayload {
    repoPath: string;
    hash: string;
    path: string;
    previousPath?: string;
}

export interface GitRevertFilePayload {
    repoPath: string;
    filePath: string;
    status: GitFileStatus["status"];
    previousPath?: string;
}

export interface GitWorktreeCreatePayload {
    repoPath: string;
    branch: string;
    path: string;
}

export interface GitRepoRefsPayload {
    path: string;
}

export interface GitBranchesPayload {
    projectId: string;
    /** Ask origin first. */
    fetch?: boolean;
}

export interface GitBranchStatesPayload {
    projectId: string;
}

export interface GitBranchDeletePreviewPayload {
    projectId: string;
    branch: string;
}

export interface GitBranchDeletePayload {
    projectId: string;
    branch: string;
    remove: { worktree: boolean; local: boolean; origin: boolean };
    /** What the preview said. */
    seen: Pick<GitBranchDeletePreview, "local" | "origin" | "originReached"> & {
        changedFiles: number;
        /** The number shown for the chosen copies; 0 for only the worktree. */
        lost: number;
    };
}

export interface GitStagePayload {
    repoPath: string;
    filePath?: string;
}

export interface GitUnstagePayload {
    repoPath: string;
    filePath?: string;
}

export interface GitCommitPayload {
    path: string;
    message: string;
    push: boolean;
    includeUnstaged?: boolean;
}

export interface GitCommitResult {
    hash: string;
    message: string;
}

export interface GitGenerateCommitMsgPayload {
    path: string;
    includeUnstaged?: boolean;
}

export interface GitPullPayload {
    path: string;
}

export interface GitFetchPayload {
    path: string;
}

export interface GitPushPayload {
    path: string;
}

export interface GitCreatePrPayload {
    path: string;
    title: string;
    body?: string;
    taskId?: string;
}

export interface GitCheckPrPayload {
    path: string;
    branch: string;
}

export interface ChangeStatsEvent {
    targetId: string;
    stats: ChangeStats | null;
}

export interface GitCreatePrResult extends TaskWorktreePr {
    provider: GitPrProvider;
    state: GitPrState;
}

// Scripts messages
export interface ScriptsListPayload {
    path: string;
}

export type PackageManager = "bun" | "yarn" | "npm";

export interface ScriptsListResponse {
    scripts: Record<string, string>;
    packageManager: PackageManager;
}

// Agent commands messages
export interface AgentCommandsListPayload {
    path: string;
}

export interface AgentCommand {
    name: string;
    source: "project" | "user";
}

export interface AgentCommandsListResponse {
    commands: AgentCommand[];
}

export interface MasterSessionsListResponse {
    sessions: SessionRef[];
}

// Theme messages
export interface ThemeListResponse {
    themes: ThemeRecord[];
}

export interface ThemeImportPayload {
    theme: ThemeSource;
}

export interface ThemeImportFilePayload {
    path: string;
}

export interface ThemeImportResponse {
    themes: ThemeRecord[];
    importedThemeId: string;
}

export interface ThemeImportScanResponse {
    apps: Array<{ app: string; themes: ThemeSource[] }>;
}

export interface ThemeDeletePayload {
    id: string;
}

// System messages
export type SystemInfoResponse = SystemInfo;

export interface SystemClientsEvent {
    count: number;
}

// Notification messages — request payloads
export interface NotificationMarkReadPayload {
    id: string;
}

export interface NotificationDeletePayload {
    id?: string;
    all?: boolean;
}

// Notification messages — response/event types
export interface NotificationListResponse {
    notifications: Notification[];
}

export interface NotificationCreatedEvent {
    notification: Notification;
}

export interface NotificationUpdatedEvent {
    notification: Notification;
}

export interface NotificationDeletedEvent {
    id?: string;
    all?: boolean;
}

// Connectivity messages
export interface ConnectivityStatusPayload {
    online: boolean;
}

// Remote Agent messages
export interface RemoteAgentStatusPayload {
    running: boolean;
    sessionId?: string;
}

// TypeScript resolution
export interface TsResolveTsconfigPayload {
    filePath: string;
}

export interface TsResolveTsconfigResponse {
    tsconfigPath: string | null;
    compilerOptions: Record<string, unknown>;
}

export interface TsResolveImportPayload {
    sourceFilePath: string;
    importSpecifier: string;
}

export interface TsResolveImportResponse {
    resolvedPath: string | null;
}

// Schedule messages
export interface ScheduleListResponse {
    schedules: Schedule[];
}

// Flow messages
export interface FlowDefinitionsListResponse {
    flows: FlowDefinition[];
}

export interface FlowActionsListResponse {
    actions: ActionDefinition[];
}

export interface BuiltinActionsListResponse {
    actions: BuiltinActionDefinition[];
}

export interface FlowRunsListResponse {
    runs: FlowRun[];
}
