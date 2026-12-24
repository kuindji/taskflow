import { useSdkSessionStore } from "@taskflow/session-ui";

let evicting = false;

/**
 * Detaching a machine drops its chats from memory. What was typed in them stays, also what
 * couldn't be stored.
 */
export function evictKeepingDrafts(evict: () => void): void {
    const {
        draftsBySession,
        draftSyncBySession,
        queuedEditsBySession,
        submittedBySession,
        restoreDrafts,
    } = useSdkSessionStore.getState();
    evicting = true;
    try {
        evict();
    } finally {
        evicting = false;
    }
    restoreDrafts({
        drafts: draftsBySession,
        queuedEdits: queuedEditsBySession,
        submitted: submittedBySession,
        syncs: draftSyncBySession,
    });
}

/** The drafts missing right now aren't gone. */
export function isEvictingDrafts(): boolean {
    return evicting;
}
