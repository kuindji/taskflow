import { MSG, type Task, type WsEvent } from "@taskflow/shared";
import { useSdkSessionStore } from "@taskflow/session-ui/core";

/** The session-ui store key for one paired machine, so session keys never cross machines. */
export function mobileBackendId(machineId: string): string {
    return `mobile:${machineId}`;
}

function endedSessionIds(event: WsEvent, tasks: readonly Task[]): string[] {
    if (event.type === MSG.SESSION_EXITED) {
        const payload = event.payload as { sessionId?: unknown } | null;
        return typeof payload?.sessionId === "string" ? [payload.sessionId] : [];
    }
    if (event.type === MSG.TASK_UPDATED) {
        // Archiving closes the chats of a task and its subtasks, and sends no exit for them.
        const payload = event.payload as { id?: unknown; status?: unknown } | null;
        if (payload?.status !== "archived") return [];
        return tasks
            .filter((task) => task.id === payload.id || task.parentId === payload.id)
            .flatMap((task) => task.sessions.map((session) => session.id));
    }
    return [];
}

/**
 * Drops the transcripts, loaded output and drafts of the sessions that end with `event`: a restore
 * loads a chat again. `tasks` are the active ones before the event. Returns the ids, for the
 * caller's own per-session state.
 */
export function forgetEndedSdkSessions(
    event: WsEvent,
    backendId: string,
    tasks: readonly Task[],
): string[] {
    const ended = endedSessionIds(event, tasks);
    for (const id of ended) useSdkSessionStore.getState().forgetSession(backendId, id);
    return ended;
}
