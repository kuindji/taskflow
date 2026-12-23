import { workspaceBackendId } from "@/hooks/useActiveWorkspace";
import { baseWorkspaceKey } from "./session-helpers";

/** Session closes not answered yet: machine and owner → session → settles when done. */
const closesByOwner = new Map<string, Map<string, Promise<void>>>();
/** One per `watchForClose` still running. */
const watches = new Set<{ sessionId: string; closed: boolean }>();

function ownerKey(workspaceKey: string): string {
    return `${workspaceBackendId(workspaceKey) ?? ""} ${baseWorkspaceKey(workspaceKey)}`;
}

/** `workspaceKey` may name a pane; both panes of a workspace have one owner. */
function noteRunningClose(workspaceKey: string, sessionId: string, closing: Promise<void>): void {
    for (const watch of watches) if (watch.sessionId === sessionId) watch.closed = true;
    const key = ownerKey(workspaceKey);
    const closes = closesByOwner.get(key) ?? new Map<string, Promise<void>>();
    closesByOwner.set(key, closes);
    const settled = closing
        .catch(() => {})
        .then(() => {
            if (closes.get(sessionId) !== settled) return;
            closes.delete(sessionId);
            if (closes.size === 0 && closesByOwner.get(key) === closes) closesByOwner.delete(key);
        });
    closes.set(sessionId, settled);
}

/** Resolves once the owner's running closes, or just the one of `sessionId`, are done or failed. */
async function runningClosesSettled(workspaceKey: string, sessionId?: string): Promise<void> {
    const closes = closesByOwner.get(ownerKey(workspaceKey));
    if (!closes) return;
    await (sessionId ? closes.get(sessionId) : Promise.all(closes.values()));
}

/** Tells whether a close of the session was started after this call. End it with `stop`. */
function watchForClose(sessionId: string): { closed: () => boolean; stop: () => void } {
    const watch = { sessionId, closed: false };
    watches.add(watch);
    return { closed: () => watch.closed, stop: () => watches.delete(watch) };
}

/** Whether a session that is watched now has been closed since. */
function isClosedSinceWatched(sessionId: string): boolean {
    return [...watches].some((watch) => watch.sessionId === sessionId && watch.closed);
}

export { isClosedSinceWatched, noteRunningClose, runningClosesSettled, watchForClose };
