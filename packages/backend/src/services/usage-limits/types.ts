import type { UsageLimitWeekly } from "@taskflow/shared";

type UsageReadResult =
    | { status: "ok"; plan: string | null; weekly: UsageLimitWeekly | null }
    | { status: "signed-out" }
    /** API key, Bedrock, Vertex: weekly limits don't exist, so the account has no row. */
    | { status: "not-applicable" }
    | { status: "update-required"; message: string }
    | { status: "failed"; message: string };

/**
 * Reads one account's weekly limit. Never throws. Aborting `signal` stops the child
 * process; the promise settles only after that process tree is gone or was given up on.
 */
type UsageReader = (
    env: Record<string, string | undefined>,
    signal: AbortSignal,
) => Promise<UsageReadResult>;

export type { UsageReadResult, UsageReader };
