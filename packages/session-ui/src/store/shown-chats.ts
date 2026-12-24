/** Which chats the app shows, by session key. */
export interface ShownChats {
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
    return {
        show(sessionKey) {
            panes.set(sessionKey, (panes.get(sessionKey) ?? 0) + 1);
            return () => {
                const others = (panes.get(sessionKey) ?? 1) - 1;
                if (others > 0) panes.set(sessionKey, others);
                else panes.delete(sessionKey);
                setTimeout(() => {
                    if (!panes.has(sessionKey)) onLeft(sessionKey);
                }, delayMs);
            };
        },
        keys: () => [...panes.keys()],
    };
}
