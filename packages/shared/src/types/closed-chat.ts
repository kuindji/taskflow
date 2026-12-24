import type { AgentType, SessionMode } from "./agent";
import type { ThemeColors } from "./theme";

/** A chat in its task's or project's history. */
export interface ClosedChat {
    id: string;
    type: AgentType;
    mode: SessionMode;
    label: string;
    createdAt: string;
    closedAt: string;
    /** False once a restore failed; clicking still tries again. */
    restorable: boolean;
    reason?: string;
}

/** A chat that is running or can be resumed in place, as the history lists it. */
export interface OpenChat extends Pick<ClosedChat, "id" | "type" | "mode" | "label" | "createdAt"> {
    open: true;
}

/** A row of a task's or project's chat history. */
export type HistoryChat = OpenChat | ClosedChat;

/** Exactly one of the two is set. */
export interface ClosedChatListPayload {
    taskId?: string;
    projectId?: string;
}

export interface ClosedChatListResponse {
    /** Newest `closedAt` first. */
    chats: ClosedChat[];
}

export interface ClosedChatRestorePayload {
    sessionId: string;
    cols?: number;
    rows?: number;
    /** What the caller will draw the terminal with. */
    terminalColors?: ThemeColors;
}

export interface ClosedChatRestoreResponse {
    sessionId: string;
    /**
     * `resumed`: the agent was started; a terminal chat can still fall back into
     * history within 10 seconds. `read-only`: an SDK tab, interrupted, with the
     * reason. `not-restorable`: still in history.
     */
    outcome: "resumed" | "read-only" | "not-restorable";
    reason?: string;
}

export interface ClosedChatDeletePayload {
    sessionId: string;
}

/** The history of this task or project changed. One of `taskId` and `projectId` is set. */
export interface ClosedChatsChangedPayload {
    taskId?: string;
    projectId?: string;
    /** The chat that was just closed. An archived task's chats end without `SESSION_EXITED`. */
    closedSessionId?: string;
}
