import type { SdkPendingApprovalRequest } from "../types/sdk";
import type { SessionRef, SessionStatus } from "../types/task";
import { displaySessionStatus } from "./display-status";
import type { SdkPendingAttentionKind } from "./pending-kind";

/** `input`: an open request whose kind the backend didn't send. */
export type AttentionReason = SdkPendingAttentionKind | "input" | "finished" | "unsent";

/** Why a chat waits on the owner, and since when. */
export interface Attention {
    reason: AttentionReason;
    /** ISO; null when the backend didn't send it. */
    since: string | null;
    /** What the owner can approve or deny right in the list. */
    approval?: SdkPendingApprovalRequest;
}

/** An SDK session's outcome (a finished turn or an error) nobody has viewed. */
export interface UnseenOutcome {
    id: string;
    /** ISO; null when the backend didn't send it. */
    at: string | null;
}

export interface AttentionFacts {
    status: SessionStatus | undefined;
    pendingCount: number;
    pendingKind: SdkPendingAttentionKind | null;
    pendingSince: string | null;
    /** The oldest open request, when the list can show it; null otherwise. */
    pendingApproval: SdkPendingApprovalRequest | null;
    outcome: UnseenOutcome | undefined;
    /** ISO time of the last edit of a listed unsent answer; null without one. */
    unsentSince: string | null;
}

/** Null when the session doesn't wait on the owner, and for every CLI session. */
export function attentionOf(
    session: Pick<SessionRef, "mode" | "state">,
    facts: AttentionFacts,
): Attention | null {
    if (session.mode !== "sdk") return null;
    const unsent: Attention | null =
        facts.unsentSince === null ? null : { reason: "unsent", since: facts.unsentSince };
    // It has no requests or turns of its own, but its unsent answer outlives a restart.
    if (session.state === "interrupted") return unsent;
    const status = displaySessionStatus(facts.status, session.mode, facts.pendingCount);
    if (status === "input") {
        return {
            reason: facts.pendingKind ?? "input",
            since: facts.pendingSince,
            ...(facts.pendingApproval ? { approval: facts.pendingApproval } : {}),
        };
    }
    // Backends from before outcomes report `attention` for every chat with a finished turn, and
    // without an outcome a visit can't clear it.
    if (status === "attention" && facts.outcome) {
        return { reason: "finished", since: facts.outcome.at };
    }
    return unsent;
}

function timeOf({ since }: Attention): number {
    const time = since === null ? Number.NaN : Date.parse(since);
    return Number.isNaN(time) ? Number.NEGATIVE_INFINITY : time;
}

/** The group a reason is listed in. */
function rankOf({ reason }: Attention): number {
    if (reason === "unsent") return 2;
    return reason === "finished" ? 1 : 0;
}

/**
 * A new array: open requests first, then finished chats, then unsent answers; newest first in
 * each group, without a valid time last. Ties go by session id, so every client shows the same order.
 */
export function sortByAttention<T extends { sessionId: string; attention: Attention }>(
    rows: readonly T[],
): T[] {
    return [...rows].sort((a, b) => {
        const byRank = rankOf(a.attention) - rankOf(b.attention);
        if (byRank !== 0) return byRank;
        const aTime = timeOf(a.attention);
        const bTime = timeOf(b.attention);
        if (aTime !== bTime) return aTime > bTime ? -1 : 1;
        return a.sessionId < b.sessionId ? -1 : a.sessionId > b.sessionId ? 1 : 0;
    });
}

const REASON_TEXT: Record<AttentionReason, string> = {
    approval: "needs approval",
    question: "has a question",
    plan: "plan ready",
    input: "needs input",
    finished: "your turn",
    unsent: "unsent answer",
};

export function attentionReasonText(reason: AttentionReason): string {
    return REASON_TEXT[reason];
}
