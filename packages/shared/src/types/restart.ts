import type { SessionOwnerRef } from "./ws";

/** Why a chat isn't ready for a restart. */
export type ChatBusyState = "needs-you" | "working" | "background" | "starting";

/** Something a restart waits for. `since` is an ISO time. */
export type RestartBlocker =
    | {
          kind: "chat";
          sessionId: string;
          label: string;
          owner: SessionOwnerRef;
          state: ChatBusyState;
          since: string | null;
      }
    | { kind: "schedule"; scheduleId: string; name: string; since: string | null }
    /** The oldest request in progress. */
    | { kind: "request"; label: string; since: string };

export interface RestartWaitStatus {
    waiting: boolean;
    totalChats: number;
    /** Chats that need the owner first, then the oldest first. */
    blockers: RestartBlocker[];
    /** Live terminals, without scheduled runs. */
    terminals: number;
    /** Servers that run in a live chat's background commands and stop with it. */
    devServers: number;
}

export type RestartCommitResult =
    | { outcome: "committed" }
    | { outcome: "not-ready"; status: RestartWaitStatus }
    | { outcome: "save-failed"; message: string };

export type RestartReason = "update" | "restart";

/** Something typed in the window that a restart would lose. */
interface UnsavedWork {
    id: string;
    label: string;
}

export interface UnsavedReport {
    /** Grows with every edit, so a confirmation counts only for what the owner saw. */
    revision: number;
    items: UnsavedWork[];
}

/** What the desktop window shows about a restart. */
export interface RestartView {
    phase: "idle" | "waiting" | "committing" | "restarting";
    reason: RestartReason | null;
    /** The backend's last answer. */
    status: RestartWaitStatus | null;
    unsaved: UnsavedReport;
    /** Unsaved work changed since the owner agreed to lose it. */
    confirmUnsaved: boolean;
    backendUnreachable: boolean;
    error: { kind: "save-failed" | "still-running"; message: string } | null;
}

export interface ForceRestartOptions {
    /** The unsaved work the owner agreed to lose. */
    confirmedRevision: number | null;
    /** Restart although the chats can't be saved, so none of them comes back by itself. */
    withoutList: boolean;
}
