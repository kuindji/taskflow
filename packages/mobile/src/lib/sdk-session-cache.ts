import { MSG, type Project, type Task, type WsEvent } from "@taskflow/shared";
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

/** Drops cached sessions no active task or project lists, e.g. ones that exited while offline. */
export function pruneSdkSessions(tasks: readonly Task[], projects: readonly Project[]): void {
    const known = new Set<string>();
    for (const owner of [...tasks, ...projects]) {
        for (const session of owner.sessions) known.add(session.id);
    }
    const store = useSdkSessionStore.getState();
    for (const session of Object.values(store.sessions)) {
        if (session.backendId === MOBILE_BACKEND_ID && !known.has(session.sessionId)) {
            store.forgetSession(MOBILE_BACKEND_ID, session.sessionId);
        }
    }
}
