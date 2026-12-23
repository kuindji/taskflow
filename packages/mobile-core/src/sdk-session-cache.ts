import { MSG, type WsEvent } from "@taskflow/shared";
import { useSdkSessionStore } from "@taskflow/session-ui/core";
import type { MobileStoreState } from "./mobile-store";

/** The session-ui store key for one paired machine, so session keys never cross machines. */
export function mobileBackendId(machineId: string): string {
    return `mobile:${machineId}`;
}

type SessionLists = Pick<MobileStoreState, "initialLoaded" | "projects" | "tasks">;

/** The sessions still cached for a machine that no task or project lists any more. */
function unlistedSessionIds(backendId: string, lists: SessionLists): string[] {
    if (!lists.initialLoaded) return [];
    const listed = new Set(
        [...lists.tasks, ...lists.projects].flatMap((owner) =>
            owner.sessions.map((session) => session.id),
        ),
    );
    return Object.values(useSdkSessionStore.getState().sessions)
        .filter((session) => session.backendId === backendId && !listed.has(session.sessionId))
        .map((session) => session.sessionId);
}

function endedSessionIds(event: WsEvent, backendId: string, lists: SessionLists): string[] {
    if (event.type === MSG.SESSION_EXITED) {
        const payload = event.payload as { sessionId?: unknown } | null;
        return typeof payload?.sessionId === "string" ? [payload.sessionId] : [];
    }
    // Archiving a task closes its chats without an exit. Not on any update that drops a chat:
    // a move to another task takes it out of the first one before the second has it.
    const isArchived =
        event.type === MSG.TASK_UPDATED &&
        (event.payload as { status?: unknown } | null)?.status === "archived";
    return isArchived || event.type === MSG.CLOSED_CHATS_CHANGED
        ? unlistedSessionIds(backendId, lists)
        : [];
}

/**
 * Drops the transcripts, loaded output and drafts of the sessions that have ended: a restore loads
 * a chat again. `lists` are those after `event`. Returns the ids, for the caller's own per-session
 * state.
 */
export function forgetEndedSdkSessions(
    event: WsEvent,
    backendId: string,
    lists: SessionLists,
): string[] {
    const ended = endedSessionIds(event, backendId, lists);
    for (const id of ended) useSdkSessionStore.getState().forgetSession(backendId, id);
    return ended;
}
