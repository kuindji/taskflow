import { useEffect } from "react";
import {
    RequestRefusedError,
    SDK_TRANSCRIPT_GENERATION,
    type SdkUserMessageItem,
} from "@taskflow/shared";
import type { SdkTransport } from "../types";
import {
    textAfterArrival,
    useSdkSessionStore,
    type SdkSentMessage,
    type SdkSessionState,
    type SdkSubmitOutcome,
    type SdkSubmittedDraft,
} from "./sdk-session-store";

// Finds out whether a message whose answer was lost has arrived. As a draft it would go out twice.

export function outcomeOf(error: unknown): SdkSubmitOutcome {
    return error instanceof RequestRefusedError ? "failed" : "unknown";
}

type MessageContent = Pick<SdkSentMessage, "text" | "attachmentIds">;

/** Whether these are the text and images that were sent. A transcript cuts a long text. */
export function isSameMessage(
    {
        text,
        textTruncated,
        attachments = [],
    }: Pick<SdkUserMessageItem, "text" | "textTruncated" | "attachments">,
    sent: MessageContent,
): boolean {
    const isSameText = textTruncated
        ? text !== "" && sent.text.startsWith(text)
        : text === sent.text;
    return (
        isSameText &&
        attachments.length === sent.attachmentIds.length &&
        sent.attachmentIds.every((id) => attachments.some((a) => a.id === id))
    );
}

/**
 * Whether the chat shows this message as the owner's, after what was last there when it was sent.
 * A cut text that could as well be `unedited` doesn't tell which of the two went out.
 */
export function isSaidAfter(
    session: SdkSessionState | undefined,
    sent: SdkSentMessage,
    unedited?: MessageContent,
): boolean {
    if (!session) return false;
    const { afterItemId } = sent;
    const { itemOrder, itemsById, hasMoreHistory } = session;
    const after = afterItemId ? itemOrder.indexOf(afterItemId) : -1;
    // Not on these pages: everything here is newer. In no page at all: nobody knows what is newer.
    if (afterItemId && after === -1 && !hasMoreHistory) return false;
    const newer = itemOrder.slice(after + 1);
    return newer.some((id) => {
        const item = itemsById[id];
        // The same text from another agent doesn't prove that the owner's message arrived.
        if (item?.kind !== "user_message" || item.sender) return false;
        if (!isSameMessage(item, sent)) return false;
        return !(item.textTruncated && unedited && isSameMessage(item, unedited));
    });
}

/** Whether this message, if it arrived, may be on a page that isn't loaded yet. */
export function isOnOlderPage(session: SdkSessionState, sent: SdkSentMessage): boolean {
    const { afterItemId } = sent;
    return (
        session.hasMoreHistory &&
        // Without one, it was the chat's first message.
        !(afterItemId && afterItemId in session.itemsById) &&
        !isSaidAfter(session, sent)
    );
}

/** Whether the chat's queue and newest messages are the backend's current ones. */
export function useQueueKnown(sessionKey: string): boolean {
    return useSdkSessionStore((state) => {
        const session = state.sessions[sessionKey];
        return (
            session?.connectionState === "ready" &&
            session.syncing !== true &&
            session.generation !== SDK_TRANSCRIPT_GENERATION
        );
    });
}

/** Whether the chat's submitted draft can only be found on a page that isn't loaded yet. */
export function useDraftNeedsOlderPage(sessionKey: string, queueKnown: boolean): boolean {
    return useSdkSessionStore((state) => {
        const session = state.sessions[sessionKey];
        const submitted = state.submittedBySession[sessionKey];
        if (!session || !queueKnown || session.historyFailed) return false;
        return submitted?.answer === "unknown" && isOnOlderPage(session, submitted);
    });
}

/** Loads older pages one by one for as long as one is needed. */
export function useOlderPages(
    needed: boolean,
    sessionKey: string,
    sessionId: string,
    transport: SdkTransport,
): void {
    const snapshotEpoch = useSdkSessionStore((state) => state.sessions[sessionKey]?.snapshotEpoch);
    const historyCursor = useSdkSessionStore((state) => state.sessions[sessionKey]?.historyCursor);
    useEffect(() => {
        if (!needed) return;
        useSdkSessionStore
            .getState()
            .loadOlderHistory(sessionKey, transport, sessionId)
            // The store knows that it failed.
            .catch(() => {});
    }, [needed, historyCursor, snapshotEpoch, sessionKey, transport, sessionId]);
}

/**
 * Takes a message that arrived although its answer was lost out of the draft. One that a restart
 * cut off is in the queue. `onArrived` runs first; keep its identity stable.
 */
export function useArrivedDraft(
    sessionKey: string,
    queueKnown: boolean,
    onArrived: (sent: SdkSubmittedDraft) => void,
): void {
    const submitted = useSdkSessionStore((state) => state.submittedBySession[sessionKey]);
    const hasArrived = useSdkSessionStore((state) => {
        const session = state.sessions[sessionKey];
        if (!session || !submitted || submitted.answer === "open") return false;
        const { clientMessageId, answer } = submitted;
        if (session.queuedPrompts.some((p) => p.clientMessageId === clientMessageId)) return true;
        return answer === "unknown" && isSaidAfter(session, submitted);
    });
    useEffect(() => {
        if (!submitted || !hasArrived || !queueKnown) return;
        const store = useSdkSessionStore.getState();
        onArrived(submitted);
        const draft = store.draftsBySession[sessionKey] ?? "";
        store.setDraft(sessionKey, textAfterArrival(draft, submitted));
        store.endSubmit(sessionKey, submitted.clientMessageId, "taken");
    }, [submitted, hasArrived, queueKnown, onArrived, sessionKey]);
}
