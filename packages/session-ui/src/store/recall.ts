import type { SdkSessionState } from "./sdk-session-store";

// The messages the empty input brings back.

/** Earlier messages, newest first, and the one that is in the input. */
export interface Recall {
    messages: string[];
    index: number;
}

/** The DOM id of a message in the list of earlier ones. */
export function recallOptionId(listboxId: string, index: number): string {
    return `${listboxId}-${index}`;
}

/** The text of an item that the owner wrote, as far as it is known in full. */
function ownText(session: SdkSessionState, itemId: string): string | null {
    const item = session.itemsById[itemId];
    if (item?.kind !== "user_message" || item.sender || item.textTruncated) return null;
    return item.text.trim() || null;
}

/** What still waits to be sent, newest first. It isn't in the transcript yet. */
function waitingTexts({ queuedPrompts, optimisticQueuedPrompts }: SdkSessionState): string[] {
    return [...queuedPrompts.filter((prompt) => !prompt.sender), ...optimisticQueuedPrompts]
        .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
        .map((prompt) => prompt.text.trim())
        .filter((text) => text !== "");
}

/** Whether the loaded chat has a message to bring back. */
export function hasOwnMessage(session: SdkSessionState | undefined): boolean {
    if (!session) return false;
    return (
        session.itemOrder.some((id) => ownText(session, id) !== null) ||
        waitingTexts(session).length > 0
    );
}

/**
 * The owner's messages in the loaded chat, newest first and each text once. Before the first one,
 * the openings of other chats.
 */
export function recallableMessages(
    session: SdkSessionState | undefined,
    starters: string[] | undefined,
): string[] {
    const own = session
        ? [
              ...waitingTexts(session),
              ...[...session.itemOrder].reverse().flatMap((id) => ownText(session, id) ?? []),
          ]
        : [];
    return [...new Set(own.length > 0 ? own : starters)];
}
