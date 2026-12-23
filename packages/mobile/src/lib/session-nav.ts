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

/**
 * What stays under a chat restored from the Chats screen on top of `stack`. The chat replaces that
 * screen, and an older screen of the same chat goes, so Back never leads to it again.
 */
export function stackBelowRestored<Route extends StackRoute>(
    stack: readonly Route[],
    sessionId: string,
): Route[] {
    return stack
        .slice(0, -1)
        .filter((route) => route.name !== "Session" || route.sessionId !== sessionId);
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
