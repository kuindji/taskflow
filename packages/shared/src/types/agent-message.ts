import type { SdkMessageSender } from "./sdk";
import type { SessionRef } from "./task";

/** What a running agent does, as other agents see it. */
export type AgentChatState = "starting" | "working" | "idle" | "waiting-for-user" | "stopped";

/** A running agent in the list other agents get. */
export interface AgentChatInfo {
    id: string;
    name: string;
    agent: SessionRef["type"];
    /** `MASTER_WORKSPACE_TITLE`, or the project's name. */
    workspace: string;
    task?: { id: string; title: string };
    state: AgentChatState;
    /** False for an agent in a terminal. */
    canReceive: boolean;
    /** This is the caller's own chat. */
    self?: true;
}

export interface AgentChatMessage {
    id: string;
    at: string;
    from: "user" | "assistant" | "agent";
    sender?: SdkMessageSender;
    text: string;
    truncated?: true;
}

export interface AgentChatMessages {
    /** Oldest first. */
    messages: AgentChatMessage[];
    /** Pass as `before` for older ones. */
    olderBefore: string | null;
}

export type AgentMessageOutcome =
    | "started"
    | "delivered"
    | "queued"
    | "queued-restart"
    | "queued-paused"
    | "queued-user"
    | "queued-stopped"
    | "queue-full"
    | "too-long"
    | "empty"
    | "not-ready"
    | "closed"
    | "cannot-receive"
    | "self"
    | "unconfirmed"
    | "failed";

export interface AgentMessageResult {
    outcome: AgentMessageOutcome;
    /** The outcome in words, for the agent that sent the message. */
    message: string;
}
