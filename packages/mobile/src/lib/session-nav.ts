import type { SdkPendingRequest } from "@taskflow/shared";

/** A route in the stack: its name and, for a Session route, the session it shows. */
export interface StackRoute {
    name: string;
    sessionId?: string;
}

/**
 * `none` when the top route already shows the session (a tap only focuses its request card).
 * Otherwise `reset`: the stack becomes the sidebar plus that session, so Back returns to the sidebar.
 */
export function sessionOpenAction(stack: readonly StackRoute[], target: string): "none" | "reset" {
    const top = stack[stack.length - 1];
    return top?.name === "Session" && top.sessionId === target ? "none" : "reset";
}

/** The request id to scroll to, only while it is still pending. */
export function requestToFocus(
    requestId: string | null,
    pending: readonly SdkPendingRequest[],
): string | null {
    return requestId !== null && pending.some((request) => request.requestId === requestId)
        ? requestId
        : null;
}
