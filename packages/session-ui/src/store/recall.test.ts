import { expect, test } from "bun:test";
import type { SdkQueuedPrompt, SdkUserMessageItem } from "@taskflow/shared";
import { hasOwnMessage, recallableMessages } from "./recall";
import type { SdkSessionState } from "./sdk-session-store";

function said(id: string, text: string, more: Partial<SdkUserMessageItem> = {}) {
    const item: SdkUserMessageItem = {
        id,
        turnId: "turn-1",
        createdAt: "2026-12-28T08:00:00.000Z",
        kind: "user_message",
        text,
        ...more,
    };
    return item;
}

function queued(id: string, text: string, createdAt: string): SdkQueuedPrompt {
    return { id, revision: 1, text, createdAt };
}

function chat(items: SdkUserMessageItem[], more: Partial<SdkSessionState> = {}): SdkSessionState {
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
        itemOrder: items.map((item) => item.id),
        itemsById: Object.fromEntries(items.map((item) => [item.id, item])),
        itemDetailLoading: {},
        fileSearchFullOutputByItemId: {},
        fileSearchStreamOutputByItemId: {},
        pendingRequests: [],
        openSecretRequests: [],
        queuedPrompts: [],
        queueHeld: false,
        queueRevision: 0,
        optimisticQueuedPrompts: [],
        ...more,
    };
}

test("newest first, a repeated text once at its latest position", () => {
    const session = chat([
        said("1", "Go ahead"),
        said("2", "Commit it"),
        said("3", " Go ahead\n"),
        said("4", "/compact"),
    ]);
    expect(recallableMessages(session, ["Opening"])).toEqual(["/compact", "Go ahead", "Commit it"]);
    expect(hasOwnMessage(session)).toBe(true);
});

test("messages that still wait come before the transcript", () => {
    const session = chat([said("1", "First")], {
        queuedPrompts: [
            queued("q1", "Second", "2026-12-28T08:01:00.000Z"),
            {
                ...queued("q2", "From an agent", "2026-12-28T08:04:00.000Z"),
                sender: { sessionId: "s2", label: "Other", canReply: true },
            },
        ],
        optimisticQueuedPrompts: [
            { clientMessageId: "c1", text: "Third", createdAt: "2026-12-28T08:02:00.000Z" },
        ],
    });
    expect(recallableMessages(session, undefined)).toEqual(["Third", "Second", "First"]);
});

test("nothing cut off, blank or from another agent; then the openings of other chats", () => {
    const session = chat([
        said("1", "The start of a long", { textTruncated: true }),
        said("2", "  "),
        said("3", "From an agent", { sender: { sessionId: "s2", label: "Other", canReply: true } }),
    ]);
    expect(hasOwnMessage(session)).toBe(false);
    expect(recallableMessages(session, ["Newest", "Older"])).toEqual(["Newest", "Older"]);
    expect(recallableMessages(session, undefined)).toEqual([]);
    expect(recallableMessages(undefined, undefined)).toEqual([]);
});
