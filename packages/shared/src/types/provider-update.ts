import type { AgentType } from "./agent";

/** What an accepted update of an agent CLI is doing. Absent on a status row: idle. */
export type ProviderUpdateRun =
    | { state: "waiting" }
    | { state: "updating" }
    /** More sessions started while it waited; needs a new confirmation. */
    | { state: "confirm" }
    | { state: "updated"; version: string }
    | { state: "failed"; message: string };

/** One installed agent CLI: its version, the latest one, and whether it can be updated here. */
export interface ProviderStatus {
    type: AgentType;
    /** Empty when the CLI's version could not be read. */
    installed: string;
    /** null: unknown. */
    latest: string | null;
    availability: "current" | "available" | "blocked" | "unknown";
    /** Set when blocked. */
    blockedReason?: string;
    liveSessions: number;
    run?: ProviderUpdateRun;
}

export interface ProviderUpdatesResponse {
    providers: ProviderStatus[];
}

export interface ProviderUpdatesListPayload {
    recheck?: boolean;
}

export interface ProviderUpdatePayload {
    type: AgentType;
    confirmedSessions: number;
}

export type ProviderUpdateResult =
    /** Accepted, not finished. */
    | { ok: true }
    | { ok: false; reason: "sessions-changed"; liveSessions: number }
    | { ok: false; reason: "not-available" };

/** The Claude Agent SDK new sessions run on. Request and broadcast. */
export interface ClaudeSdkInfo {
    version: string;
    /** False: downloaded, to match the installed Claude CLI. */
    builtIn: boolean;
}
