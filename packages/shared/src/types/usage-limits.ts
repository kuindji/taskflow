import type { AgentType } from "./agent";

export type UsageLimitAgentType = Extract<AgentType, "claude" | "codex" | "antigravity">;

export interface UsageLimitWeekly {
    /** 0–100. */
    usedPercent: number;
    /** ISO time, or null when the agent gives none. */
    resetsAt: string | null;
    windowMinutes: number;
}

type UsageLimitErrorKind = "signed-out" | "update-required" | "failed";

export interface UsageLimitError {
    kind: UsageLimitErrorKind;
    /** One sentence without a final period or a time. */
    message: string;
    /** ISO time; set only while a longer Claude wait runs. */
    retryAt: string | null;
}

export interface UsageLimitAccount {
    /** "claude:default", "codex:<accountId>", "antigravity:default". */
    id: string;
    agent: UsageLimitAgentType;
    label: string;
    /** "Max", "Pro". */
    plan: string | null;
    weekly: UsageLimitWeekly | null;
    /** ISO time `weekly` was read. */
    readAt: string | null;
    error: UsageLimitError | null;
}

export interface UsageLimitsResponse {
    accounts: UsageLimitAccount[];
}
