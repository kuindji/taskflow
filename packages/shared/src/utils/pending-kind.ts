import type { SdkPendingRequest } from "../types/sdk";

/** What a session is waiting on, as the phone's sidebar words it. */
export type SdkPendingAttentionKind = "approval" | "question" | "plan";

/** The per-request rule `summarizePendingKind` applies. */
export function pendingKindOf(request: SdkPendingRequest): SdkPendingAttentionKind {
    if (request.kind === "user_input") return "question";
    return request.requestKind === "plan" ? "plan" : "approval";
}

/** The kind of the oldest pending request (insertion order); `null` when none is open. */
export function summarizePendingKind(
    requests: Iterable<SdkPendingRequest>,
): SdkPendingAttentionKind | null {
    for (const request of requests) return pendingKindOf(request);
    return null;
}
