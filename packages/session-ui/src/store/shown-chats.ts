/** Which chats the app shows, by session key. */
interface ShownChats {
    /** Called by a pane that shows the chat; the returned function when it no longer does. */
    show(sessionKey: string): () => void;
    keys(): string[];
}

/**
 * `onLeft` runs once no pane shows a chat any more. A chat that moves to another pane is shown there
 * a moment later, so it waits `delayMs`.
 */
export function createShownChats(
    onLeft: (sessionKey: string) => void,
    delayMs: number,
): ShownChats {
    /** How many panes show each chat. */
    const panes = new Map<string, number>();
    const leaveTimers = new Map<string, ReturnType<typeof setTimeout>>();

    function cancelPendingLeave(sessionKey: string): void {
        const existing = leaveTimers.get(sessionKey);
        if (existing !== undefined) {
            clearTimeout(existing);
            leaveTimers.delete(sessionKey);
        }
    }

    return {
        show(sessionKey) {
            cancelPendingLeave(sessionKey);
            panes.set(sessionKey, (panes.get(sessionKey) ?? 0) + 1);
            let released = false;
            return () => {
                if (released) return;
                released = true;
                const others = (panes.get(sessionKey) ?? 1) - 1;
                if (others > 0) {
                    panes.set(sessionKey, others);
                    return;
                }
                panes.delete(sessionKey);
                cancelPendingLeave(sessionKey);
                const timer = setTimeout(() => {
                    if (leaveTimers.get(sessionKey) === timer) {
                        leaveTimers.delete(sessionKey);
                    }
                    if (!panes.has(sessionKey)) onLeft(sessionKey);
                }, delayMs);
                leaveTimers.set(sessionKey, timer);
            };
        },
        keys: () => [...panes.keys()],
    };
}
