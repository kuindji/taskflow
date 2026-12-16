import { MSG, type WsEvent } from "@taskflow/shared";
import { useSdkSessionStore } from "@taskflow/session-ui/core";

/** The session-ui store key for one paired machine, so session keys never cross machines. */
export function mobileBackendId(machineId: string): string {
    return `mobile:${machineId}`;
}

/** Drops a closed session's transcript, loaded output, and draft; they cannot come back. */
export function forgetExitedSdkSession(event: WsEvent, backendId: string): void {
    if (event.type !== MSG.SESSION_EXITED) return;
    const payload = event.payload as { sessionId?: unknown } | null;
    if (typeof payload?.sessionId !== "string") return;
    useSdkSessionStore.getState().forgetSession(backendId, payload.sessionId);
}
