import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import {
    MSG,
    SDK_MAX_QUEUED_PROMPTS,
    type SdkSessionQueueChangedEvent,
    type SessionOwnerRef,
    type WsEvent,
} from "@taskflow/shared";
import { TaskStore } from "../../task-store";
import { TrayStateTracker } from "../../tray-state-tracker";
import { KeyedQueue } from "../../keyed-queue";
import { createMobileBroadcastFilter, createMobileWsGuard } from "../../../ws/mobile-policy";
import { SdkSessionManager } from "../sdk-session-manager";
import {
    SdkDefinitivePreDeliveryError,
    SdkSteerUnsupportedError,
    type SdkDriverHandle,
    type SdkPromptImage,
} from "../types";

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

class QueueFakeHandle implements SdkDriverHandle {
    imageInput = true;
    activeSteering = false;
    paused = false;
    prompts: Array<{ text: string; images?: SdkPromptImage[] }> = [];
    steers: Array<{ text: string; images?: SdkPromptImage[] }> = [];
    sendImpl?: (text: string, images?: SdkPromptImage[]) => Promise<void>;
    steerImpl?: (text: string, images?: SdkPromptImage[]) => Promise<void>;
    interruptImpl?: (opts?: { force?: boolean }) => Promise<void>;
    validatePrompt?: (text: string, images?: SdkPromptImage[]) => void;

    async sendPrompt(text: string, images?: SdkPromptImage[]): Promise<void> {
        if (this.sendImpl) {
            await this.sendImpl(text, images);
            return;
        }
        this.prompts.push({ text, images });
    }

    async steerPrompt(text: string, images?: SdkPromptImage[]): Promise<void> {
        if (this.steerImpl) {
            await this.steerImpl(text, images);
            return;
        }
        this.steers.push({ text, images });
    }

    steeringPaused(): boolean {
        return this.paused;
    }

    async interrupt(opts?: { force?: boolean }): Promise<void> {
        if (this.interruptImpl) {
            await this.interruptImpl(opts);
        }
    }

    async respondRequest(): Promise<void> {}
    async close(): Promise<void> {}
}

describe("SdkSessionManager queued prompts and steering", () => {
    let tempDir: string;
    let taskStore: TaskStore;
    let queue: KeyedQueue;
    let owners: Map<string, SessionOwnerRef>;
    let clientEvents: Array<{ clientId: string; event: WsEvent }>;
    let manager: SdkSessionManager;
    let resolvedDiskImages: Map<string, SdkPromptImage>;
    let discardedClaimedIds: string[];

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
        resolvedDiskImages = new Map();
        discardedClaimedIds = [];

        manager = new SdkSessionManager({
            taskStore,
            trayStateTracker: new TrayStateTracker(),
            broadcast: () => {},
            sendToClient: (clientId, event) => {
                clientEvents.push({ clientId, event });
                return true;
            },
            sessionQueue: queue,
            getLiveOrStartingOwner: (sessionId) => owners.get(sessionId) ?? null,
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

    type LiveRegistration = ReturnType<typeof startSession>["reg"];

    function startTurn(reg: LiveRegistration, turnId: string): void {
        reg.onEvent({ type: "turn.started", turnId, startedAt: new Date().toISOString() });
    }

    function completeTurn(reg: LiveRegistration, turnId: string): void {
        reg.onEvent({
            type: "turn.completed",
            turnId,
            status: "completed",
            finishedAt: new Date().toISOString(),
        });
    }

    function queueEventsFor(clientId: string): SdkSessionQueueChangedEvent[] {
        return clientEvents
            .filter(
                (e) => e.clientId === clientId && e.event.type === MSG.SDK_SESSION_QUEUE_CHANGED,
            )
            .map((e) => e.event.payload as SdkSessionQueueChangedEvent);
    }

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
            completeTurn(reg, "t1");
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
        completeTurn(reg, "R");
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
        completeTurn(reg, "R");
        const after = queueEventsFor("c1");
        expect(after).toHaveLength(2);
        expect(after[1].activeSteering).toBe(true);
        expect(after[1].revision).toBeGreaterThan(during[0].revision);

        // An ordinary turn changes nothing, so it announces nothing.
        startTurn(reg, "t2");
        completeTurn(reg, "t2");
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

        await expectRejects(
            manager.sendPrompt("s-exit-steer", "steered right as codex crashed", undefined, {
                mode: "steer",
            }),
            "Couldn't confirm",
        );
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

    test("mobile policy allows all 5 queue RPCs and queue-changed broadcast", async () => {
        const guard = createMobileWsGuard({
            taskStore,
            isMobileEnabled: () => true,
            isMobileSessionActive: () => true,
            isSessionMobileEligible: async () => true,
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
        const filter = createMobileBroadcastFilter(() => true);
        expect(filter({ type: MSG.SDK_SESSION_QUEUE_CHANGED, payload: { sessionId: "s-1" } })).toBe(
            true,
        );
    });
});
