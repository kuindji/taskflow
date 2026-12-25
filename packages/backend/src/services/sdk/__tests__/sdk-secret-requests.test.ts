import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import {
    MSG,
    SDK_MAX_QUEUED_PROMPTS,
    parseSecretRequestDetails,
    type SdkPendingApprovalRequest,
    type SdkPendingRequestsChangedEvent,
    type SdkSecretRequestItem,
    type SdkStreamEnvelope,
    type SdkTurnItem,
    type SecretRequestDetails,
    type SessionOwnerRef,
    type WsEvent,
} from "@taskflow/shared";
import { deferred } from "../../../../tests/deferred";
import { expectRejects } from "../../../../tests/expect-rejects";
import { KeyedQueue } from "../../keyed-queue";
import { TaskStore } from "../../task-store";
import { TrayStateTracker } from "../../tray-state-tracker";
import { SDK_MAX_SNAPSHOT_BYTES, SdkSessionManager } from "../sdk-session-manager";
import { QueueFakeHandle } from "./queue-fake-handle";

const DETAILS: SecretRequestDetails = { label: "TEST_KEY", reason: "For the test." };
const FILES = { value: "/tmp/made-up/secret-file" };
const PHONE = { clientId: "m1", principal: "mobile", mobileSessionId: "phone-1" } as const;

let tempDir: string;
let taskStore: TaskStore;
let queue: KeyedQueue;
let owners: Map<string, SessionOwnerRef>;
let clientEvents: WsEvent[];
let broadcasts: WsEvent[];
let hookCalls: string[];
let waiting: Set<string>;
let phoneActive: boolean;
let named: string[];
let openedRequests: { sessionId: string; requestId: string; kind: string }[];
let unseenOutcomes: string[];
let filesExist: (files: Record<string, string>) => Promise<boolean>;
let manager: SdkSessionManager;

beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), "sdk-secrets-test-"));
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
    hookCalls = [];
    waiting = new Set();
    phoneActive = true;
    named = [];
    openedRequests = [];
    unseenOutcomes = [];
    filesExist = async () => true;
    manager = createManager();
});

afterEach(async () => {
    await queue.drain();
    await rm(tempDir, { recursive: true, force: true });
});

function createManager(): SdkSessionManager {
    return new SdkSessionManager({
        taskStore,
        trayStateTracker: new TrayStateTracker(),
        broadcast: (event) => broadcasts.push(event),
        sendToClient: (_clientId, event) => {
            clientEvents.push(event);
            return true;
        },
        sessionQueue: queue,
        getLiveOrStartingOwner: (sessionId) => owners.get(sessionId) ?? null,
        isMobileSessionActive: () => phoneActive,
        onUserMessage: (_sessionId, text) => named.push(text),
        onRequestOpened: (sessionId, request) => openedRequests.push({ sessionId, ...request }),
        onUnseenOutcome: (_sessionId, outcome) => unseenOutcomes.push(outcome),
        secretRequests: {
            isWaiting: (sessionId) => waiting.has(sessionId),
            stopRequested: (sessionId) => hookCalls.push(`stop ${sessionId}`),
            messageSent: (sessionId) => hookCalls.push(`message ${sessionId}`),
            closing: (sessionId) => hookCalls.push(`closing ${sessionId}`),
            filesExist: (files) => filesExist(files),
        },
    });
}

function createdAtOf(sessionId: string, requestId: string): string | undefined {
    return manager.getSecretRequest(sessionId, requestId)?.createdAt;
}

function register(sessionId: string, initialRecords?: string[], continues?: boolean) {
    owners.set(sessionId, { taskId: "task-1" });
    const handle = new QueueFakeHandle();
    const reg = manager.registerLiveSession({
        sessionId,
        agentType: "claude",
        handle,
        initialRecords,
        continues,
    });
    return { handle, reg };
}

type Registration = ReturnType<typeof register>["reg"];

function startTurn(reg: Registration, turnId = "t1"): void {
    reg.onEvent({ type: "turn.started", turnId, startedAt: new Date().toISOString() });
}

function endTurn(
    reg: Registration,
    turnId = "t1",
    status: "completed" | "failed" | "interrupted" = "completed",
): void {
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

const readLines = (sessionId: string) => taskStore.readSdkSessionEvents("task-1", sessionId);

/** What a new process finds after this one is gone. */
async function resumeFromDisk(sessionId: string, continues?: boolean) {
    await queue.drain();
    const records = await readLines(sessionId);
    manager = createManager();
    return register(sessionId, records, continues);
}

const answered =
    (delivery: SdkSecretRequestItem["delivery"]) =>
    (current: SdkSecretRequestItem): SdkSecretRequestItem => ({
        ...current,
        status: "saved",
        files: FILES,
        delivery,
    });

/** Opens a request and brings it into this state. */
async function openWith(
    sessionId: string,
    requestId: string,
    delivery?: SdkSecretRequestItem["delivery"],
): Promise<void> {
    await manager.openSecretRequest(sessionId, requestId, DETAILS);
    if (delivery) await manager.changeSecretRequest(sessionId, requestId, answered(delivery));
}

const deliveryOf = (sessionId: string, requestId: string) => {
    const item = manager.getSecretRequest(sessionId, requestId);
    return item ? (item.delivery ?? item.status) : null;
};

/** The items clients were sent since the last reset, in order. */
function sentItems(): SdkTurnItem[] {
    return clientEvents
        .filter((event) => event.type === MSG.SDK_SESSION_EVENT)
        .map((event) => (event.payload as SdkStreamEnvelope).event)
        .flatMap((event) => (event.type === "item.upsert" ? [event.item] : []));
}

const pendingEvents = () =>
    broadcasts
        .filter((event) => event.type === MSG.SDK_PENDING_REQUESTS_CHANGED)
        .map((event) => event.payload as SdkPendingRequestsChangedEvent);

async function snapshotOf(sessionId: string) {
    const response = await manager.subscribe(`state-${sessionId}`, sessionId);
    manager.unsubscribe(`state-${sessionId}`, sessionId);
    if (response.kind !== "snapshot") throw new Error("expected a snapshot");
    return response.snapshot;
}

function activityOf(sessionId: string) {
    return manager.listActivity().find((entry) => entry.sessionId === sessionId);
}

/** Runs `before` ahead of every transcript write that has `match`; it may hold or fail it. */
function onWrite(match: string, before: () => Promise<void>): { restore: () => void } {
    const original = taskStore.appendSdkSessionEvents.bind(taskStore);
    taskStore.appendSdkSessionEvents = async (ownerId, sessionId, lines) => {
        if (lines.some((line) => line.includes(match))) await before();
        await original(ownerId, sessionId, lines);
    };
    return {
        restore: () => {
            taskStore.appendSdkSessionEvents = original;
        },
    };
}

const approval = (requestId: string, sessionId: string): SdkPendingApprovalRequest => ({
    requestId,
    sessionId,
    turnId: "t1",
    kind: "approval",
    requestKind: "command",
    title: "Run",
    createdAt: "2026-12-23T10:00:00.000Z",
    options: ["allow_once", "deny"],
});

describe("opening and changing a request", () => {
    test("adds a pending item to the running turn, or to the last one", async () => {
        const { reg } = register("s");
        startTurn(reg, "t1");
        const item = await manager.openSecretRequest("s", "r1", DETAILS);
        expect(item).toMatchObject({
            id: "r1",
            turnId: "t1",
            kind: "secret_request",
            status: "pending",
            ...DETAILS,
        });
        endTurn(reg, "t1");
        expect((await manager.openSecretRequest("s", "r2", DETAILS)).turnId).toBe("t1");
        expect(manager.getSecretRequest("s", "r1")).toEqual(item);
        expect(manager.getSecretRequest("s", "nope")).toBeNull();
        expect(manager.getSecretRequest("other", "r1")).toBeNull();
    });

    test("clients hear of a card only once its line is in the file", async () => {
        const { reg } = register("s");
        startTurn(reg);
        await manager.subscribe("c1", "s");
        const gate = deferred();
        const write = onWrite('"secret_request"', () => gate.promise);
        const opening = manager.openSecretRequest("s", "r1", DETAILS);
        await Bun.sleep(5);
        expect(sentItems()).toEqual([]);
        expect(manager.getSecretRequest("s", "r1")).toBeNull();
        gate.resolve();
        await opening;
        write.restore();
        expect(sentItems().map((item) => item.id)).toEqual(["r1"]);
        const lines = (await readLines("s")).filter((line) => line.includes('"secret_request"'));
        expect(lines).toHaveLength(1);
    });

    test("a write that fails shows no card, and leaves a card as it was", async () => {
        const { reg } = register("s");
        startTurn(reg);
        await manager.subscribe("c1", "s");
        const fail = () => Promise.reject(new Error("disk full"));
        let write = onWrite('"secret_request"', fail);
        await expectRejects(manager.openSecretRequest("s", "r1", DETAILS), "disk full");
        expect(sentItems()).toEqual([]);
        expect(manager.getSecretRequest("s", "r1")).toBeNull();
        write.restore();

        await openWith("s", "r1");
        clientEvents.length = 0;
        write = onWrite('"secret_request"', fail);
        await expectRejects(
            manager.changeSecretRequest("s", "r1", answered("queued")),
            "disk full",
        );
        write.restore();
        expect(sentItems()).toEqual([]);
        expect(deliveryOf("s", "r1")).toBe("pending");
    });

    test("the outcome of an answer that is being sent counts even if it can't be written", async () => {
        const { reg } = register("s");
        startTurn(reg);
        await openWith("s", "r1", "sending");
        await manager.subscribe("c1", "s");
        clientEvents.length = 0;
        let failures = 1;
        const write = onWrite('"secret_request"', async () => {
            if (failures-- > 0) throw new Error("disk full");
        });
        const changed = await manager.changeSecretRequest("s", "r1", answered("sent"));
        expect(changed?.delivery).toBe("sent");
        expect(deliveryOf("s", "r1")).toBe("sent");
        expect(sentItems()).toHaveLength(1);
        await settle();
        write.restore();
        expect((await readLines("s")).at(-1)).toContain('"delivery":"sent"');
    });

    test("a missing owner is an error", async () => {
        const { reg } = register("s");
        startTurn(reg);
        owners.delete("s");
        await expectRejects(manager.openSecretRequest("s", "r1", DETAILS), /owner/i);
        expect(manager.getSecretRequest("s", "r1")).toBeNull();
    });

    test("two changes at once run one after the other", async () => {
        const { reg } = register("s");
        startTurn(reg);
        await openWith("s", "r1");
        const seen: string[] = [];
        const change = (current: SdkSecretRequestItem) => {
            seen.push(current.status);
            return current.status === "pending"
                ? { ...current, status: "declined" as const, delivery: "sent" as const }
                : null;
        };
        const [first, second] = await Promise.all([
            manager.changeSecretRequest("s", "r1", change),
            manager.changeSecretRequest("s", "r1", change),
        ]);
        expect(first?.status).toBe("declined");
        expect(second).toBeNull();
        expect(seen).toEqual(["pending", "declined"]);
        expect(await manager.changeSecretRequest("s", "nope", change)).toBeNull();
    });

    test("a phone unpaired before the write is refused", async () => {
        const { reg } = register("s");
        startTurn(reg);
        await openWith("s", "r1");
        const gate = deferred();
        void queue.run("s", () => gate.promise);
        const change = manager.changeSecretRequest("s", "r1", answered("queued"), PHONE);
        phoneActive = false;
        gate.resolve();
        await expectRejects(change, "revoked");
        expect(deliveryOf("s", "r1")).toBe("pending");
    });

    test("only a live chat takes requests and changes", async () => {
        await expectRejects(manager.openSecretRequest("none", "r1", DETAILS), "not running");
        const { reg } = register("s");
        startTurn(reg);
        await openWith("s", "r1");
        const gate = deferred();
        void queue.run("s", () => gate.promise);
        const opening = manager.openSecretRequest("s", "r2", DETAILS);
        const changing = manager.changeSecretRequest("s", "r1", answered("queued"));
        manager.markClosing("s");
        gate.resolve();
        await expectRejects(opening, "closing");
        await expectRejects(changing, "closing");
    });

    test("a chat that runs in the background is told at once that nobody can answer", async () => {
        manager.beginSessionLaunch("s-hidden", { internal: true });
        register("s-hidden");
        await expectRejects(
            manager.openSecretRequest("s-hidden", "r1", DETAILS),
            "runs in the background",
        );
        expect(manager.getSecretRequest("s-hidden", "r1")).toBeNull();
        expect(broadcasts).toEqual([]);
    });

    test("what sends notifications hears of an open request, and what waits behind it", async () => {
        const { reg } = register("s");
        startTurn(reg);
        await openWith("s", "r1");
        expect(openedRequests).toEqual([{ sessionId: "s", requestId: "r1", kind: "question" }]);
        expect(manager.hasPendingRequest("s", "r1")).toBe(true);
        endTurn(reg);
        const outcome = manager.getUnseenOutcomeId("s") ?? "";
        expect(outcome).not.toBe("");
        expect(manager.isWaitingUnseen("s", outcome)).toBe(false);
        expect(unseenOutcomes).toEqual([]);
        await manager.changeSecretRequest("s", "r1", (current) => ({
            ...current,
            status: "declined",
            delivery: "sent",
        }));
        expect(manager.hasPendingRequest("s", "r1")).toBe(false);
        expect(manager.isWaitingUnseen("s", outcome)).toBe(true);
        expect(unseenOutcomes).toEqual([outcome]);
        expect(openedRequests).toHaveLength(1);
    });

    test("five unsettled requests are the limit, also with queued answers among them", async () => {
        const { reg } = register("s");
        startTurn(reg);
        await openWith("s", "r1", "queued");
        await openWith("s", "r2", "queued");
        for (const id of ["r3", "r4", "r5"]) await openWith("s", id);
        await expectRejects(manager.openSecretRequest("s", "r6", DETAILS), "5");
        await manager.changeSecretRequest("s", "r3", (current) => ({
            ...current,
            status: "cancelled",
        }));
        await openWith("s", "r6");
        expect(deliveryOf("s", "r6")).toBe("pending");
    });
});

describe("an open request marks the chat, and doesn't block it", () => {
    test("clients learn since when it waits", async () => {
        register("s1");
        const { createdAt } = await manager.openSecretRequest("s1", "r1", DETAILS);
        expect(manager.getPendingRequestTimes()).toEqual({ s1: createdAt });
        const reported = broadcasts.filter((e) => e.type === MSG.SDK_PENDING_REQUESTS_CHANGED);
        expect(reported.at(-1)?.payload).toMatchObject({ count: 1, since: createdAt });
    });

    test("counts as a question that needs the owner, until it is answered", async () => {
        const { reg } = register("s");
        startTurn(reg);
        broadcasts.length = 0;
        await openWith("s", "r1");
        expect(manager.getGlobalSessionStatus("s")).toBe("attention");
        expect(manager.getPendingRequestCounts()).toEqual({ s: 1 });
        expect(manager.getPendingRequestKinds()).toEqual({ s: "question" });
        expect(pendingEvents()).toEqual([
            {
                sessionId: "s",
                count: 1,
                kind: "question",
                since: createdAtOf("s", "r1"),
                openedKind: "question",
                openedRequestId: "r1",
            },
        ]);
        expect(broadcasts.at(-1)).toMatchObject({
            type: MSG.SESSION_STATUS,
            payload: { status: "attention" },
        });

        broadcasts.length = 0;
        await manager.changeSecretRequest("s", "r1", answered("sending"));
        expect(pendingEvents()).toEqual([{ sessionId: "s", count: 0, kind: undefined }]);
        expect(manager.getGlobalSessionStatus("s")).toBe("working");
        expect(manager.getPendingRequestKinds()).toEqual({});

        broadcasts.length = 0;
        await manager.changeSecretRequest("s", "r1", answered("unconfirmed"));
        expect(pendingEvents()).toMatchObject([{ count: 1, openedRequestId: "r1" }]);
    });

    test("next to an older approval the event still names the card that opened", async () => {
        const { reg } = register("s");
        startTurn(reg);
        reg.onEvent({ type: "request.opened", request: approval("a1", "s") });
        broadcasts.length = 0;
        await openWith("s", "r1");
        expect(pendingEvents()).toEqual([
            {
                sessionId: "s",
                count: 2,
                kind: "approval",
                since: approval("a1", "s").createdAt,
                approval: approval("a1", "s"),
                openedKind: "question",
                openedRequestId: "r1",
            },
        ]);
        const since = createdAtOf("s", "r1");
        const onlyCard = { sessionId: "s", count: 1, kind: "question" as const, since };
        reg.onEvent({ type: "request.resolved", requestId: "a1" });
        expect(pendingEvents().at(-1)).toEqual(onlyCard);
        manager.publishCurrentStatus("s", "all");
        expect(pendingEvents().at(-1)).toEqual(onlyCard);
    });

    test("a card older than an approval gives the kind", async () => {
        const { reg } = register("s");
        startTurn(reg);
        await openWith("s", "r1");
        reg.onEvent({
            type: "request.opened",
            request: { ...approval("a1", "s"), createdAt: "2099-01-01T00:00:00.000Z" },
        });
        expect(pendingEvents().at(-1)).toMatchObject({
            count: 2,
            kind: "question",
            openedKind: "approval",
        });
    });

    test("messages start a turn, steer and drain as ever", async () => {
        const { handle, reg } = register("s");
        startTurn(reg, "t0");
        await openWith("s", "r1");
        endTurn(reg, "t0");
        expect((await snapshotOf("s")).status).toBe("idle");

        expect((await manager.sendPrompt("s", "one")).disposition).toBe("started");
        startTurn(reg, "t1");
        expect((await manager.sendPrompt("s", "two")).disposition).toBe("queued");
        endTurn(reg, "t1");
        await settle();
        expect(handle.prompts.map((prompt) => prompt.text)).toEqual(["one", "two"]);
        expect(deliveryOf("s", "r1")).toBe("pending");
    });

    test("a steer goes through while a card is open", async () => {
        owners.set("s", { taskId: "task-1" });
        const handle = new QueueFakeHandle();
        handle.activeSteering = true;
        const reg = manager.registerLiveSession({ sessionId: "s", agentType: "claude", handle });
        startTurn(reg);
        await openWith("s", "r1");
        const sent = await manager.sendPrompt("s", "steer", undefined, { mode: "steer" });
        expect(sent.disposition).toBe("steered");
    });

    test("holds up a restart only while its tool call waits", async () => {
        const { reg } = register("s");
        startTurn(reg);
        await openWith("s", "r1");
        expect(activityOf("s")?.state).toBe("working");
        waiting.add("s");
        expect(activityOf("s")?.state).toBe("needs-you");
        waiting.delete("s");
        endTurn(reg);
        expect(activityOf("s")?.state).toBeNull();
    });
});

describe("open requests in snapshots and across restarts", () => {
    test("survives a shutdown and a resume, and counts right away", async () => {
        const { reg } = register("s");
        startTurn(reg);
        await openWith("s", "r1");
        await manager.stopAllSessions();

        await resumeFromDisk("s");
        expect(deliveryOf("s", "r1")).toBe("pending");
        expect(manager.getPendingRequestCounts()).toEqual({ s: 1 });
        expect(manager.getGlobalSessionStatus("s")).toBe("attention");
        expect((await snapshotOf("s")).openSecretRequests?.map((item) => item.id)).toEqual(["r1"]);
    });

    test("an answer that was being sent comes back unconfirmed", async () => {
        const { reg } = register("s");
        startTurn(reg);
        await openWith("s", "r1", "sending");
        await resumeFromDisk("s");
        expect(deliveryOf("s", "r1")).toBe("unconfirmed");
        expect((await snapshotOf("s")).openSecretRequests).toMatchObject([
            { id: "r1", delivery: "unconfirmed" },
        ]);
    });

    test("only requests that need the owner are listed", async () => {
        const { reg } = register("s");
        startTurn(reg);
        expect((await snapshotOf("s")).openSecretRequests).toBeUndefined();
        await openWith("s", "r1", "queued");
        await openWith("s", "r2", "sent");
        expect((await snapshotOf("s")).openSecretRequests).toBeUndefined();
        await openWith("s", "r3");
        await openWith("s", "r4", "unconfirmed");
        expect((await snapshotOf("s")).openSecretRequests?.map((item) => item.id)).toEqual([
            "r3",
            "r4",
        ]);
    });

    test("five large cards fit next to a full queue and a long history", async () => {
        const { reg } = register("s");
        startTurn(reg);
        const large = parseSecretRequestDetails({
            label: "TEST_KEY",
            reason: "\u{1F511}".repeat(1000),
            url: `https://example.com/${"p".repeat(1900)}`,
            fields: Array.from({ length: 8 }, (_, i) => ({
                name: `field_${i}`,
                label: "\u{1F511}".repeat(100),
                placeholder: "\u{1F511}".repeat(100),
            })),
        });
        for (let i = 0; i < 5; i += 1) await manager.openSecretRequest("s", `r${i}`, large);
        for (let i = 0; i < SDK_MAX_QUEUED_PROMPTS; i += 1) {
            await manager.sendPrompt("s", "q".repeat(5000));
        }
        for (let i = 0; i < 40; i += 1) {
            reg.onEvent({
                type: "item.upsert",
                item: {
                    id: `m${i}`,
                    turnId: "t1",
                    createdAt: new Date().toISOString(),
                    kind: "assistant_message",
                    text: "long ".repeat(10_000),
                    streaming: false,
                },
            });
        }
        const snapshot = await snapshotOf("s");
        expect(snapshot.openSecretRequests).toHaveLength(5);
        expect(snapshot.openSecretRequests?.[0]).toMatchObject(large);
        expect(snapshot.items.some((item) => item.id === "r0")).toBe(false);
        expect(Buffer.byteLength(JSON.stringify(snapshot))).toBeLessThanOrEqual(
            SDK_MAX_SNAPSHOT_BYTES,
        );
    });
});

describe("what ends the wait of a tool call", () => {
    test("a stop reports before the agent is told", async () => {
        const { handle, reg } = register("s");
        startTurn(reg);
        handle.interruptImpl = async () => {
            hookCalls.push("driver");
        };
        await manager.interrupt("s", { turnId: "t1" });
        expect(hookCalls).toEqual(["stop s", "driver"]);
    });

    test("a stop that comes too late closes nothing", async () => {
        const { reg } = register("s");
        startTurn(reg, "t1");
        await manager.interrupt("s", { turnId: "t0" });
        expect(hookCalls).toEqual([]);

        await manager.sendPrompt("s", "queued");
        hookCalls.length = 0;
        const gate = deferred();
        const write = onWrite('"queue.checkpoint"', () => gate.promise);
        const stopping = manager.interrupt("s", { turnId: "t1" });
        await Bun.sleep(3);
        endTurn(reg, "t1");
        gate.resolve();
        await stopping;
        write.restore();
        expect(hookCalls).toEqual([]);
    });

    test("a message during the turn reports: queued, steered, or sent now", async () => {
        owners.set("s", { taskId: "task-1" });
        const handle = new QueueFakeHandle();
        handle.activeSteering = true;
        const reg = manager.registerLiveSession({ sessionId: "s", agentType: "claude", handle });
        handle.steerImpl = async () => {
            hookCalls.push("driver");
        };
        await manager.sendPrompt("s", "starts a turn");
        expect(hookCalls).toEqual([]);
        startTurn(reg);

        const queued = await manager.sendPrompt("s", "later");
        expect(hookCalls.splice(0)).toEqual(["message s"]);
        await manager.sendPrompt("s", "steer", undefined, { mode: "steer" });
        expect(hookCalls.splice(0)).toEqual(["message s", "driver"]);
        await manager.promoteQueuedPrompt("s", queued.queuedPromptId ?? "");
        expect(hookCalls.splice(0)).toEqual(["message s", "driver"]);
    });

    test("a message from another agent doesn't: it waits for the end of the turn", async () => {
        owners.set("s", { taskId: "task-1" });
        const handle = new QueueFakeHandle();
        handle.activeSteering = true;
        const reg = manager.registerLiveSession({ sessionId: "s", agentType: "claude", handle });
        const sender = { sessionId: "s-astra", label: "Astra", canReply: true };
        const send = () => manager.sendPrompt("s", "iPad?", undefined, { mode: "steer", sender });
        startTurn(reg);
        waiting.add("s");
        expect((await send()).disposition).toBe("queued");
        expect(handle.steers).toEqual([]);
        expect(hookCalls).toEqual([]);

        const own = await manager.sendPrompt("s", "mine", undefined, { mode: "steer" });
        expect(own.disposition).toBe("steered");
        expect(hookCalls).toEqual(["message s"]);

        // Without a waiting card it goes into the turn, and still reports nothing.
        waiting.clear();
        expect((await send()).disposition).toBe("steered");
        expect(hookCalls).toEqual(["message s"]);
        endTurn(reg);
        await settle();
        expect(handle.prompts).toHaveLength(1);
    });

    test("closing the chat cancels what is pending, a shutdown doesn't", async () => {
        const { reg } = register("s");
        startTurn(reg);
        await openWith("s", "r1");
        await openWith("s", "r2", "queued");
        await manager.subscribe("c1", "s");
        clientEvents.length = 0;
        broadcasts.length = 0;
        await queue.run("s", async () => manager.markClosing("s"));
        expect(hookCalls).toEqual(["closing s"]);
        expect(sentItems()).toMatchObject([{ id: "r1", status: "cancelled" }]);
        expect(pendingEvents().at(-1)).toEqual({ sessionId: "s", count: 0 });
        await manager.stopSession("s");
        const last = (id: string) =>
            readLines("s").then((lines) =>
                lines.filter((line) => line.includes(`"id":"${id}"`)).at(-1),
            );
        expect(await last("r1")).toContain('"cancelled"');
        expect(await last("r2")).toContain('"queued"');

        const other = register("other");
        startTurn(other.reg);
        await openWith("other", "r3");
        broadcasts.length = 0;
        await manager.stopSession("other");
        expect(hookCalls).toEqual(["closing s"]);
        expect(await readLines("other").then((lines) => lines.join())).not.toContain("cancelled");
        expect(pendingEvents().at(-1)).toEqual({ sessionId: "other", count: 0 });
    });
});

describe("a late answer", () => {
    type Agent = ReturnType<typeof register> & {
        texts: () => string[];
        turn: () => string;
    };

    /** An agent that starts a turn for each message and reports the message, as drivers do. */
    function agent({ handle, reg }: ReturnType<typeof register>, prefix = "a"): Agent {
        let turns = 0;
        const turn = () => `${prefix}${turns}`;
        handle.sendImpl = async (text) => {
            handle.prompts.push({ text });
            turns += 1;
            startTurn(reg, turn());
            say(reg, turn(), text);
        };
        return { handle, reg, turn, texts: () => handle.prompts.map((prompt) => prompt.text) };
    }

    function say(reg: Registration, turnId: string, text: string, id = `user-${turnId}`): void {
        reg.onEvent({
            type: "item.upsert",
            item: {
                id,
                turnId,
                createdAt: "2026-12-23T10:00:00.000Z",
                kind: "user_message",
                text,
            },
        });
    }

    function output(reg: Registration, turnId: string): void {
        reg.onEvent({
            type: "item.delta",
            turnId,
            itemId: `out-${turnId}`,
            field: "text",
            delta: "ok",
        });
    }

    /** An idle chat with one open card whose call has returned. */
    async function idleWithCard(sessionId = "s") {
        const chat = agent(register(sessionId));
        startTurn(chat.reg, "t0");
        await openWith(sessionId, "r1");
        endTurn(chat.reg, "t0");
        return chat;
    }

    const save = (sessionId = "s", requestId = "r1") =>
        manager.changeSecretRequest(sessionId, requestId, answered("queued"));
    const isAnswer = (text: string | undefined, requestId = "r1") =>
        text?.startsWith(`[request_secret ${requestId}] TEST_KEY: saved`) === true;

    test("starts a turn in an idle chat, and counts as sent with the first output", async () => {
        const { reg, texts, turn } = await idleWithCard();
        await save();
        await settle();
        expect(texts()).toHaveLength(1);
        expect(isAnswer(texts()[0])).toBe(true);
        expect(texts()[0]).toContain(FILES.value);
        expect(deliveryOf("s", "r1")).toBe("sending");
        output(reg, turn());
        await settle();
        expect(deliveryOf("s", "r1")).toBe("sent");
        endTurn(reg, turn());
        await settle();
        expect(texts()).toHaveLength(1);
    });

    test("doesn't touch a queue that is on hold", async () => {
        const chat = agent(register("s"));
        startTurn(chat.reg, "t0");
        await openWith("s", "r1");
        await manager.sendPrompt("s", "held back");
        await manager.interrupt("s");
        endTurn(chat.reg, "t0", "interrupted");
        await settle();

        await save();
        await settle();
        expect(chat.texts()).toHaveLength(1);
        expect(isAnswer(chat.texts()[0])).toBe(true);
        endTurn(chat.reg, chat.turn());
        await settle();
        expect(chat.texts()).toHaveLength(1);
        const { queueHeld, queuedPrompts } = await snapshotOf("s");
        expect(queueHeld).toBe(true);
        expect(queuedPrompts?.map((prompt) => prompt.text)).toEqual(["held back"]);
        expect(deliveryOf("s", "r1")).toBe("sent");
    });

    test("is never steered: it waits for the turn's end and goes before the queue", async () => {
        const chat = agent(register("s"));
        chat.handle.activeSteering = true;
        startTurn(chat.reg, "t0");
        await openWith("s", "r1");
        await manager.sendPrompt("s", "older message");
        await save();
        await settle();
        expect(chat.texts()).toEqual([]);
        expect(chat.handle.steers).toEqual([]);
        expect(deliveryOf("s", "r1")).toBe("queued");

        endTurn(chat.reg, "t0");
        await settle();
        expect(chat.texts()).toHaveLength(1);
        expect(isAnswer(chat.texts()[0])).toBe(true);
        endTurn(chat.reg, chat.turn());
        await settle();
        expect(chat.texts()[1]).toBe("older message");
    });

    test("several go out one per turn, oldest card first", async () => {
        const chat = agent(register("s"));
        startTurn(chat.reg, "t0");
        await openWith("s", "r1");
        await openWith("s", "r2");
        await save("s", "r2");
        await save("s", "r1");
        endTurn(chat.reg, "t0");
        await settle();
        endTurn(chat.reg, chat.turn());
        await settle();
        expect(chat.texts().map((text) => [isAnswer(text), isAnswer(text, "r2")])).toEqual([
            [true, false],
            [false, true],
        ]);
    });

    test("waits for an open approval and for the end of a restart hold", async () => {
        const chat = await idleWithCard();
        chat.reg.onEvent({ type: "request.opened", request: approval("a1", "s") });
        await save();
        await settle();
        expect(chat.texts()).toEqual([]);
        chat.reg.onEvent({ type: "request.resolved", requestId: "a1" });
        await settle();
        expect(chat.texts()).toHaveLength(1);

        const other = await idleWithCard("held");
        manager.setSendingHeld(true);
        await save("held");
        await settle();
        expect(other.texts()).toEqual([]);
        expect(deliveryOf("held", "r1")).toBe("queued");
        manager.setSendingHeld(false);
        await settle();
        expect(other.texts()).toHaveLength(1);
    });

    test("a hold that begins while it is on its way keeps it for later", async () => {
        const chat = await idleWithCard();
        const gate = deferred();
        const write = onWrite('"delivery":"sending"', () => gate.promise);
        await save();
        await Bun.sleep(5);
        manager.setSendingHeld(true);
        gate.resolve();
        await settle();
        write.restore();
        expect(chat.texts()).toEqual([]);
        expect(deliveryOf("s", "r1")).toBe("queued");
        manager.setSendingHeld(false);
        await settle();
        expect(chat.texts()).toHaveLength(1);
    });

    test("saved but not sent when Taskflow dies, it goes out once after Resume", async () => {
        const { reg } = register("s");
        startTurn(reg);
        await openWith("s", "r1");
        await save();
        const chat = agent(await resumeFromDisk("s"));
        await settle();
        expect(chat.texts()).toHaveLength(1);
        expect(isAnswer(chat.texts()[0])).toBe(true);
        endTurn(chat.reg, chat.turn());
        await settle();
        expect(chat.texts()).toHaveLength(1);
        expect(deliveryOf("s", "r1")).toBe("sent");
    });

    test("waits until a resumed chat is published", async () => {
        const { reg } = register("s");
        startTurn(reg);
        await openWith("s", "r1");
        await save();
        await queue.drain();
        const handle = new QueueFakeHandle();
        const records = await readLines("s");
        manager = createManager();
        const resumed = manager.registerLiveSession({
            sessionId: "s",
            agentType: "claude",
            handle,
            initialRecords: records,
            requirePublish: true,
        });
        await settle();
        expect(handle.prompts).toEqual([]);
        resumed.markPublished();
        await settle();
        expect(handle.prompts).toHaveLength(1);
    });

    test("on its way when Taskflow dies, it is unconfirmed and not sent again", async () => {
        await idleWithCard();
        await save();
        await settle();
        expect(deliveryOf("s", "r1")).toBe("sending");
        const chat = agent(await resumeFromDisk("s"));
        await settle();
        expect(chat.texts()).toEqual([]);
        expect(deliveryOf("s", "r1")).toBe("unconfirmed");
        await save();
        await settle();
        expect(chat.texts()).toHaveLength(1);
    });

    test("what became of it is saved even if the agent exits right after its turn", async () => {
        const chat = await idleWithCard();
        await save();
        await settle();
        output(chat.reg, chat.turn());
        endTurn(chat.reg, chat.turn());
        manager.handleNaturalExit("s");
        await settle();
        await resumeFromDisk("s");
        expect(deliveryOf("s", "r1")).toBe("sent");
    });

    test("a shutdown just before the agent gets it keeps it for later", async () => {
        const chat = await idleWithCard();
        const gate = deferred();
        const write = onWrite('"delivery":"sending"', () => gate.promise);
        await save();
        await Bun.sleep(5);
        const stopping = manager.stopAllSessions();
        await Bun.sleep(5);
        gate.resolve();
        await stopping;
        write.restore();
        expect(chat.texts()).toEqual([]);
        // Nothing may still be on its way: the process ends here.
        expect((await readLines("s")).at(-1)).toContain('"delivery":"queued"');
    });

    test("a shutdown keeps it for later even if the exit handler forgets the chat's owner", async () => {
        const chat = await idleWithCard();
        const gate = deferred();
        const write = onWrite('"delivery":"sending"', () => gate.promise);
        await save();
        await Bun.sleep(5);
        // What `onExit` does during a shutdown: right behind the write that is under way.
        void queue.run("s", async () => {
            owners.delete("s");
        });
        const stopping = manager.stopSession("s");
        await Bun.sleep(5);
        gate.resolve();
        await stopping;
        await settle();
        write.restore();
        expect(chat.texts()).toEqual([]);
        expect((await readLines("s")).at(-1)).toContain('"delivery":"queued"');
    });

    test("a chat isn't stopped before its unsent answer is back in line", async () => {
        const chat = await idleWithCard();
        const gate = deferred();
        const sending = onWrite('"delivery":"sending"', () => gate.promise);
        await save();
        await Bun.sleep(5);
        let backInLine = false;
        const queued = onWrite('"delivery":"queued"', async () => {
            await Bun.sleep(20);
            backInLine = true;
        });
        const stopping = manager.stopSession("s");
        await Bun.sleep(5);
        gate.resolve();
        await stopping;
        expect(backInLine).toBe(true);
        queued.restore();
        sending.restore();
        expect(chat.texts()).toEqual([]);
    });

    test.each([true, false])(
        "a file check that ends after the chat was stopped changes nothing (files there: %p)",
        async (found) => {
            const chat = await idleWithCard();
            const check = deferred();
            filesExist = async () => {
                await check.promise;
                return found;
            };
            await save();
            await Bun.sleep(5);
            await manager.stopSession("s");
            const before = await readLines("s");
            check.resolve();
            await settle();
            expect(await readLines("s")).toEqual(before);
            expect(before.at(-1)).toContain('"delivery":"queued"');
            expect(chat.texts()).toEqual([]);

            filesExist = async () => true;
            const resumed = agent(await resumeFromDisk("s"));
            await settle();
            expect(resumed.texts()).toHaveLength(1);
        },
    );

    test("a result that comes after the chat was resumed doesn't touch it", async () => {
        const chat = await idleWithCard();
        const reply = deferred();
        chat.handle.sendImpl = () => reply.promise;
        await save();
        await settle();
        manager.handleNaturalExit("s");
        const records = await readLines("s");
        const resumed = agent(register("s", records));
        await save();
        await settle();
        output(resumed.reg, resumed.turn());
        await settle();
        reply.reject(new Error("process gone"));
        await settle();
        expect(deliveryOf("s", "r1")).toBe("sent");
        expect((await readLines("s")).join()).not.toContain('"unconfirmed"');
    });

    test("after a planned restart: the continue message, the answer, then the queue", async () => {
        const { reg } = register("s");
        startTurn(reg);
        await openWith("s", "r1");
        await manager.sendPrompt("s", "queued message");
        await save();
        await manager.stopAllSessions();

        const chat = agent(await resumeFromDisk("s", true));
        await settle();
        expect(deliveryOf("s", "r1")).toBe("queued");
        expect(chat.texts()).toEqual([]);
        await manager.continueAfterRestart("s", {
            message: "go on",
            releaseQueue: true,
            unread: false,
            unreadSince: null,
            mayHandOff: () => true,
        });
        for (let i = 0; i < 3; i += 1) {
            await settle();
            endTurn(chat.reg, chat.turn());
        }
        const [first, second, third] = chat.texts();
        expect(first).toBe("go on");
        expect(isAnswer(second)).toBe(true);
        expect(third).toBe("queued message");
        expect(chat.texts()).toHaveLength(3);
    });

    test("a restart that pauses keeps it waiting, one that has nothing to say or fails lets it go", async () => {
        const continuing = {
            message: null,
            releaseQueue: false,
            unread: false,
            unreadSince: null,
            mayHandOff: () => true,
        };
        const resumed = async (id: string) => {
            const { reg } = register(id);
            startTurn(reg);
            await openWith(id, "r1");
            await save(id);
            return agent(await resumeFromDisk(id, true));
        };
        const quiet = await resumed("quiet");
        await manager.continueAfterRestart("quiet", { ...continuing, mayHandOff: () => false });
        await settle();
        expect(quiet.texts()).toEqual([]);
        await manager.continueAfterRestart("quiet", continuing);
        await settle();
        expect(quiet.texts()).toHaveLength(1);

        const failing = await resumed("failing");
        const send = failing.handle.sendImpl;
        failing.handle.sendImpl = () => Promise.reject(new Error("refused"));
        await expectRejects(
            manager.continueAfterRestart("failing", { ...continuing, message: "go on" }),
            "refused",
        );
        failing.handle.sendImpl = send;
        await settle();
        expect(failing.texts()).toHaveLength(1);

        const released = await resumed("released");
        await settle();
        expect(released.texts()).toEqual([]);
        manager.stopWaitingToContinue("released");
        await settle();
        expect(released.texts()).toHaveLength(1);
    });

    test("a send the agent refuses brings the card back", async () => {
        const chat = await idleWithCard();
        chat.handle.sendImpl = () => Promise.reject(new Error("refused"));
        broadcasts.length = 0;
        await save();
        await settle();
        expect(deliveryOf("s", "r1")).toBe("unconfirmed");
        expect(pendingEvents().at(-1)).toMatchObject({ count: 1, openedRequestId: "r1" });
    });

    test("the card is back even if that can't be written, and nothing is sent in a loop", async () => {
        const chat = await idleWithCard();
        let sends = 0;
        chat.handle.sendImpl = async () => {
            sends += 1;
            throw new Error("refused");
        };
        const full = () => Promise.reject(new Error("disk full"));
        let write = onWrite('"unconfirmed"', full);
        await save();
        await settle();
        write.restore();
        expect(deliveryOf("s", "r1")).toBe("unconfirmed");
        expect(sends).toBe(1);

        const other = await idleWithCard("other");
        write = onWrite('"delivery":"sending"', full);
        await save("other");
        await settle();
        write.restore();
        await settle();
        expect(other.texts()).toEqual([]);
        expect(deliveryOf("other", "r1")).toBe("unconfirmed");
    });

    test("a turn that ends badly without output brings the card back", async () => {
        for (const status of ["failed", "interrupted"] as const) {
            const chat = await idleWithCard(status);
            await save(status);
            await settle();
            const turnId = chat.turn();
            chat.reg.onEvent({
                type: "item.upsert",
                item: {
                    id: "e1",
                    turnId,
                    createdAt: new Date().toISOString(),
                    kind: "error",
                    message: "overloaded",
                },
            });
            endTurn(chat.reg, turnId, status);
            await settle();
            expect(deliveryOf(status, "r1")).toBe("unconfirmed");
        }
        const chat = await idleWithCard("output");
        await save("output");
        await settle();
        output(chat.reg, chat.turn());
        endTurn(chat.reg, chat.turn(), "failed");
        await settle();
        expect(deliveryOf("output", "r1")).toBe("sent");
    });

    test("a turn ends while a card is being dismissed: the queued message still goes out", async () => {
        const chat = agent(register("s"));
        startTurn(chat.reg, "t0");
        await openWith("s", "r1", "unconfirmed");
        await manager.sendPrompt("s", "queued");
        const gate = deferred();
        const write = onWrite('"secret_request"', () => gate.promise);
        const dismissing = manager.changeSecretRequest("s", "r1", (current) => {
            const { delivery: _, ...rest } = current;
            return rest;
        });
        await Bun.sleep(3);
        endTurn(chat.reg, "t0");
        await Bun.sleep(5);
        expect(chat.texts()).toEqual([]);
        gate.resolve();
        await dismissing;
        write.restore();
        await settle();
        expect(chat.texts()).toEqual(["queued"]);
    });

    describe("the owner's Stop sends nothing", () => {
        test("with an answer in line", async () => {
            const chat = agent(register("s"));
            startTurn(chat.reg, "t0");
            await openWith("s", "r1");
            await openWith("s", "r2");
            await save();
            await manager.interrupt("s");
            endTurn(chat.reg, "t0", "interrupted");
            await settle();
            expect(deliveryOf("s", "r1")).toBe("unconfirmed");
            expect(deliveryOf("s", "r2")).toBe("pending");
            expect(chat.texts()).toEqual([]);
        });

        test("also if that can't be written", async () => {
            const chat = agent(register("s"));
            startTurn(chat.reg, "t0");
            await openWith("s", "r1");
            await save();
            const write = onWrite('"unconfirmed"', () => Promise.reject(new Error("disk full")));
            await manager.interrupt("s");
            endTurn(chat.reg, "t0", "completed");
            await settle();
            write.restore();
            await settle();
            expect(deliveryOf("s", "r1")).toBe("unconfirmed");
            expect(chat.texts()).toEqual([]);
        });

        for (const state of ["queued", "sending"] as const) {
            test(`while "${state}" is being written`, async () => {
                const chat = await idleWithCard();
                const gate = deferred();
                const write = onWrite(`"delivery":"${state}"`, () => gate.promise);
                const saving = save();
                await Bun.sleep(5);
                await manager.interrupt("s");
                gate.resolve();
                await saving;
                await settle();
                write.restore();
                expect(deliveryOf("s", "r1")).toBe("unconfirmed");
                expect(chat.texts()).toEqual([]);
            });
        }

        test("while the files are looked up", async () => {
            const chat = await idleWithCard();
            const gate = deferred();
            filesExist = async () => {
                await gate.promise;
                return true;
            };
            await save();
            await Bun.sleep(3);
            await manager.interrupt("s");
            gate.resolve();
            await settle();
            expect(deliveryOf("s", "r1")).toBe("unconfirmed");
            expect(chat.texts()).toEqual([]);
        });

        test("but an answer given after it goes out once the agent has stopped", async () => {
            const chat = agent(register("s"));
            startTurn(chat.reg, "t0");
            await openWith("s", "r1");
            const stopped = deferred();
            chat.handle.interruptImpl = () => stopped.promise;
            const stopping = manager.interrupt("s");
            await Bun.sleep(3);
            endTurn(chat.reg, "t0", "interrupted");
            await settle();
            await save();
            await settle();
            expect(chat.texts()).toEqual([]);
            stopped.resolve();
            await stopping;
            await settle();
            expect(chat.texts()).toHaveLength(1);
        });
    });

    test("a turn that fails with an answer in line brings the card back", async () => {
        const chat = agent(register("s"));
        startTurn(chat.reg, "t0");
        await openWith("s", "r1");
        await save();
        endTurn(chat.reg, "t0", "failed");
        await settle();
        expect(deliveryOf("s", "r1")).toBe("unconfirmed");
        expect(chat.texts()).toEqual([]);
    });

    test("with its files gone the card asks again", async () => {
        const chat = await idleWithCard();
        filesExist = async () => false;
        await save();
        await settle();
        const item = manager.getSecretRequest("s", "r1");
        expect(item?.status).toBe("pending");
        expect(item).not.toHaveProperty("files");
        expect(item).not.toHaveProperty("delivery");
        expect(chat.texts()).toEqual([]);
    });

    test("a declined request has no files to look up", async () => {
        const chat = await idleWithCard();
        filesExist = async () => false;
        await manager.changeSecretRequest("s", "r1", (current) => ({
            ...current,
            status: "declined",
            delivery: "queued",
        }));
        await settle();
        expect(chat.texts()[0]).toStartWith("[request_secret r1] TEST_KEY: declined");
    });

    test("clients and the file see a row for it, never its text", async () => {
        const chat = await idleWithCard();
        await manager.subscribe("c1", "s");
        clientEvents.length = 0;
        await save();
        await settle();
        const turnId = chat.turn();
        // Codex repeats a message with the same id, maybe later and in other words.
        say(chat.reg, turnId, chat.texts()[0] ?? "");
        say(chat.reg, turnId, "something else");
        output(chat.reg, turnId);
        await settle();

        const row = {
            id: `user-${turnId}`,
            turnId,
            createdAt: "2026-12-23T10:00:00.000Z",
            kind: "secret_answer",
            requestId: "r1",
            label: "TEST_KEY",
            answer: "saved",
        };
        const ofKind = (items: SdkTurnItem[], kind: SdkTurnItem["kind"]) =>
            items.filter((item) => item.kind === kind);
        expect(new Set(ofKind(sentItems(), "secret_answer").map((i) => JSON.stringify(i)))).toEqual(
            new Set([JSON.stringify(row)]),
        );
        expect(ofKind(sentItems(), "user_message")).toEqual([]);
        const { items } = await snapshotOf("s");
        expect(ofKind(items, "secret_answer")).toEqual([row as SdkTurnItem]);
        expect(ofKind(items, "user_message")).toEqual([]);
        const file = (await readLines("s")).join("\n");
        expect(file).toContain('"secret_answer"');
        expect(file).not.toContain('"user_message"');
        expect(file).not.toContain("[request_secret");
        expect(named).toEqual([]);

        const resumed = await resumeFromDisk("s");
        say(resumed.reg, turnId, "something else");
        expect(ofKind((await snapshotOf("s")).items, "user_message")).toEqual([]);
    });

    test("the same text with an unknown request stays the owner's message", async () => {
        const chat = await idleWithCard();
        startTurn(chat.reg, "t1");
        say(chat.reg, "t1", "[request_secret other] TEST_KEY: saved");
        expect((await snapshotOf("s")).items.at(-1)?.kind).toBe("user_message");
        expect(named).toHaveLength(1);
    });

    test("saved while a queued message is about to go out, the answer goes first", async () => {
        const chat = agent(register("s"));
        startTurn(chat.reg, "t0");
        await openWith("s", "r1");
        await manager.sendPrompt("s", "queued");
        const gate = deferred();
        const checkpoint = onWrite('"uncertain"', () => gate.promise);
        endTurn(chat.reg, "t0");
        await Bun.sleep(5);
        const saving = save();
        gate.resolve();
        await saving;
        checkpoint.restore();
        await settle();
        expect(chat.texts()).toHaveLength(1);
        expect(isAnswer(chat.texts()[0])).toBe(true);
        endTurn(chat.reg, chat.turn());
        await settle();
        expect(chat.texts()[1]).toBe("queued");
        expect((await snapshotOf("s")).queuedPrompts).toBeUndefined();
    });

    test("a turn that ends while an answer is being written doesn't start the queue", async () => {
        const chat = agent(register("s"));
        startTurn(chat.reg, "t0");
        await openWith("s", "r1");
        await manager.sendPrompt("s", "queued");
        const gate = deferred();
        const write = onWrite('"delivery":"queued"', () => gate.promise);
        const saving = save();
        await Bun.sleep(3);
        endTurn(chat.reg, "t0");
        await Bun.sleep(5);
        gate.resolve();
        await saving;
        write.restore();
        await settle();
        expect(chat.texts()).toHaveLength(1);
        expect(isAnswer(chat.texts()[0])).toBe(true);
    });

    test("messages sent while it goes out wait behind it", async () => {
        const chat = await idleWithCard();
        const gate = deferred();
        filesExist = async () => {
            await gate.promise;
            return true;
        };
        await save();
        expect((await manager.sendPrompt("s", "me too")).disposition).toBe("queued");
        gate.resolve();
        await settle();
        expect(chat.texts()).toHaveLength(1);
        endTurn(chat.reg, chat.turn());
        await settle();
        expect(chat.texts()[1]).toBe("me too");
    });
});
