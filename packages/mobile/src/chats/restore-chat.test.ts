import { afterEach, expect, mock, test } from "bun:test";
import { useMobileStore } from "@taskflow/mobile-core";
import {
    makeSdkSessionKey,
    useSdkSessionStore,
    type SdkTransport,
} from "@taskflow/session-ui/core";
import { MSG, type ClosedChatRestoreResponse, type Project } from "@taskflow/shared";

import { sdkState } from "../lib/session-test-fixtures";
import { sessionUi } from "../session/session-ui-store";

const disposed: string[] = [];
await mock.module("../session/attachment-drafts-store", () => ({
    attachmentDrafts: { disposeSession: (key: string) => disposed.push(key) },
}));
const { restoreChat } = await import("./restore-chat");

const KEY = makeSdkSessionKey("b1", "s1");

/** A machine that answers a restore with `answer`. */
function machine(answer: ClosedChatRestoreResponse["outcome"] | Error) {
    const sent: string[] = [];
    const transport: SdkTransport = {
        sendRequest: async <TRes>(type: string) => {
            sent.push(type);
            if (type !== MSG.CLOSED_CHAT_RESTORE) return { tasks: [] } as TRes;
            if (answer instanceof Error) throw answer;
            return { sessionId: "s1", outcome: answer } as TRes;
        },
        subscribeEvents: () => () => {},
    };
    return { sent, options: { transport, backendId: "b1", sessionId: "s1" } };
}

function seedCachedChat(): void {
    useSdkSessionStore.setState({ sessions: { [KEY]: sdkState([]) } });
    sessionUi.setComposerError(KEY, "old error");
    sessionUi.setSending(KEY, true);
}

afterEach(() => {
    disposed.length = 0;
    useMobileStore.getState().reset();
    useSdkSessionStore.setState({ sessions: {} });
    sessionUi.clearAll();
});

test("a restored chat can be opened once the tasks are here, read-only too", async () => {
    for (const outcome of ["resumed", "read-only"] as const) {
        const { sent, options } = machine(outcome);
        expect(await restoreChat(options)).toBe(true);
        expect(sent[0]).toBe(MSG.CLOSED_CHAT_RESTORE);
        expect(sent.slice(1).sort()).toEqual([MSG.MASTER_SESSIONS_LIST, MSG.TASK_LIST].sort());
    }
});

test("a chat that stays in history doesn't open, and a failure gives its reason", async () => {
    expect(await restoreChat(machine("not-restorable").options)).toBe(false);
    const failing = restoreChat(machine(new Error("This task is archived.")).options);
    expect(await failing.catch(String)).toBe("Error: This task is archived.");
    // Neither blocks another try.
    expect(await restoreChat(machine("resumed").options)).toBe(true);
});

test("a second restore of the same chat sends nothing", async () => {
    const first = machine("resumed");
    const second = machine("resumed");
    const restoring = restoreChat(first.options);
    expect(await restoreChat(second.options)).toBe(false);
    expect(second.sent).toEqual([]);
    expect(await restoring).toBe(true);
});

test("nothing this device kept of the closed chat comes back with it", async () => {
    seedCachedChat();
    await restoreChat(machine("resumed").options);
    expect(useSdkSessionStore.getState().sessions[KEY]).toBeUndefined();
    expect(sessionUi.isSending(KEY)).toBe(false);
    expect(disposed).toEqual([KEY]);
});

test("a chat that is open again already keeps its state", async () => {
    seedCachedChat();
    const project: Project = {
        id: "p1",
        name: "P",
        path: "/tmp/p",
        sessions: [
            {
                id: "s1",
                type: "claude",
                mode: "sdk",
                label: "Chat",
                createdAt: "2026-12-22T00:00:00Z",
            },
        ],
        attributes: [],
        createdAt: "2026-12-22T00:00:00Z",
    };
    useMobileStore.setState({ projects: [project] });
    await restoreChat(machine("resumed").options);
    expect(useSdkSessionStore.getState().sessions[KEY]).toBeDefined();
    expect(disposed).toEqual([]);
});
