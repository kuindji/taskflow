import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import {
    MSG,
    SDK_MAX_QUEUED_PROMPTS,
    type SdkMessageSender,
    type SdkQueuedPrompt,
    type SdkSessionQueueChangedEvent,
    type SdkStreamEvent,
    type SdkUserMessageItem,
    type SessionOwnerRef,
    type SessionStatusEvent,
    type WsEvent,
} from "@taskflow/shared";
import { deferred } from "../../../../tests/deferred";
import { TaskStore } from "../../task-store";
import { TrayStateTracker } from "../../tray-state-tracker";
import { KeyedQueue } from "../../keyed-queue";
import type { ClientContext } from "../../../ws/router";
import { createMobileBroadcastFilter, createMobileWsGuard } from "../../../ws/mobile-policy";
import { readSenderLine, withSenderLine } from "../agent-message";
import { SdkSessionManager, SendCutOffError } from "../sdk-session-manager";
import {
    SdkDefinitivePreDeliveryError,
    SdkSteerUnsupportedError,
    type SdkPromptImage,
} from "../types";
import { QueueFakeHandle } from "./queue-fake-handle";

async function expectRejects(promise: Promise<unknown>, substr: string): Promise<void> {
    let caught: unknown;
    try {
        await promise;
    } catch (err) {
        caught = err;
    }
    expect(caught).toBeInstanceOf(Error);
    expect((caught as Error).message).toContain(substr);
}

describe("SdkSessionManager queued prompts and steering", () => {
    let tempDir: string;
    let taskStore: TaskStore;
    let queue: KeyedQueue;
    let owners: Map<string, SessionOwnerRef>;
    let clientEvents: Array<{ clientId: string; event: WsEvent }>;
    let broadcasts: WsEvent[];
    let manager: SdkSessionManager;
    let resolvedDiskImages: Map<string, SdkPromptImage>;
    let discardedClaimedIds: string[];
    let imagesReady: Promise<void>;
    let userMessages: string[];
    let filesRead: string[];

    beforeEach(async () => {
        tempDir = await mkdtemp(join(tmpdir(), "sdk-queue-test-"));
        taskStore = new TaskStore({
            projectsFile: join(tempDir, "projects.json"),
            tasksDir: join(tempDir, "tasks"),
            archiveDir: join(tempDir, "archive"),
            taskLogsDir: join(tempDir, "task-logs"),
            sessionLogsDir: join(tempDir, "session-logs"),
            masterSessionsFile: join(tempDir, "master-sessions.json"),
        });
        await taskStore.init();
        queue = new KeyedQueue();
        owners = new Map();
        clientEvents = [];
        broadcasts = [];
        resolvedDiskImages = new Map();
        discardedClaimedIds = [];
        imagesReady = Promise.resolve();
        userMessages = [];
        filesRead = [];

        manager = new SdkSessionManager({
            taskStore,
            trayStateTracker: new TrayStateTracker(),
            broadcast: (event) => broadcasts.push(event),
            sendToClient: (clientId, event) => {
                clientEvents.push({ clientId, event });
                return true;
            },
            sessionQueue: queue,
            getLiveOrStartingOwner: (sessionId) => owners.get(sessionId) ?? null,
            onUserMessage: (_sessionId, text) => userMessages.push(text),
            onFileRead: (sessionId, path) => filesRead.push(`${sessionId}:${path}`),
            claimAttachments: async (_sessionId, ids, budget) => {
                const existingCount = budget?.existingCount ?? 0;
                const existingBytes = budget?.existingBytes ?? 0;
                if (existingCount + ids.length > 10) throw new Error("Too many attachments");
                let total = existingBytes;
                const claimed: SdkPromptImage[] = [];
                for (const id of ids) {
                    const attId = `att-${id.replace(/^pending-/, "")}`;
                    if (budget?.existingIds?.has(attId)) throw new Error("Duplicate attachment");
                    const img: SdkPromptImage = {
                        id: attId,
                        name: `${attId}.png`,
                        mimeType: "image/png",
                        sizeBytes: 1024,
                        file: `/media/${attId}.png`,
                    };
                    total += img.sizeBytes;
                    if (total > 20 * 1024 * 1024) throw new Error("Attachments are too large");
                    resolvedDiskImages.set(attId, img);
                    claimed.push(img);
                }
                return claimed;
            },
            resolveClaimedAttachments: async (_sessionId, ids) => {
                await imagesReady;
                return ids.map((id) => {
                    const img = resolvedDiskImages.get(id);
                    if (!img) throw new Error(`Attachment not found: ${id}`);
                    return img;
                });
            },
            discardClaimedAttachments: async (_sessionId, ids) => {
                for (const id of ids) {
                    discardedClaimedIds.push(id);
                    resolvedDiskImages.delete(id);
                }
            },
        });
    });

    afterEach(async () => {
        await queue.drain();
        await rm(tempDir, { recursive: true, force: true });
    });

    function startSession(sessionId: string, opts?: { activeSteering?: boolean }) {
        owners.set(sessionId, { taskId: "task-1" });
        const handle = new QueueFakeHandle();
        handle.activeSteering = opts?.activeSteering === true;
        const reg = manager.registerLiveSession({
            sessionId,
            agentType: "claude",
            handle,
        });
        return { handle, reg };
    }

    function queueEventsFor(clientId: string): SdkSessionQueueChangedEvent[] {
        return clientEvents
            .filter(
                (e) => e.clientId === clientId && e.event.type === MSG.SDK_SESSION_QUEUE_CHANGED,
            )
            .map((e) => e.event.payload as SdkSessionQueueChangedEvent);
    }

    test("reports a file read once it has completed, not while it runs or when it failed", () => {
        const { reg } = startSession("s-read");
        const read = (id: string, status: "running" | "completed" | "failed") =>
            reg.onEvent({
                type: "item.upsert",
                item: {
                    id,
                    turnId: "t1",
                    createdAt: new Date().toISOString(),
                    kind: "file_read",
                    path: `/tmp/${id}.png`,
                    status,
                },
            });
        read("a", "running");
        read("b", "failed");
        expect(filesRead).toEqual([]);
        read("a", "completed");
        expect(filesRead).toEqual(["s-read:/tmp/a.png"]);
    });

    test("enqueues follow-ups while running, broadcasts SDK_SESSION_QUEUE_CHANGED, and auto-drains on turn.completed", async () => {
        const { handle, reg } = startSession("s-1");
        await manager.subscribe("c1", "s-1");

        const first = await manager.sendPrompt("s-1", "turn one");
        expect(first.disposition).toBe("started");
        reg.onEvent({ type: "turn.started", turnId: "t1", startedAt: new Date().toISOString() });

        const second = await manager.sendPrompt("s-1", "follow up", undefined, {
            clientMessageId: "client-msg-01",
        });
        expect(second.disposition).toBe("queued");
        expect(second.queuedPromptId).toBeDefined();
        expect(handle.prompts).toHaveLength(1);

        const qEvents = queueEventsFor("c1");
        expect(qEvents).toHaveLength(1);
        expect(qEvents[0].queuedPrompts).toHaveLength(1);
        expect(qEvents[0].queuedPrompts[0].text).toBe("follow up");
        expect(qEvents[0].queuedPrompts[0].clientMessageId).toBe("client-msg-01");
        expect(qEvents[0].queueHeld).toBe(false);

        // Complete turn 1 -> turn 2 should auto-drain
        reg.onEvent({
            type: "turn.completed",
            turnId: "t1",
            status: "completed",
            finishedAt: new Date().toISOString(),
        });
        await Bun.sleep(15);
        await queue.drain();

        expect(handle.prompts.map((p) => p.text)).toEqual(["turn one", "follow up"]);
        const latest = queueEventsFor("c1").at(-1);
        expect(latest?.queuedPrompts).toEqual([]);
        expect(latest?.queueHeld).toBe(false);
    });

    test("interrupt pauses the queue instead of wiping it and holds prompts arriving during Stop", async () => {
        const { handle, reg } = startSession("s-stop");
        await manager.subscribe("c1", "s-stop");

        await manager.sendPrompt("s-stop", "first");
        reg.onEvent({ type: "turn.started", turnId: "t1", startedAt: new Date().toISOString() });
        await manager.sendPrompt("s-stop", "queued before stop");

        let releaseInterrupt!: () => void;
        handle.interruptImpl = () =>
            new Promise<void>((resolve) => {
                releaseInterrupt = resolve;
            });

        const stopPromise = manager.interrupt("s-stop", { force: false });
        // Send another prompt while interrupt is still in flight
        const duringStop = await manager.sendPrompt("s-stop", "sent during stop");
        expect(duringStop.disposition).toBe("queued");

        releaseInterrupt();
        await stopPromise;

        // Even if turn 1 completes normally while racing stop, queue stays held
        reg.onEvent({
            type: "turn.completed",
            turnId: "t1",
            status: "completed",
            finishedAt: new Date().toISOString(),
        });
        await Bun.sleep(15);

        expect(handle.prompts).toHaveLength(1);
        const snap = await manager.subscribe("c2", "s-stop");
        expect(snap.kind).toBe("snapshot");
        if (snap.kind === "snapshot") {
            expect(snap.snapshot.queueHeld).toBe(true);
            expect(snap.snapshot.queuedPrompts?.map((p) => p.text)).toEqual([
                "queued before stop",
                "sent during stop",
            ]);
        }

        // Resuming starts the head prompt; fake handle emits turn.started so the second stays queued
        handle.sendImpl = async (text, images) => {
            handle.prompts.push({ text, images });
            reg.onEvent({
                type: "turn.started",
                turnId: `t-${handle.prompts.length}`,
                startedAt: new Date().toISOString(),
            });
        };
        await manager.resumeQueue("s-stop");
        expect(handle.prompts.map((p) => p.text)).toEqual(["first", "queued before stop"]);
    });

    describe("a steer the agent hasn't read", () => {
        const STEER: SdkUserMessageItem = {
            id: "u2",
            turnId: "t1",
            createdAt: "2026-01-01T00:00:00.000Z",
            kind: "user_message",
            text: "Use bun",
            steer: "waiting",
        };
        const steerStateOf = async (sessionId: string) => {
            const snap = await manager.subscribe(`reader-${sessionId}`, sessionId);
            if (snap.kind !== "snapshot") throw new Error("expected a snapshot");
            const item = snap.snapshot.items.find((i) => i.id === STEER.id);
            return item?.kind === "user_message" ? item.steer : null;
        };
        const startTurn = async (sessionId: string) => {
            const { reg } = startSession(sessionId, { activeSteering: true });
            await manager.sendPrompt(sessionId, "go");
            reg.onEvent({ type: "turn.started", turnId: "t1", startedAt: STEER.createdAt });
            reg.onEvent({ type: "item.upsert", item: STEER });
            return reg;
        };
        const endTurn = (turnId: string): SdkStreamEvent => ({
            type: "turn.completed",
            turnId,
            status: "interrupted",
            finishedAt: STEER.createdAt,
        });

        test("is marked once its own turn ends", async () => {
            const reg = await startTurn("st-end");
            reg.onEvent(endTurn("another"));
            expect(await steerStateOf("st-end")).toBe("waiting");
            reg.onEvent(endTurn("t1"));
            expect(await steerStateOf("st-end")).toBe("unread");
        });

        test("a read one stays as it is", async () => {
            const reg = await startTurn("st-read");
            reg.onEvent({ type: "item.upsert", item: { ...STEER, steer: "sent" } });
            reg.onEvent(endTurn("t1"));
            expect(await steerStateOf("st-read")).toBe("sent");
        });

        test("a shortened log keeps what became of it", () => {
            const line = (event: SdkStreamEvent) =>
                JSON.stringify({ v: 1, timestamp: STEER.createdAt, event });
            const delta = (itemId: string, text: string): SdkStreamEvent => ({
                type: "item.delta",
                turnId: "t1",
                itemId,
                field: "text",
                delta: text,
            });
            // The message itself is cut off; only the rest of its text is kept.
            const log = [
                line({ type: "item.upsert", item: { ...STEER, steer: "sent" } }),
                ...Array.from({ length: 20 }, () => line(delta("other", "x".repeat(400)))),
                line(delta(STEER.id, " please")),
            ].join("\n");
            const kept = TaskStore.compactSdkLogBuffer(Buffer.from(`${log}\n`), 2048).toString();
            expect(kept).not.toContain(STEER.text);
            expect(kept).toContain('"steer":"sent"');
        });

        test("is marked when the backend went away during the turn", async () => {
            await startTurn("st-crash");
            await queue.drain();
            manager.registerLiveSession({
                sessionId: "st-crash",
                agentType: "claude",
                handle: new QueueFakeHandle(),
                initialRecords: await taskStore.readSdkSessionEvents("task-1", "st-crash"),
            });
            expect(await steerStateOf("st-crash")).toBe("unread");
        });
    });

    test("only the owner's steers ask to be read now", async () => {
        const { handle, reg } = startSession("st-now", { activeSteering: true });
        await manager.sendPrompt("st-now", "go");
        reg.onEvent({ type: "turn.started", turnId: "t1", startedAt: new Date().toISOString() });
        await manager.sendPrompt("st-now", "mine", undefined, { mode: "steer" });
        await manager.sendPrompt("st-now", "theirs", undefined, {
            mode: "steer",
            sender: { sessionId: "s2", label: "Astra", canReply: true },
        });
        const queued = await manager.sendPrompt("st-now", "later", undefined, { mode: "queue" });
        await manager.promoteQueuedPrompt("st-now", queued.queuedPromptId ?? "");
        expect(handle.steerOptions).toEqual([
            { readNow: true },
            { readNow: false },
            { readNow: true },
        ]);
    });

    test("persists queue checkpoints across compaction and resumes as held with disk attachment resolution", async () => {
        const { reg } = startSession("s-persist");
        await manager.sendPrompt("s-persist", "turn 1");
        reg.onEvent({ type: "turn.started", turnId: "t1", startedAt: new Date().toISOString() });
        await manager.sendPrompt("s-persist", "with image", undefined, {
            attachments: ["pending-img1"],
        });
        await queue.drain();

        const rawRecords = await taskStore.readSdkSessionEvents("task-1", "s-persist");
        // Compact the log aggressively after adding large output so the queue checkpoint falls in discarded prefix
        const paddingLines = Array.from({ length: 40 }, (_, i) =>
            JSON.stringify({
                v: 1,
                timestamp: new Date().toISOString(),
                event: {
                    type: "item.upsert",
                    item: {
                        id: `msg-${i}`,
                        turnId: "t1",
                        createdAt: new Date().toISOString(),
                        kind: "assistant_message",
                        text: "x".repeat(400),
                        streaming: false,
                    },
                },
            }),
        );
        const rawBuf = Buffer.from([...rawRecords, ...paddingLines].join("\n") + "\n", "utf-8");
        const compacted = TaskStore.compactSdkLogBuffer(rawBuf, 4096)
            .toString("utf-8")
            .split("\n")
            .filter(Boolean);

        // Resume into a brand-new live session from compacted lines
        const handle2 = new QueueFakeHandle();
        manager.registerLiveSession({
            sessionId: "s-persist",
            agentType: "claude",
            handle: handle2,
            initialRecords: compacted,
        });

        const snap = await manager.subscribe("c1", "s-persist");
        expect(snap.kind).toBe("snapshot");
        if (snap.kind === "snapshot") {
            expect(snap.snapshot.queueHeld).toBe(true);
            expect(snap.snapshot.queuedPrompts).toHaveLength(1);
            expect(snap.snapshot.queuedPrompts?.[0].text).toBe("with image");
            expect(snap.snapshot.queuedPrompts?.[0].attachments?.[0].id).toBe("att-img1");
        }

        // Resuming resolves att-img1 from disk and dispatches it
        await manager.resumeQueue("s-persist");
        expect(handle2.prompts).toHaveLength(1);
        expect(handle2.prompts[0].text).toBe("with image");
        expect(handle2.prompts[0].images?.[0].file).toBe("/media/att-img1.png");
    });

    test("supports edit (including attachments + atomic promote), reorder, remove, and admission cap", async () => {
        const { handle, reg } = startSession("s-ops", { activeSteering: true });
        await manager.sendPrompt("s-ops", "first");
        reg.onEvent({ type: "turn.started", turnId: "t1", startedAt: new Date().toISOString() });

        const q1 = await manager.sendPrompt("s-ops", "alpha", undefined, {
            attachments: ["pending-a1"],
        });
        const q2 = await manager.sendPrompt("s-ops", "beta");
        const q1Id = q1.queuedPromptId;
        const q2Id = q2.queuedPromptId;
        if (!q1Id || !q2Id) throw new Error("expected queued prompt ids");

        // Reorder beta before alpha
        await manager.reorderQueuedPrompt("s-ops", q2Id, q1Id);
        // Edit alpha: update text, keep a1, add a2
        await manager.editQueuedPrompt("s-ops", {
            promptId: q1Id,
            expectedRevision: 1,
            text: "alpha edited",
            keepAttachmentIds: ["att-a1"],
            attachments: ["pending-a2"],
        });
        // Reject stale expectedRevision
        await expectRejects(
            manager.editQueuedPrompt("s-ops", {
                promptId: q1Id,
                expectedRevision: 1,
                text: "stale",
            }),
            "modified",
        );

        // Atomic save + promote steers into active turn
        await manager.editQueuedPrompt("s-ops", {
            promptId: q1Id,
            expectedRevision: 2,
            text: "alpha steered",
            keepAttachmentIds: ["att-a1", "att-a2"],
            promote: true,
        });
        expect(handle.steers).toHaveLength(1);
        expect(handle.steers[0].text).toBe("alpha steered");
        expect(handle.steers[0].images?.map((i) => i.id)).toEqual(["att-a1", "att-a2"]);

        // Remove beta -> queue empty
        await manager.removeQueuedPrompt("s-ops", q2Id);
        const snap = await manager.subscribe("c1", "s-ops");
        if (snap.kind === "snapshot") {
            expect(snap.snapshot.queuedPrompts).toBeUndefined();
        }

        // Enforce SDK_MAX_QUEUED_PROMPTS
        for (let i = 0; i < SDK_MAX_QUEUED_PROMPTS; i += 1) {
            await manager.sendPrompt("s-ops", `item-${i}`);
        }
        await expectRejects(manager.sendPrompt("s-ops", "overflow"), "Queue is full");
    });

    test("separates definitive pre-delivery rejection from uncertain failure and downgrades unsupported steer", async () => {
        const { handle, reg } = startSession("s-err", { activeSteering: true });
        await manager.subscribe("c1", "s-err");
        await manager.sendPrompt("s-err", "turn 1");
        reg.onEvent({ type: "turn.started", turnId: "t1", startedAt: new Date().toISOString() });

        // Unsupported steer downgrades activeSteering and falls back to queue
        handle.steerImpl = async () => {
            throw new SdkSteerUnsupportedError("Method not found");
        };
        const res = await manager.sendPrompt("s-err", "try steer", undefined, { mode: "steer" });
        expect(res.disposition).toBe("queued");
        expect(queueEventsFor("c1").at(-1)?.activeSteering).toBeUndefined();

        // Uncertain transport error on drain marks prompt deliveryState = "uncertain" and holds queue
        handle.sendImpl = async () => {
            throw new Error("socket closed mid-request");
        };
        reg.onEvent({
            type: "turn.completed",
            turnId: "t1",
            status: "completed",
            finishedAt: new Date().toISOString(),
        });
        await Bun.sleep(20);
        await queue.drain();

        const afterUncertain = queueEventsFor("c1").at(-1);
        expect(afterUncertain?.queueHeld).toBe(true);
        expect(afterUncertain?.queuedPrompts[0]?.deliveryState).toBe("uncertain");
        const uncertainId = afterUncertain?.queuedPrompts[0]?.id;
        if (!uncertainId) throw new Error("expected uncertain prompt id");

        // Generic Resume must refuse to resend an uncertain head without explicit confirmation
        let sendAttempts = 0;
        handle.sendImpl = async () => {
            sendAttempts += 1;
            throw new SdkDefinitivePreDeliveryError("Rejected before execution");
        };
        await expectRejects(manager.resumeQueue("s-err"), "unconfirmed delivery");
        expect(sendAttempts).toBe(0);
        expect(queueEventsFor("c1").at(-1)?.queuedPrompts[0]?.deliveryState).toBe("uncertain");

        // Explicit per-message retry clears the uncertain marker and surfaces definitive rejection
        await expectRejects(manager.resumeQueue("s-err", uncertainId), "Rejected before execution");
        expect(sendAttempts).toBe(1);
        const afterDefinitive = queueEventsFor("c1").at(-1);
        expect(afterDefinitive?.queueHeld).toBe(true);
        expect(afterDefinitive?.queuedPrompts[0]?.deliveryState).toBeUndefined();
    });

    test("a queued /review that is refused stays queued and held; one lost in transport is uncertain", async () => {
        for (const [failure, deliveryState] of [
            [new SdkDefinitivePreDeliveryError("Couldn't apply this chat's settings"), undefined],
            [new Error("timed out"), "uncertain"],
        ] as const) {
            const sessionId = `s-review-${deliveryState}`;
            const { handle, reg } = startSession(sessionId);
            await manager.subscribe("c1", sessionId);
            await manager.sendPrompt(sessionId, "turn 1");
            startTurn(reg, "t1");
            await manager.sendPrompt(sessionId, "/review", undefined, { mode: "queue" });
            handle.sendImpl = async () => {
                throw failure;
            };
            endTurn(reg, "t1");
            const deadline = Date.now() + 2000;
            while (!queueEventsFor("c1").at(-1)?.queueHeld && Date.now() < deadline) {
                await Bun.sleep(5);
            }
            const latest = queueEventsFor("c1").at(-1);
            expect(latest?.queueHeld).toBe(true);
            expect(latest?.queuedPrompts.map((p) => [p.text, p.deliveryState])).toEqual([
                ["/review", deliveryState],
            ]);
        }
    });

    test("a turn that takes no steering queues follow-ups, and the next turn steers again", async () => {
        const { handle, reg } = startSession("s-paused", { activeSteering: true });
        await manager.sendPrompt("s-paused", "/review");
        handle.paused = true;
        startTurn(reg, "R");

        const followUp = await manager.sendPrompt("s-paused", "also this", undefined, {
            mode: "steer",
        });
        expect(followUp.disposition).toBe("queued");
        const promptId = followUp.queuedPromptId;
        if (!promptId) throw new Error("expected a queued prompt id");
        await expectRejects(
            manager.promoteQueuedPrompt("s-paused", promptId),
            "Cannot steer into the active turn right now",
        );
        expect(handle.steers).toEqual([]);

        handle.paused = false;
        endTurn(reg, "R");
        await Bun.sleep(15);
        await queue.drain();
        expect(handle.prompts.map((p) => p.text)).toEqual(["/review", "also this"]);
        startTurn(reg, "t2");
        const steered = await manager.sendPrompt("s-paused", "and that", undefined, {
            mode: "steer",
        });
        expect(steered.disposition).toBe("steered");
        expect(handle.steers.map((p) => p.text)).toEqual(["and that"]);
    });

    test("subscribers see steering go away for a turn that takes none, and come back after it", async () => {
        const { handle, reg } = startSession("s-offer", { activeSteering: true });
        const snapshotOf = async (clientId: string) => {
            const res = await manager.subscribe(clientId, "s-offer");
            if (res.kind !== "snapshot") throw new Error("expected a snapshot");
            return res.snapshot;
        };
        const before = await snapshotOf("c1");
        expect(before.activeSteering).toBe(true);

        // Dispatching: nothing is announced, and a snapshot taken now stays consistent with that.
        handle.paused = true;
        expect((await snapshotOf("c2")).activeSteering).toBe(true);
        expect(queueEventsFor("c1")).toEqual([]);

        startTurn(reg, "R");
        const during = queueEventsFor("c1");
        expect(during).toHaveLength(1);
        expect(during[0].activeSteering).toBeUndefined();
        expect(during[0].revision).toBeGreaterThan(before.queueRevision ?? 0);
        const midReview = await snapshotOf("c3");
        expect(midReview.activeSteering).toBeUndefined();
        expect(midReview.queueRevision).toBe(during[0].revision);

        handle.paused = false;
        endTurn(reg, "R");
        const after = queueEventsFor("c1");
        expect(after).toHaveLength(2);
        expect(after[1].activeSteering).toBe(true);
        expect(after[1].revision).toBeGreaterThan(during[0].revision);

        // An ordinary turn changes nothing, so it announces nothing.
        startTurn(reg, "t2");
        endTurn(reg, "t2");
        expect(queueEventsFor("c1")).toHaveLength(2);
    });

    test("serializes queue removal with turn completion so a removed prompt is never dispatched", async () => {
        const { handle, reg } = startSession("s-race");
        await manager.sendPrompt("s-race", "turn 1");
        reg.onEvent({ type: "turn.started", turnId: "t1", startedAt: new Date().toISOString() });
        const queued = await manager.sendPrompt("s-race", "do not send");
        const promptId = queued.queuedPromptId;
        if (!promptId) throw new Error("expected queued prompt id");
        await queue.drain();

        // Hold the removal checkpoint write open while turn 1 finishes
        const origAppend = taskStore.appendSdkSessionEvents.bind(taskStore);
        let holdNext = true;
        let releaseAppend!: () => void;
        let appendStarted!: () => void;
        const appendStartedPromise = new Promise<void>((resolve) => {
            appendStarted = resolve;
        });
        taskStore.appendSdkSessionEvents = async (ownerId, sessionId, lines) => {
            if (holdNext && lines.some((l) => l.includes('"queue.checkpoint"'))) {
                holdNext = false;
                appendStarted();
                await new Promise<void>((resolve) => {
                    releaseAppend = resolve;
                });
            }
            return origAppend(ownerId, sessionId, lines);
        };

        try {
            const removePromise = manager.removeQueuedPrompt("s-race", promptId);
            await appendStartedPromise;

            // Active turn finishes while removal checkpoint is still in flight
            reg.onEvent({
                type: "turn.completed",
                turnId: "t1",
                status: "completed",
                finishedAt: new Date().toISOString(),
            });
            await Bun.sleep(15);
            expect(handle.prompts.map((p) => p.text)).toEqual(["turn 1"]);

            releaseAppend();
            await removePromise;
            await Bun.sleep(15);
            expect(handle.prompts.map((p) => p.text)).toEqual(["turn 1"]);
        } finally {
            taskStore.appendSdkSessionEvents = origAppend;
        }
    });

    test("never resends an accepted queued prompt when post-dispatch checkpoint persistence fails", async () => {
        const { handle, reg } = startSession("s-persist-fail");
        await manager.sendPrompt("s-persist-fail", "turn 1");
        reg.onEvent({ type: "turn.started", turnId: "t1", startedAt: new Date().toISOString() });
        await manager.sendPrompt("s-persist-fail", "only once");
        await queue.drain();

        handle.sendImpl = async (text, images) => {
            handle.prompts.push({ text, images });
            reg.onEvent({
                type: "turn.started",
                turnId: `t-${handle.prompts.length}`,
                startedAt: new Date().toISOString(),
            });
        };

        const origAppend = taskStore.appendSdkSessionEvents.bind(taskStore);
        let failOnce = true;
        taskStore.appendSdkSessionEvents = async (ownerId, sessionId, lines) => {
            if (
                failOnce &&
                lines.some(
                    (l) => l.includes('"queue.checkpoint"') && l.includes('"queuedPrompts":[]'),
                )
            ) {
                failOnce = false;
                throw new Error("simulated disk failure");
            }
            return origAppend(ownerId, sessionId, lines);
        };

        try {
            reg.onEvent({
                type: "turn.completed",
                turnId: "t1",
                status: "completed",
                finishedAt: new Date().toISOString(),
            });
            await Bun.sleep(25);
            await queue.drain();

            expect(handle.prompts.map((p) => p.text)).toEqual(["turn 1", "only once"]);

            // Completing the dispatched turn must NOT re-dispatch the prompt
            reg.onEvent({
                type: "turn.completed",
                turnId: "t-2",
                status: "completed",
                finishedAt: new Date().toISOString(),
            });
            await Bun.sleep(25);
            await queue.drain();

            expect(handle.prompts.map((p) => p.text)).toEqual(["turn 1", "only once"]);
        } finally {
            taskStore.appendSdkSessionEvents = origAppend;
        }
    });

    test("compaction preserves the latest queue checkpoint even when pinning trims the initial suffix", () => {
        const now = "2026-12-21T00:00:00.000Z";
        // Discarded prefix: a large session.config + an orphaned item.upsert whose delta lives in the tail,
        // forcing pinned state + item checkpoints to trim the earliest retained lines.
        const discardedPrefix = [
            JSON.stringify({
                seq: 1,
                timestamp: now,
                event: {
                    type: "session.config",
                    config: {
                        model: "claude-opus-4-7",
                        effort: "high",
                        permissionMode: "default",
                    },
                },
            }),
            JSON.stringify({
                seq: 2,
                timestamp: now,
                event: {
                    type: "turn.started",
                    turnId: "turn-active",
                    startedAt: now,
                },
            }),
            JSON.stringify({
                seq: 3,
                timestamp: now,
                event: {
                    type: "item.upsert",
                    item: {
                        id: "orphan-item",
                        turnId: "turn-active",
                        createdAt: now,
                        kind: "assistant_message",
                        text: "prefix ".repeat(120),
                        streaming: true,
                    },
                },
            }),
            ...Array.from({ length: 12 }, (_, i) =>
                JSON.stringify({
                    seq: 4 + i,
                    timestamp: now,
                    event: {
                        type: "item.upsert",
                        item: {
                            id: `old-${i}`,
                            turnId: "turn-active",
                            createdAt: now,
                            kind: "assistant_message",
                            text: "a".repeat(260),
                            streaming: false,
                        },
                    },
                }),
            ),
        ];

        const queueCheckpoint = JSON.stringify({
            v: 1,
            timestamp: now,
            kind: "queue.checkpoint",
            queuedPrompts: [
                {
                    id: "qp-survive",
                    revision: 1,
                    text: "must survive compaction trim",
                    createdAt: now,
                },
            ],
            queueHeld: false,
        });

        // Place queueCheckpoint right at the start of what the initial suffix keeps,
        // followed by lines totaling just under keepBytes (3000) so adding pinned state
        // forces the secondary trim loop to drop queueCheckpoint from retainedLines.
        const tailLines = [
            queueCheckpoint,
            ...Array.from({ length: 8 }, (_, i) =>
                JSON.stringify({
                    seq: 100 + i,
                    timestamp: now,
                    event: {
                        type: "item.delta",
                        turnId: "turn-active",
                        itemId: "orphan-item",
                        field: "text",
                        delta: "b".repeat(220),
                    },
                }),
            ),
        ];

        const rawBuf = Buffer.from([...discardedPrefix, ...tailLines].join("\n") + "\n", "utf-8");
        const compactedLines = TaskStore.compactSdkLogBuffer(rawBuf, 2800)
            .toString("utf-8")
            .split("\n")
            .filter(Boolean);

        const checkpoints = compactedLines
            .map(
                (line) =>
                    JSON.parse(line) as { kind?: string; queuedPrompts?: Array<{ id: string }> },
            )
            .filter((rec) => rec.kind === "queue.checkpoint");
        expect(checkpoints.length).toBeGreaterThanOrEqual(1);
        expect(checkpoints.at(-1)?.queuedPrompts?.map((p) => p.id)).toEqual(["qp-survive"]);
    });

    test("holds an in-flight enqueue when Stop is pressed before the checkpoint finishes writing", async () => {
        const { handle, reg } = startSession("s-stop-race");
        await manager.sendPrompt("s-stop-race", "turn 1");
        reg.onEvent({ type: "turn.started", turnId: "t1", startedAt: new Date().toISOString() });
        await queue.drain();

        const origAppend = taskStore.appendSdkSessionEvents.bind(taskStore);
        let holdFirst = true;
        let releaseAppend!: () => void;
        let appendStarted!: () => void;
        const appendStartedPromise = new Promise<void>((resolve) => {
            appendStarted = resolve;
        });
        taskStore.appendSdkSessionEvents = async (ownerId, sessionId, lines) => {
            if (holdFirst && lines.some((l) => l.includes('"queue.checkpoint"'))) {
                holdFirst = false;
                appendStarted();
                await new Promise<void>((resolve) => {
                    releaseAppend = resolve;
                });
            }
            return origAppend(ownerId, sessionId, lines);
        };

        try {
            const enqueuePromise = manager.sendPrompt("s-stop-race", "queued during stop race");
            await appendStartedPromise;

            // Press Stop while the first follow-up's checkpoint is still writing
            const stopPromise = manager.interrupt("s-stop-race", { force: false });
            releaseAppend();
            await Promise.all([enqueuePromise, stopPromise]);

            reg.onEvent({
                type: "turn.completed",
                turnId: "t1",
                status: "interrupted",
                finishedAt: new Date().toISOString(),
            });
            await Bun.sleep(20);
            await queue.drain();

            expect(handle.prompts.map((p) => p.text)).toEqual(["turn 1"]);
            const snap = await manager.subscribe("c-check", "s-stop-race");
            if (snap.kind === "snapshot") {
                expect(snap.snapshot.queueHeld).toBe(true);
                expect(snap.snapshot.queuedPrompts?.map((p) => p.text)).toEqual([
                    "queued during stop race",
                ]);
            }
        } finally {
            taskStore.appendSdkSessionEvents = origAppend;
        }
    });

    test("dispatches replacement image when an edit replaces an attachment with the same count", async () => {
        const { handle, reg } = startSession("s-img-replace");
        await manager.sendPrompt("s-img-replace", "turn 1");
        reg.onEvent({ type: "turn.started", turnId: "t1", startedAt: new Date().toISOString() });
        const q = await manager.sendPrompt("s-img-replace", "old caption", undefined, {
            attachments: ["pending-old"],
        });
        const promptId = q.queuedPromptId;
        if (!promptId) throw new Error("expected queued prompt id");
        await queue.drain();

        const origAppend = taskStore.appendSdkSessionEvents.bind(taskStore);
        let holdEdit = true;
        let releaseEdit!: () => void;
        let editStarted!: () => void;
        const editStartedPromise = new Promise<void>((resolve) => {
            editStarted = resolve;
        });
        taskStore.appendSdkSessionEvents = async (ownerId, sessionId, lines) => {
            if (holdEdit && lines.some((l) => l.includes('"queue.checkpoint"'))) {
                holdEdit = false;
                editStarted();
                await new Promise<void>((resolve) => {
                    releaseEdit = resolve;
                });
            }
            return origAppend(ownerId, sessionId, lines);
        };

        try {
            const editPromise = manager.editQueuedPrompt("s-img-replace", {
                promptId,
                expectedRevision: 1,
                text: "new caption",
                keepAttachmentIds: [],
                attachments: ["pending-new"],
            });
            await editStartedPromise;

            // Active turn finishes while the edit checkpoint is still writing
            reg.onEvent({
                type: "turn.completed",
                turnId: "t1",
                status: "completed",
                finishedAt: new Date().toISOString(),
            });
            releaseEdit();
            await editPromise;
            await Bun.sleep(20);
            await queue.drain();

            expect(handle.prompts).toHaveLength(2);
            expect(handle.prompts[1].text).toBe("new caption");
            expect(handle.prompts[1].images?.map((i) => i.id)).toEqual(["att-new"]);
        } finally {
            taskStore.appendSdkSessionEvents = origAppend;
        }
    });

    test("never auto-retries a prompt when both dispatch and the uncertainty checkpoint fail", async () => {
        const { handle, reg } = startSession("s-uncertain-disk-fail");
        await manager.sendPrompt("s-uncertain-disk-fail", "turn 1");
        reg.onEvent({ type: "turn.started", turnId: "t1", startedAt: new Date().toISOString() });
        await manager.sendPrompt("s-uncertain-disk-fail", "ambiguous prompt");
        await queue.drain();

        let attempts = 0;
        handle.sendImpl = async () => {
            attempts += 1;
            throw new Error("transport timeout");
        };

        const origAppend = taskStore.appendSdkSessionEvents.bind(taskStore);
        taskStore.appendSdkSessionEvents = async (ownerId, sessionId, lines) => {
            if (attempts > 0 && lines.some((l) => l.includes('"queue.checkpoint"'))) {
                throw new Error("disk full");
            }
            return origAppend(ownerId, sessionId, lines);
        };

        try {
            reg.onEvent({
                type: "turn.completed",
                turnId: "t1",
                status: "completed",
                finishedAt: new Date().toISOString(),
            });
            await Bun.sleep(25);
            await queue.drain();

            expect(attempts).toBe(1);
            const snap = await manager.subscribe("c-u", "s-uncertain-disk-fail");
            if (snap.kind === "snapshot") {
                expect(snap.snapshot.queueHeld).toBe(true);
                expect(snap.snapshot.queuedPrompts?.[0]?.deliveryState).toBe("uncertain");
            }
        } finally {
            taskStore.appendSdkSessionEvents = origAppend;
        }
    });

    test("keeps a new prompt behind an in-flight enqueue when the active turn completes mid-commit", async () => {
        const { handle, reg } = startSession("s-fifo");
        await manager.sendPrompt("s-fifo", "turn 1");
        reg.onEvent({ type: "turn.started", turnId: "t1", startedAt: new Date().toISOString() });
        await queue.drain();

        const origAppend = taskStore.appendSdkSessionEvents.bind(taskStore);
        let holdFirst = true;
        let releaseFirst!: () => void;
        let firstStarted!: () => void;
        const firstStartedPromise = new Promise<void>((resolve) => {
            firstStarted = resolve;
        });
        taskStore.appendSdkSessionEvents = async (ownerId, sessionId, lines) => {
            if (holdFirst && lines.some((l) => l.includes('"queue.checkpoint"'))) {
                holdFirst = false;
                firstStarted();
                await new Promise<void>((resolve) => {
                    releaseFirst = resolve;
                });
            }
            return origAppend(ownerId, sessionId, lines);
        };

        try {
            const firstFollowUp = manager.sendPrompt("s-fifo", "follow-up 1");
            await firstStartedPromise;

            // Active turn finishes while follow-up 1 is still committing its checkpoint
            reg.onEvent({
                type: "turn.completed",
                turnId: "t1",
                status: "completed",
                finishedAt: new Date().toISOString(),
            });

            // A second client sends while session looks idle and queuedPrompts is still empty
            const secondFollowUp = manager.sendPrompt("s-fifo", "follow-up 2");
            releaseFirst();
            const [res1, res2] = await Promise.all([firstFollowUp, secondFollowUp]);
            expect(res1.disposition).toBe("queued");
            expect(res2.disposition).toBe("queued");

            await Bun.sleep(25);
            await queue.drain();

            expect(handle.prompts.map((p) => p.text)).toEqual([
                "turn 1",
                "follow-up 1",
                "follow-up 2",
            ]);
        } finally {
            taskStore.appendSdkSessionEvents = origAppend;
        }
    });

    test("keeps legacy clients able to send immediately after Stop pauses the queue", async () => {
        const { handle, reg } = startSession("s-legacy");
        await manager.sendPrompt("s-legacy", "turn 1");
        reg.onEvent({ type: "turn.started", turnId: "t1", startedAt: new Date().toISOString() });
        await manager.sendPrompt("s-legacy", "follow-up before stop");

        await manager.interrupt("s-legacy", { force: false });
        reg.onEvent({
            type: "turn.completed",
            turnId: "t1",
            status: "interrupted",
            finishedAt: new Date().toISOString(),
        });
        await Bun.sleep(15);
        await queue.drain();

        // Queue-aware client (mode: "queue") appends to the held queue
        const aware = await manager.sendPrompt("s-legacy", "aware follow-up", undefined, {
            mode: "queue",
        });
        expect(aware.disposition).toBe("queued");

        // Legacy client (no mode, no clientMessageId) starts immediately while idle
        const legacy = await manager.sendPrompt("s-legacy", "legacy follow-up");
        expect(legacy.disposition).toBe("started");
        expect(handle.prompts.map((p) => p.text)).toEqual(["turn 1", "legacy follow-up"]);
    });

    test("marks the queue held when an uncertain prompt reaches the front after Resume", async () => {
        const { handle, reg } = startSession("s-uncertain-head", { activeSteering: true });
        await manager.subscribe("c1", "s-uncertain-head");
        await manager.sendPrompt("s-uncertain-head", "turn 1");
        reg.onEvent({ type: "turn.started", turnId: "t1", startedAt: new Date().toISOString() });

        await manager.sendPrompt("s-uncertain-head", "normal first", undefined, { mode: "queue" });
        handle.steerImpl = async () => {
            throw new Error("socket closed mid-steer");
        };
        await expectRejects(
            manager.sendPrompt("s-uncertain-head", "uncertain second", undefined, {
                mode: "steer",
            }),
            "Couldn't confirm",
        );

        // Turn 1 ends -> queue is held with [normal first, uncertain second]
        reg.onEvent({
            type: "turn.completed",
            turnId: "t1",
            status: "completed",
            finishedAt: new Date().toISOString(),
        });
        await Bun.sleep(15);

        handle.sendImpl = async (text, images) => {
            handle.prompts.push({ text, images });
            reg.onEvent({
                type: "turn.started",
                turnId: "t2",
                startedAt: new Date().toISOString(),
            });
        };
        // Resume sends normal first and unholds
        await manager.resumeQueue("s-uncertain-head");
        expect(handle.prompts.map((p) => p.text)).toEqual(["turn 1", "normal first"]);

        // Normal first completes -> uncertain second reaches the front -> backend must mark queueHeld: true
        reg.onEvent({
            type: "turn.completed",
            turnId: "t2",
            status: "completed",
            finishedAt: new Date().toISOString(),
        });
        await Bun.sleep(20);
        await queue.drain();

        const latest = queueEventsFor("c1").at(-1);
        expect(latest?.queueHeld).toBe(true);
        expect(latest?.queuedPrompts).toHaveLength(1);
        expect(latest?.queuedPrompts[0]?.text).toBe("uncertain second");
        expect(latest?.queuedPrompts[0]?.deliveryState).toBe("uncertain");
    });

    test("allows remove, reorder, non-growing edit, and resume when an uncertain steer exceeds the queue byte cap", async () => {
        const { handle, reg } = startSession("s-over-cap", { activeSteering: true });
        await manager.sendPrompt("s-over-cap", "turn 1");
        reg.onEvent({ type: "turn.started", turnId: "t1", startedAt: new Date().toISOString() });

        const shortRes = await manager.sendPrompt("s-over-cap", "short prompt", undefined, {
            mode: "queue",
        });
        const shortId = shortRes.queuedPromptId;
        if (!shortId) throw new Error("expected short prompt id");

        handle.steerImpl = async () => {
            throw new Error("timeout");
        };
        const bigText = "z".repeat(132 * 1024);
        await expectRejects(
            manager.sendPrompt("s-over-cap", bigText, undefined, { mode: "steer" }),
            "Couldn't confirm",
        );

        reg.onEvent({
            type: "turn.completed",
            turnId: "t1",
            status: "completed",
            finishedAt: new Date().toISOString(),
        });
        await Bun.sleep(15);

        // Removing the short prompt must succeed even while total queue bytes exceed 128 KiB
        await manager.removeQueuedPrompt("s-over-cap", shortId);
        const snap = await manager.subscribe("c-cap", "s-over-cap");
        if (snap.kind !== "snapshot") throw new Error("expected snapshot");
        const bigId = snap.snapshot.queuedPrompts?.[0]?.id;
        if (!bigId) throw new Error("expected big prompt id");

        // Shrinking edit succeeds
        await manager.editQueuedPrompt("s-over-cap", {
            promptId: bigId,
            expectedRevision: 1,
            text: "trimmed",
        });
        // Explicit resume succeeds
        await manager.resumeQueue("s-over-cap", bigId);
        expect(handle.prompts.map((p) => p.text)).toEqual(["turn 1", "trimmed"]);
    });

    test("reclaims claimed attachments when a queued prompt is removed or its image is replaced", async () => {
        const { reg } = startSession("s-reclaim");
        await manager.sendPrompt("s-reclaim", "turn 1");
        reg.onEvent({ type: "turn.started", turnId: "t1", startedAt: new Date().toISOString() });

        const q1 = await manager.sendPrompt("s-reclaim", "first", undefined, {
            attachments: ["pending-img1", "pending-img2"],
        });
        const q1Id = q1.queuedPromptId;
        if (!q1Id) throw new Error("expected queued prompt id");

        // Replace img2 with img3 -> img2 reclaimed
        await manager.editQueuedPrompt("s-reclaim", {
            promptId: q1Id,
            expectedRevision: 1,
            text: "first edited",
            keepAttachmentIds: ["att-img1"],
            attachments: ["pending-img3"],
        });
        await Bun.sleep(5);
        expect(discardedClaimedIds).toEqual(["att-img2"]);

        // Remove the queued prompt -> remaining img1 and img3 reclaimed
        await manager.removeQueuedPrompt("s-reclaim", q1Id);
        await Bun.sleep(5);
        expect(new Set(discardedClaimedIds)).toEqual(new Set(["att-img1", "att-img2", "att-img3"]));
    });

    test("prevents in-flight Save and Send from undoing Stop while claiming attachments", async () => {
        let releaseClaim!: () => void;
        let claimStarted!: () => void;
        const claimStartedPromise = new Promise<void>((resolve) => {
            claimStarted = resolve;
        });
        const deferredManager = new SdkSessionManager({
            taskStore,
            trayStateTracker: new TrayStateTracker(),
            broadcast: () => {},
            sendToClient: () => true,
            sessionQueue: queue,
            getLiveOrStartingOwner: (sessionId) => owners.get(sessionId) ?? null,
            claimAttachments: async (_sessionId, ids) => {
                claimStarted();
                await new Promise<void>((resolve) => {
                    releaseClaim = resolve;
                });
                return ids.map((id) => ({
                    id: `att-${id.replace(/^pending-/, "")}`,
                    name: `${id}.png`,
                    mimeType: "image/png",
                    sizeBytes: 512,
                    file: `/media/${id}.png`,
                }));
            },
            resolveClaimedAttachments: async () => [],
        });

        owners.set("s-edit-stop", { taskId: "task-1" });
        const handle = new QueueFakeHandle();
        handle.activeSteering = true;
        const reg = deferredManager.registerLiveSession({
            sessionId: "s-edit-stop",
            agentType: "claude",
            handle,
        });

        await deferredManager.sendPrompt("s-edit-stop", "turn 1");
        reg.onEvent({ type: "turn.started", turnId: "t1", startedAt: new Date().toISOString() });
        const q = await deferredManager.sendPrompt("s-edit-stop", "draft", undefined, {
            mode: "queue",
        });
        const qId = q.queuedPromptId;
        if (!qId) throw new Error("expected queued prompt id");

        const editPromise = deferredManager.editQueuedPrompt("s-edit-stop", {
            promptId: qId,
            expectedRevision: 1,
            text: "updated draft",
            attachments: ["pending-slow"],
            promote: true,
        });
        await claimStartedPromise;

        // Stop completes and turn 1 finishes while Save and Send is still claiming attachments
        await deferredManager.interrupt("s-edit-stop", { force: false });
        reg.onEvent({
            type: "turn.completed",
            turnId: "t1",
            status: "interrupted",
            finishedAt: new Date().toISOString(),
        });

        releaseClaim();
        const result = await editPromise;
        await Bun.sleep(15);

        expect(result.committedRevision).toBe(2);
        expect(result.promoteError).toContain("interrupted");
        expect(handle.prompts.map((p) => p.text)).toEqual(["turn 1"]);
        expect(handle.steers).toHaveLength(0);
        const snap = await deferredManager.subscribe("c-es", "s-edit-stop");
        if (snap.kind === "snapshot") {
            expect(snap.snapshot.queueHeld).toBe(true);
            expect(snap.snapshot.queuedPrompts?.[0]?.text).toBe("updated draft");
        }
    });

    test("holds over-cap queues after a definitive dispatch rejection without retrying repeatedly", async () => {
        const { handle, reg } = startSession("s-overcap-definitive", { activeSteering: true });
        await manager.sendPrompt("s-overcap-definitive", "turn 1");
        reg.onEvent({ type: "turn.started", turnId: "t1", startedAt: new Date().toISOString() });

        const first = await manager.sendPrompt("s-overcap-definitive", "first prompt", undefined, {
            mode: "queue",
        });
        const firstId = first.queuedPromptId;
        if (!firstId) throw new Error("expected first id");

        handle.steerImpl = async () => {
            throw new Error("timeout");
        };
        await expectRejects(
            manager.sendPrompt("s-overcap-definitive", "y".repeat(132 * 1024), undefined, {
                mode: "steer",
            }),
            "Couldn't confirm",
        );

        reg.onEvent({
            type: "turn.completed",
            turnId: "t1",
            status: "completed",
            finishedAt: new Date().toISOString(),
        });
        await Bun.sleep(15);

        let attempts = 0;
        handle.sendImpl = async () => {
            attempts += 1;
            throw new SdkDefinitivePreDeliveryError("Rejected by agent");
        };
        await expectRejects(
            manager.resumeQueue("s-overcap-definitive", firstId),
            "Rejected by agent",
        );
        await Bun.sleep(25);
        await queue.drain();

        // Must have attempted exactly once and re-held the over-cap queue
        expect(attempts).toBe(1);
        const snap = await manager.subscribe("c-od", "s-overcap-definitive");
        if (snap.kind === "snapshot") {
            expect(snap.snapshot.queueHeld).toBe(true);
        }
    });

    test("does not claim pending image uploads when queue admission fails so retrying succeeds", async () => {
        const claimedCalls: string[][] = [];
        const precheckManager = new SdkSessionManager({
            taskStore,
            trayStateTracker: new TrayStateTracker(),
            broadcast: () => {},
            sendToClient: () => true,
            sessionQueue: queue,
            getLiveOrStartingOwner: (sessionId) => owners.get(sessionId) ?? null,
            claimAttachments: async (_sessionId, ids) => {
                claimedCalls.push([...ids]);
                return ids.map((id) => ({
                    id: `att-${id.replace(/^pending-/, "")}`,
                    name: `${id}.png`,
                    mimeType: "image/png",
                    sizeBytes: 512,
                    file: `/media/${id}.png`,
                }));
            },
            resolveClaimedAttachments: async () => [],
        });

        owners.set("s-full-img", { taskId: "task-1" });
        const handle = new QueueFakeHandle();
        const reg = precheckManager.registerLiveSession({
            sessionId: "s-full-img",
            agentType: "claude",
            handle,
        });

        await precheckManager.sendPrompt("s-full-img", "turn 1");
        reg.onEvent({ type: "turn.started", turnId: "t1", startedAt: new Date().toISOString() });

        let firstQueuedId = "";
        for (let i = 0; i < SDK_MAX_QUEUED_PROMPTS; i += 1) {
            const res = await precheckManager.sendPrompt("s-full-img", `item-${i}`, undefined, {
                mode: "queue",
            });
            if (i === 0 && res.queuedPromptId) firstQueuedId = res.queuedPromptId;
        }

        // Queue is full: sending with a pending image fails BEFORE claimAttachments is called
        await expectRejects(
            precheckManager.sendPrompt("s-full-img", "with img", undefined, {
                mode: "queue",
                attachments: ["pending-retry-me"],
            }),
            "Queue is full",
        );
        expect(claimedCalls).toHaveLength(0);

        // Free one slot and retry the same pending image -> succeeds
        await precheckManager.removeQueuedPrompt("s-full-img", firstQueuedId);
        const retried = await precheckManager.sendPrompt("s-full-img", "with img", undefined, {
            mode: "queue",
            attachments: ["pending-retry-me"],
        });
        expect(retried.disposition).toBe("queued");
        expect(claimedCalls).toEqual([["pending-retry-me"]]);
    });

    test("rejects mid-turn sends from legacy WS clients instead of stranding them in a paused queue", async () => {
        const { handle, reg } = startSession("s-legacy-ws");
        await manager.sendPrompt("s-legacy-ws", "turn 1");
        reg.onEvent({ type: "turn.started", turnId: "t1", startedAt: new Date().toISOString() });

        const legacyCtx = {
            clientId: "old-mobile",
            principal: "mobile" as const,
            mobileSessionId: "ms-old",
        };
        await expectRejects(
            manager.sendPrompt("s-legacy-ws", "mid-turn legacy", legacyCtx),
            "update the app",
        );

        // Once the turn finishes (even with another client's held queue), legacy WS client can send
        await manager.sendPrompt("s-legacy-ws", "desktop queued", undefined, { mode: "queue" });
        await manager.interrupt("s-legacy-ws", { force: false });
        reg.onEvent({
            type: "turn.completed",
            turnId: "t1",
            status: "interrupted",
            finishedAt: new Date().toISOString(),
        });
        await Bun.sleep(15);

        const idleRes = await manager.sendPrompt("s-legacy-ws", "legacy idle send", legacyCtx);
        expect(idleRes.disposition).toBe("started");
        expect(handle.prompts.map((p) => p.text)).toEqual(["turn 1", "legacy idle send"]);
    });

    test("rechecks mobile authorization inside sessionQueue lock before persisting queue writes", async () => {
        let mobileEligibleNow = true;
        const authManager = new SdkSessionManager({
            taskStore,
            trayStateTracker: new TrayStateTracker(),
            broadcast: () => {},
            sendToClient: () => true,
            sessionQueue: queue,
            getLiveOrStartingOwner: (sessionId) => owners.get(sessionId) ?? null,
            isSessionMobileEligibleSync: () => mobileEligibleNow,
            isSessionMobileEligible: async () => mobileEligibleNow,
        });

        owners.set("s-move", { taskId: "task-1" });
        const handle = new QueueFakeHandle();
        const reg = authManager.registerLiveSession({
            sessionId: "s-move",
            agentType: "claude",
            handle,
        });
        await authManager.sendPrompt("s-move", "turn 1");
        reg.onEvent({ type: "turn.started", turnId: "t1", startedAt: new Date().toISOString() });
        await queue.drain();

        // Hold sessionQueue to simulate `moveSession` moving the session to master
        let releaseMove!: () => void;
        const movePromise = queue.run("s-move", async () => {
            await new Promise<void>((resolve) => {
                releaseMove = resolve;
            });
            owners.set("s-move", { master: true });
            mobileEligibleNow = false;
        });

        const mobileCtx = {
            clientId: "m-1",
            principal: "mobile" as const,
            mobileSessionId: "ms-1",
        };
        const enqueuePromise = authManager.sendPrompt("s-move", "mobile follow-up", mobileCtx, {
            mode: "queue",
        });
        await Bun.sleep(10);
        releaseMove();
        await movePromise;

        await expectRejects(enqueuePromise, "not accessible from mobile");
        const snap = await authManager.subscribe("desktop-1", "s-move");
        if (snap.kind === "snapshot") {
            expect(snap.snapshot.queuedPrompts).toBeUndefined();
        }
    });

    test("persists pre-dispatch uncertain marker so a crash before removal checkpoint requires explicit confirmation on restart", async () => {
        const { handle, reg } = startSession("s-crash-dispatch");
        await manager.sendPrompt("s-crash-dispatch", "turn 1");
        reg.onEvent({ type: "turn.started", turnId: "t1", startedAt: new Date().toISOString() });
        await manager.sendPrompt("s-crash-dispatch", "crash mid-handoff", undefined, {
            mode: "queue",
        });
        await queue.drain();

        // Capture disk records right when driver receives sendPrompt (simulating process kill before removal checkpoint)
        let recordsAtCrash: string[] = [];
        handle.sendImpl = async (text, images) => {
            handle.prompts.push({ text, images });
            recordsAtCrash = await taskStore.readSdkSessionEvents("task-1", "s-crash-dispatch");
        };

        reg.onEvent({
            type: "turn.completed",
            turnId: "t1",
            status: "completed",
            finishedAt: new Date().toISOString(),
        });
        await Bun.sleep(25);
        await queue.drain();
        expect(recordsAtCrash.length).toBeGreaterThan(0);

        // Hydrate a fresh live session from the pre-removal disk log (post-crash restart)
        const handleAfterRestart = new QueueFakeHandle();
        manager.registerLiveSession({
            sessionId: "s-crash-dispatch",
            agentType: "claude",
            handle: handleAfterRestart,
            initialRecords: recordsAtCrash,
        });

        const snap = await manager.subscribe("c-restart", "s-crash-dispatch");
        expect(snap.kind).toBe("snapshot");
        if (snap.kind === "snapshot") {
            expect(snap.snapshot.queueHeld).toBe(true);
            expect(snap.snapshot.queuedPrompts?.[0]?.text).toBe("crash mid-handoff");
            expect(snap.snapshot.queuedPrompts?.[0]?.deliveryState).toBe("uncertain");
        }
        // Generic Resume must refuse to auto-resend the crashed in-flight prompt
        await expectRejects(manager.resumeQueue("s-crash-dispatch"), "unconfirmed delivery");
        expect(handleAfterRestart.prompts).toHaveLength(0);
    });

    test("rechecks Stop right after pre-dispatch checkpoint lands so driver is never called after Stop", async () => {
        const { handle, reg } = startSession("s-stop-predispatch");
        await manager.sendPrompt("s-stop-predispatch", "turn 1");
        reg.onEvent({ type: "turn.started", turnId: "t1", startedAt: new Date().toISOString() });
        await manager.sendPrompt("s-stop-predispatch", "must not run after stop", undefined, {
            mode: "queue",
        });
        await queue.drain();

        const origAppend = taskStore.appendSdkSessionEvents.bind(taskStore);
        let holdPreDispatch = true;
        let releasePreDispatch!: () => void;
        let preDispatchStarted!: () => void;
        const preDispatchStartedPromise = new Promise<void>((resolve) => {
            preDispatchStarted = resolve;
        });
        taskStore.appendSdkSessionEvents = async (ownerId, sessionId, lines) => {
            if (
                holdPreDispatch &&
                lines.some(
                    (l) =>
                        l.includes('"queue.checkpoint"') &&
                        l.includes('"deliveryState":"uncertain"'),
                )
            ) {
                holdPreDispatch = false;
                preDispatchStarted();
                await new Promise<void>((resolve) => {
                    releasePreDispatch = resolve;
                });
            }
            return origAppend(ownerId, sessionId, lines);
        };

        try {
            reg.onEvent({
                type: "turn.completed",
                turnId: "t1",
                status: "completed",
                finishedAt: new Date().toISOString(),
            });
            await preDispatchStartedPromise;

            // User presses Stop while the pre-dispatch checkpoint is still writing
            const stopPromise = manager.interrupt("s-stop-predispatch", { force: false });
            releasePreDispatch();
            await stopPromise;
            await Bun.sleep(25);
            await queue.drain();

            // Driver must NOT have received the second prompt, and queue stays cleanly held
            expect(handle.prompts.map((p) => p.text)).toEqual(["turn 1"]);
            const snap = await manager.subscribe("c-sp", "s-stop-predispatch");
            if (snap.kind === "snapshot") {
                expect(snap.snapshot.queueHeld).toBe(true);
                expect(snap.snapshot.queuedPrompts?.[0]?.deliveryState).toBeUndefined();
            }
        } finally {
            taskStore.appendSdkSessionEvents = origAppend;
        }
    });

    test("preserves in-flight uncertain marker on disk when another prompt enqueues during driver handoff", async () => {
        const { handle, reg } = startSession("s-overlap-checkpoint");
        await manager.sendPrompt("s-overlap-checkpoint", "turn 1");
        reg.onEvent({ type: "turn.started", turnId: "t1", startedAt: new Date().toISOString() });
        await manager.sendPrompt("s-overlap-checkpoint", "in-flight prompt", undefined, {
            mode: "queue",
        });
        await queue.drain();

        let releaseSend!: () => void;
        let sendStarted!: () => void;
        const sendStartedPromise = new Promise<void>((resolve) => {
            sendStarted = resolve;
        });
        handle.sendImpl = async (text, images) => {
            sendStarted();
            await new Promise<void>((resolve) => {
                releaseSend = resolve;
            });
            handle.prompts.push({ text, images });
        };

        reg.onEvent({
            type: "turn.completed",
            turnId: "t1",
            status: "completed",
            finishedAt: new Date().toISOString(),
        });
        await sendStartedPromise;

        // While "in-flight prompt" is inside driver.sendPrompt, enqueue a second prompt
        await manager.sendPrompt("s-overlap-checkpoint", "second queued prompt", undefined, {
            mode: "queue",
        });
        await queue.drain();

        // Snapshot disk records BEFORE driver.sendPrompt resolves (simulating crash mid-handoff)
        const diskRecords = await taskStore.readSdkSessionEvents("task-1", "s-overlap-checkpoint");
        const checkpoints = diskRecords
            .map(
                (line) =>
                    JSON.parse(line) as {
                        kind?: string;
                        queueHeld?: boolean;
                        queuedPrompts?: Array<{ text: string; deliveryState?: string }>;
                    },
            )
            .filter((r) => r.kind === "queue.checkpoint");
        const latestDisk = checkpoints.at(-1);
        expect(latestDisk?.queueHeld).toBe(true);
        expect(latestDisk?.queuedPrompts?.map((p) => [p.text, p.deliveryState])).toEqual([
            ["in-flight prompt", "uncertain"],
            ["second queued prompt", undefined],
        ]);

        releaseSend();
        await Bun.sleep(20);
        await queue.drain();
    });

    test("rechecks mobile authorization before interrupting or steering a queued prompt", async () => {
        let pairingActive = true;
        const authManager = new SdkSessionManager({
            taskStore,
            trayStateTracker: new TrayStateTracker(),
            broadcast: () => {},
            sendToClient: () => true,
            sessionQueue: queue,
            getLiveOrStartingOwner: (sessionId) => owners.get(sessionId) ?? null,
            isMobileSessionActive: () => pairingActive,
            isSessionMobileEligibleSync: () => true,
            isSessionMobileEligible: async () => true,
        });

        owners.set("s-mobile-auth", { taskId: "task-1" });
        const handle = new QueueFakeHandle();
        handle.activeSteering = true;
        let interruptCalls = 0;
        handle.interruptImpl = async () => {
            interruptCalls += 1;
        };
        const reg = authManager.registerLiveSession({
            sessionId: "s-mobile-auth",
            agentType: "claude",
            handle,
        });

        await authManager.sendPrompt("s-mobile-auth", "turn 1");
        reg.onEvent({ type: "turn.started", turnId: "t1", startedAt: new Date().toISOString() });
        await authManager.sendPrompt("s-mobile-auth", "queued follow-up", undefined, {
            mode: "queue",
        });
        await queue.drain();

        const mobileCtx = {
            clientId: "phone-1",
            principal: "mobile" as const,
            mobileSessionId: "ms-revoked",
        };
        // Hold sessionQueue so mobile interrupt waits before persisting hold
        let releaseQueue!: () => void;
        const blockQueue = queue.run(
            "s-mobile-auth",
            () =>
                new Promise<void>((resolve) => {
                    releaseQueue = resolve;
                }),
        );
        const interruptPromise = authManager.interrupt("s-mobile-auth", { force: true }, mobileCtx);
        await Bun.sleep(10);
        // Revoke mobile pairing while interrupt is waiting on sessionQueue
        pairingActive = false;
        releaseQueue();
        await blockQueue;

        await expectRejects(interruptPromise, "revoked");
        expect(interruptCalls).toBe(0);

        // Now verify mobile pairing revocation while promoteQueuedPrompt waits on pre-dispatch checkpoint
        pairingActive = true;
        owners.set("s-mobile-auth-2", { taskId: "task-1" });
        const handle2 = new QueueFakeHandle();
        handle2.activeSteering = true;
        const reg2 = authManager.registerLiveSession({
            sessionId: "s-mobile-auth-2",
            agentType: "claude",
            handle: handle2,
        });
        reg2.onEvent({ type: "turn.started", turnId: "t2", startedAt: new Date().toISOString() });
        const q2 = await authManager.sendPrompt("s-mobile-auth-2", "promote target", undefined, {
            mode: "queue",
        });
        const q2Id = q2.queuedPromptId;
        if (!q2Id) throw new Error("expected q2 id");
        await queue.drain();

        let releasePreSteer!: () => void;
        const blockPreSteer = queue.run(
            "s-mobile-auth-2",
            () =>
                new Promise<void>((resolve) => {
                    releasePreSteer = resolve;
                }),
        );
        const promotePromise = authManager.promoteQueuedPrompt("s-mobile-auth-2", q2Id, mobileCtx);
        await Bun.sleep(10);
        pairingActive = false;
        releasePreSteer();
        await blockPreSteer;

        await expectRejects(promotePromise, "revoked");
        expect(handle2.steers).toHaveLength(0);
    });

    test("preserves an uncertain direct steer on disk when the driver exits mid-steer", async () => {
        const { handle, reg } = startSession("s-exit-steer", { activeSteering: true });
        await manager.sendPrompt("s-exit-steer", "turn 1");
        reg.onEvent({ type: "turn.started", turnId: "t1", startedAt: new Date().toISOString() });
        await queue.drain();

        handle.steerImpl = async () => {
            // Simulate natural process exit removing live session right before steer RPC rejects
            await manager.stopSession("s-exit-steer");
            throw new Error("Codex exited mid-steer");
        };

        const failure = await manager
            .sendPrompt("s-exit-steer", "steered right as codex crashed", undefined, {
                mode: "steer",
            })
            .catch((err: unknown) => err);
        expect(failure).toBeInstanceOf(SendCutOffError);
        await queue.drain();

        const records = await taskStore.readSdkSessionEvents("task-1", "s-exit-steer");
        const checkpoints = records
            .map(
                (line) =>
                    JSON.parse(line) as {
                        kind?: string;
                        queueHeld?: boolean;
                        queuedPrompts?: Array<{ text: string; deliveryState?: string }>;
                    },
            )
            .filter((r) => r.kind === "queue.checkpoint");
        const latest = checkpoints.at(-1);
        expect(latest?.queueHeld).toBe(true);
        expect(latest?.queuedPrompts?.map((p) => [p.text, p.deliveryState])).toEqual([
            ["steered right as codex crashed", "uncertain"],
        ]);
    });

    test("keeps the queue held and prevents auto-drain when mobile authorization fails mid-resume", async () => {
        let pairingActive = true;
        const authManager = new SdkSessionManager({
            taskStore,
            trayStateTracker: new TrayStateTracker(),
            broadcast: () => {},
            sendToClient: () => true,
            sessionQueue: queue,
            getLiveOrStartingOwner: (sessionId) => owners.get(sessionId) ?? null,
            isMobileSessionActive: () => pairingActive,
            isSessionMobileEligibleSync: () => true,
            isSessionMobileEligible: async () => true,
        });

        owners.set("s-resume-revoke", { taskId: "task-1" });
        const handle = new QueueFakeHandle();
        const reg = authManager.registerLiveSession({
            sessionId: "s-resume-revoke",
            agentType: "claude",
            handle,
        });

        await authManager.sendPrompt("s-resume-revoke", "turn 1");
        reg.onEvent({ type: "turn.started", turnId: "t1", startedAt: new Date().toISOString() });
        await authManager.sendPrompt("s-resume-revoke", "paused follow-up", undefined, {
            mode: "queue",
        });
        await authManager.interrupt("s-resume-revoke", { force: false });
        reg.onEvent({
            type: "turn.completed",
            turnId: "t1",
            status: "interrupted",
            finishedAt: new Date().toISOString(),
        });
        await Bun.sleep(15);
        await queue.drain();

        // Revoke mobile pairing right after Resume clears queueHeld, before pre-dispatch checkpoint lands
        const origAppend = taskStore.appendSdkSessionEvents.bind(taskStore);
        let revokeAfterUnhold = true;
        taskStore.appendSdkSessionEvents = async (ownerId, sessionId, lines) => {
            const res = await origAppend(ownerId, sessionId, lines);
            if (revokeAfterUnhold && lines.some((l) => l.includes('"queueHeld":false'))) {
                revokeAfterUnhold = false;
                pairingActive = false;
            }
            return res;
        };

        try {
            const mobileCtx = {
                clientId: "phone-1",
                principal: "mobile" as const,
                mobileSessionId: "ms-1",
            };
            await expectRejects(
                authManager.resumeQueue("s-resume-revoke", undefined, mobileCtx),
                "revoked",
            );
            await Bun.sleep(25);
            await queue.drain();

            expect(handle.prompts.map((p) => p.text)).toEqual(["turn 1"]);
            const snap = await authManager.subscribe("desktop-1", "s-resume-revoke");
            if (snap.kind === "snapshot") {
                expect(snap.snapshot.queueHeld).toBe(true);
                expect(snap.snapshot.queuedPrompts?.map((p) => p.text)).toEqual([
                    "paused follow-up",
                ]);
            }
        } finally {
            taskStore.appendSdkSessionEvents = origAppend;
        }
    });

    test("restores pending uploads when prompt validation rejects a send after claiming attachments", async () => {
        const restoredIds: string[] = [];
        const discardedIds: string[] = [];
        const valManager = new SdkSessionManager({
            taskStore,
            trayStateTracker: new TrayStateTracker(),
            broadcast: () => {},
            sendToClient: () => true,
            sessionQueue: queue,
            getLiveOrStartingOwner: (sessionId) => owners.get(sessionId) ?? null,
            claimAttachments: async (_sid, ids) =>
                ids.map((id) => ({
                    id: `att-${id.replace(/^pending-/, "")}`,
                    name: `${id}.png`,
                    mimeType: "image/png",
                    sizeBytes: 256,
                    file: `/media/${id}.png`,
                })),
            restorePendingAttachments: async (_sid, ids) => {
                restoredIds.push(...ids);
            },
            discardClaimedAttachments: async (_sid, ids) => {
                discardedIds.push(...ids);
            },
        });

        owners.set("s-val-img", { taskId: "task-1" });
        const handle = new QueueFakeHandle();
        handle.validatePrompt = (text) => {
            if (text.startsWith("/")) {
                throw new SdkDefinitivePreDeliveryError("Unsupported slash command");
            }
        };
        valManager.registerLiveSession({
            sessionId: "s-val-img",
            agentType: "opencode",
            handle,
        });

        await expectRejects(
            valManager.sendPrompt("s-val-img", "/unsupported", undefined, {
                attachments: ["pending-keep-me"],
            }),
            "Unsupported slash command",
        );
        await Bun.sleep(5);

        expect(restoredIds).toEqual(["att-keep-me"]);
        expect(discardedIds).toEqual([]);
    });

    test("rechecks mobile authorization before starting a fallback turn after steer rejects", async () => {
        let pairingActive = true;
        const authManager = new SdkSessionManager({
            taskStore,
            trayStateTracker: new TrayStateTracker(),
            broadcast: () => {},
            sendToClient: () => true,
            sessionQueue: queue,
            getLiveOrStartingOwner: (sessionId) => owners.get(sessionId) ?? null,
            isMobileSessionActive: () => pairingActive,
            isSessionMobileEligibleSync: () => true,
            isSessionMobileEligible: async () => true,
        });

        owners.set("s-steer-fallback-auth", { taskId: "task-1" });
        const handle = new QueueFakeHandle();
        handle.activeSteering = true;
        const reg = authManager.registerLiveSession({
            sessionId: "s-steer-fallback-auth",
            agentType: "claude",
            handle,
        });

        await authManager.sendPrompt("s-steer-fallback-auth", "turn 1");
        reg.onEvent({ type: "turn.started", turnId: "t1", startedAt: new Date().toISOString() });

        handle.steerImpl = async () => {
            // Turn finishes and mobile pairing is revoked while steer is in flight
            reg.onEvent({
                type: "turn.completed",
                turnId: "t1",
                status: "completed",
                finishedAt: new Date().toISOString(),
            });
            pairingActive = false;
            throw new SdkDefinitivePreDeliveryError("Turn already ended");
        };

        const mobileCtx = {
            clientId: "phone-1",
            principal: "mobile" as const,
            mobileSessionId: "ms-1",
        };
        await expectRejects(
            authManager.sendPrompt("s-steer-fallback-auth", "fallback steer", mobileCtx, {
                mode: "steer",
            }),
            "revoked",
        );
        expect(handle.prompts.map((p) => p.text)).toEqual(["turn 1"]);
    });

    test("does not roll back an attachment already referenced by an accepted queued prompt on retry failure", async () => {
        const restoredIds: string[] = [];
        const discardedIds: string[] = [];
        const retryManager = new SdkSessionManager({
            taskStore,
            trayStateTracker: new TrayStateTracker(),
            broadcast: () => {},
            sendToClient: () => true,
            sessionQueue: queue,
            getLiveOrStartingOwner: (sessionId) => owners.get(sessionId) ?? null,
            claimAttachments: async (_sid, ids) =>
                ids.map((id) => ({
                    id: `att-${id.replace(/^pending-/, "")}`,
                    name: `${id}.png`,
                    mimeType: "image/png",
                    sizeBytes: 256,
                    file: `/media/${id}.png`,
                })),
            restorePendingAttachments: async (_sid, ids) => {
                restoredIds.push(...ids);
            },
            discardClaimedAttachments: async (_sid, ids) => {
                discardedIds.push(...ids);
            },
        });

        owners.set("s-no-rollback-ref", { taskId: "task-1" });
        const handle = new QueueFakeHandle();
        let rejectNext = false;
        handle.validatePrompt = () => {
            if (rejectNext) throw new SdkDefinitivePreDeliveryError("Rejected retry");
        };
        const reg = retryManager.registerLiveSession({
            sessionId: "s-no-rollback-ref",
            agentType: "claude",
            handle,
        });

        await retryManager.sendPrompt("s-no-rollback-ref", "turn 1");
        reg.onEvent({ type: "turn.started", turnId: "t1", startedAt: new Date().toISOString() });
        await retryManager.sendPrompt("s-no-rollback-ref", "accepted with img", undefined, {
            mode: "queue",
            attachments: ["pending-shared"],
        });

        // Simulate retry of the same pending ID that fails validation: must NOT roll back att-shared
        rejectNext = true;
        await expectRejects(
            retryManager.sendPrompt("s-no-rollback-ref", "retry with same img", undefined, {
                mode: "queue",
                attachments: ["pending-shared"],
            }),
            "Rejected retry",
        );
        await Bun.sleep(5);

        expect(restoredIds).toEqual([]);
        expect(discardedIds).toEqual([]);
    });

    test("persists only one copy of an uncertain direct steer when the first checkpoint append fails transiently", async () => {
        const { handle, reg } = startSession("s-uncertain-once", { activeSteering: true });
        await manager.sendPrompt("s-uncertain-once", "turn 1");
        reg.onEvent({ type: "turn.started", turnId: "t1", startedAt: new Date().toISOString() });
        await queue.drain();

        handle.steerImpl = async () => {
            throw new Error("socket reset mid-steer");
        };

        const origAppend = taskStore.appendSdkSessionEvents.bind(taskStore);
        let failFirst = true;
        taskStore.appendSdkSessionEvents = async (ownerId, sessionId, lines) => {
            if (failFirst && lines.some((l) => l.includes('"queue.checkpoint"'))) {
                failFirst = false;
                throw new Error("transient append error");
            }
            return origAppend(ownerId, sessionId, lines);
        };

        try {
            await expectRejects(
                manager.sendPrompt("s-uncertain-once", "uncertain single copy", undefined, {
                    mode: "steer",
                }),
                "Couldn't confirm",
            );
            await Bun.sleep(20);
            await queue.drain();

            const records = await taskStore.readSdkSessionEvents("task-1", "s-uncertain-once");
            const checkpoints = records
                .map(
                    (line) =>
                        JSON.parse(line) as {
                            kind?: string;
                            queuedPrompts?: Array<{ text: string; deliveryState?: string }>;
                        },
                )
                .filter((r) => r.kind === "queue.checkpoint");
            const latest = checkpoints.at(-1);
            expect(latest?.queuedPrompts?.map((p) => [p.text, p.deliveryState])).toEqual([
                ["uncertain single copy", "uncertain"],
            ]);
        } finally {
            taskStore.appendSdkSessionEvents = origAppend;
        }
    });

    test("waits for an in-flight direct steer to settle before auto-draining queued prompts", async () => {
        const { handle, reg } = startSession("s-steer-defers-drain", { activeSteering: true });
        await manager.sendPrompt("s-steer-defers-drain", "turn 1");
        reg.onEvent({ type: "turn.started", turnId: "t1", startedAt: new Date().toISOString() });
        await manager.sendPrompt("s-steer-defers-drain", "queued next", undefined, {
            mode: "queue",
        });

        let rejectSteer!: (err: Error) => void;
        handle.steerImpl = () =>
            new Promise<void>((_resolve, reject) => {
                rejectSteer = reject;
            });

        const steerPromise = manager.sendPrompt("s-steer-defers-drain", "live steer", undefined, {
            mode: "steer",
        });

        // Turn 1 completes while steer RPC is still pending: queued prompt must NOT drain yet
        reg.onEvent({
            type: "turn.completed",
            turnId: "t1",
            status: "completed",
            finishedAt: new Date().toISOString(),
        });
        await Bun.sleep(20);
        expect(handle.prompts.map((p) => p.text)).toEqual(["turn 1"]);

        // Steer times out (uncertain) -> queue is held and queued prompt STILL does not auto-drain
        rejectSteer(new Error("steer timed out"));
        await expectRejects(steerPromise, "Couldn't confirm");
        await Bun.sleep(20);
        await queue.drain();

        expect(handle.prompts.map((p) => p.text)).toEqual(["turn 1"]);
        const snap = await manager.subscribe("c-sd", "s-steer-defers-drain");
        if (snap.kind === "snapshot") {
            expect(snap.snapshot.queueHeld).toBe(true);
            expect(snap.snapshot.queuedPrompts?.map((p) => [p.text, p.deliveryState])).toEqual([
                ["queued next", undefined],
                ["live steer", "uncertain"],
            ]);
        }
    });

    test("rejects oversized direct steers before invoking the driver so recovery checkpoints always fit", async () => {
        const { handle, reg } = startSession("s-steer-too-big", { activeSteering: true });
        await manager.sendPrompt("s-steer-too-big", "turn 1");
        reg.onEvent({ type: "turn.started", turnId: "t1", startedAt: new Date().toISOString() });

        const hugeSteer = "x".repeat(260 * 1024);
        await expectRejects(
            manager.sendPrompt("s-steer-too-big", hugeSteer, undefined, { mode: "steer" }),
            "steer recovery size",
        );
        expect(handle.steers).toHaveLength(0);
    });

    type Registration = ReturnType<typeof startSession>["reg"];

    function startTurn(reg: Registration, turnId = "t1", startedAt = new Date().toISOString()) {
        reg.onEvent({ type: "turn.started", turnId, startedAt });
    }

    function endTurn(
        reg: Registration,
        turnId = "t1",
        status: "completed" | "failed" | "interrupted" = "completed",
    ) {
        reg.onEvent({
            type: "turn.completed",
            turnId,
            status,
            finishedAt: new Date().toISOString(),
        });
    }

    /** Lets queued microtasks, drains and disk writes run. */
    async function settle(): Promise<void> {
        for (let i = 0; i < 6; i += 1) {
            await Bun.sleep(3);
            await queue.drain();
        }
    }

    function activityOf(sessionId: string) {
        const activity = manager.listActivity().find((entry) => entry.sessionId === sessionId);
        if (!activity) throw new Error(`no activity for ${sessionId}`);
        return activity;
    }

    /** Holds back queue checkpoints until released; `fail` makes them reject instead. */
    function pauseQueueWrites(): { release: () => void; fail: () => void } {
        const original = taskStore.appendSdkSessionEvents.bind(taskStore);
        const gate = Promise.withResolvers<boolean>();
        taskStore.appendSdkSessionEvents = async (ownerId, sessionId, lines) => {
            if (
                lines.some((line) => line.includes('"queue.checkpoint"')) &&
                !(await gate.promise)
            ) {
                throw new Error("disk full");
            }
            await original(ownerId, sessionId, lines);
        };
        const finish = (ok: boolean) => {
            taskStore.appendSdkSessionEvents = original;
            gate.resolve(ok);
        };
        return { release: () => finish(true), fail: () => finish(false) };
    }

    /** Resumes a stopped chat from what it left on disk. */
    async function resumeFromDisk(sessionId: string) {
        await queue.drain();
        const initialRecords = await taskStore.readSdkSessionEvents("task-1", sessionId);
        const handle = new QueueFakeHandle();
        const reg = manager.registerLiveSession({
            sessionId,
            agentType: "claude",
            handle,
            initialRecords,
        });
        return { handle, reg };
    }

    async function queueStateOf(sessionId: string) {
        const response = await manager.subscribe(`state-${sessionId}`, sessionId);
        manager.unsubscribe(`state-${sessionId}`, sessionId);
        if (response.kind !== "snapshot") throw new Error("expected a snapshot");
        return {
            held: response.snapshot.queueHeld === true,
            prompts: response.snapshot.queuedPrompts ?? [],
        };
    }

    describe("activity", () => {
        test("is empty for an idle chat, and carries the running turn's start", () => {
            const { reg } = startSession("a-idle");
            expect(activityOf("a-idle")).toEqual({
                sessionId: "a-idle",
                state: null,
                since: null,
                turnActive: false,
                sendUnconfirmed: false,
                hasTurns: false,
                queueHeld: false,
                queued: false,
                unread: false,
                unreadSince: null,
                newerActivity: false,
                stopped: false,
                turnFailed: false,
                background: { commands: 0, other: 0 },
            });

            startTurn(reg, "t1", "2026-12-22T10:00:00.000Z");
            expect(activityOf("a-idle")).toMatchObject({
                state: "working",
                since: "2026-12-22T10:00:00.000Z",
                turnActive: true,
                hasTurns: true,
            });

            endTurn(reg);
            expect(activityOf("a-idle")).toMatchObject({
                state: null,
                since: null,
                turnActive: false,
                hasTurns: true,
            });
        });

        test("is needs-you for an open request, with or without a running turn", () => {
            const { reg } = startSession("a-ask");
            startTurn(reg);
            reg.onEvent({
                type: "request.opened",
                request: {
                    kind: "approval",
                    requestId: "r1",
                    sessionId: "a-ask",
                    turnId: "t1",
                    createdAt: new Date().toISOString(),
                    requestKind: "command",
                    title: "Run it?",
                    options: ["allow_once", "deny"],
                },
            });
            expect(activityOf("a-ask")).toMatchObject({ state: "needs-you", turnActive: true });
            endTurn(reg);
            expect(activityOf("a-ask")).toMatchObject({ state: "needs-you", turnActive: true });
        });

        test("tells whether messages are queued and an outcome is unread", async () => {
            const { reg } = startSession("a-marks");
            startTurn(reg);
            await manager.sendPrompt("a-marks", "next", undefined, { mode: "queue" });
            expect(activityOf("a-marks")).toMatchObject({ queued: true, unread: false });
            manager.setSendingHeld(true);
            endTurn(reg);
            expect(activityOf("a-marks")).toMatchObject({
                queued: true,
                unread: true,
                turnFailed: false,
            });
        });

        test("settleSends waits for queue saves and driver sends, up to the limit", async () => {
            const { handle } = startSession("a-settle");
            const writes = pauseQueueWrites();
            const removal = manager.removeQueuedPrompt("a-settle", "gone");
            let settled = false;
            const wait = manager.settleSends(5_000).then(() => {
                settled = true;
            });
            await Bun.sleep(40);
            expect(settled).toBe(false);
            writes.release();
            await Promise.all([removal, wait]);

            const reply = deferred();
            handle.sendImpl = () => reply.promise;
            const send = manager.sendPrompt("a-settle", "one");
            await manager.settleSends(30);
            expect(activityOf("a-settle").sendUnconfirmed).toBe(true);
            reply.resolve();
            await send;
        });

        test("passes on the driver's background work", () => {
            const { handle } = startSession("a-bg");
            handle.backgroundWork = () => ({ commands: 2, other: 1 });
            expect(activityOf("a-bg")).toMatchObject({
                state: null,
                background: { commands: 2, other: 1 },
            });
        });

        test("is starting while a chat starts or closes", async () => {
            manager.beginSessionLaunch("a-new");
            expect(activityOf("a-new")).toMatchObject({ state: "starting", hasTurns: false });
            manager.endSessionLaunch("a-new", { cleanupToken: true });
            expect(manager.listActivity()).toEqual([]);

            const { handle, reg } = startSession("a-closing");
            startTurn(reg);
            const closing = deferred();
            handle.close = () => closing.promise;
            const stop = manager.stopSession("a-closing");
            expect(activityOf("a-closing")).toMatchObject({ state: "starting" });
            closing.resolve();
            await stop;
            expect(manager.listActivity()).toEqual([]);
        });

        test("leaves out a chat that couldn't be stopped", async () => {
            const { handle, reg } = startSession("a-stuck");
            startTurn(reg);
            handle.close = async () => {
                throw new Error("still running");
            };
            await expectRejects(manager.stopSession("a-stuck"), "still running");
            expect(manager.has("a-stuck")).toBe(true);
            expect(manager.listActivity()).toEqual([]);
        });

        test("is working while a queue change is being saved, without counting as a turn", async () => {
            startSession("a-write");
            const writes = pauseQueueWrites();
            const removal = manager.removeQueuedPrompt("a-write", "gone");
            expect(activityOf("a-write")).toMatchObject({
                state: "working",
                turnActive: false,
                sendUnconfirmed: false,
                hasTurns: false,
            });
            writes.release();
            await removal;
            expect(activityOf("a-write").state).toBeNull();
        });

        test("reports a send the driver hasn't confirmed: direct, queued, steered and promoted", async () => {
            const { handle, reg } = startSession("a-send", { activeSteering: true });
            let reply = deferred();
            handle.sendImpl = () => reply.promise;
            handle.steerImpl = () => reply.promise;

            const direct = manager.sendPrompt("a-send", "one");
            expect(activityOf("a-send")).toMatchObject({
                state: "working",
                turnActive: false,
                sendUnconfirmed: true,
            });
            startTurn(reg);
            reply.resolve();
            await direct;
            expect(activityOf("a-send").sendUnconfirmed).toBe(false);

            await manager.sendPrompt("a-send", "two", undefined, { mode: "queue" });
            expect(activityOf("a-send").sendUnconfirmed).toBe(false);
            reply = deferred();
            endTurn(reg);
            await settle();
            expect(activityOf("a-send")).toMatchObject({
                state: "working",
                turnActive: false,
                sendUnconfirmed: true,
            });
            startTurn(reg, "t2");
            reply.resolve();
            await settle();
            expect(activityOf("a-send").sendUnconfirmed).toBe(false);

            reply = deferred();
            const steer = manager.sendPrompt("a-send", "three", undefined, { mode: "steer" });
            expect(activityOf("a-send").sendUnconfirmed).toBe(true);
            reply.resolve();
            await steer;

            const queued = await manager.sendPrompt("a-send", "four", undefined, { mode: "queue" });
            reply = deferred();
            const promote = manager.promoteQueuedPrompt("a-send", queued.queuedPromptId ?? "");
            await settle();
            expect(activityOf("a-send").sendUnconfirmed).toBe(true);
            reply.resolve();
            await promote;
            expect(activityOf("a-send").sendUnconfirmed).toBe(false);
        });

        test("is working while a queued message's images are looked up", async () => {
            const { handle, reg } = startSession("a-images");
            startTurn(reg);
            await manager.sendPrompt("a-images", "look", undefined, {
                mode: "queue",
                attachments: ["pending-pic"],
            });
            await manager.interrupt("a-images");
            await manager.stopSession("a-images");
            const resumed = await resumeFromDisk("a-images");
            const lookup = deferred();
            imagesReady = lookup.promise;
            const release = manager.resumeQueue("a-images");
            await settle();
            expect(activityOf("a-images")).toMatchObject({
                state: "working",
                turnActive: false,
                sendUnconfirmed: false,
            });
            lookup.resolve();
            await release;
            expect(handle.prompts).toEqual([]);
            expect(resumed.handle.prompts.map((p) => p.text)).toEqual(["look"]);
            expect(activityOf("a-images").state).toBeNull();
        });

        test("a failed turn during a queue release puts the queue back on hold", async () => {
            for (const release of ["resume", "edit"] as const) {
                const id = `a-release-${release}`;
                const { handle, reg } = startSession(id);
                startTurn(reg);
                const queued = await manager.sendPrompt(id, "next", undefined, { mode: "queue" });
                await manager.interrupt(id);
                endTurn(reg, "t1", "interrupted");
                await settle();
                const writes = pauseQueueWrites();
                const releasing =
                    release === "resume"
                        ? manager.resumeQueue(id)
                        : manager.editQueuedPrompt(id, {
                              promptId: queued.queuedPromptId ?? "",
                              text: "next",
                              promote: true,
                          });
                await Bun.sleep(2);
                startTurn(reg, "timer");
                endTurn(reg, "timer", "failed");
                writes.release();
                await releasing;
                await settle();
                expect(handle.prompts).toEqual([]);
                expect(activityOf(id).queueHeld).toBe(true);
            }
        });

        test("a turn that fails right before a released message goes out holds it back", async () => {
            const { handle, reg } = startSession("a-last-moment");
            startTurn(reg);
            await manager.sendPrompt("a-last-moment", "next", undefined, { mode: "queue" });
            await manager.interrupt("a-last-moment");
            endTurn(reg, "t1", "interrupted");
            await settle();
            // Let the release be saved, then pause the save right before the send.
            const append = taskStore.appendSdkSessionEvents.bind(taskStore);
            const reached = deferred();
            const gate = deferred();
            taskStore.appendSdkSessionEvents = async (ownerId, sessionId, lines) => {
                if (lines.some((line) => line.includes('"uncertain"'))) {
                    reached.resolve();
                    await gate.promise;
                }
                await append(ownerId, sessionId, lines);
            };
            const releasing = manager.resumeQueue("a-last-moment");
            await reached.promise;
            startTurn(reg, "timer");
            endTurn(reg, "timer", "failed");
            gate.resolve();
            await releasing;
            await settle();
            expect(handle.prompts).toEqual([]);
            const { held, prompts } = await queueStateOf("a-last-moment");
            expect(held).toBe(true);
            expect(prompts.map((p) => p.deliveryState ?? null)).toEqual([null]);
        });

        test("Stop doesn't wait for the save of an edit when the queue is on hold already", async () => {
            const { handle, reg } = startSession("a-edit-stop");
            startTurn(reg);
            const queued = await manager.sendPrompt("a-edit-stop", "next", undefined, {
                mode: "queue",
            });
            await manager.interrupt("a-edit-stop");
            let interrupts = 0;
            handle.interruptImpl = async () => void (interrupts += 1);
            const writes = pauseQueueWrites();
            const edit = manager.editQueuedPrompt("a-edit-stop", {
                promptId: queued.queuedPromptId ?? "",
                text: "changed",
            });
            await manager.interrupt("a-edit-stop");
            expect(interrupts).toBe(1);
            writes.release();
            await edit;
        });

        test("reports a queue hold as soon as it is wanted", async () => {
            for (const cause of ["failed", "stop"] as const) {
                const id = `a-hold-${cause}`;
                const { reg } = startSession(id);
                startTurn(reg);
                await manager.sendPrompt(id, "next", undefined, { mode: "queue" });
                const writes = pauseQueueWrites();
                const stop = cause === "stop" ? manager.interrupt(id) : Promise.resolve();
                if (cause === "failed") endTurn(reg, "t1", "failed");
                expect(activityOf(id).queueHeld).toBe(true);
                expect(activityOf(id).stopped).toBe(cause === "stop");
                expect(activityOf(id).turnFailed).toBe(cause === "failed");
                writes.release();
                await stop;
                await settle();
                expect(activityOf(id).queueHeld).toBe(true);
            }
        });

        test("doesn't report a hold when there was nothing to hold", async () => {
            const { reg } = startSession("a-nohold");
            startTurn(reg);
            await manager.interrupt("a-nohold");
            endTurn(reg, "t1", "interrupted");
            await settle();
            expect(activityOf("a-nohold")).toMatchObject({ queueHeld: false, stopped: true });
        });

        test("names the chats whose turn started after stopping began", async () => {
            const before = startSession("a-before");
            const late = startSession("a-late");
            const closing = startSession("a-late-closing");
            startTurn(before.reg);
            expect(manager.turnsStartedWhileStopping()).toEqual([]);

            manager.beginStopping();
            startTurn(late.reg);
            const closed = deferred();
            closing.handle.close = () => closed.promise;
            const stop = manager.stopAllSessions();
            startTurn(closing.reg);
            closed.resolve();
            await stop;
            expect(manager.turnsStartedWhileStopping().sort()).toEqual([
                "a-late",
                "a-late-closing",
            ]);
        });
    });

    describe("a direct send cut off by a stop", () => {
        const summary = (prompts: SdkQueuedPrompt[]) =>
            prompts.map((p) => [p.text, p.deliveryState ?? null]);

        for (const outcome of ["rejects", "never settles"] as const) {
            test(`is kept, unconfirmed and first in line, when the driver ${outcome}`, async () => {
                const { handle } = startSession("c-1");
                const reply = deferred();
                handle.sendImpl = () => reply.promise;
                handle.close = async () => {
                    if (outcome === "rejects") reply.reject(new Error("process gone"));
                };
                const send = manager
                    .sendPrompt("c-1", "direct", undefined, {
                        clientMessageId: "client-1",
                        attachments: ["pending-pic"],
                    })
                    .catch((err: unknown) => err);
                await Bun.sleep(1);
                await manager.sendPrompt("c-1", "after it", undefined, { mode: "queue" });
                await manager.stopSession("c-1");
                expect(await send).toBeInstanceOf(SendCutOffError);
                expect(String(await send)).toContain("Couldn't confirm");

                const resumed = await resumeFromDisk("c-1");
                await settle();
                const { held, prompts } = await queueStateOf("c-1");
                expect(held).toBe(true);
                expect(summary(prompts)).toEqual([
                    ["direct", "uncertain"],
                    ["after it", null],
                ]);
                expect(prompts[0].clientMessageId).toBe("client-1");
                expect(prompts[0].attachments?.map((a) => a.id)).toEqual(["att-pic"]);
                expect(resumed.handle.prompts).toEqual([]);
            });
        }

        for (const order of ["the exit", "the failed send"] as const) {
            test(`is kept when the agent exits by itself while Taskflow stops, ${order} first`, async () => {
                const id = "c-exit";
                const { handle } = startSession(id);
                const reply = deferred();
                handle.sendImpl = () => reply.promise;
                const send = manager.sendPrompt(id, "direct").catch((err: unknown) => err);
                await manager.sendPrompt(id, "after it", undefined, { mode: "queue" });
                manager.beginStopping();
                if (order === "the failed send") {
                    reply.reject(new Error("process gone"));
                    await Bun.sleep(1);
                }
                // What the lifecycle does when an agent exits during a shutdown.
                manager.handleNaturalExit(id);
                void queue.run(id, async () => void owners.delete(id));
                reply.reject(new Error("process gone"));
                expect(String(await send)).toContain("Couldn't confirm");
                await manager.stopAllSessions();
                expect(manager.has(id)).toBe(false);

                owners.set(id, { taskId: "task-1" });
                await resumeFromDisk(id);
                const { held, prompts } = await queueStateOf(id);
                expect(held).toBe(true);
                expect(summary(prompts)).toEqual([
                    ["direct", "uncertain"],
                    ["after it", null],
                ]);
            });
        }

        test("fits next to a large queue, and the chat can go on with both", async () => {
            const { handle } = startSession("c-big");
            const reply = deferred();
            handle.sendImpl = () => reply.promise;
            const send = manager
                .sendPrompt("c-big", "x".repeat(250 * 1024))
                .catch((err: unknown) => err);
            await manager.sendPrompt("c-big", "y".repeat(100 * 1024), undefined, { mode: "queue" });
            await manager.stopSession("c-big");
            reply.reject(new Error("process gone"));
            await send;
            const resumed = await resumeFromDisk("c-big");
            const { prompts } = await queueStateOf("c-big");
            expect(prompts.map((p) => p.text.length)).toEqual([250 * 1024, 100 * 1024]);
            await manager.removeQueuedPrompt("c-big", prompts[0].id);
            await manager.resumeQueue("c-big");
            expect(resumed.handle.prompts.map((p) => p.text.length)).toEqual([100 * 1024]);
        });

        test("a queued message whose send never began isn't marked unconfirmed", async () => {
            const { handle, reg } = startSession("c-unsent");
            startTurn(reg);
            await manager.sendPrompt("c-unsent", "queued", undefined, { mode: "queue" });
            const writes = pauseQueueWrites();
            endTurn(reg);
            await Bun.sleep(2);
            const stop = manager.stopSession("c-unsent");
            writes.release();
            await stop;
            expect(handle.prompts).toEqual([]);
            await resumeFromDisk("c-unsent");
            expect(summary((await queueStateOf("c-unsent")).prompts)).toEqual([["queued", null]]);
        });

        test("a queued message isn't sent, or marked unconfirmed, once stopping began", async () => {
            for (const exits of [false, true]) {
                const id = `c-fence-${exits}`;
                const { handle, reg } = startSession(id);
                startTurn(reg);
                await manager.sendPrompt(id, "queued", undefined, { mode: "queue" });
                const writes = pauseQueueWrites();
                endTurn(reg);
                await Bun.sleep(2);
                manager.beginStopping();
                if (exits) {
                    manager.handleNaturalExit(id);
                    void queue.run(id, async () => void owners.delete(id));
                }
                writes.release();
                await settle();
                expect(handle.prompts).toEqual([]);
                await manager.stopAllSessions();
                owners.set(id, { taskId: "task-1" });
                await resumeFromDisk(id);
                expect(summary((await queueStateOf(id)).prompts)).toEqual([["queued", null]]);
                await manager.stopSession(id);
            }
        });

        test("is not kept when the driver definitely didn't take it, or took it", async () => {
            for (const outcome of ["refused", "taken"] as const) {
                const id = `c-${outcome}`;
                const { handle } = startSession(id);
                const reply = deferred();
                handle.sendImpl = () => reply.promise;
                handle.close = async () => {
                    if (outcome === "taken") reply.resolve();
                    else reply.reject(new SdkDefinitivePreDeliveryError("closed"));
                };
                const send = manager.sendPrompt(id, "direct").catch((err: unknown) => err);
                await manager.stopSession(id);
                const result = await send;
                if (outcome === "refused") expect(result).toBeInstanceOf(Error);
                await resumeFromDisk(id);
                expect((await queueStateOf(id)).prompts).toEqual([]);
            }
        });

        test("only rejects while the chat goes on", async () => {
            const { handle } = startSession("c-live");
            handle.sendImpl = async () => {
                throw new Error("hiccup");
            };
            await expectRejects(manager.sendPrompt("c-live", "direct"), "hiccup");
            expect((await queueStateOf("c-live")).prompts).toEqual([]);
        });

        test("keeps an unsettled steer once, behind what was queued", async () => {
            const { handle, reg } = startSession("c-steer", { activeSteering: true });
            startTurn(reg);
            await manager.sendPrompt("c-steer", "queued", undefined, { mode: "queue" });
            const reply = deferred();
            handle.steerImpl = () => reply.promise;
            const steer = manager
                .sendPrompt("c-steer", "steered", undefined, { mode: "steer" })
                .catch((err: unknown) => err);
            await manager.stopSession("c-steer");
            reply.reject(new Error("process gone"));
            expect(String(await steer)).toContain("Couldn't confirm");
            await resumeFromDisk("c-steer");
            expect(summary((await queueStateOf("c-steer")).prompts)).toEqual([
                ["queued", null],
                ["steered", "uncertain"],
            ]);
        });

        test("doesn't duplicate a queued send, which has its own checkpoint", async () => {
            const { handle, reg } = startSession("c-queued");
            startTurn(reg);
            await manager.sendPrompt("c-queued", "queued", undefined, { mode: "queue" });
            const reply = deferred();
            handle.sendImpl = () => reply.promise;
            handle.close = async () => reply.reject(new Error("process gone"));
            endTurn(reg);
            await settle();
            await manager.stopSession("c-queued");
            await resumeFromDisk("c-queued");
            expect(summary((await queueStateOf("c-queued")).prompts)).toEqual([
                ["queued", "uncertain"],
            ]);
        });
    });

    describe("while sending is held", () => {
        const HELD = "Taskflow is about to restart. This message will be sent afterwards.";
        const desktop = { clientId: "ui", principal: "local" as const };
        const texts = (handle: QueueFakeHandle) => handle.prompts.map((p) => p.text);

        test("a prompt to an idle chat is queued and goes out once on release", async () => {
            const { handle } = startSession("h-idle");
            // Without mode and clientMessageId: a chat's first prompt from the desktop.
            const first = startSession("h-first");
            manager.setSendingHeld(true);
            expect(manager.isSendingHeld()).toBe(true);
            const sent = await manager.sendPrompt("h-idle", "hi", undefined, { mode: "queue" });
            const firstSent = await manager.sendPrompt("h-first", "start", desktop);
            expect([sent.disposition, firstSent.disposition]).toEqual(["queued", "queued"]);
            await settle();
            expect([...texts(handle), ...texts(first.handle)]).toEqual([]);

            manager.setSendingHeld(false);
            await settle();
            expect(manager.isSendingHeld()).toBe(false);
            expect(texts(handle)).toEqual(["hi"]);
            expect(texts(first.handle)).toEqual(["start"]);
        });

        test("prompts sent during a turn are queued, steers and older clients too, and go out in order", async () => {
            const { handle, reg } = startSession("h-turn", { activeSteering: true });
            startTurn(reg);
            manager.setSendingHeld(true);
            const steer = await manager.sendPrompt("h-turn", "one", undefined, { mode: "steer" });
            const legacy = await manager.sendPrompt("h-turn", "two", desktop);
            expect([steer.disposition, legacy.disposition]).toEqual(["queued", "queued"]);
            endTurn(reg);
            await settle();
            expect(handle.steers).toEqual([]);
            expect(texts(handle)).toEqual([]);
            expect(activityOf("h-turn")).toMatchObject({ state: null, queueHeld: false });

            manager.setSendingHeld(false);
            await settle();
            expect(texts(handle)).toEqual(["one", "two"]);
        });

        test("a steer the agent turns down is queued instead of starting a turn", async () => {
            for (const ErrorType of [SdkSteerUnsupportedError, SdkDefinitivePreDeliveryError]) {
                const id = `h-steer-${ErrorType.name}`;
                const { handle, reg } = startSession(id, { activeSteering: true });
                startTurn(reg);
                handle.steerImpl = async () => {
                    manager.setSendingHeld(true);
                    endTurn(reg);
                    throw new ErrorType("no active turn");
                };
                const sent = await manager.sendPrompt(id, "late", undefined, { mode: "steer" });
                expect(sent.disposition).toBe("queued");
                expect(texts(handle)).toEqual([]);
                manager.setSendingHeld(false);
                await settle();
                expect(texts(handle)).toEqual(["late"]);
            }
        });

        test("the hold can't be ended once the shutdown began", async () => {
            const { handle } = startSession("h-stopping");
            manager.setSendingHeld(true);
            await manager.sendPrompt("h-stopping", "hi", undefined, { mode: "queue" });
            manager.beginStopping();
            manager.setSendingHeld(false);
            await settle();
            expect(manager.isSendingHeld()).toBe(true);
            expect(texts(handle)).toEqual([]);
        });

        test("Stop still holds the queue, and release sends nothing", async () => {
            const { handle, reg } = startSession("h-stop");
            startTurn(reg);
            manager.setSendingHeld(true);
            await manager.sendPrompt("h-stop", "next", undefined, { mode: "queue" });
            await manager.interrupt("h-stop");
            endTurn(reg, "t1", "interrupted");
            await settle();
            expect(activityOf("h-stop").queueHeld).toBe(true);
            manager.setSendingHeld(false);
            await settle();
            expect(texts(handle)).toEqual([]);
        });

        test("an unconfirmed message reaching the front puts the queue on hold only after release", async () => {
            const { handle, reg } = startSession("h-uncertain", { activeSteering: true });
            startTurn(reg);
            await manager.sendPrompt("h-uncertain", "first", undefined, { mode: "queue" });
            handle.steerImpl = async () => {
                throw new Error("hiccup");
            };
            await expectRejects(
                manager.sendPrompt("h-uncertain", "second", undefined, { mode: "steer" }),
                "Couldn't confirm",
            );
            endTurn(reg);
            await settle();
            handle.sendImpl = async (text) => {
                handle.prompts.push({ text });
                startTurn(reg, "t2");
            };
            await manager.resumeQueue("h-uncertain");
            manager.setSendingHeld(true);
            endTurn(reg, "t2");
            await settle();
            expect((await queueStateOf("h-uncertain")).held).toBe(false);

            manager.setSendingHeld(false);
            await settle();
            expect((await queueStateOf("h-uncertain")).held).toBe(true);
            expect(texts(handle)).toEqual(["first"]);
        });

        test("sending a queued message now is refused", async () => {
            const { handle } = startSession("h-now");
            manager.setSendingHeld(true);
            const queued = await manager.sendPrompt("h-now", "one", undefined, { mode: "queue" });
            await expectRejects(manager.resumeQueue("h-now"), HELD);
            await expectRejects(
                manager.promoteQueuedPrompt("h-now", queued.queuedPromptId ?? ""),
                HELD,
            );
            await settle();
            expect(texts(handle)).toEqual([]);
            expect((await queueStateOf("h-now")).held).toBe(false);
        });

        test("edit-and-send saves the edit in place and says why it wasn't sent", async () => {
            const { handle } = startSession("h-edit");
            manager.setSendingHeld(true);
            await manager.sendPrompt("h-edit", "one", undefined, { mode: "queue" });
            const two = await manager.sendPrompt("h-edit", "two", undefined, { mode: "queue" });
            const edited = await manager.editQueuedPrompt("h-edit", {
                promptId: two.queuedPromptId ?? "",
                text: "two, edited",
                promote: true,
            });
            expect(edited).toEqual({ success: true, committedRevision: 2, promoteError: HELD });
            await settle();
            expect(texts(handle)).toEqual([]);
            const { held, prompts } = await queueStateOf("h-edit");
            expect(held).toBe(false);
            expect(prompts.map((p) => p.text)).toEqual(["one", "two, edited"]);
        });

        test("a full queue still says so", async () => {
            startSession("h-full");
            manager.setSendingHeld(true);
            for (let i = 0; i < SDK_MAX_QUEUED_PROMPTS; i += 1) {
                await manager.sendPrompt("h-full", `m${i}`, undefined, { mode: "queue" });
            }
            await expectRejects(manager.sendPrompt("h-full", "extra", desktop), "Queue is full");
        });
    });

    describe("sending ahead", () => {
        const texts = (handle: QueueFakeHandle) => handle.prompts.map((p) => p.text);
        const send = (id: string, text = "all", ctx?: ClientContext) =>
            manager.sendPrompt(id, text, ctx, { mode: "steer", ahead: true });

        async function queueStateTexts(id: string) {
            const { held, prompts } = await queueStateOf(id);
            return { held, queued: prompts.map((p) => p.text) };
        }

        /** A chat in a turn, with "old" queued. */
        async function working(id: string, opts?: { activeSteering?: boolean }) {
            const session = startSession(id, opts);
            startTurn(session.reg);
            await manager.sendPrompt(id, "old", undefined, { mode: "queue" });
            return session;
        }

        /** An idle chat whose queue, with "old" in it, a failed turn put on hold. */
        async function paused(id: string, opts?: { activeSteering?: boolean }) {
            const session = await working(id, opts);
            endTurn(session.reg, "t1", "failed");
            await settle();
            expect(await queueStateTexts(id)).toEqual({ held: true, queued: ["old"] });
            return session;
        }

        test("an idle chat starts at once", async () => {
            const { handle } = startSession("ah-idle");
            expect((await send("ah-idle")).disposition).toBe("started");
            expect(texts(handle)).toEqual(["all"]);
        });

        test("an idle chat with a paused queue starts at once, and the queue stays paused", async () => {
            const { handle, reg } = await paused("ah-paused");
            expect((await send("ah-paused")).disposition).toBe("started");
            startTurn(reg, "t2");
            endTurn(reg, "t2");
            await settle();
            expect(texts(handle)).toEqual(["all"]);
            expect(await queueStateTexts("ah-paused")).toEqual({ held: true, queued: ["old"] });
        });

        test("goes into a turn that takes it, past the queue", async () => {
            const { handle } = await working("ah-steer", { activeSteering: true });
            expect((await send("ah-steer")).disposition).toBe("steered");
            expect(handle.steers.map((s) => s.text)).toEqual(["all"]);
            expect(await queueStateTexts("ah-steer")).toEqual({ held: false, queued: ["old"] });
        });

        test("goes into the turn also when the queue is paused", async () => {
            const { handle, reg } = await paused("ah-steer-paused", { activeSteering: true });
            startTurn(reg, "t2");
            expect((await send("ah-steer-paused")).disposition).toBe("steered");
            expect(handle.steers.map((s) => s.text)).toEqual(["all"]);
        });

        test("is the next message of an agent that takes nothing during a turn", async () => {
            const { handle, reg } = await working("ah-queue");
            expect((await send("ah-queue")).disposition).toBe("queued");
            expect(await queueStateTexts("ah-queue")).toEqual({
                held: false,
                queued: ["all", "old"],
            });
            handle.sendImpl = async (text) => {
                handle.prompts.push({ text });
                startTurn(reg, "t2");
            };
            endTurn(reg);
            await settle();
            expect(texts(handle)).toEqual(["all"]);
        });

        test("waits behind an open request, ahead of the queue", async () => {
            const { handle, reg } = await working("ah-ask", { activeSteering: true });
            reg.onEvent({
                type: "request.opened",
                request: {
                    kind: "approval",
                    requestId: "r1",
                    sessionId: "ah-ask",
                    turnId: "t1",
                    createdAt: new Date().toISOString(),
                    requestKind: "command",
                    title: "Run it?",
                    options: ["allow_once", "deny"],
                },
            });
            expect((await send("ah-ask")).disposition).toBe("queued");
            expect((await queueStateTexts("ah-ask")).queued).toEqual(["all", "old"]);
            handle.sendImpl = async (text) => {
                handle.prompts.push({ text });
                startTurn(reg, "t2");
            };
            reg.onEvent({ type: "request.resolved", requestId: "r1" });
            endTurn(reg);
            await settle();
            expect(texts(handle)).toEqual(["all"]);
        });

        test("a second one goes behind the first, ahead of the queue", async () => {
            const { handle, reg } = await working("ah-two");
            await send("ah-two", "stop");
            await send("ah-two", "go on");
            expect((await queueStateTexts("ah-two")).queued).toEqual(["stop", "go on", "old"]);
            let turn = 1;
            handle.sendImpl = async (text) => {
                handle.prompts.push({ text });
                turn += 1;
                startTurn(reg, `t${turn}`);
            };
            endTurn(reg);
            await settle();
            endTurn(reg, "t2");
            await settle();
            expect(texts(handle)).toEqual(["stop", "go on"]);
        });

        test("doesn't go into the turn while an earlier one waits for its end", async () => {
            const { handle } = await working("ah-two-steer", { activeSteering: true });
            handle.steerImpl = async () => {
                throw new SdkDefinitivePreDeliveryError("not now");
            };
            await send("ah-two-steer", "stop");
            handle.steerImpl = undefined;
            expect((await send("ah-two-steer", "go on")).disposition).toBe("queued");
            expect((await queueStateTexts("ah-two-steer")).queued).toEqual([
                "stop",
                "go on",
                "old",
            ]);
        });

        test("the order of two survives saving and loading the queue", async () => {
            const first = await working("ah-two-saved");
            await send("ah-two-saved", "stop");
            const { prompts } = await queueStateOf("ah-two-saved");
            owners.set("ah-two-loaded", { taskId: "task-1" });
            const reg = manager.registerLiveSession({
                sessionId: "ah-two-loaded",
                agentType: "claude",
                handle: new QueueFakeHandle(),
                initialRecords: [
                    JSON.stringify({
                        v: 1,
                        timestamp: new Date().toISOString(),
                        kind: "queue.checkpoint",
                        queuedPrompts: prompts,
                        queueHeld: false,
                    }),
                ],
            });
            startTurn(reg);
            await send("ah-two-loaded", "go on");
            expect((await queueStateTexts("ah-two-loaded")).queued).toEqual([
                "stop",
                "go on",
                "old",
            ]);
            expect(first.handle.prompts).toEqual([]);
        });

        test("fits a full queue", async () => {
            const { reg } = startSession("ah-full");
            startTurn(reg);
            for (let i = 0; i < SDK_MAX_QUEUED_PROMPTS; i += 1) {
                await manager.sendPrompt("ah-full", `m${i}`, undefined, { mode: "queue" });
            }
            expect((await send("ah-full")).disposition).toBe("queued");
            const { queued } = await queueStateTexts("ah-full");
            expect(queued).toHaveLength(SDK_MAX_QUEUED_PROMPTS + 1);
            expect(queued[0]).toBe("all");
        });

        test("is queued first when the agent turns down the steer", async () => {
            for (const ErrorType of [SdkSteerUnsupportedError, SdkDefinitivePreDeliveryError]) {
                const id = `ah-refused-${ErrorType.name}`;
                const { handle } = await working(id, { activeSteering: true });
                handle.steerImpl = async () => {
                    throw new ErrorType("not now");
                };
                expect((await send(id)).disposition).toBe("queued");
                expect((await queueStateTexts(id)).queued).toEqual(["all", "old"]);
            }
        });

        test("goes out once when the turn ends during the steer", async () => {
            const { handle, reg } = await working("ah-late", { activeSteering: true });
            handle.steerImpl = async () => {
                endTurn(reg);
                throw new SdkDefinitivePreDeliveryError("no active turn");
            };
            handle.sendImpl = async (text) => {
                handle.prompts.push({ text });
                startTurn(reg, "t2");
            };
            await send("ah-late");
            await settle();
            expect(texts(handle)).toEqual(["all"]);
            expect((await queueStateTexts("ah-late")).queued).toEqual(["old"]);
        });

        test("the same with a paused queue, which stays paused", async () => {
            const { handle, reg } = await paused("ah-late-paused", { activeSteering: true });
            startTurn(reg, "t2");
            handle.steerImpl = async () => {
                endTurn(reg, "t2");
                throw new SdkDefinitivePreDeliveryError("no active turn");
            };
            expect((await send("ah-late-paused")).disposition).toBe("started");
            await settle();
            expect(texts(handle)).toEqual(["all"]);
            expect(await queueStateTexts("ah-late-paused")).toEqual({
                held: true,
                queued: ["old"],
            });
        });

        test("links the phone that sent it to the chat, so that unpairing it cuts the chat off", async () => {
            startSession("ah-phone");
            manager.mintAgentToken("ah-phone");
            const phone: ClientContext = {
                clientId: "m-1",
                principal: "mobile",
                mobileSessionId: "ms-1",
            };
            await send("ah-phone", "all", phone);
            expect(manager.getLinkedPhones("ah-phone")).toEqual(["ms-1"]);
        });

        test("waits while sending is held, and goes out once", async () => {
            const { handle } = startSession("ah-held");
            manager.setSendingHeld(true);
            expect((await send("ah-held")).disposition).toBe("queued");
            await settle();
            expect(texts(handle)).toEqual([]);
            manager.setSendingHeld(false);
            await settle();
            expect(texts(handle)).toEqual(["all"]);
        });

        test("a slash command is the next message, not part of the turn", async () => {
            const { handle } = await working("ah-slash", { activeSteering: true });
            expect((await send("ah-slash", "/compact")).disposition).toBe("queued");
            expect(handle.steers).toEqual([]);
            expect((await queueStateTexts("ah-slash")).queued).toEqual(["/compact", "old"]);
        });
    });

    describe("continuing after a restart", () => {
        const texts = (handle: QueueFakeHandle) => handle.prompts.map((p) => p.text);
        const defaults = {
            message: null,
            releaseQueue: false,
            unread: false,
            unreadSince: null,
            mayHandOff: () => true,
        };

        /** A chat resumed from saved records with these messages queued; each send starts a turn. */
        function resumeWithQueue(
            sessionId: string,
            queued: Array<{ text: string; deliveryState?: "uncertain" }>,
        ) {
            owners.set(sessionId, { taskId: "task-1" });
            const handle = new QueueFakeHandle();
            const reg = manager.registerLiveSession({
                sessionId,
                agentType: "claude",
                handle,
                initialRecords: [
                    JSON.stringify({
                        v: 1,
                        timestamp: new Date().toISOString(),
                        kind: "queue.checkpoint",
                        queuedPrompts: queued.map((entry, i) => ({
                            id: `q${i}`,
                            revision: 1,
                            createdAt: new Date().toISOString(),
                            ...entry,
                        })),
                        queueHeld: false,
                    }),
                ],
            });
            let turns = 0;
            handle.sendImpl = async (text) => {
                handle.prompts.push({ text });
                turns += 1;
                startTurn(reg, `t${turns}`);
            };
            const finishTurn = async () => {
                endTurn(reg, `t${turns}`);
                await settle();
            };
            return { handle, reg, finishTurn };
        }

        const AB = [{ text: "A" }, { text: "B" }];

        async function expectOnHold(sessionId: string, left = ["A", "B"]) {
            const { held, prompts } = await queueStateOf(sessionId);
            expect(held).toBe(true);
            expect(prompts.map((p) => p.text)).toEqual(left);
        }

        test("the message goes out before the queue, one per turn", async () => {
            const { handle, finishTurn } = resumeWithQueue("r-1", AB);
            const result = await manager.continueAfterRestart("r-1", {
                ...defaults,
                message: "go on",
                releaseQueue: true,
            });
            expect(result).toBe("done");
            await settle();
            expect(texts(handle)).toEqual(["go on"]);
            await finishTurn();
            expect(texts(handle)).toEqual(["go on", "A"]);
            await finishTurn();
            expect(texts(handle)).toEqual(["go on", "A", "B"]);
            await finishTurn();
            expect(await queueStateOf("r-1")).toEqual({ held: false, prompts: [] });
        });

        test("a refused message keeps the hold, also while a new message is being queued", async () => {
            const { handle } = resumeWithQueue("r-refused", AB);
            const reply = deferred();
            handle.sendImpl = async (text) => {
                if (text === "go on") await reply.promise;
                handle.prompts.push({ text });
            };
            const writes = pauseQueueWrites();
            const continuing = manager.continueAfterRestart("r-refused", {
                ...defaults,
                message: "go on",
                releaseQueue: true,
            });
            await Bun.sleep(1);
            const added = manager.sendPrompt("r-refused", "C", undefined, { mode: "queue" });
            await Bun.sleep(1);
            reply.reject(new Error("refused"));
            await Bun.sleep(1);
            expect(activityOf("r-refused").queueHeld).toBe(true);
            writes.release();
            await expectRejects(continuing, "refused");
            await added;
            await settle();
            await expectOnHold("r-refused", ["A", "B", "C"]);
            expect(texts(handle)).toEqual([]);
        });

        // Clients without queue UI start right away, also with the queue on hold.
        test("a chat the owner already uses gets the message as the next one in its queue", async () => {
            const { handle, finishTurn } = resumeWithQueue("r-busy", AB);
            await manager.sendPrompt("r-busy", "hello");
            const result = await manager.continueAfterRestart("r-busy", {
                ...defaults,
                message: "go on",
                releaseQueue: true,
            });
            expect(result).toBe("done");
            await settle();
            expect(texts(handle)).toEqual(["hello"]);
            expect((await queueStateOf("r-busy")).prompts.map((p) => p.text)).toEqual([
                "go on",
                "A",
                "B",
            ]);
            await finishTurn();
            expect(texts(handle)).toEqual(["hello", "go on"]);
            await finishTurn();
            expect(texts(handle)).toEqual(["hello", "go on", "A"]);
        });

        test("in a busy chat the queue stays on hold without a release, or when Stop follows", async () => {
            for (const releaseQueue of [false, true]) {
                const id = `r-busy-${releaseQueue}`;
                const { handle, finishTurn } = resumeWithQueue(id, AB);
                await manager.sendPrompt(id, "hello");
                const opts = { ...defaults, message: "go on", releaseQueue };
                await manager.continueAfterRestart(id, opts);
                if (releaseQueue) await manager.interrupt(id);
                await finishTurn();
                expect(texts(handle)).toEqual(["hello"]);
                await expectOnHold(id, ["go on", "A", "B"]);
            }
        });

        test("Stop while a busy chat's release is being saved keeps the queue on hold", async () => {
            const { handle, finishTurn } = resumeWithQueue("r-busy-save", AB);
            await manager.sendPrompt("r-busy-save", "hello");
            const writes = pauseQueueWrites();
            const continuing = manager.continueAfterRestart("r-busy-save", {
                ...defaults,
                message: "go on",
                releaseQueue: true,
            });
            await Bun.sleep(1);
            const stop = manager.interrupt("r-busy-save");
            writes.release();
            await Promise.all([continuing, stop]);
            await finishTurn();
            expect(texts(handle)).toEqual(["hello"]);
            await expectOnHold("r-busy-save", ["go on", "A", "B"]);
        });

        test("the turn the restart itself cut off doesn't keep the queue on hold", async () => {
            const { reg } = startSession("r-cut");
            startTurn(reg);
            await manager.sendPrompt("r-cut", "A", undefined, { mode: "queue" });
            await manager.stopSession("r-cut");
            const resumed = await resumeFromDisk("r-cut");
            resumed.reg.markPublished();
            await manager.continueAfterRestart("r-cut", {
                ...defaults,
                message: "go on",
                releaseQueue: true,
            });
            startTurn(resumed.reg, "t2");
            endTurn(resumed.reg, "t2");
            await settle();
            expect(texts(resumed.handle)).toEqual(["go on", "A"]);
        });

        test("a turn that failed since the resume keeps the queue on hold", async () => {
            const { handle, reg, finishTurn } = resumeWithQueue("r-failed-before", AB);
            await manager.sendPrompt("r-failed-before", "hello");
            endTurn(reg, "t1", "failed");
            await settle();
            await manager.continueAfterRestart("r-failed-before", {
                ...defaults,
                message: "go on",
                releaseQueue: true,
            });
            await finishTurn();
            expect(texts(handle)).toEqual(["hello", "go on"]);
            await expectOnHold("r-failed-before");
        });

        test("waits while sending is held for the next restart", async () => {
            const { handle } = resumeWithQueue("r-held", AB);
            const opts = { ...defaults, message: "go on", releaseQueue: true, unread: true };
            manager.setSendingHeld(true);
            expect(await manager.continueAfterRestart("r-held", opts)).toBe("paused");
            await settle();
            expect(texts(handle)).toEqual([]);
            expect(manager.getUnseenOutcomeId("r-held")).toBeNull();
            await expectOnHold("r-held");

            manager.setSendingHeld(false);
            expect(await manager.continueAfterRestart("r-held", opts)).toBe("done");
            await settle();
            expect(texts(handle)).toEqual(["go on"]);
        });

        test("without a release only the message goes out", async () => {
            for (const early of [false, true]) {
                const id = `r-keep-${early}`;
                const { handle, reg, finishTurn } = resumeWithQueue(id, AB);
                if (early) {
                    // The turn is over before the driver answers the send.
                    handle.sendImpl = async (text) => {
                        handle.prompts.push({ text });
                        startTurn(reg, "early");
                        endTurn(reg, "early");
                        await Bun.sleep(2);
                    };
                }
                await manager.continueAfterRestart(id, { ...defaults, message: "go on" });
                if (!early) await finishTurn();
                await settle();
                expect(texts(handle)).toEqual(["go on"]);
                await expectOnHold(id);
            }
        });

        test("without a message the queue is released, or nothing happens at all", async () => {
            const released = resumeWithQueue("r-release", AB);
            await manager.continueAfterRestart("r-release", { ...defaults, releaseQueue: true });
            await settle();
            expect(texts(released.handle)).toEqual(["A"]);
            await released.finishTurn();
            expect(texts(released.handle)).toEqual(["A", "B"]);

            const kept = resumeWithQueue("r-nothing", AB);
            await manager.continueAfterRestart("r-nothing", defaults);
            await settle();
            expect(texts(kept.handle)).toEqual([]);
            await expectOnHold("r-nothing");
        });

        test("a turn that fails before the send settles keeps the queue on hold", async () => {
            const { handle, reg } = resumeWithQueue("r-fail", AB);
            handle.sendImpl = async (text) => {
                handle.prompts.push({ text });
                startTurn(reg, "t1");
                endTurn(reg, "t1", "failed");
                await Bun.sleep(2);
            };
            await manager.continueAfterRestart("r-fail", {
                ...defaults,
                message: "go on",
                releaseQueue: true,
            });
            await settle();
            expect(texts(handle)).toEqual(["go on"]);
            await expectOnHold("r-fail");
        });

        test("Stop during the send or during the save after it keeps the queue on hold", async () => {
            for (const moment of ["send", "save"] as const) {
                const id = `r-stop-${moment}`;
                const { handle } = resumeWithQueue(id, AB);
                const reply = deferred();
                const sent = deferred();
                handle.sendImpl = async (text) => {
                    handle.prompts.push({ text });
                    sent.resolve();
                    if (moment === "send") await reply.promise;
                };
                const writes = moment === "save" ? pauseQueueWrites() : null;
                const continuing = manager.continueAfterRestart(id, {
                    ...defaults,
                    message: "go on",
                    releaseQueue: true,
                });
                await sent.promise;
                await Bun.sleep(1);
                const stop = manager.interrupt(id);
                reply.resolve();
                writes?.release();
                await Promise.all([continuing, stop]);
                await settle();
                expect(texts(handle)).toEqual(["go on"]);
                await expectOnHold(id);
            }
        });

        test("Stop before the hand-off means nothing is sent", async () => {
            const { handle } = resumeWithQueue("r-stopped", AB);
            await manager.interrupt("r-stopped");
            const result = await manager.continueAfterRestart("r-stopped", {
                ...defaults,
                message: "go on",
                releaseQueue: true,
            });
            await settle();
            expect(result).toBe("done");
            expect(texts(handle)).toEqual([]);
            await expectOnHold("r-stopped");
        });

        test("pauses without changing anything, and can be called again", async () => {
            const { handle, finishTurn } = resumeWithQueue("r-pause", AB);
            const opts = { ...defaults, message: "go on", releaseQueue: true, unread: true };
            expect(
                await manager.continueAfterRestart("r-pause", { ...opts, mayHandOff: () => false }),
            ).toBe("paused");
            expect(manager.getUnseenOutcomeId("r-pause")).toBeNull();

            // Asked only once pending queue changes are saved.
            let allowed = true;
            const writes = pauseQueueWrites();
            const removal = manager.removeQueuedPrompt("r-pause", "gone");
            const waiting = manager.continueAfterRestart("r-pause", {
                ...opts,
                mayHandOff: () => allowed,
            });
            await Bun.sleep(2);
            allowed = false;
            writes.release();
            await removal;
            expect(await waiting).toBe("paused");
            await settle();
            expect(texts(handle)).toEqual([]);
            await expectOnHold("r-pause");

            expect(await manager.continueAfterRestart("r-pause", opts)).toBe("done");
            await finishTurn();
            await finishTurn();
            await finishTurn();
            expect(texts(handle)).toEqual(["go on", "A", "B"]);
        });

        test("a failed send rejects and keeps the queue on hold", async () => {
            const { handle } = resumeWithQueue("r-reject", AB);
            handle.sendImpl = async () => {
                throw new Error("agent is gone");
            };
            await expectRejects(
                manager.continueAfterRestart("r-reject", {
                    ...defaults,
                    message: "go on",
                    releaseQueue: true,
                }),
                "agent is gone",
            );
            await settle();
            expect(texts(handle)).toEqual([]);
            await expectOnHold("r-reject");
        });

        test("an unconfirmed first message stays on hold, and the message still goes out", async () => {
            const { handle, finishTurn } = resumeWithQueue("r-uncertain", [
                { text: "A", deliveryState: "uncertain" },
                { text: "B" },
            ]);
            await manager.continueAfterRestart("r-uncertain", {
                ...defaults,
                message: "go on",
                releaseQueue: true,
            });
            await finishTurn();
            expect(texts(handle)).toEqual(["go on"]);
            await expectOnHold("r-uncertain");
        });

        test("an unread result is marked again until someone views the chat", async () => {
            resumeWithQueue("r-unread", []);
            await manager.continueAfterRestart("r-unread", { ...defaults, unread: true });
            expect(manager.getGlobalSessionStatus("r-unread")).toBe("attention");
            await manager.visit("r-unread", manager.getUnseenOutcomeId("r-unread") ?? "", {
                clientId: "ui",
                principal: "local",
            });
            expect(manager.getGlobalSessionStatus("r-unread")).not.toBe("attention");
        });

        test("an unread result keeps the time it had before the restart", async () => {
            const unreadSince = "2026-12-23T10:00:00.000Z";
            const published = (sessionId: string) =>
                broadcasts
                    .filter((event) => event.type === MSG.SESSION_STATUS)
                    .map((event) => event.payload as SessionStatusEvent)
                    .filter((status) => status.sessionId === sessionId)
                    .at(-1);
            resumeWithQueue("r-since", []);
            await manager.continueAfterRestart("r-since", {
                ...defaults,
                unread: true,
                unreadSince,
            });
            expect(manager.getUnseenOutcomeTimes()).toEqual({ "r-since": unreadSince });
            expect(published("r-since")).toMatchObject({
                status: "attention",
                outcome: manager.getUnseenOutcomeId("r-since"),
                outcomeAt: unreadSince,
            });
            resumeWithQueue("r-untimed", []);
            await manager.continueAfterRestart("r-untimed", { ...defaults, unread: true });
            expect(manager.getUnseenOutcomeId("r-untimed")).not.toBeNull();
            expect(manager.getUnseenOutcomeTimes()).not.toHaveProperty("r-untimed");
            expect(published("r-untimed")).toMatchObject({ status: "attention", outcomeAt: null });
        });

        test("a late hand-off doesn't bring back a result that something newer replaced", async () => {
            const late = { ...defaults, unread: true, unreadSince: "2026-12-23T10:00:00.000Z" };
            const activity = () => manager.listActivity().find((c) => c.sessionId === "r-late");
            const { reg } = resumeWithQueue("r-late", []);
            expect(activity()?.newerActivity).toBe(false);
            startTurn(reg, "new-turn");
            endTurn(reg, "new-turn");
            const outcome = manager.getUnseenOutcomeId("r-late");
            const times = manager.getUnseenOutcomeTimes();
            expect(activity()).toMatchObject({
                newerActivity: true,
                unread: true,
                unreadSince: times["r-late"],
            });
            await manager.continueAfterRestart("r-late", late);
            expect(manager.getUnseenOutcomeId("r-late")).toBe(outcome);
            expect(manager.getUnseenOutcomeTimes()).toEqual(times);

            await manager.visit("r-late", outcome ?? "", { clientId: "ui", principal: "local" });
            await manager.continueAfterRestart("r-late", late);
            expect(manager.getUnseenOutcomeId("r-late")).toBeNull();

            // An error can come without a turn.
            resumeWithQueue("r-error", []);
            manager.reportSessionError("r-error", "boom");
            const error = manager.getUnseenOutcomeId("r-error");
            await manager.continueAfterRestart("r-error", late);
            expect(manager.getUnseenOutcomeId("r-error")).toBe(error);
        });
    });

    describe("a message from another agent", () => {
        const from: SdkMessageSender = {
            sessionId: "s-astra",
            label: "Astra: iPad",
            canReply: true,
        };
        const TEXT = "need the iPad";
        const LINED = withSenderLine(from, TEXT);
        const texts = (handle: QueueFakeHandle) => handle.prompts.map((p) => p.text);
        const send = (id: string, text = TEXT) =>
            manager.sendPrompt(id, text, undefined, { mode: "steer", sender: from });

        /** Each prompt the agent gets starts a turn. */
        function startsTurns(handle: QueueFakeHandle, reg: Registration) {
            handle.sendImpl = async (text) => {
                handle.prompts.push({ text });
                startTurn(reg, `p${handle.prompts.length}`);
            };
        }

        /** A chat in turn "t1". */
        function working(id: string, opts?: { activeSteering?: boolean }) {
            const session = startSession(id, opts);
            startTurn(session.reg);
            startsTurns(session.handle, session.reg);
            return session;
        }

        /** A chat whose last turn the owner stopped. */
        async function stopped(id: string, opts?: { activeSteering?: boolean }) {
            const session = working(id, opts);
            await manager.interrupt(id);
            endTurn(session.reg, "t1", "interrupted");
            await settle();
            return session;
        }

        async function itemsOf(id: string) {
            const response = await manager.subscribe(`items-${id}`, id);
            manager.unsubscribe(`items-${id}`, id);
            if (response.kind !== "snapshot") throw new Error("expected a snapshot");
            return response.snapshot.items;
        }

        function echo(reg: Registration, text: string, id = "u1") {
            reg.onEvent({
                type: "item.upsert",
                item: {
                    id,
                    turnId: "t1",
                    createdAt: "2026-12-25T10:00:00.000Z",
                    kind: "user_message",
                    text,
                },
            });
        }

        test("starts a turn in an idle chat, with the sender's line", async () => {
            const { handle } = startSession("ag-idle");
            const validated: string[] = [];
            handle.validatePrompt = (text) => void validated.push(text);
            expect((await send("ag-idle")).disposition).toBe("started");
            expect(texts(handle)).toEqual([LINED]);
            expect(validated).toEqual([LINED]);
        });

        test("goes into the running turn, also when it looks like a slash command", async () => {
            const { handle } = working("ag-steer", { activeSteering: true });
            expect((await send("ag-steer")).disposition).toBe("steered");
            expect((await send("ag-steer", "/compact")).disposition).toBe("steered");
            expect(handle.steers.map((s) => s.text)).toEqual([
                LINED,
                withSenderLine(from, "/compact"),
            ]);
        });

        test("is queued without the line, and goes out with it", async () => {
            const { handle, reg } = working("ag-queue");
            expect((await send("ag-queue")).disposition).toBe("queued");
            const { held, prompts } = await queueStateOf("ag-queue");
            expect(held).toBe(false);
            expect(prompts).toMatchObject([{ text: TEXT, sender: from }]);
            endTurn(reg);
            await settle();
            expect(texts(handle)).toEqual([LINED]);
            expect((await queueStateOf("ag-queue")).prompts).toEqual([]);
        });

        test("has the line also when the owner sends it into the turn", async () => {
            const { handle } = working("ag-promote", { activeSteering: true });
            const { queuedPromptId } = await manager.sendPrompt(
                "ag-promote",
                "/compact",
                undefined,
                { mode: "queue", sender: from },
            );
            await manager.promoteQueuedPrompt("ag-promote", queuedPromptId ?? "");
            expect(handle.steers.map((s) => s.text)).toEqual([withSenderLine(from, "/compact")]);
        });

        test("goes behind the owner's queued messages", async () => {
            const { reg } = working("ag-order");
            for (const text of ["one", "two"]) {
                await manager.sendPrompt("ag-order", text, undefined, { mode: "queue" });
            }
            await send("ag-order");
            expect((await queueStateOf("ag-order")).prompts.map((p) => p.text)).toEqual([
                "one",
                "two",
                TEXT,
            ]);
            expect(reg).toBeDefined();
        });

        test("shows up clean, with its sender, however often the driver repeats it", async () => {
            const { reg } = working("ag-item");
            echo(reg, LINED);
            const items = await itemsOf("ag-item");
            expect(items).toHaveLength(1);
            expect(items[0]).toMatchObject({ kind: "user_message", text: TEXT, sender: from });
            echo(reg, LINED);
            expect(await itemsOf("ag-item")).toEqual(items);
            expect(userMessages).toEqual([TEXT, TEXT]);

            echo(reg, TEXT, "u2");
            expect((await itemsOf("ag-item"))[1]).not.toHaveProperty("sender");
        });

        test("a second line in its text stays", async () => {
            const { reg } = working("ag-twice");
            echo(reg, withSenderLine(from, LINED));
            await settle();
            expect((await itemsOf("ag-twice"))[0]).toMatchObject({ text: LINED, sender: from });
            const { reg: resumed } = await resumeFromDisk("ag-twice");
            expect((await itemsOf("ag-twice"))[0]).toMatchObject({ text: LINED, sender: from });
            expect(resumed).toBeDefined();
        });

        test("the queue and the transcript keep the sender on disk, and never the line", async () => {
            const { reg } = working("ag-disk");
            echo(reg, LINED);
            await send("ag-disk");
            await settle();
            const records = await taskStore.readSdkSessionEvents("task-1", "ag-disk");
            expect(records.join("\n")).not.toContain("[Taskflow:");

            const { handle } = await resumeFromDisk("ag-disk");
            expect((await itemsOf("ag-disk"))[0]).toMatchObject({ text: TEXT, sender: from });
            const { held, prompts } = await queueStateOf("ag-disk");
            expect(held).toBe(true);
            expect(prompts).toMatchObject([{ text: TEXT, sender: from }]);
            await manager.resumeQueue("ag-disk");
            expect(texts(handle)).toEqual([LINED]);
        });

        test("a malformed sender on disk doesn't cost the message", async () => {
            owners.set("ag-bad", { taskId: "task-1" });
            manager.registerLiveSession({
                sessionId: "ag-bad",
                agentType: "claude",
                handle: new QueueFakeHandle(),
                initialRecords: [
                    JSON.stringify({
                        v: 1,
                        timestamp: new Date().toISOString(),
                        kind: "queue.checkpoint",
                        queuedPrompts: [
                            {
                                id: "q1",
                                revision: 1,
                                text: TEXT,
                                createdAt: "2026-12-25T10:00:00.000Z",
                                sender: { sessionId: 7 },
                            },
                        ],
                        queueHeld: true,
                    }),
                ],
            });
            const { prompts } = await queueStateOf("ag-bad");
            expect(prompts.map((p) => p.text)).toEqual([TEXT]);
            expect(prompts[0]).not.toHaveProperty("sender");
        });

        test("trimming the log keeps the sender of a message that was saved in parts", () => {
            const record = (event: object) =>
                JSON.stringify({ v: 1, timestamp: "2026-12-25T10:00:00.000Z", event });
            const item = {
                id: "u1",
                turnId: "t1",
                createdAt: "2026-12-25T10:00:00.000Z",
                kind: "user_message",
                text: "",
                sender: from,
            };
            const delta = (text: string) =>
                record({
                    type: "item.delta",
                    turnId: "t1",
                    itemId: "u1",
                    field: "text",
                    delta: text,
                });
            const lines = [
                record({ type: "item.upsert", item }),
                ...Array.from({ length: 8 }, () => delta("x".repeat(300))),
            ];
            const kept = TaskStore.compactSdkLogBuffer(
                Buffer.from(lines.join("\n") + "\n", "utf-8"),
                1024,
            )
                .toString("utf-8")
                .split("\n")
                .filter(Boolean)
                .map((line) => (JSON.parse(line) as { event: { item?: object } }).event);
            expect(kept.length).toBeLessThan(lines.length);
            expect(kept.find((event) => event.item)?.item).toEqual(item);
        });

        test("edited by the owner, it is the owner's message", async () => {
            const { handle, reg } = working("ag-edit");
            const { queuedPromptId } = await send("ag-edit");
            await manager.editQueuedPrompt("ag-edit", {
                promptId: queuedPromptId ?? "",
                text: "take the iPad",
            });
            const { prompts } = await queueStateOf("ag-edit");
            expect(prompts.map((p) => p.text)).toEqual(["take the iPad"]);
            expect(prompts[0]).not.toHaveProperty("sender");
            endTurn(reg);
            await settle();
            expect(texts(handle)).toEqual(["take the iPad"]);
        });

        describe("to a chat the owner stopped", () => {
            test("waits until the owner resumes it", async () => {
                const { handle } = await stopped("ag-stop");
                expect(manager.isStopped("ag-stop")).toBe(true);
                expect((await send("ag-stop")).disposition).toBe("queued");
                await settle();
                expect(texts(handle)).toEqual([]);
                expect((await queueStateOf("ag-stop")).held).toBe(true);
                await manager.resumeQueue("ag-stop");
                expect(texts(handle)).toEqual([LINED]);
            });

            test("waits also after a restart of Taskflow", async () => {
                await stopped("ag-stop-disk");
                const { handle } = await resumeFromDisk("ag-stop-disk");
                expect(manager.isStopped("ag-stop-disk")).toBe(true);
                expect((await send("ag-stop-disk")).disposition).toBe("queued");
                await settle();
                expect(texts(handle)).toEqual([]);
                expect((await queueStateOf("ag-stop-disk")).held).toBe(true);
            });

            test("starts once the owner has used the chat again", async () => {
                const { handle, reg } = await stopped("ag-again");
                await manager.sendPrompt("ag-again", "go on");
                expect(manager.isStopped("ag-again")).toBe(false);
                endTurn(reg, "p1");
                await settle();
                expect((await send("ag-again")).disposition).toBe("started");
                expect(texts(handle)).toEqual(["go on", LINED]);
            });

            test("a turn that failed is not a stop", async () => {
                const { handle, reg } = working("ag-failed");
                endTurn(reg, "t1", "failed");
                expect(manager.isStopped("ag-failed")).toBe(false);
                expect((await send("ag-failed")).disposition).toBe("started");
                expect(texts(handle)).toEqual([LINED]);
            });

            test("doesn't pause the queue while the owner's next message is on its way", async () => {
                const { handle, reg } = await stopped("ag-handover");
                const gate = deferred();
                handle.sendImpl = async (text) => {
                    await gate.promise;
                    handle.prompts.push({ text });
                    startTurn(reg, `p${handle.prompts.length}`);
                };
                const owned = manager.sendPrompt("ag-handover", "go on");
                expect((await send("ag-handover")).disposition).toBe("queued");
                expect((await queueStateOf("ag-handover")).held).toBe(false);
                gate.resolve();
                await owned;
                endTurn(reg, "p1");
                await settle();
                expect(texts(handle)).toEqual(["go on", LINED]);
            });

            test("waits when the turn was stopped while the message was on its way", async () => {
                for (const ErrorType of [SdkDefinitivePreDeliveryError, SdkSteerUnsupportedError]) {
                    const id = `ag-late-${ErrorType.name}`;
                    const { handle, reg } = working(id, { activeSteering: true });
                    handle.steerImpl = async () => {
                        endTurn(reg, "t1", "interrupted");
                        throw new ErrorType("no active turn");
                    };
                    expect((await send(id)).disposition).toBe("queued");
                    await settle();
                    expect((await queueStateOf(id)).held).toBe(true);
                    expect(texts(handle)).toEqual([]);
                }
            });

            test("the owner's own message starts at once, as ever", async () => {
                const { handle } = await stopped("ag-owner");
                const sent = await manager.sendPrompt("ag-owner", "go on", undefined, {
                    mode: "steer",
                });
                expect(sent.disposition).toBe("started");
                expect(texts(handle)).toEqual(["go on"]);
            });
        });

        describe("when the running turn doesn't take it", () => {
            test("goes out once after the turn that is still running", async () => {
                const { handle, reg } = working("ag-refused", { activeSteering: true });
                handle.steerImpl = async () => {
                    throw new SdkDefinitivePreDeliveryError("no active turn");
                };
                expect((await send("ag-refused")).disposition).toBe("queued");
                expect((await queueStateOf("ag-refused")).prompts).toMatchObject([
                    { text: TEXT, sender: from },
                ]);
                endTurn(reg);
                await settle();
                expect(texts(handle)).toEqual([LINED]);
            });

            test("goes out once when that turn has just ended", async () => {
                const { handle, reg } = working("ag-ended", { activeSteering: true });
                handle.steerImpl = async () => {
                    endTurn(reg);
                    throw new SdkDefinitivePreDeliveryError("no active turn");
                };
                expect((await send("ag-ended")).disposition).toBe("started");
                await settle();
                expect(texts(handle)).toEqual([LINED]);
                expect((await queueStateOf("ag-ended")).prompts).toEqual([]);
            });

            for (const ErrorType of [SdkDefinitivePreDeliveryError, SdkSteerUnsupportedError]) {
                for (const endsTurn of [false, true]) {
                    const when = endsTurn ? "after its turn ended" : "during its turn";
                    test(`fails when the chat closes ${when} (${ErrorType.name})`, async () => {
                        const { handle, reg } = working("ag-closing", { activeSteering: true });
                        const steer = deferred();
                        handle.steerImpl = async () => {
                            await steer.promise;
                            throw new ErrorType("no active turn");
                        };
                        const outcome = expectRejects(send("ag-closing"), "no active turn");
                        manager.markClosing("ag-closing");
                        if (endsTurn) endTurn(reg);
                        steer.resolve();
                        await outcome;
                        manager.clearClosing("ag-closing");
                        expect((await queueStateOf("ag-closing")).prompts).toEqual([]);
                        expect(texts(handle)).toEqual([]);
                    });
                }
            }
        });

        test("one whose delivery is unknown keeps its sender in the queue", async () => {
            const { handle } = working("ag-unknown", { activeSteering: true });
            handle.steerImpl = async () => {
                throw new Error("connection lost");
            };
            await expectRejects(send("ag-unknown"), "connection lost");
            const { held, prompts } = await queueStateOf("ag-unknown");
            expect(held).toBe(true);
            expect(prompts).toMatchObject([
                { text: TEXT, sender: from, deliveryState: "uncertain" },
            ]);
            expect(readSenderLine(prompts[0].text)).toBeNull();
        });
    });

    test("mobile policy allows all 5 queue RPCs and queue-changed broadcast", async () => {
        const guard = createMobileWsGuard({
            taskStore,
            isMobileEnabled: () => true,
            isMobileSessionActive: () => true,
            isSessionMobileEligible: async () => true,
            isTerminalMobileEligible: async () => false,
            noteActivity: () => {},
        });
        const mobileCtx = {
            clientId: "mobile-1",
            principal: "mobile" as const,
            mobileSessionId: "ms-1",
        };
        for (const msg of [
            MSG.SDK_SESSION_QUEUE_EDIT,
            MSG.SDK_SESSION_QUEUE_REMOVE,
            MSG.SDK_SESSION_QUEUE_REORDER,
            MSG.SDK_SESSION_QUEUE_RESUME,
            MSG.SDK_SESSION_QUEUE_PROMOTE,
        ]) {
            const result = await guard(msg, { sessionId: "s-1" }, mobileCtx);
            expect(result).toBeUndefined();
        }
        const filter = createMobileBroadcastFilter(
            () => true,
            () => false,
        );
        const changed = { type: MSG.SDK_SESSION_QUEUE_CHANGED, payload: { sessionId: "s-1" } };
        expect(filter(changed, mobileCtx)).toBe(true);
    });
});
