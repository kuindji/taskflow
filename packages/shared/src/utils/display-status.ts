import type { SessionStatus } from "../types/task";

/**
 * What a session's dot shows. `input` is never sent on the wire: an SDK session with open
 * requests is `attention` there, and clients show it as `input` from its pending count.
 */
export type DisplaySessionStatus = SessionStatus | "input";

const PRECEDENCE: readonly DisplaySessionStatus[] = [
    "input",
    "attention",
    "working",
    "initializing",
];

export function displaySessionStatus(
    status: SessionStatus | undefined,
    mode: "sdk" | "cli" | undefined,
    pendingCount: number,
): DisplaySessionStatus | undefined {
    if (mode === "sdk" && pendingCount > 0) return "input";
    return status;
}

/** The most urgent of several sessions' statuses: input, attention, working, initializing. */
export function aggregateDisplayStatus(
    statuses: Iterable<DisplaySessionStatus | undefined>,
): DisplaySessionStatus | undefined {
    let best: number = PRECEDENCE.length;
    for (const status of statuses) {
        if (status === undefined) continue;
        const rank = PRECEDENCE.indexOf(status);
        if (rank < best) best = rank;
        if (best === 0) break;
    }
    return PRECEDENCE[best];
}
