import { MSG, type WsEvent } from "@taskflow/shared";
import { useSdkSessionStore } from "@taskflow/session-ui/core";

/** The session-ui store key for one paired machine, so session keys never cross machines. */
export function mobileBackendId(machineId: string): string {
    return `mobile:${machineId}`;
}

function endedSessionId(event: WsEvent): string | null {
    let id: unknown;
    if (event.type === MSG.SESSION_EXITED) {
        id = (event.payload as { sessionId?: unknown } | null)?.sessionId;
    } else if (event.type === MSG.CLOSED_CHATS_CHANGED) {
        id = (event.payload as { closedSessionId?: unknown } | null)?.closedSessionId;
    }
    return typeof id === "string" ? id : null;
}

/**
 * Drops a closed session's transcript, loaded output, and draft: a restore loads the chat again. Returns
 * the ended session's id (null for any other event), for the caller's own per-session state.
 */
export function forgetEndedSdkSession(event: WsEvent, backendId: string): string | null {
    const ended = endedSessionId(event);
    if (ended !== null) useSdkSessionStore.getState().forgetSession(backendId, ended);
    return ended;
}
