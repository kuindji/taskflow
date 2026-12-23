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
        secretRequests: {
            isWaiting: (sessionId) => waiting.has(sessionId),
            stopRequested: (sessionId) => hookCalls.push(`stop ${sessionId}`),
            messageSent: (sessionId) => hookCalls.push(`message ${sessionId}`),
            closing: (sessionId) => hookCalls.push(`closing ${sessionId}`),
            filesExist: (files) => filesExist(files),
        },
    });
}

function register(sessionId: string, initialRecords?: string[]) {
    owners.set(sessionId, { taskId: "task-1" });
    const handle = new QueueFakeHandle();
    const reg = manager.registerLiveSession({
        sessionId,
        agentType: "claude",
        handle,
        initialRecords,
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
async function resumeFromDisk(sessionId: string) {
    await queue.drain();
    const records = await readLines(sessionId);
    manager = createManager();
    return register(sessionId, records);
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
                openedKind: "question",
                openedRequestId: "r1",
            },
        ]);
        reg.onEvent({ type: "request.resolved", requestId: "a1" });
        expect(pendingEvents().at(-1)).toEqual({ sessionId: "s", count: 1, kind: "question" });
        manager.publishCurrentStatus("s", "all");
        expect(pendingEvents().at(-1)).toEqual({ sessionId: "s", count: 1, kind: "question" });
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
