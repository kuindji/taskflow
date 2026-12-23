import { MSG, type WsEvent } from "@taskflow/shared";
import { useSdkSessionStore } from "@taskflow/session-ui/core";

/** The session-ui store key for one paired machine, so session keys never cross machines. */
export function mobileBackendId(machineId: string): string {
    return `mobile:${machineId}`;
}

/**
 * Drops a closed session's transcript, loaded output, and draft: a restore loads the chat again. Returns
 * the exited session's id (null for any other event), for the caller's own per-session state.
 */
export function forgetExitedSdkSession(event: WsEvent, backendId: string): string | null {
    if (event.type !== MSG.SESSION_EXITED) return null;
    const payload = event.payload as { sessionId?: unknown } | null;
    if (typeof payload?.sessionId !== "string") return null;
    useSdkSessionStore.getState().forgetSession(backendId, payload.sessionId);
    return payload.sessionId;
}
