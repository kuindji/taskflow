import { describe, expect, test } from "bun:test";
import type { SdkTransport } from "@taskflow/session-ui/core";
import { bundledThemes, MSG, type ClosedChat, type WsEvent } from "@taskflow/shared";

import {
    createClosedChatsLoader,
    deleteClosedChat,
    loadClosedChats,
    restoreClosedChat,
} from "./closed-chats";

const terminalColors = bundledThemes[0].source.colors;

function chat(id: string): ClosedChat {
    return {
        id,
        type: "claude",
        mode: "sdk",
        label: id,
        createdAt: "2026-12-22T10:00:00Z",
        closedAt: "2026-12-22T11:00:00Z",
        restorable: true,
    };
}

interface SentRequest {
    type: string;
    payload: unknown;
    timeoutMs: number | undefined;
    resolve: (value: unknown) => void;
    reject: (error: Error) => void;
}

/** A machine whose requests the test answers itself, in any order. */
function machine() {
    const requests: SentRequest[] = [];
    const listeners = new Set<(event: WsEvent) => void>();
    const transport: SdkTransport = {
        sendRequest: <TRes>(type: string, payload: unknown, timeoutMs?: number) =>
            new Promise<TRes>((resolve, reject) => {
                requests.push({
                    type,
                    payload,
                    timeoutMs,
                    resolve: (value) => resolve(value as TRes),
                    reject,
                });
            }),
        subscribeEvents: (listener) => {
            listeners.add(listener);
            return () => listeners.delete(listener);
        },
    };
    return {
        transport,
        requests,
        listeners,
        emit: (type: string, payload: unknown) => {
            for (const listener of listeners) listener({ type, payload });
        },
    };
}

/** The state after the machine answered the list request like this. */
async function answered(answer: ClosedChat[] | Error) {
    const { transport, requests } = machine();
    const loading = loadClosedChats(transport, { taskId: "t1" });
    if (answer instanceof Error) requests[0]?.reject(answer);
    else requests[0]?.resolve({ chats: answer });
    return loading;
}

describe("loadClosedChats", () => {
    test("asks for the owner's chats and keeps the machine's order", async () => {
        const { transport, requests } = machine();
        const loading = loadClosedChats(transport, { projectId: "p1" });
        expect(requests[0]).toMatchObject({
            type: MSG.CLOSED_CHAT_LIST,
            payload: { projectId: "p1" },
        });
        requests[0]?.resolve({ chats: [chat("b"), chat("a")] });
        expect(await loading).toEqual({ kind: "ready", chats: [chat("b"), chat("a")] });
    });

    test("both answers of a machine without chat history mean outdated", async () => {
        for (const message of [
            'Message type "closed-chat:list" is not permitted for mobile',
            "No handler for message type: closed-chat:list",
        ]) {
            expect(await answered(new Error(message))).toEqual({ kind: "outdated" });
        }
    });

    test("anything else is an error with its reason", async () => {
        for (const message of [
            "Mobile session has been revoked",
            'Message type "task:list" is not permitted for mobile',
            "connection lost",
        ]) {
            expect(await answered(new Error(message))).toEqual({ kind: "error", message });
        }
    });
});

describe("restoreClosedChat and deleteClosedChat", () => {
    test("send the chat's id, and a restore waits longer than other requests", async () => {
        const { transport, requests } = machine();
        const restoring = restoreClosedChat(transport, { sessionId: "s1", terminalColors });
        const response = { sessionId: "s1", outcome: "resumed" as const };
        requests[0]?.resolve(response);
        expect(await restoring).toEqual(response);
        expect(requests[0]).toMatchObject({
            type: MSG.CLOSED_CHAT_RESTORE,
            payload: { sessionId: "s1", terminalColors },
            timeoutMs: 120_000,
        });

        const deleting = deleteClosedChat(transport, "s1");
        requests[1]?.resolve({ success: true });
        await deleting;
        expect(requests[1]).toMatchObject({
            type: MSG.CLOSED_CHAT_DELETE,
            payload: { sessionId: "s1" },
        });
    });
});

describe("createClosedChatsLoader", () => {
    test("starts loading and shows the answer", async () => {
        const { transport, requests } = machine();
        const loader = createClosedChatsLoader(transport, { taskId: "t1" });
        let updates = 0;
        loader.subscribe(() => (updates += 1));
        expect(loader.getSnapshot().state).toEqual({ kind: "loading" });
        const loading = loader.load();
        requests[0]?.resolve({ chats: [chat("a")] });
        await loading;
        expect(loader.getSnapshot().state).toEqual({ kind: "ready", chats: [chat("a")] });
        expect(updates).toBeGreaterThan(0);
    });

    test("asks again when this owner's history changes, and only then", () => {
        const { transport, requests, emit } = machine();
        createClosedChatsLoader(transport, { taskId: "t1" }).subscribe(() => {});
        emit(MSG.CLOSED_CHATS_CHANGED, { taskId: "t2" });
        emit(MSG.CLOSED_CHATS_CHANGED, { projectId: "t1" });
        emit(MSG.TASK_UPDATED, { taskId: "t1" });
        expect(requests).toHaveLength(0);
        emit(MSG.CLOSED_CHATS_CHANGED, { taskId: "t1" });
        expect(requests).toHaveLength(1);
    });

    test("an answer older than the newest request is not shown", async () => {
        const { transport, requests, emit } = machine();
        const loader = createClosedChatsLoader(transport, { taskId: "t1" });
        loader.subscribe(() => {});
        const first = loader.load();
        emit(MSG.CLOSED_CHATS_CHANGED, { taskId: "t1" });
        requests[1]?.resolve({ chats: [] });
        await Promise.resolve();
        requests[0]?.resolve({ chats: [chat("deleted-meanwhile")] });
        await first;
        expect(loader.getSnapshot().state).toEqual({ kind: "ready", chats: [] });
    });

    test("rows outlive a failed refresh, which is reported beside them", async () => {
        const { transport, requests } = machine();
        const loader = createClosedChatsLoader(transport, { taskId: "t1" });
        loader.subscribe(() => {});
        const first = loader.load();
        requests[0]?.resolve({ chats: [chat("a")] });
        await first;
        const second = loader.load();
        requests[1]?.reject(new Error("connection lost"));
        await second;
        expect(loader.getSnapshot()).toEqual({
            state: { kind: "ready", chats: [chat("a")] },
            refreshError: "connection lost",
        });
        const third = loader.load();
        requests[2]?.resolve({ chats: [] });
        await third;
        expect(loader.getSnapshot()).toEqual({
            state: { kind: "ready", chats: [] },
            refreshError: null,
        });
    });

    test("once left for another owner or machine, it listens to nothing and shows no late answer", async () => {
        const { transport, requests, listeners, emit } = machine();
        const loader = createClosedChatsLoader(transport, { taskId: "t1" });
        const leave = loader.subscribe(() => {});
        const loading = loader.load();
        leave();
        expect(listeners.size).toBe(0);
        requests[0]?.resolve({ chats: [chat("a")] });
        await loading;
        expect(loader.getSnapshot().state).toEqual({ kind: "loading" });
        emit(MSG.CLOSED_CHATS_CHANGED, { taskId: "t1" });
        expect(requests).toHaveLength(1);
    });
});
