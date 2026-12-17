/** A workspace (and optionally one of its sessions) that an alert tap asked the sidebar to show. */
export interface WorkspaceTarget {
    /** False when the tap opened a session screen itself: the sidebar only closes its sheets. */
    reveal: boolean;
    workspaceId: string;
    /** Selected as the tab on two panes; null for an exited session's workspace. */
    sessionId: string | null;
    /** The request card to scroll to, while it's pending. */
    requestId: string | null;
}

let pending: WorkspaceTarget | null = null;
let version = 0;
const listeners = new Set<() => void>();

/**
 * Hands an alert tap's workspace to `HomeSplit`, which owns the selection. One slot: a newer tap
 * replaces an unhandled one. Cleared on a machine switch.
 */
export const workspaceTarget = {
    post(target: WorkspaceTarget): void {
        pending = target;
        version += 1;
        for (const listener of listeners) listener();
    },
    /** Returns the waiting target and empties the slot. */
    take(): WorkspaceTarget | null {
        const target = pending;
        pending = null;
        return target;
    },
    /** Bumped on every post, for `useSyncExternalStore`. */
    version: () => version,
    clear(): void {
        pending = null;
    },
    subscribe(listener: () => void): () => void {
        listeners.add(listener);
        return () => {
            listeners.delete(listener);
        };
    },
};
