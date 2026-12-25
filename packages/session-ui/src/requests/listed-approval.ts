import type { SdkApprovalDecision, SdkPendingApprovalRequest } from "@taskflow/shared";
import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { useSdkSessionStore } from "../store/sdk-session-store";
import type { SdkTransport } from "../types";

/** How much of a long request is shown before "Show all". */
export const LISTED_APPROVAL_LINES = 3;

/** About as long as it takes to notice that another row is under the pointer now. */
const SETTLE_MS = 500;

/** What an approval grants, as one text; empty when its title says it all. */
export function approvalText({ command, filePath, detail }: SdkPendingApprovalRequest): string {
    return [command, filePath, detail].filter(Boolean).join("\n");
}

/**
 * Whether a press was meant for the row it landed on. `order` names the rows and their requests:
 * right after it changes, another request may have moved under the finger or the pointer.
 */
export function useSettledList(order: string): () => boolean {
    const shown = useRef(order);
    const movedAt = useRef(Number.NEGATIVE_INFINITY);
    useLayoutEffect(() => {
        if (shown.current === order) return;
        shown.current = order;
        movedAt.current = performance.now();
    }, [order]);
    return useCallback(() => performance.now() - movedAt.current >= SETTLE_MS, []);
}

/** Answers one approval outside its chat. Mount it per request. */
export function useApprovalAnswer(
    transport: SdkTransport | null,
    { sessionId, requestId }: Pick<SdkPendingApprovalRequest, "sessionId" | "requestId">,
): { sending: boolean; error: string | null; answer: (decision: SdkApprovalDecision) => void } {
    const [sending, setSending] = useState(false);
    const [error, setError] = useState<string | null>(null);
    /** Two presses can come before a render. */
    const isSending = useRef(false);

    const send = async (decision: SdkApprovalDecision) => {
        if (!transport || isSending.current) return;
        isSending.current = true;
        setSending(true);
        setError(null);
        try {
            await useSdkSessionStore
                .getState()
                .respondRequest(transport, { sessionId, requestId, decision });
        } catch (failure) {
            setError(failure instanceof Error ? failure.message : String(failure));
        } finally {
            isSending.current = false;
            setSending(false);
        }
    };

    return { sending, error, answer: (decision) => void send(decision) };
}
