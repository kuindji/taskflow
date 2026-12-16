import { MSG, type WsEvent } from "@taskflow/shared";
import { useSdkSessionStore } from "@taskflow/session-ui";

/** The session-ui store key for the phone's one backend. */
export const MOBILE_BACKEND_ID = "mobile";

/** Drops a closed session's transcript, loaded output, and draft; they cannot come back. */
export function forgetExitedSdkSession(event: WsEvent): void {
    if (event.type !== MSG.SESSION_EXITED) return;
    const payload = event.payload as { sessionId?: unknown } | null;
    if (typeof payload?.sessionId !== "string") return;
    useSdkSessionStore.getState().forgetSession(MOBILE_BACKEND_ID, payload.sessionId);
}
