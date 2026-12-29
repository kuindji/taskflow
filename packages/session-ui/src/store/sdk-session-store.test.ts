import { afterEach, describe, expect, test } from "bun:test";
import {
    MSG,
    SDK_TRANSCRIPT_GENERATION,
    type SdkCommand,
    type SdkPendingApprovalRequest,
    type SdkSecretRequestItem,
    type SdkSessionCommandsResponse,
    type SdkSessionHistoryPageResponse,
    type SdkSessionItemDetailResponse,
    type SdkSessionSnapshot,
    type SdkSessionSubscribePayload,
    type SdkSessionSubscribeResponse,
    type SdkStreamEnvelope,
    type SdkTurnItem,
    type WsEvent,
} from "@taskflow/shared";
import type { SdkTransport } from "../types";
import {
    SDK_ITEM_DETAIL_CHUNK_LIMIT,
    draftAfterSent,
    draftTypedSince,
    makeSdkSessionKey,
    textAfterArrival,
    useSdkSessionStore,
    type SdkSubmittedDraft,
} from "./sdk-session-store";

interface RecordedRequest {
    type: string;
    payload: unknown;
}

function createDeferred<T>() {
    let resolve!: (value: T) => void;
    let reject!: (reason?: unknown) => void;
    const promise = new Promise<T>((res, rej) => {
        resolve = res;
        reject = rej;
    });
    return { promise, resolve, reject };
}

function createFakeTransport(handler: (type: string, payload: unknown) => unknown) {
    const requests: RecordedRequest[] = [];
    const eventListeners = new Set<(event: WsEvent) => void>();
    const reconnectListeners = new Set<() => void>();

    const transport: SdkTransport = {
        async sendRequest<TRes>(type: string, payload: unknown): Promise<TRes> {
            requests.push({ type, payload });
            return (await handler(type, payload)) as TRes;
        },
        subscribeEvents(listener) {
            eventListeners.add(listener);
            return () => {
                eventListeners.delete(listener);
            };
        },
        onReconnect(listener) {
            reconnectListeners.add(listener);
            return () => {
                reconnectListeners.delete(listener);
            };
        },
    };

    return {
        transport,
        requests,
        emitEvent(type: string, payload: unknown) {
            for (const listener of [...eventListeners]) {
                listener({ type, payload });
            }
        },
        triggerReconnect() {
            for (const listener of [...reconnectListeners]) {
                listener();
            }
        },
        listenerCount() {
            return eventListeners.size;
        },
    };
}

function makeSnapshot(overrides?: Partial<SdkSessionSnapshot>): SdkSessionSnapshot {
    return {
        sessionId: "sess-1",
        generation: "gen-1",
        lastSequence: 4,
        status: "working",
        activeTurnId: "turn-1",
        turns: [
            {
                turnId: "turn-1",
                status: "running",
                startedAt: "2026-12-13T00:00:00.000Z",
            },
        ],
        items: [
            {
                id: "item-1",
                turnId: "turn-1",
                createdAt: "2026-12-13T00:00:01.000Z",
                kind: "assistant_message",
                text: "Hello",
                streaming: true,
            },
        ],
        pendingRequests: [],
        hasMoreHistory: false,
        config: {
            model: "claude-opus-4-6",
            effort: "high",
            permissionMode: "acceptEdits",
        },
        ...overrides,
    };
}

function makeApproval(requestId = "req-1"): SdkPendingApprovalRequest {
    return {
        requestId,
        sessionId: "sess-1",
        turnId: "turn-1",
        kind: "approval",
        requestKind: "command",
        title: "Run tests",
        command: "bun test",
        createdAt: "2026-12-13T00:00:02.000Z",
        options: ["allow_once", "allow_session", "deny"],
    };
}

function makeEnvelope(
    sequence: number,
    event: SdkStreamEnvelope["event"],
    overrides?: Partial<SdkStreamEnvelope>,
): SdkStreamEnvelope {
    return {
        sessionId: "sess-1",
        generation: "gen-1",
        sequence,
        timestamp: "2026-12-13T00:00:03.000Z",
        event,
        ...overrides,
    };
}

afterEach(() => {
    const state = useSdkSessionStore.getState();
    const backends = new Set(Object.values(state.sessions).map((s) => s.backendId));
    for (const backendId of backends) {
        state.clearBackend(backendId);
    }
});

describe("useSdkSessionStore", () => {
    test("buffers live approval arriving before SDK_SESSION_SUBSCRIBE resolves and merges without loss or duplication", async () => {
        const subscribeDeferred = createDeferred<SdkSessionSubscribeResponse>();
        const fake = createFakeTransport((type) => {
            if (type === MSG.SDK_SESSION_SUBSCRIBE) {
                return subscribeDeferred.promise;
            }
            return { success: true };
        });

        const subscribePromise = useSdkSessionStore
            .getState()
            .subscribe("local", "sess-1", fake.transport, { agentType: "claude" });

        // Listener is attached before subscribe resolves.
        expect(fake.listenerCount()).toBe(1);

        // Emit a duplicate <= lastSequence (4) AND a new approval at seq 5 while RPC is in flight.
        fake.emitEvent(
            MSG.SDK_SESSION_EVENT,
            makeEnvelope(4, {
                type: "item.delta",
                turnId: "turn-1",
                itemId: "item-1",
                field: "text",
                delta: " DUPLICATE",
            }),
        );
        const approval = makeApproval("req-live");
        fake.emitEvent(
            MSG.SDK_SESSION_EVENT,
            makeEnvelope(5, {
                type: "request.opened",
                request: approval,
            }),
        );

        subscribeDeferred.resolve({
            kind: "snapshot",
            snapshot: makeSnapshot({ lastSequence: 4 }),
        });

        await subscribePromise;

        const key = makeSdkSessionKey("local", "sess-1");
        const session = useSdkSessionStore.getState().sessions[key];
        expect(session).toBeDefined();
        expect(session?.connectionState).toBe("ready");
        expect(session?.lastSequence).toBe(5);
        expect(session?.pendingRequests).toHaveLength(1);
        expect(session?.pendingRequests[0]?.requestId).toBe("req-live");
        const item1 = session?.itemsById["item-1"];
        expect(item1?.kind).toBe("assistant_message");
        if (item1?.kind === "assistant_message") {
            expect(item1.text).toBe("Hello");
        }
    });

    test("detects sequence gap (dropped request.opened at seq 5, seq 6 delivered), does not advance lastSequence to 6, and requests a fresh full snapshot", async () => {
        const approval = makeApproval("req-missed");
        const recoveryDeferred = createDeferred<SdkSessionSubscribeResponse>();
        let subscribeCalls = 0;

        const fake = createFakeTransport((type) => {
            if (type === MSG.SDK_SESSION_SUBSCRIBE) {
                subscribeCalls += 1;
                if (subscribeCalls === 1) {
                    return {
                        kind: "snapshot",
                        snapshot: makeSnapshot({ lastSequence: 4 }),
                    } satisfies SdkSessionSubscribeResponse;
                }
                return recoveryDeferred.promise;
            }
            return { success: true };
        });

        await useSdkSessionStore.getState().subscribe("local", "sess-1", fake.transport);

        const key = makeSdkSessionKey("local", "sess-1");
        expect(useSdkSessionStore.getState().sessions[key]?.lastSequence).toBe(4);

        // Deliver seq 6 directly (seq 5 request.opened was dropped!).
        fake.emitEvent(
            MSG.SDK_SESSION_EVENT,
            makeEnvelope(6, {
                type: "item.delta",
                turnId: "turn-1",
                itemId: "item-1",
                field: "text",
                delta: " world",
            }),
        );

        // Must NOT advance lastSequence to 6 before recovery snapshot resolves.
        expect(useSdkSessionStore.getState().sessions[key]?.lastSequence).toBe(4);
        expect(subscribeCalls).toBe(2);

        // Second subscribe MUST omit afterSequence / afterGeneration (fresh full snapshot).
        const secondReq = fake.requests.filter((r) => r.type === MSG.SDK_SESSION_SUBSCRIBE)[1];
        const secondPayload = secondReq?.payload as SdkSessionSubscribePayload;
        expect(secondPayload.sessionId).toBe("sess-1");
        expect(secondPayload.afterSequence).toBeUndefined();
        expect(secondPayload.afterGeneration).toBeUndefined();

        recoveryDeferred.resolve({
            kind: "snapshot",
            snapshot: makeSnapshot({
                lastSequence: 6,
                items: [
                    {
                        id: "item-1",
                        turnId: "turn-1",
                        createdAt: "2026-12-13T00:00:01.000Z",
                        kind: "assistant_message",
                        text: "Hello world",
                        streaming: true,
                    },
                ],
                pendingRequests: [approval],
            }),
        });
        await Promise.resolve();
        await Promise.resolve();

        const recovered = useSdkSessionStore.getState().sessions[key];
        expect(recovered?.lastSequence).toBe(6);
        expect(recovered?.pendingRequests).toHaveLength(1);
        expect(recovered?.pendingRequests[0]?.requestId).toBe("req-missed");
    });

    test("handles delta resume on reconnect, generation mismatch forcing snapshot, and SDK_SESSION_RESYNC forcing full snapshot", async () => {
        let mode: "initial" | "delta" | "new-gen" | "resync" = "initial";

        const fake = createFakeTransport((type) => {
            if (type !== MSG.SDK_SESSION_SUBSCRIBE) return { success: true };
            if (mode === "initial") {
                return {
                    kind: "snapshot",
                    snapshot: makeSnapshot({ generation: "gen-1", lastSequence: 4 }),
                } satisfies SdkSessionSubscribeResponse;
            }
            if (mode === "delta") {
                return {
                    kind: "delta",
                    sessionId: "sess-1",
                    generation: "gen-1",
                    lastSequence: 5,
                    events: [
                        makeEnvelope(5, {
                            type: "item.delta",
                            turnId: "turn-1",
                            itemId: "item-1",
                            field: "text",
                            delta: " delta",
                        }),
                    ],
                } satisfies SdkSessionSubscribeResponse;
            }
            if (mode === "new-gen") {
                return {
                    kind: "snapshot",
                    snapshot: makeSnapshot({
                        generation: "gen-2",
                        lastSequence: 1,
                        items: [
                            {
                                id: "item-2",
                                turnId: "turn-2",
                                createdAt: "2026-12-13T00:01:00.000Z",
                                kind: "assistant_message",
                                text: "Fresh generation",
                                streaming: false,
                            },
                        ],
                    }),
                } satisfies SdkSessionSubscribeResponse;
            }
            return {
                kind: "snapshot",
                snapshot: makeSnapshot({
                    generation: "gen-2",
                    lastSequence: 3,
                    status: "idle",
                    activeTurnId: null,
                }),
            } satisfies SdkSessionSubscribeResponse;
        });

        await useSdkSessionStore.getState().subscribe("local", "sess-1", fake.transport);
        const key = makeSdkSessionKey("local", "sess-1");

        // 1. Reconnect with delta resume.
        mode = "delta";
        fake.triggerReconnect();
        await Promise.resolve();
        await Promise.resolve();

        const deltaReq = fake.requests.filter((r) => r.type === MSG.SDK_SESSION_SUBSCRIBE)[1];
        expect(deltaReq?.payload).toEqual({
            sessionId: "sess-1",
            afterGeneration: "gen-1",
            afterSequence: 4,
        });
        expect(useSdkSessionStore.getState().sessions[key]?.lastSequence).toBe(5);
        const afterDelta = useSdkSessionStore.getState().sessions[key]?.itemsById["item-1"];
        expect(afterDelta?.kind === "assistant_message" ? afterDelta.text : "").toBe("Hello delta");

        // 2. Reconnect where backend generation changed -> server returns full snapshot.
        mode = "new-gen";
        fake.triggerReconnect();
        await Promise.resolve();
        await Promise.resolve();

        expect(useSdkSessionStore.getState().sessions[key]?.generation).toBe("gen-2");
        expect(useSdkSessionStore.getState().sessions[key]?.itemOrder).toEqual(["item-2"]);

        // 3. Server emits SDK_SESSION_RESYNC -> client forces full snapshot omitting afterSequence.
        mode = "resync";
        fake.emitEvent(MSG.SDK_SESSION_RESYNC, { sessionIds: ["sess-1"] });
        await Promise.resolve();
        await Promise.resolve();

        const resyncReq = fake.requests.filter((r) => r.type === MSG.SDK_SESSION_SUBSCRIBE)[3];
        expect(resyncReq?.payload).toEqual({ sessionId: "sess-1" });
        expect(useSdkSessionStore.getState().sessions[key]?.lastSequence).toBe(3);
        expect(useSdkSessionStore.getState().sessions[key]?.snapshotMeta.state).toBe("idle");
    });

    test("a resubscribe marks a ready transcript syncing until its reply lands", async () => {
        let release: () => void = () => {};
        let hold = false;
        const fake = createFakeTransport(async (type) => {
            if (type !== MSG.SDK_SESSION_SUBSCRIBE) return {};
            if (hold) {
                await new Promise<void>((resolve) => {
                    release = resolve;
                });
            }
            return {
                kind: "snapshot",
                snapshot: makeSnapshot({ generation: "gen-1", lastSequence: 1 }),
            } satisfies SdkSessionSubscribeResponse;
        });
        await useSdkSessionStore.getState().subscribe("local", "sess-1", fake.transport);
        const key = makeSdkSessionKey("local", "sess-1");
        expect(useSdkSessionStore.getState().sessions[key]?.syncing).toBe(false);

        hold = true;
        fake.triggerReconnect();
        await Promise.resolve();
        const during = useSdkSessionStore.getState().sessions[key];
        expect(during?.connectionState).toBe("ready");
        expect(during?.syncing).toBe(true);

        release();
        for (let i = 0; i < 5; i++) await Promise.resolve();
        expect(useSdkSessionStore.getState().sessions[key]?.syncing).toBe(false);
    });

    test("resyncOnReconnect: false leaves reconnects to the caller", async () => {
        const fake = createFakeTransport((type) => {
            if (type === MSG.SDK_SESSION_SUBSCRIBE) {
                return {
                    kind: "snapshot",
                    snapshot: makeSnapshot({ generation: "gen-1", lastSequence: 1 }),
                } satisfies SdkSessionSubscribeResponse;
            }
            return {};
        });
        await useSdkSessionStore
            .getState()
            .subscribe("local", "sess-1", fake.transport, { resyncOnReconnect: false });
        fake.triggerReconnect();
        await Promise.resolve();
        await Promise.resolve();
        expect(fake.requests.filter((r) => r.type === MSG.SDK_SESSION_SUBSCRIBE)).toHaveLength(1);
    });

    test("loadOlderHistory calls SDK_SESSION_HISTORY_PAGE and prepends older items without duplicates", async () => {
        const olderItems: SdkTurnItem[] = [
            {
                id: "item-0a",
                turnId: "turn-0",
                createdAt: "2026-12-13T00:00:00.100Z",
                kind: "user_message",
                text: "Old question",
            },
            {
                id: "item-0b",
                turnId: "turn-0",
                createdAt: "2026-12-13T00:00:00.200Z",
                kind: "assistant_message",
                text: "Old answer",
                streaming: false,
            },
            // Duplicate of existing item-1 to verify deduplication.
            {
                id: "item-1",
                turnId: "turn-1",
                createdAt: "2026-12-13T00:00:01.000Z",
                kind: "assistant_message",
                text: "Duplicate should be ignored",
                streaming: false,
            },
        ];

        const fake = createFakeTransport((type) => {
            if (type === MSG.SDK_SESSION_SUBSCRIBE) {
                return {
                    kind: "snapshot",
                    snapshot: makeSnapshot({
                        hasMoreHistory: true,
                        historyCursor: "2",
                    }),
                } satisfies SdkSessionSubscribeResponse;
            }
            if (type === MSG.SDK_SESSION_HISTORY_PAGE) {
                return {
                    items: olderItems,
                    nextCursor: null,
                    hasMore: false,
                } satisfies SdkSessionHistoryPageResponse;
            }
            return { success: true };
        });

        await useSdkSessionStore.getState().subscribe("local", "sess-1", fake.transport);
        const key = makeSdkSessionKey("local", "sess-1");

        await useSdkSessionStore.getState().loadOlderHistory(key, fake.transport, "sess-1");

        const historyReq = fake.requests.find((r) => r.type === MSG.SDK_SESSION_HISTORY_PAGE);
        expect(historyReq?.payload).toEqual({ sessionId: "sess-1", cursor: "2" });

        const session = useSdkSessionStore.getState().sessions[key];
        expect(session?.itemOrder).toEqual(["item-0a", "item-0b", "item-1"]);
        expect(session?.hasMoreHistory).toBe(false);
        expect(session?.historyCursor).toBeUndefined();
        expect(session?.loadingHistory).toBe(false);
        const item1 = session?.itemsById["item-1"];
        expect(item1?.kind === "assistant_message" ? item1.text : "").toBe("Hello");
    });

    test("item.delta keeps itemOrder referentially unchanged, loadItemDetail paginates chunks, and clearBackend disposes subscriptions", async () => {
        const fake = createFakeTransport((type, payload) => {
            if (type === MSG.SDK_SESSION_SUBSCRIBE) {
                return {
                    kind: "snapshot",
                    snapshot: makeSnapshot({
                        items: [
                            {
                                id: "item-1",
                                turnId: "turn-1",
                                createdAt: "2026-12-13T00:00:01.000Z",
                                kind: "assistant_message",
                                text: "Hello",
                                streaming: true,
                            },
                            {
                                id: "cmd-1",
                                turnId: "turn-1",
                                createdAt: "2026-12-13T00:00:02.000Z",
                                kind: "command_execution",
                                command: "cat big.log",
                                status: "completed",
                                output: "part1",
                                outputTruncated: true,
                                exitCode: 0,
                            },
                        ],
                    }),
                } satisfies SdkSessionSubscribeResponse;
            }
            if (type === MSG.SDK_SESSION_ITEM_DETAIL) {
                const req = payload as { offset?: number; limit?: number };
                if ((req.offset ?? 0) === 0) {
                    return {
                        chunk: "CHUNK-1-",
                        nextOffset: 8,
                        totalBytes: 15,
                    } satisfies SdkSessionItemDetailResponse;
                }
                return {
                    chunk: "CHUNK-2",
                    nextOffset: null,
                    totalBytes: 15,
                } satisfies SdkSessionItemDetailResponse;
            }
            return { success: true };
        });

        await useSdkSessionStore.getState().subscribe("backend-a", "sess-1", fake.transport);
        const key = makeSdkSessionKey("backend-a", "sess-1");
        const initialOrderRef = useSdkSessionStore.getState().sessions[key]?.itemOrder;

        fake.emitEvent(
            MSG.SDK_SESSION_EVENT,
            makeEnvelope(5, {
                type: "item.delta",
                turnId: "turn-1",
                itemId: "item-1",
                field: "text",
                delta: " streaming",
            }),
        );

        const afterDeltaOrderRef = useSdkSessionStore.getState().sessions[key]?.itemOrder;
        expect(afterDeltaOrderRef).toBe(initialOrderRef);

        await useSdkSessionStore
            .getState()
            .loadItemDetail(key, fake.transport, "sess-1", "cmd-1", "output");

        const detailReqs = fake.requests.filter((r) => r.type === MSG.SDK_SESSION_ITEM_DETAIL);
        expect(detailReqs).toEqual([
            {
                type: MSG.SDK_SESSION_ITEM_DETAIL,
                payload: {
                    sessionId: "sess-1",
                    itemId: "cmd-1",
                    field: "output",
                    offset: 0,
                    limit: SDK_ITEM_DETAIL_CHUNK_LIMIT,
                },
            },
            {
                type: MSG.SDK_SESSION_ITEM_DETAIL,
                payload: {
                    sessionId: "sess-1",
                    itemId: "cmd-1",
                    field: "output",
                    offset: 8,
                    limit: SDK_ITEM_DETAIL_CHUNK_LIMIT,
                },
            },
        ]);

        const cmdItem = useSdkSessionStore.getState().sessions[key]?.itemsById["cmd-1"];
        expect(cmdItem?.kind).toBe("command_execution");
        if (cmdItem?.kind === "command_execution") {
            expect(cmdItem.output).toBe("CHUNK-1-CHUNK-2");
            expect(cmdItem.outputTruncated).toBe(false);
        }
        expect(useSdkSessionStore.getState().sessions[key]?.itemOrder).toBe(initialOrderRef);

        // clearBackend removes sessions strictly matching backendId and cleans up event listeners.
        await useSdkSessionStore.getState().subscribe("backend-a:extra", "sess-2", fake.transport);
        useSdkSessionStore.getState().clearBackend("backend-a");
        expect(useSdkSessionStore.getState().sessions[key]).toBeUndefined();
        expect(
            useSdkSessionStore.getState().sessions[makeSdkSessionKey("backend-a:extra", "sess-2")],
        ).toBeDefined();
        useSdkSessionStore.getState().clearBackend("backend-a:extra");
        expect(fake.listenerCount()).toBe(0);
    });

    test("a new snapshot's preview does not replace an output already loaded in full", async () => {
        const command = {
            turnId: "turn-1",
            createdAt: "2026-12-29T00:00:02.000Z",
            kind: "command_execution",
            command: "bun test",
        } as const;
        const preview = { outputTruncated: true, outputDeferred: true } as const;
        let snapshots = 0;
        const fake = createFakeTransport((type) => {
            if (type !== MSG.SDK_SESSION_SUBSCRIBE) return { success: true };
            snapshots += 1;
            const isFirst = snapshots === 1;
            return {
                kind: "snapshot",
                snapshot: makeSnapshot({
                    items: [
                        isFirst
                            ? { ...command, id: "seen", status: "completed", output: "one two" }
                            : {
                                  ...command,
                                  id: "seen",
                                  status: "completed",
                                  output: "one",
                                  ...preview,
                              },
                        isFirst
                            ? { ...command, id: "cut-off", status: "running", output: "one two" }
                            : {
                                  ...command,
                                  id: "cut-off",
                                  status: "completed",
                                  output: "one",
                                  ...preview,
                              },
                    ],
                }),
            } satisfies SdkSessionSubscribeResponse;
        });
        const key = makeSdkSessionKey("backend-a", "sess-1");
        await useSdkSessionStore.getState().subscribe("backend-a", "sess-1", fake.transport);
        fake.emitEvent(MSG.SDK_SESSION_RESYNC, { sessionIds: ["sess-1"] });
        await Bun.sleep(0);
        expect(snapshots).toBe(2);

        const items = useSdkSessionStore.getState().sessions[key]?.itemsById;
        expect(items?.seen).toMatchObject({
            output: "one two",
            outputTruncated: false,
            outputDeferred: false,
        });
        expect(items?.["cut-off"]).toMatchObject({ output: "one", ...preview });
        useSdkSessionStore.getState().clearBackend("backend-a");
    });

    test("mirrors backend status transitions on request.opened, request.resolved, turn.completed, merges usage, and prunes empty config values", async () => {
        const fake = createFakeTransport((type) => {
            if (type === MSG.SDK_SESSION_SUBSCRIBE) {
                return {
                    kind: "snapshot",
                    snapshot: makeSnapshot({
                        lastSequence: 4,
                        status: "working",
                        activeTurnId: "turn-1",
                        usage: { inputTokens: 100 },
                    }),
                } satisfies SdkSessionSubscribeResponse;
            }
            return { success: true };
        });

        await useSdkSessionStore.getState().subscribe("local", "sess-1", fake.transport);
        const key = makeSdkSessionKey("local", "sess-1");

        fake.emitEvent(
            MSG.SDK_SESSION_EVENT,
            makeEnvelope(5, { type: "request.opened", request: makeApproval("req-a") }),
        );
        expect(useSdkSessionStore.getState().sessions[key]?.snapshotMeta.state).toBe("attention");

        fake.emitEvent(
            MSG.SDK_SESSION_EVENT,
            makeEnvelope(6, {
                type: "request.resolved",
                requestId: "req-a",
                decision: "allow_once",
            }),
        );
        expect(useSdkSessionStore.getState().sessions[key]?.snapshotMeta.state).toBe("working");

        fake.emitEvent(
            MSG.SDK_SESSION_EVENT,
            makeEnvelope(7, { type: "session.usage", usage: { outputTokens: 50 } }),
        );
        expect(useSdkSessionStore.getState().sessions[key]?.snapshotMeta.usage).toEqual({
            inputTokens: 100,
            outputTokens: 50,
        });

        fake.emitEvent(
            MSG.SDK_SESSION_EVENT,
            makeEnvelope(8, { type: "session.config", config: { effort: "" } }),
        );
        expect(useSdkSessionStore.getState().sessions[key]?.snapshotMeta.effort).toBeUndefined();

        fake.emitEvent(
            MSG.SDK_SESSION_EVENT,
            makeEnvelope(9, {
                type: "turn.completed",
                turnId: "turn-1",
                status: "completed",
                finishedAt: "2026-12-13T00:00:10.000Z",
            }),
        );
        expect(useSdkSessionStore.getState().sessions[key]?.snapshotMeta.state).toBe("idle");
        expect(useSdkSessionStore.getState().sessions[key]?.snapshotMeta.activeTurnId).toBeNull();
    });

    test("ignores stale loadOlderHistory response after same-generation resync snapshot shifts historyCursor", async () => {
        const historyDeferred = createDeferred<SdkSessionHistoryPageResponse>();
        let subscribeCalls = 0;

        const fake = createFakeTransport((type) => {
            if (type === MSG.SDK_SESSION_SUBSCRIBE) {
                subscribeCalls += 1;
                if (subscribeCalls === 1) {
                    return {
                        kind: "snapshot",
                        snapshot: makeSnapshot({
                            generation: "gen-1",
                            lastSequence: 10,
                            hasMoreHistory: true,
                            historyCursor: "50",
                        }),
                    } satisfies SdkSessionSubscribeResponse;
                }
                return {
                    kind: "snapshot",
                    snapshot: makeSnapshot({
                        generation: "gen-1",
                        lastSequence: 20,
                        hasMoreHistory: true,
                        historyCursor: "80",
                        items: [
                            {
                                id: "item-80",
                                turnId: "turn-2",
                                createdAt: "2026-12-13T00:01:00.000Z",
                                kind: "assistant_message",
                                text: "Newer window",
                                streaming: false,
                            },
                        ],
                    }),
                } satisfies SdkSessionSubscribeResponse;
            }
            if (type === MSG.SDK_SESSION_HISTORY_PAGE) {
                return historyDeferred.promise;
            }
            return { success: true };
        });

        await useSdkSessionStore.getState().subscribe("local", "sess-1", fake.transport);
        const key = makeSdkSessionKey("local", "sess-1");

        const staleHistoryPromise = useSdkSessionStore
            .getState()
            .loadOlderHistory(key, fake.transport, "sess-1");

        // Same-generation resync shifts snapshot window to cursor "80".
        fake.emitEvent(MSG.SDK_SESSION_RESYNC, { sessionIds: ["sess-1"] });
        await Promise.resolve();
        await Promise.resolve();

        expect(useSdkSessionStore.getState().sessions[key]?.historyCursor).toBe("80");

        // Now stale history page resolves for cursor "50".
        historyDeferred.resolve({
            items: [
                {
                    id: "item-20",
                    turnId: "turn-0",
                    createdAt: "2026-12-13T00:00:00.000Z",
                    kind: "user_message",
                    text: "Stale item that would cause a gap",
                },
            ],
            nextCursor: "20",
            hasMore: true,
        });
        await staleHistoryPromise;

        const session = useSdkSessionStore.getState().sessions[key];
        expect(session?.historyCursor).toBe("80");
        expect(session?.itemOrder).toEqual(["item-80"]);
    });

    test("keeps truncated prefix intact when live deltas arrive, repositions overlapping items on history page, and orders unsubscribe after in-flight subscribe", async () => {
        const subscribeDeferred = createDeferred<SdkSessionSubscribeResponse>();
        const fake = createFakeTransport((type) => {
            if (type === MSG.SDK_SESSION_SUBSCRIBE) {
                return subscribeDeferred.promise;
            }
            if (type === MSG.SDK_SESSION_HISTORY_PAGE) {
                return {
                    items: [
                        {
                            id: "item-0",
                            turnId: "turn-0",
                            createdAt: "2026-12-13T00:00:00.000Z",
                            kind: "user_message",
                            text: "Older message",
                        },
                        {
                            id: "plan-old",
                            turnId: "turn-0",
                            createdAt: "2026-12-13T00:00:00.500Z",
                            kind: "proposed_plan",
                            markdown: "# Old plan",
                            streaming: false,
                            status: "proposed",
                        },
                    ],
                    nextCursor: null,
                    hasMore: false,
                } satisfies SdkSessionHistoryPageResponse;
            }
            return { success: true };
        });

        const key = makeSdkSessionKey("local", "sess-1");

        // 1. Unsubscribe while subscribe is in flight -> unsubscribe waits for subscribe to settle.
        const sub1 = useSdkSessionStore.getState().subscribe("local", "sess-1", fake.transport);
        useSdkSessionStore.getState().unsubscribe(key, fake.transport, "sess-1");
        expect(fake.requests.filter((r) => r.type === MSG.SDK_SESSION_UNSUBSCRIBE)).toHaveLength(0);

        subscribeDeferred.resolve({
            kind: "snapshot",
            snapshot: makeSnapshot({
                lastSequence: 4,
                hasMoreHistory: true,
                historyCursor: "2",
                items: [
                    {
                        id: "item-1",
                        turnId: "turn-1",
                        createdAt: "2026-12-13T00:00:01.000Z",
                        kind: "assistant_message",
                        text: "TRUNCATED-PREFIX",
                        textTruncated: true,
                        streaming: true,
                    },
                ],
            }),
        });
        await sub1;
        await Promise.resolve();
        await Promise.resolve();
        expect(fake.requests.filter((r) => r.type === MSG.SDK_SESSION_UNSUBSCRIBE)).toHaveLength(1);

        // 2. Re-subscribe cleanly and verify live delta does NOT splice onto truncated prefix.
        await useSdkSessionStore.getState().subscribe("local", "sess-1", fake.transport);
        fake.emitEvent(
            MSG.SDK_SESSION_EVENT,
            makeEnvelope(5, {
                type: "item.delta",
                turnId: "turn-1",
                itemId: "item-1",
                field: "text",
                delta: "LATER-DELTA",
            }),
        );
        const item1 = useSdkSessionStore.getState().sessions[key]?.itemsById["item-1"];
        expect(item1?.kind === "assistant_message" ? item1.text : "").toBe("TRUNCATED-PREFIX");

        // 3. Live upsert of older plan-old appends it at tail; history page repositions it while keeping live "rejected" status.
        fake.emitEvent(
            MSG.SDK_SESSION_EVENT,
            makeEnvelope(6, {
                type: "item.upsert",
                item: {
                    id: "plan-old",
                    turnId: "turn-0",
                    createdAt: "2026-12-13T00:00:00.500Z",
                    kind: "proposed_plan",
                    markdown: "# Old plan",
                    streaming: false,
                    status: "rejected",
                },
            }),
        );
        expect(useSdkSessionStore.getState().sessions[key]?.itemOrder).toEqual([
            "item-1",
            "plan-old",
        ]);

        await useSdkSessionStore.getState().loadOlderHistory(key, fake.transport, "sess-1");
        const afterPage = useSdkSessionStore.getState().sessions[key];
        expect(afterPage?.itemOrder).toEqual(["item-0", "plan-old", "item-1"]);
        const planOld = afterPage?.itemsById["plan-old"];
        expect(planOld?.kind === "proposed_plan" ? planOld.status : "").toBe("rejected");
    });
});

describe("read-only transcripts", () => {
    const transcriptSnapshot = () =>
        makeSnapshot({
            generation: SDK_TRANSCRIPT_GENERATION,
            lastSequence: 0,
            status: "idle",
            activeTurnId: null,
            turns: [
                { turnId: "turn-1", status: "interrupted", startedAt: "2026-12-13T00:00:00.000Z" },
            ],
            items: [
                {
                    id: "old-1",
                    turnId: "turn-1",
                    createdAt: "2026-12-13T00:00:01.000Z",
                    kind: "assistant_message",
                    text: "Earlier reply",
                    streaming: false,
                },
            ],
        });

    test("loadTranscript applies the persisted snapshot without subscribing", async () => {
        const fake = createFakeTransport((type) => {
            if (type === MSG.SDK_SESSION_TRANSCRIPT) return { snapshot: transcriptSnapshot() };
            throw new Error(`unexpected ${type}`);
        });
        await useSdkSessionStore.getState().loadTranscript("b1", "sess-1", fake.transport);
        const session = useSdkSessionStore.getState().sessions[makeSdkSessionKey("b1", "sess-1")];
        expect(session?.connectionState).toBe("ready");
        expect(session?.generation).toBe(SDK_TRANSCRIPT_GENERATION);
        expect(session?.itemOrder).toEqual(["old-1"]);
        expect(fake.requests.map((r) => r.type)).toEqual([MSG.SDK_SESSION_TRANSCRIPT]);
        expect(fake.listenerCount()).toBe(0);
    });

    test("a transcript that resolves after subscribe never replaces the live state", async () => {
        const transcript = createDeferred<unknown>();
        const fake = createFakeTransport((type) => {
            if (type === MSG.SDK_SESSION_TRANSCRIPT) return transcript.promise;
            if (type === MSG.SDK_SESSION_SUBSCRIBE) {
                return {
                    kind: "snapshot",
                    snapshot: makeSnapshot(),
                } satisfies SdkSessionSubscribeResponse;
            }
            return undefined;
        });
        const loading = useSdkSessionStore
            .getState()
            .loadTranscript("b1", "sess-1", fake.transport);
        await useSdkSessionStore.getState().subscribe("b1", "sess-1", fake.transport);
        transcript.resolve({ snapshot: transcriptSnapshot() });
        await loading;
        const session = useSdkSessionStore.getState().sessions[makeSdkSessionKey("b1", "sess-1")];
        expect(session?.generation).toBe("gen-1");
        expect(session?.itemOrder).toEqual(["item-1"]);
    });

    test("subscribing over a transcript asks for a full snapshot", async () => {
        const fake = createFakeTransport((type) => {
            if (type === MSG.SDK_SESSION_TRANSCRIPT) return { snapshot: transcriptSnapshot() };
            if (type === MSG.SDK_SESSION_SUBSCRIBE) {
                return {
                    kind: "snapshot",
                    snapshot: makeSnapshot(),
                } satisfies SdkSessionSubscribeResponse;
            }
            return undefined;
        });
        await useSdkSessionStore.getState().loadTranscript("b1", "sess-1", fake.transport);
        await useSdkSessionStore.getState().subscribe("b1", "sess-1", fake.transport);
        const subscribe = fake.requests.find((r) => r.type === MSG.SDK_SESSION_SUBSCRIBE);
        expect(subscribe?.payload).toEqual({
            sessionId: "sess-1",
        } satisfies SdkSessionSubscribePayload);
    });

    test("a failed transcript load reports an error", async () => {
        const fake = createFakeTransport(() => {
            throw new Error("SDK session not found: sess-1");
        });
        await useSdkSessionStore.getState().loadTranscript("b1", "sess-1", fake.transport);
        const session = useSdkSessionStore.getState().sessions[makeSdkSessionKey("b1", "sess-1")];
        expect(session?.connectionState).toBe("error");
        expect(session?.error).toContain("not found");
    });
});

describe("prompt images", () => {
    test("sendPrompt forwards attachment ids only when there are some", async () => {
        const fake = createFakeTransport(() => ({ success: true }));
        const store = useSdkSessionStore.getState();
        await store.sendPrompt(fake.transport, "sess-1", "", ["pending-a", "pending-b"]);
        await store.sendPrompt(fake.transport, "sess-1", "plain", []);
        await store.sendPrompt(fake.transport, "sess-1", "plain");
        expect(fake.requests).toEqual([
            {
                type: MSG.SDK_SESSION_PROMPT,
                payload: { sessionId: "sess-1", text: "", attachments: ["pending-a", "pending-b"] },
            },
            { type: MSG.SDK_SESSION_PROMPT, payload: { sessionId: "sess-1", text: "plain" } },
            { type: MSG.SDK_SESSION_PROMPT, payload: { sessionId: "sess-1", text: "plain" } },
        ]);
    });

    test("the snapshot's imageInput reaches the session meta", async () => {
        for (const [sessionId, imageInput] of [
            ["sess-img", true],
            ["sess-noimg", undefined],
        ] as const) {
            const fake = createFakeTransport((type) => {
                if (type === MSG.SDK_SESSION_TRANSCRIPT) {
                    return {
                        snapshot: makeSnapshot({
                            sessionId,
                            generation: SDK_TRANSCRIPT_GENERATION,
                            lastSequence: 0,
                            ...(imageInput ? { imageInput } : {}),
                        }),
                    };
                }
                throw new Error(`unexpected ${type}`);
            });
            await useSdkSessionStore.getState().loadTranscript("b1", sessionId, fake.transport);
            const session =
                useSdkSessionStore.getState().sessions[makeSdkSessionKey("b1", sessionId)];
            expect(session?.snapshotMeta.imageInput).toBe(imageInput);
        }
    });
});

describe("queued prompts and reconciliation", () => {
    test("preserves session state on unknown stream event types", async () => {
        const fake = createFakeTransport((type) => {
            if (type === MSG.SDK_SESSION_SUBSCRIBE) {
                return { kind: "snapshot", snapshot: makeSnapshot({ lastSequence: 1 }) };
            }
            return undefined;
        });
        await useSdkSessionStore.getState().subscribe("b1", "sess-1", fake.transport);
        fake.emitEvent(MSG.SDK_SESSION_EVENT, {
            sessionId: "sess-1",
            generation: "gen-1",
            sequence: 2,
            timestamp: "2026-12-21T00:00:01.000Z",
            event: { type: "future.unknown.event" } as unknown as SdkStreamEnvelope["event"],
        });
        const session = useSdkSessionStore.getState().sessions[makeSdkSessionKey("b1", "sess-1")];
        expect(session).toBeDefined();
        expect(session?.lastSequence).toBe(2);
    });

    test("reconciles optimistic queued rows across event-first, reply-first, and drained-before-reply races", async () => {
        let resolveSend!: (val: unknown) => void;
        const fake = createFakeTransport((type) => {
            if (type === MSG.SDK_SESSION_SUBSCRIBE) {
                return {
                    kind: "snapshot",
                    snapshot: makeSnapshot({
                        status: "working",
                        activeTurnId: "t1",
                        activeSteering: true,
                    }),
                };
            }
            if (type === MSG.SDK_SESSION_PROMPT) {
                return new Promise((resolve) => {
                    resolveSend = resolve;
                });
            }
            return { success: true };
        });
        const key = makeSdkSessionKey("b1", "sess-1");
        await useSdkSessionStore.getState().subscribe("b1", "sess-1", fake.transport);
        expect(useSdkSessionStore.getState().sessions[key]?.snapshotMeta.activeSteering).toBe(true);

        // 1. Reply-first: optimistic row stays until queue-changed catches up to ackRevision
        const p1 = useSdkSessionStore
            .getState()
            .sendPrompt(fake.transport, "sess-1", "reply first", [], {
                sessionKey: key,
                clientMessageId: "cm_reply_first",
            });
        expect(useSdkSessionStore.getState().sessions[key]?.optimisticQueuedPrompts).toHaveLength(
            1,
        );
        resolveSend({
            success: true,
            disposition: "queued",
            queuedPromptId: "q1",
            queueRevision: 1,
        });
        await p1;
        expect(useSdkSessionStore.getState().sessions[key]?.optimisticQueuedPrompts).toHaveLength(
            1,
        );

        fake.emitEvent(MSG.SDK_SESSION_QUEUE_CHANGED, {
            sessionId: "sess-1",
            generation: "gen-1",
            revision: 1,
            queueHeld: false,
            activeSteering: true,
            queuedPrompts: [
                {
                    id: "q1",
                    revision: 1,
                    text: "reply first",
                    createdAt: "2026-12-21T00:00:01.000Z",
                    clientMessageId: "cm_reply_first",
                },
            ],
        });
        expect(useSdkSessionStore.getState().sessions[key]?.optimisticQueuedPrompts).toHaveLength(
            0,
        );
        expect(useSdkSessionStore.getState().sessions[key]?.queuedPrompts).toHaveLength(1);

        // 2. Drained-before-reply: queue revision already advanced past ackRevision -> no ghost
        const p2 = useSdkSessionStore
            .getState()
            .sendPrompt(fake.transport, "sess-1", "fast drain", [], {
                sessionKey: key,
                clientMessageId: "cm_fast_drain",
            });
        fake.emitEvent(MSG.SDK_SESSION_QUEUE_CHANGED, {
            sessionId: "sess-1",
            generation: "gen-1",
            revision: 3,
            queueHeld: false,
            activeSteering: true,
            queuedPrompts: [],
        });
        resolveSend({
            success: true,
            disposition: "queued",
            queuedPromptId: "q2",
            queueRevision: 2,
        });
        await p2;
        expect(useSdkSessionStore.getState().sessions[key]?.optimisticQueuedPrompts).toHaveLength(
            0,
        );
    });

    test("a review that starts while a subscribe is in flight turns steering off, then on again", async () => {
        const subscribed = Promise.withResolvers<unknown>();
        const fake = createFakeTransport((type) =>
            type === MSG.SDK_SESSION_SUBSCRIBE ? subscribed.promise : { success: true },
        );
        const key = makeSdkSessionKey("b1", "sess-1");
        const steering = () =>
            useSdkSessionStore.getState().sessions[key]?.snapshotMeta.activeSteering;
        const queueChanged = (revision: number, activeSteering: boolean) =>
            fake.emitEvent(MSG.SDK_SESSION_QUEUE_CHANGED, {
                sessionId: "sess-1",
                generation: "gen-1",
                revision,
                queueHeld: false,
                queuedPrompts: [],
                ...(activeSteering ? { activeSteering: true } : {}),
            });

        const subscribing = useSdkSessionStore.getState().subscribe("b1", "sess-1", fake.transport);
        queueChanged(1, false);
        // Built before the review started, delivered after.
        subscribed.resolve({ kind: "snapshot", snapshot: makeSnapshot({ activeSteering: true }) });
        await subscribing;
        expect(steering()).toBeUndefined();
        queueChanged(2, true);
        expect(steering()).toBe(true);
    });

    test("keeps queuedEditsBySession independent from draftsBySession", () => {
        const key = makeSdkSessionKey("b1", "sess-edit");
        const store = useSdkSessionStore.getState();
        store.setDraft(key, "normal draft");
        store.beginQueuedEdit(key, {
            id: "q1",
            revision: 1,
            text: "queued original",
            createdAt: "2026-12-21T00:00:00.000Z",
        });
        store.updateQueuedEditText(key, "queued modified");
        expect(useSdkSessionStore.getState().draftsBySession[key]).toBe("normal draft");
        expect(useSdkSessionStore.getState().queuedEditsBySession[key]?.text).toBe(
            "queued modified",
        );
        store.cancelQueuedEdit(key);
        expect(useSdkSessionStore.getState().queuedEditsBySession[key]).toBeUndefined();
        expect(useSdkSessionStore.getState().draftsBySession[key]).toBe("normal draft");
    });

    test("uses unique monotonic editRevision across cancel/reopen and preserves newer attachment removals on reconcile", () => {
        const key = makeSdkSessionKey("b1", "sess-edit-id");
        const store = useSdkSessionStore.getState();
        const prompt = {
            id: "q1",
            revision: 1,
            text: "orig",
            createdAt: "2026-12-21T00:00:00.000Z",
            attachments: [
                { id: "att-1", name: "a.png", mimeType: "image/png", sizeBytes: 100 },
                { id: "att-2", name: "b.png", mimeType: "image/png", sizeBytes: 100 },
            ],
        };

        // First edit session
        store.beginQueuedEdit(key, prompt);
        store.updateQueuedEditText(key, "edit 1");
        const firstRev = useSdkSessionStore.getState().queuedEditsBySession[key]?.editRevision ?? 0;

        // Cancel and reopen the same row with the same number of changes -> must NOT reuse firstRev
        store.cancelQueuedEdit(key);
        store.beginQueuedEdit(key, prompt);
        store.updateQueuedEditText(key, "edit 2");
        const secondRev =
            useSdkSessionStore.getState().queuedEditsBySession[key]?.editRevision ?? 0;
        expect(secondRev).toBeGreaterThan(firstRev);

        // Late reply from first save must NOT clear the second edit session
        store.clearQueuedEditIfMatch(key, "q1", firstRev);
        expect(useSdkSessionStore.getState().queuedEditsBySession[key]?.text).toBe("edit 2");

        // User removes att-1 before a late reconcile arrives with both att-1 and att-2 + new att-3
        store.removeQueuedEditAttachment(key, "att-1");
        store.reconcileQueuedEdit(key, {
            ...prompt,
            revision: 2,
            text: "edit 1",
            attachments: [
                ...(prompt.attachments ?? []),
                { id: "att-3", name: "c.png", mimeType: "image/png", sizeBytes: 100 },
            ],
        });
        const reconciled = useSdkSessionStore.getState().queuedEditsBySession[key];
        expect(reconciled?.promptRevision).toBe(2);
        expect(reconciled?.text).toBe("edit 2");
        expect(reconciled?.existingAttachments.map((a) => a.id)).toEqual(["att-2", "att-3"]);
    });
});

describe("agent commands", () => {
    const key = makeSdkSessionKey("b1", "sess-1");
    const compact: SdkCommand = { name: "compact", description: "Shrink", kind: "command" };
    const unslop: SdkCommand = { name: "unslop", description: "", kind: "skill" };
    const entry = () => useSdkSessionStore.getState().commandsBySession[key];

    /** Every command request waits for its answer, in the order they were sent. */
    function commandsTransport() {
        const answers: ReturnType<typeof createDeferred<SdkSessionCommandsResponse>>[] = [];
        const fake = createFakeTransport(() => {
            const answer = createDeferred<SdkSessionCommandsResponse>();
            answers.push(answer);
            return answer.promise;
        });
        const load = () =>
            useSdkSessionStore.getState().loadCommands(key, fake.transport, "sess-1");
        return { ...fake, answers, load };
    }

    afterEach(() => {
        useSdkSessionStore.getState().clearBackend("b1");
    });

    test("the first load shows loading, then the list", async () => {
        const { requests, answers, load } = commandsTransport();
        const loading = load();
        expect(entry()).toEqual({ status: "loading", commands: [] });
        expect(requests).toEqual([
            { type: MSG.SDK_SESSION_COMMANDS, payload: { sessionId: "sess-1" } },
        ]);
        answers[0]?.resolve({ commands: [compact] });
        await loading;
        expect(entry()).toEqual({ status: "ready", commands: [compact] });
    });

    test("a later load keeps the old list until the new one arrives", async () => {
        const { answers, load } = commandsTransport();
        const first = load();
        answers[0]?.resolve({ commands: [compact] });
        await first;
        const second = load();
        expect(entry()?.commands).toEqual([compact]);
        answers[1]?.resolve({ commands: [compact, unslop] });
        await second;
        expect(entry()).toEqual({ status: "ready", commands: [compact, unslop] });
    });

    test("two loads at once send one request, and both wait for it", async () => {
        const { requests, answers, load } = commandsTransport();
        const seen: Array<string | undefined> = [];
        const both = [load(), load()].map((loading) =>
            loading.then(() => seen.push(entry()?.status)),
        );
        expect(requests).toHaveLength(1);
        await Bun.sleep(0);
        expect(seen).toEqual([]);
        answers[0]?.resolve({ commands: [compact] });
        await Promise.all(both);
        expect(seen).toEqual(["ready", "ready"]);
    });

    test("a failed load offers nothing, also when an older list was known", async () => {
        const { answers, load } = commandsTransport();
        const first = load();
        answers[0]?.reject(new Error("Unknown message type"));
        await first;
        expect(entry()).toEqual({ status: "failed", commands: [] });

        const second = load();
        answers[1]?.resolve({ commands: [compact] });
        await second;
        const third = load();
        answers[2]?.reject(new Error("SDK session not found"));
        await third;
        expect(entry()).toEqual({ status: "failed", commands: [] });
    });

    test("forgetSession and clearBackend drop the list and ignore a late answer", async () => {
        const drops = [
            () => useSdkSessionStore.getState().forgetSession("b1", "sess-1"),
            () => useSdkSessionStore.getState().clearBackend("b1"),
        ];
        for (const drop of drops) {
            const { requests, answers, load } = commandsTransport();
            const old = load();
            drop();
            expect(entry()).toBeUndefined();

            // The session is opened again before the old answer lands.
            const fresh = load();
            expect(requests).toHaveLength(2);
            answers[0]?.resolve({ commands: [unslop] });
            await old;
            expect(entry()).toEqual({ status: "loading", commands: [] });
            answers[1]?.resolve({ commands: [compact] });
            await fresh;
            expect(entry()?.commands).toEqual([compact]);

            const late = load();
            drop();
            answers[2]?.reject(new Error("closed"));
            await late;
            expect(entry()).toBeUndefined();
        }
    });
});

describe("a draft being sent, and file paths added to it", () => {
    const KEY = "b1:paths";
    const store = () => useSdkSessionStore.getState();
    const draft = () => store().draftsBySession[KEY];
    const send = () => {
        store().setDraft(KEY, "Hello");
        return store().beginSubmit(KEY, { text: "Hello", imageIds: [], attachmentIds: [] });
    };

    afterEach(() =>
        useSdkSessionStore.setState({
            draftsBySession: {},
            draftRevisionsBySession: {},
            submittedBySession: {},
        }),
    );

    test("go in at once when nothing is being sent", () => {
        store().addPathsToDraft(KEY, "/a");
        store().addPathsToDraft(KEY, "/b");
        expect(draft()).toBe("/a /b ");
    });

    test("wait while the draft is being sent, and are the next one's then", () => {
        const id = send();
        store().addPathsToDraft(KEY, "/a");
        store().addPathsToDraft(KEY, "/b");
        expect(draft()).toBe("Hello");
        store().setDraft(KEY, "");
        store().endSubmit(KEY, id, "taken");
        expect(draft()).toBe("/a /b ");
    });

    test("join the text that couldn't be sent", () => {
        const id = send();
        store().addPathsToDraft(KEY, "/a");
        store().endSubmit(KEY, id, "failed");
        expect(draft()).toBe("Hello /a ");
        store().addPathsToDraft(KEY, "/b");
        expect(draft()).toBe("Hello /a /b ");
    });

    test("are in the draft again when the app closed before the answer", () => {
        send();
        store().addPathsToDraft(KEY, "/a");
        const { draftsBySession: drafts, submittedBySession: submitted } = store();
        useSdkSessionStore.setState({ draftsBySession: {}, submittedBySession: {} });
        store().restoreDrafts({ drafts, queuedEdits: {}, submitted });
        expect(draft()).toBe("Hello /a ");
        expect(draftAfterSent(draft() ?? "", store().submittedBySession[KEY])).toBe("/a ");
    });

    test("a message sent again after a lost answer is still the same one", () => {
        const id = send();
        store().endSubmit(KEY, id, "unknown");
        expect(send()).toBe(id);
        store().endSubmit(KEY, id, "failed");
        const next = send();
        expect(next).not.toBe(id);
        store().endSubmit(KEY, next, "unknown");
        const other = { text: "Other", imageIds: [], attachmentIds: [] };
        expect(store().beginSubmit(KEY, other)).not.toBe(next);
    });

    test("are what stays when a lost answer turns out to be a yes", () => {
        const id = send();
        store().addPathsToDraft(KEY, "/a");
        store().endSubmit(KEY, id, "unknown");
        expect(draft()).toBe("Hello /a ");
        const sent = store().submittedBySession[KEY];
        expect(draftAfterSent(draft() ?? "", sent)).toBe("/a ");
        expect(draftAfterSent("Hello", sent)).toBe("");
        expect(draftAfterSent("Hello there", sent)).toBeNull();
        store().setDraft(KEY, "/a ");
        store().endSubmit(KEY, id, "taken");
        expect(draft()).toBe("/a ");
    });
});

test("a draft keeps only what was typed while its message went out", () => {
    expect(draftTypedSince("first", "first")).toBe("");
    expect(draftTypedSince("first second", "first")).toBe("second");
    expect(draftTypedSince("other", "first")).toBeNull();
    // Only an image went out.
    expect(draftTypedSince("typed since", "")).toBeNull();
});

test("a message that arrived leaves what was typed since, or a text that was changed", () => {
    const sent: SdkSubmittedDraft = {
        clientMessageId: "cm_1",
        text: "Hello",
        imageIds: [],
        attachmentIds: [],
        afterItemId: null,
        answer: "unknown",
    };
    expect(textAfterArrival("Hello", sent)).toBe("");
    expect(textAfterArrival("Hello /a", { ...sent, laterPaths: "/a" })).toBe("/a ");
    expect(textAfterArrival(" \nHello again", sent)).toBe("again");
    expect(textAfterArrival("Say hello", sent)).toBe("Say hello");
});

describe("open key requests", () => {
    const KEY = makeSdkSessionKey("local", "sess-1");

    function secretRequest(overrides?: Partial<SdkSecretRequestItem>): SdkSecretRequestItem {
        return {
            id: "secret-1",
            turnId: "turn-1",
            createdAt: "2026-12-13T00:00:02.000Z",
            kind: "secret_request",
            label: "OPENAI_API_KEY",
            reason: "To run the test.",
            status: "pending",
            ...overrides,
        };
    }

    async function subscribed(
        snapshot: Partial<SdkSessionSnapshot>,
        answer: (type: string) => unknown = () => ({ success: true }),
    ) {
        const fake = createFakeTransport((type) =>
            type === MSG.SDK_SESSION_SUBSCRIBE
                ? ({
                      kind: "snapshot",
                      snapshot: makeSnapshot(snapshot),
                  } satisfies SdkSessionSubscribeResponse)
                : answer(type),
        );
        await useSdkSessionStore.getState().subscribe("local", "sess-1", fake.transport);
        let sequence = snapshot.lastSequence ?? 4;
        return {
            ...fake,
            upsert(item: SdkTurnItem) {
                sequence += 1;
                fake.emitEvent(
                    MSG.SDK_SESSION_EVENT,
                    makeEnvelope(sequence, { type: "item.upsert", item }),
                );
            },
        };
    }

    const open = () => useSdkSessionStore.getState().sessions[KEY]?.openSecretRequests;
    const openIds = () => open()?.map(({ id }) => id);

    test("come from the snapshot, even when the item isn't loaded", async () => {
        await subscribed({ openSecretRequests: [secretRequest()] });
        expect(open()).toEqual([secretRequest()]);
    });

    test("are none for a backend that doesn't send them", async () => {
        await subscribed({});
        expect(open()).toEqual([]);
    });

    test("follow the item: pending is added once, saved is removed, unconfirmed is back", async () => {
        const { upsert } = await subscribed({});
        upsert(secretRequest());
        upsert(secretRequest({ reason: "To run the test again." }));
        expect(open()).toEqual([secretRequest({ reason: "To run the test again." })]);

        upsert(secretRequest({ status: "saved", delivery: "sending" }));
        expect(open()).toEqual([]);

        const unconfirmed = secretRequest({ status: "saved", delivery: "unconfirmed" });
        upsert(unconfirmed);
        expect(open()).toEqual([unconfirmed]);
    });

    test("stay oldest first when an older one comes back", async () => {
        const { upsert } = await subscribed({});
        const older = secretRequest({ id: "older", createdAt: "2026-12-13T00:00:01.000Z" });
        upsert({ ...older, status: "saved", delivery: "sending" });
        upsert(secretRequest({ id: "newer", createdAt: "2026-12-13T00:00:09.000Z" }));
        upsert({ ...older, status: "saved", delivery: "unconfirmed" });
        expect(openIds()).toEqual(["older", "newer"]);
    });

    test("keep the same list while other items change", async () => {
        const { upsert } = await subscribed({ openSecretRequests: [secretRequest()] });
        const before = open();
        upsert({
            id: "u-9",
            turnId: "turn-1",
            createdAt: "2026-12-13T00:00:09.000Z",
            kind: "user_message",
            text: "Go on",
        });
        expect(open()).toBe(before);
    });

    test("a new snapshot replaces them", async () => {
        const snapshots = [
            makeSnapshot({ openSecretRequests: [secretRequest()] }),
            makeSnapshot({
                generation: "gen-2",
                openSecretRequests: [secretRequest({ id: "secret-2" })],
            }),
        ];
        const fake = createFakeTransport(() => ({ kind: "snapshot", snapshot: snapshots.shift() }));
        await useSdkSessionStore.getState().subscribe("local", "sess-1", fake.transport);
        expect(openIds()).toEqual(["secret-1"]);
        fake.emitEvent(MSG.SDK_SESSION_RESYNC, { sessionIds: ["sess-1"] });
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(openIds()).toEqual(["secret-2"]);
    });

    test("older history that holds an open one doesn't add it again", async () => {
        const { transport } = await subscribed(
            {
                openSecretRequests: [secretRequest()],
                hasMoreHistory: true,
                historyCursor: "1",
            },
            () =>
                ({
                    items: [secretRequest()],
                    nextCursor: null,
                    hasMore: false,
                }) satisfies SdkSessionHistoryPageResponse,
        );
        await useSdkSessionStore.getState().loadOlderHistory(KEY, transport, "sess-1");
        const session = useSdkSessionStore.getState().sessions[KEY];
        expect(session?.itemOrder).toEqual(["secret-1", "item-1"]);
        expect(openIds()).toEqual(["secret-1"]);
    });

    test("an answer goes out as it is, stays out of the store, and a refusal is passed on", async () => {
        const { transport, requests } = await subscribed(
            { openSecretRequests: [secretRequest()] },
            () => {
                throw new Error("This request was already answered.");
            },
        );
        const payload = {
            sessionId: "sess-1",
            requestId: "secret-1",
            reply: { type: "save" as const, values: { value: "made-up-value" } },
        };
        const before = useSdkSessionStore.getState();
        const refusal = await before
            .answerSecretRequest(transport, payload)
            .catch((error: unknown) => error);
        expect(refusal).toEqual(new Error("This request was already answered."));
        expect(requests.at(-1)).toEqual({ type: MSG.SDK_SESSION_ANSWER_SECRET, payload });
        expect(useSdkSessionStore.getState()).toBe(before);
    });
});
