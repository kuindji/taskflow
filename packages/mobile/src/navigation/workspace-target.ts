/** A workspace (and optionally one of its sessions) that a screen on top asks the sidebar to show. */
export interface WorkspaceTarget {
    /** False when the tap opened a session screen itself: the sidebar only closes its sheets. */
    reveal: boolean;
    workspaceId: string;
    /** Selected as the tab on two panes; null for an exited session's workspace. */
    sessionId: string | null;
    /** The request card to scroll to, while it's pending. */
    requestId: string | null;
    /** Opens the workspace's closed chats, on two panes. */
    chats?: boolean;
    /**
     * A chat that came back after its Chats screen had become the panel: selects its tab in its
     * workspace and changes nothing else.
     */
    restored?: boolean;
    /** The main tab stays as it is: a tap in the Attention tab, or a widening window. */
    keepTab?: boolean;
}

/** Whether handling this target brings the Projects tab up. */
export function showsProjects({ restored = false, keepTab = false }: WorkspaceTarget): boolean {
    return !restored && !keepTab;
}

let pending: WorkspaceTarget | null = null;
let version = 0;
const busySheets = new Set<string>();
const listeners = new Set<(target: WorkspaceTarget) => void>();

/**
 * Hands an alert tap's workspace to `HomeSplit`, which owns the selection. One slot: a newer tap
 * replaces an unhandled one. Cleared on a machine switch.
 */
export const workspaceTarget = {
    post(target: WorkspaceTarget): void {
        pending = target;
        version += 1;
        for (const listener of listeners) listener(target);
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
        busySheets.clear();
    },
    /**
     * A sheet with a submission in progress, or a failed one waiting for its retry, owns the
     * screen: an alert tap then only dismisses the banner, so the request's ids aren't lost.
     */
    setSheetBusy(sheet: string, busy: boolean): void {
        if (busy) busySheets.add(sheet);
        else busySheets.delete(sheet);
    },
    isSheetBusy(): boolean {
        return busySheets.size > 0;
    },
    subscribe(listener: (target: WorkspaceTarget) => void): () => void {
        listeners.add(listener);
        return () => {
            listeners.delete(listener);
        };
    },
};
