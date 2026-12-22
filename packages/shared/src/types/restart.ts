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
    /** Dev servers that are alive and were registered by a live chat. */
    devServers: number;
}
