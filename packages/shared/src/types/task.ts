import type { GitPrProvider, GitPrState } from "./git";
import type { Attribute } from "./attribute";
import type { AgentLaunchOptions, SessionMode } from "./agent";

export type SessionStatus = "working" | "attention" | "initializing";

export type ChatNotifications = "on" | "off";

export interface SessionRef {
    id: string;
    type: "claude" | "codex" | "opencode" | "pi" | "kimi" | "antigravity" | "shell" | "editor";
    label: string;
    /**
     * Where the label came from. Only a `default` one is replaced by a name generated
     * from the first message. Absent on records from before this field: like `fixed`.
     */
    labelSource?: "default" | "generated" | "fixed";
    createdAt: string;
    instance?: string;
    trayExclude?: boolean;
    /** A chat Taskflow runs in the background. Clients see it only once it is in history. */
    internal?: true;
    /** Whether a flow or schedule supplied the opening. Survives restoring it as a regular chat. */
    automatedOpening?: boolean;
    /** The remote agent's Claude Remote Control session. It dies with its backend and is never restored. */
    remoteControl?: boolean;
    /** Backend lifetime that most recently owned the live PTY or SDK session. */
    bootId?: string;
    /** Session transport mode. Absent means `"cli"`. */
    mode?: SessionMode;
    /** Live launch UUID for SDK sessions, used to gate publication and stream cursors. */
    generation?: string;
    /** Durable lifecycle state. Missing on legacy records and treated as live. */
    state?: "live" | "interrupted" | "resuming";
    /** Exact conversation identifier used by the agent CLI's resume command. */
    nativeSessionId?: string;
    /** Effective working directory and launch options required to resume safely. */
    cwd?: string;
    agentOptions?: AgentLaunchOptions;
    /** Effective agent home dir the session was launched with; resume reuses it. */
    agentHomeDir?: string;
    /** Shell sessions only: the shell's name (`pwsh`, `cmd`, `bash`…), which
     *  decides how a path dropped on its terminal is quoted. */
    shell?: string;
    /** Flow ownership retained across backend restarts. */
    flow?: {
        flowId: string;
        actionEntryId: string;
    };
    /** CLI: whether anything was sent. Absent on records from before this field: unknown. */
    messaged?: boolean;
    /** Set by a restore until the chat resumes: when it was first closed. */
    closedAt?: string;
    /** Why the last restore could not continue the conversation. Cleared when the chat resumes. */
    restoreError?: string;
    /** Phone notifications for this chat; absent follows the phone's own switch. */
    notifications?: ChatNotifications;
}

export interface TaskWorktreePr {
    provider?: GitPrProvider;
    state?: GitPrState;
    number: number;
    url: string;
}

export interface TaskWorktree {
    enabled: boolean;
    path: string | null;
    branch: string | null;
    pr: TaskWorktreePr | null;
    setupError?: string;
    /** The branch was there before the task: a failed setup never deletes it. */
    existingBranch?: true;
    /** Where setup puts the worktree, saved before it is made. Gone once `path` is set. */
    setupPath?: string;
}

export interface Task {
    id: string;
    projectId: string;
    parentId?: string;
    title: string;
    description: string;
    notes: string;
    worktree: TaskWorktree;
    sessions: SessionRef[];
    attributes: Attribute[];
    createdAt: string;
    status: "active" | "archived";
    archivedAt: string | null;
    pinned: boolean;
    /** Shown as one line in the sidebar, on every device. */
    collapsed?: boolean;
    initCommand?: string;
}

export type TaskLogEntryType = "info" | "commit" | "warning" | "error" | "file";

export interface TaskLogEntry {
    id: string;
    sessionId: string;
    timestamp: string;
    type: TaskLogEntryType;
    message: string;
    meta?: Record<string, string>;
}
