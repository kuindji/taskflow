import { expect, test } from "bun:test";
import type { SdkMessageSender, SdkUserMessageItem } from "@taskflow/shared";
import { isSaidAfter } from "./lost-answer";
import type { SdkSentMessage, SdkSessionState } from "./sdk-session-store";

const sent: SdkSentMessage = {
    text: "Go on",
    imageIds: [],
    attachmentIds: [],
    afterItemId: null,
};

function chatWith(sender?: SdkMessageSender): SdkSessionState {
    const item: SdkUserMessageItem = {
        id: "u1",
        turnId: "turn-1",
        createdAt: "2026-12-25T00:00:00.000Z",
        kind: "user_message",
        text: "Go on",
        ...(sender ? { sender } : {}),
    };
    return {
        backendId: "b1",
        sessionId: "s1",
        connectionState: "ready",
        generation: "gen-1",
        snapshotEpoch: 1,
        lastSequence: 1,
        hasMoreHistory: false,
        loadingHistory: false,
        snapshotMeta: { state: "idle", turnStatus: "completed", activeTurnId: null },
        itemOrder: [item.id],
        itemsById: { [item.id]: item },
        itemDetailLoading: {},
        fileSearchFullOutputByItemId: {},
        fileSearchStreamOutputByItemId: {},
        pendingRequests: [],
        openSecretRequests: [],
        queuedPrompts: [],
        queueHeld: false,
        queueRevision: 0,
        optimisticQueuedPrompts: [],
    };
}

test("the owner's message in the chat proves that it arrived", () => {
    expect(isSaidAfter(chatWith(), sent)).toBe(true);
});

test("an agent's message with the same text doesn't", () => {
    const sender = { sessionId: "astra-1", label: "Astra: iPad", canReply: true };
    expect(isSaidAfter(chatWith(sender), sent)).toBe(false);
});
