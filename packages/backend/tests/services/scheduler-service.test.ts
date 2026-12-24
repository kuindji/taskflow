import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import { mkdtemp, readFile, rm } from "fs/promises";
import { join } from "path";
import { tmpdir } from "os";
import type { Schedule, WsEvent } from "@taskflow/shared";
import { MSG } from "@taskflow/shared";
import { ScheduleStore } from "../../src/services/schedule-store";
import { SchedulerService, validateExpression } from "../../src/services/scheduler-service";
import { runScheduleCondition } from "../../src/services/schedule-condition";
import { DataDirGate } from "../../src/services/data-dir-gate";
import { expectRejects } from "../expect-rejects";

type Spawn = { sessionId: string; isShell: boolean };
type Timer = { callback: () => void; delay: number; cancelled: boolean };
const start = Date.parse("2026-10-30T10:00:00.000Z");
let dir: string;
let file: string;
let store: ScheduleStore;
let service: SchedulerService;
let now: number;
let online: boolean;
let timers: Timer[];
let events: WsEvent[];
let spawned: Schedule[];
let closed: string[];
let spawn: (schedule: Schedule) => Promise<Spawn>;
let checkCondition: ((schedule: Schedule, signal: AbortSignal) => Promise<boolean>) | undefined;
let onClose: (id: string) => void;
let exits: Promise<void>[];

function makeService(
    enabled = true,
    tryRun?: (work: () => Promise<void>) => Promise<void> | null,
): SchedulerService {
    return new SchedulerService({
        scheduleStore: store,
        enabled,
        tryRun,
        now: () => now,
        isOnline: () => online,
        schedule: (callback, delay) => {
            const timer = { callback, delay, cancelled: false };
            timers.push(timer);
            return () => {
                timer.cancelled = true;
            };
        },
        checkCondition: (schedule, signal) => {
            if (!checkCondition) throw new Error("Unexpected condition check");
            return checkCondition(schedule, signal);
        },
        spawnSession: async (schedule) => {
            spawned.push(schedule);
            return await spawn(schedule);
        },
        closeSession: async (id) => {
            closed.push(id);
            onClose(id);
        },
        broadcast: (event) => {
            events.push(event);
        },
    });
}
async function save(patch: Partial<Schedule> = {}): Promise<void> {
    await store.save({
        id: "s1",
        projectId: "p1",
        name: "Job",
        prompt: "Work",
        expressionType: "rate",
        expression: "rate(1 minute)",
        enabled: true,
        timeout: 10,
        nextRunAt: new Date(start + 60_000).toISOString(),
        lastRunAt: null,
        lastError: null,
        runningSessionId: null,
        createdAt: new Date(start).toISOString(),
        updatedAt: new Date(start).toISOString(),
        ...patch,
    });
}
async function record(): Promise<Schedule> {
    const result = await store.getById("s1");
    if (!result) throw new Error("Missing fixture schedule");
    return result;
}
async function edit(patch: Partial<Schedule>): Promise<void> {
    const result = await store.updateDefinition("s1", (s) => ({ ...s, ...patch }));
    await service.onScheduleUpdated("s1", result.timingChanged);
}
function active(delay?: number): Timer[] {
    return timers.filter((t) => !t.cancelled && (delay === undefined || t.delay === delay));
}
function timer(delay: number): Timer {
    const found = active(delay)[0];
    if (!found) throw new Error(`No active timer with delay ${delay}`);
    return found;
}
function fire(t: Timer): void {
    t.cancelled = true;
    t.callback();
}
async function drain(): Promise<void> {
    // Timer callbacks intentionally return void. Let their filesystem work settle.
    for (let i = 0; i < 10; i++) {
        await Bun.sleep(2);
        await store.getAll();
    }
    await Promise.all(exits);
}
async function fireAndDrain(t: Timer): Promise<void> {
    fire(t);
    await drain();
}
function pendingSpawn() {
    const pending = Promise.withResolvers<Spawn>();
    spawn = () => pending.promise;
    return pending;
}
async function waitForSpawn(): Promise<void> {
    for (let i = 0; i < 100 && spawned.length === 0; i++) await Bun.sleep(2);
    expect(spawned).toHaveLength(1);
}

beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "scheduler-service-"));
    file = join(dir, "schedules.json");
    store = new ScheduleStore(file);
    now = start;
    online = true;
    timers = [];
    events = [];
    spawned = [];
    closed = [];
    exits = [];
    onClose = () => {};
    spawn = async () => ({ sessionId: `session${spawned.length}`, isShell: false });
    checkCondition = undefined;
    service = makeService();
    await save();
});
afterEach(async () => {
    service.shutdown();
    await Promise.all(exits);
    await rm(dir, { recursive: true, force: true });
});

it("two concurrent manual triggers reserve before the first await and spawn once", async () => {
    const results = await Promise.allSettled([service.triggerNow("s1"), service.triggerNow("s1")]);
    expect(spawned).toHaveLength(1);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect((await record()).runningSessionId).toBe("session1");
});
it("a due timer racing a manual trigger spawns once", async () => {
    await service.init();
    const due = timer(60_000);
    now += 60_000;
    fire(due);
    const manual = service.triggerNow("s1").catch((error: unknown) => error);
    await drain();
    await manual;
    expect(spawned).toHaveLength(1);
});
it("a wall-clock tick racing a due timer spawns once", async () => {
    await service.init();
    const tick = timer(30_000);
    const due = timer(60_000);
    now += 60_000;
    fire(tick);
    fire(due);
    await drain();
    expect(spawned).toHaveLength(1);
    expect((await record()).nextRunAt).toBe(new Date(now + 60_000).toISOString());
});
it("a duplicate manual trigger rejects with Schedule is already running", async () => {
    const pending = pendingSpawn();
    const first = service.triggerNow("s1");
    await waitForSpawn();
    const duplicate = service.triggerNow("s1");
    pending.resolve({ sessionId: "pending", isShell: false });
    await expectRejects(duplicate, /^Schedule is already running$/);
    await first;
    expect(spawned).toHaveLength(1);
});
it("startup runs an overdue cron once and stores the next occurrence after now", async () => {
    await save({
        expressionType: "cron",
        expression: "*/5 * * * *",
        nextRunAt: new Date(start - 86_400_000).toISOString(),
    });
    await service.init();
    await drain();
    expect(spawned).toHaveLength(1);
    expect((await record()).nextRunAt).toBe("2026-10-30T10:05:00.000Z");
    expect((await record()).lastRunAt).toBe(new Date(now).toISOString());
});
it("startup runs an overdue rate once and stores now plus interval", async () => {
    await save({ nextRunAt: new Date(start - 86_400_000).toISOString() });
    await service.init();
    await drain();
    expect(spawned).toHaveLength(1);
    expect((await record()).nextRunAt).toBe(new Date(now + 60_000).toISOString());
});
it("fires nothing and writes nothing while the data folder moves, then catches up", async () => {
    const gate = new DataDirGate();
    service.shutdown();
    service = makeService(true, (work) => gate.tryRun(work));
    await service.init();
    const due = timer(60_000);
    const before = await readFile(file, "utf-8");
    expect(await gate.close(1_000)).toBe(true);
    now += 60_000;
    fire(due);
    await fireAndDrain(timer(30_000));
    expect(spawned).toHaveLength(0);
    expect(await readFile(file, "utf-8")).toBe(before);

    gate.open();
    await fireAndDrain(timer(30_000));
    expect(spawned).toHaveLength(1);
});
it("sleep across many occurrences catches up once on the next wall-clock tick", async () => {
    await service.init();
    now += 86_400_000;
    await fireAndDrain(timer(30_000));
    expect(spawned).toHaveLength(1);
    expect((await record()).nextRunAt).toBe(new Date(now + 60_000).toISOString());
});
it("an early timer rechecks the stored due time and does not spawn", async () => {
    await service.init();
    now += 1000;
    await fireAndDrain(timer(60_000));
    expect(spawned).toHaveLength(0);
    expect((await record()).nextRunAt).toBe(new Date(start + 60_000).toISOString());
    expect(active(59_000)).toHaveLength(1);
});
it("a future stored cron due time survives startup without a write", async () => {
    await save({ expressionType: "cron", expression: "*/5 * * * *" });
    const before = await readFile(file, "utf-8");
    await service.init();
    expect(await readFile(file, "utf-8")).toBe(before);
    expect(spawned).toHaveLength(0);
    expect(active(60_000)).toHaveLength(1);
});
it("a missing due time initializes once and remains stable on later checks", async () => {
    for (const missing of [null, "invalid"]) {
        await save({ nextRunAt: missing, lastRunAt: new Date(start - 60_000).toISOString() });
        await service.scheduleNext("s1");
        const before = await readFile(file, "utf-8");
        now += 1000;
        await service.scheduleNext("s1");
        expect(await readFile(file, "utf-8")).toBe(before);
        expect((await record()).nextRunAt).toBe(new Date(now - 1000 + 60_000).toISOString());
    }
});
it("offline deferral preserves nextRunAt and reconnect catches up once", async () => {
    online = false;
    await service.init();
    expect((await record()).lastError).toBeNull();
    const due = (await record()).nextRunAt;
    now += 120_000;
    await fireAndDrain(timer(30_000));
    expect((await record()).nextRunAt).toBe(due);
    expect((await record()).lastError).toBe("Skipped: offline");
    const before = await readFile(file, "utf-8");
    const count = events.length;
    now += 30_000;
    await fireAndDrain(timer(30_000));
    expect(await readFile(file, "utf-8")).toBe(before);
    expect(events).toHaveLength(count);
    online = true;
    await service.resumeDeferred();
    await drain();
    expect(spawned).toHaveLength(1);
    expect((await record()).nextRunAt).toBe(new Date(now + 60_000).toISOString());
});
it("spawn failure records its exact error, releases admission and arms a future retry", async () => {
    now += 10_000;
    spawn = async () => {
        throw new Error("spawn broke");
    };
    await service.triggerNow("s1");
    expect(await record()).toMatchObject({
        lastError: "Failed to spawn session: spawn broke",
        lastRunAt: new Date(now).toISOString(),
        nextRunAt: new Date(now + 60_000).toISOString(),
        runningSessionId: null,
    });
    expect(active(60_000)).toHaveLength(1);
    spawn = async () => ({ sessionId: "retry", isShell: false });
    now += 60_000;
    await fireAndDrain(timer(60_000));
    expect(spawned).toHaveLength(2);
    expect((await record()).runningSessionId).toBe("retry");
});
it("completion, shell exit, agent exit and timeout each release admission", async () => {
    for (const kind of ["complete", "shell", "agent", "timeout"] as const) {
        await save();
        spawn = async () => ({ sessionId: kind, isShell: kind === "shell" });
        await service.triggerNow("s1");
        if (kind === "complete") await service.handleComplete(kind);
        else if (kind === "timeout") {
            now += 600_000;
            await fireAndDrain(timer(600_000));
        } else await service.handleSessionExit(kind, kind === "shell" ? 0 : 2);
        // A long timeout can immediately catch up once. Finish that catch-up run.
        if ((await record()).runningSessionId) await service.handleComplete(kind);
        expect((await record()).runningSessionId).toBeNull();
        await service.triggerNow("s1");
        expect((await record()).runningSessionId).toBe(kind);
        await service.handleComplete(kind);
    }
});
it("a session that exits while its run is being recorded still finishes the run", async () => {
    const realUpdate = store.update.bind(store);
    for (const window of ["spawn", "record"] as const) {
        await save();
        const sessionId = `early-${window}`;
        spawn = async () => {
            if (window === "spawn") exits.push(service.handleSessionExit(sessionId, 3));
            return { sessionId, isShell: false };
        };
        const update = spyOn(store, "update").mockImplementation((id, fn) => {
            if (window === "record") exits.push(service.handleSessionExit(sessionId, 3));
            update.mockRestore();
            return realUpdate(id, fn);
        });
        await service.triggerNow("s1");
        update.mockRestore();
        await drain();
        expect(await record()).toMatchObject({
            runningSessionId: null,
            lastError: "Agent exited unexpectedly with code 3",
        });
        spawn = async () => ({ sessionId: "next", isShell: false });
        await service.triggerNow("s1");
        expect((await record()).runningSessionId).toBe("next");
        await service.handleComplete("next");
    }
});
it("rejects a zero rate", () => {
    expect(() => validateExpression("rate(0 minutes)", "rate")).toThrow(
        "Rate must be at least 1: rate(0 minutes)",
    );
    expect(() => validateExpression("rate(1 minute)", "rate")).not.toThrow();
});
it("closing a completed session does not finalize its run twice", async () => {
    await service.triggerNow("s1");
    events.length = 0;
    onClose = (id) => {
        exits.push(service.handleSessionExit(id, 9));
    };
    await service.handleComplete("session1");
    await drain();
    expect((await record()).lastError).toBeNull();
    expect(events).toHaveLength(1);
    expect(closed).toEqual(["session1"]);
});
it("an unrelated edit during a run keeps its admission and timeout", async () => {
    await service.triggerNow("s1");
    const due = (await record()).nextRunAt;
    const timeout = timer(600_000);
    await edit({ name: "Renamed", prompt: "New work", timeout: 99 });
    expect((await record()).nextRunAt).toBe(due);
    expect(timeout.cancelled).toBe(false);
    await expectRejects(service.triggerNow("s1"), /^Schedule is already running$/);
    // Fire early to isolate the originally installed timeout from catch-up.
    await fireAndDrain(timeout);
    expect((await record()).lastError).toBe("Timed out after 10 minutes");
    expect((await record()).runningSessionId).toBeNull();
});
it("a timing edit during pending spawn keeps the new definition and its due time", async () => {
    for (const disabled of [false, true]) {
        await save();
        const pending = pendingSpawn();
        const run = service.triggerNow("s1");
        await waitForSpawn();
        await edit({ expression: "rate(2 hours)", enabled: !disabled });
        const due = (await record()).nextRunAt;
        expect(due).toBe(disabled ? null : new Date(now + 7_200_000).toISOString());
        now += 5000;
        pending.resolve({ sessionId: `edited-${disabled}`, isShell: false });
        await run;
        expect(await record()).toMatchObject({
            expression: "rate(2 hours)",
            enabled: !disabled,
            nextRunAt: due,
        });
        await service.handleComplete(`edited-${disabled}`);
        spawned.length = 0;
    }
});
it("disabling a running schedule lets it finish without rescheduling", async () => {
    await service.triggerNow("s1");
    const timeout = timer(600_000);
    await edit({ enabled: false });
    expect((await record()).nextRunAt).toBeNull();
    expect(timeout.cancelled).toBe(false);
    expect(closed).toEqual([]);
    await service.handleComplete("session1");
    expect(active()).toHaveLength(0);
    expect((await record()).runningSessionId).toBeNull();
    // Admission was released: the trigger gets past "already running".
    await service.triggerNow("s1");
    expect(spawned).toHaveLength(2);
    expect((await record()).enabled).toBe(false);
});
it("a due time passed during a run catches up once after completion", async () => {
    await service.init();
    await service.triggerNow("s1");
    now += 600_000;
    await fireAndDrain(timer(30_000));
    expect(spawned).toHaveLength(1);
    await service.handleComplete("session1");
    await drain();
    expect(spawned).toHaveLength(2);
    expect((await record()).nextRunAt).toBe(new Date(now + 60_000).toISOString());
});
it("deletion or shutdown during spawn closes the late session without rearming", async () => {
    for (const kind of ["delete", "shutdown"]) {
        service = makeService();
        await save();
        spawned.length = 0;
        const pending = pendingSpawn();
        const run = service.triggerNow("s1");
        await waitForSpawn();
        if (kind === "delete") {
            await store.delete("s1");
            await service.onScheduleDeleted("s1", null);
        } else service.shutdown();
        pending.resolve({ sessionId: kind, isShell: false });
        await run;
        expect(closed).toContain(kind);
        expect(active()).toHaveLength(0);
        if (kind === "delete") expect(await store.getById("s1")).toBeNull();
        else expect((await record()).runningSessionId).toBeNull();
    }
});
it("startup clears a stale runningSessionId and retains the restart error", async () => {
    await save({ runningSessionId: "stale" });
    const due = (await record()).nextRunAt;
    await service.init();
    expect(await record()).toMatchObject({
        runningSessionId: null,
        lastError: "Previous run did not complete (app restarted)",
        nextRunAt: due,
    });
});
it("startup recovery keeps a run triggered before the scheduler initialized", async () => {
    await service.triggerNow("s1");
    await service.init();
    expect(await record()).toMatchObject({ runningSessionId: "session1", lastError: null });
    await service.handleComplete("session1");
    expect(closed).toEqual(["session1"]);
    expect((await record()).runningSessionId).toBeNull();
    await service.triggerNow("s1");
    expect(spawned).toHaveLength(2);
});
it("manually triggering a disabled schedule runs it once and leaves it disabled", async () => {
    await save({ enabled: false, nextRunAt: null });
    await service.init();
    const before = active().length;
    await service.triggerNow("s1");
    expect(spawned).toHaveLength(1);
    expect(await record()).toMatchObject({
        enabled: false,
        nextRunAt: null,
        runningSessionId: "session1",
        lastRunAt: new Date(now).toISOString(),
        lastError: null,
    });
    // Only the run's timeout timer was added; no due timer was armed.
    expect(active()).toHaveLength(before + 1);
    expect(timer(600_000)).toBeDefined();
    await service.handleComplete("session1");
    await drain();
    expect(active()).toHaveLength(before);
    expect(await record()).toMatchObject({
        enabled: false,
        nextRunAt: null,
        runningSessionId: null,
    });
    now += 3_600_000;
    await fireAndDrain(timer(30_000));
    expect(spawned).toHaveLength(1);
});
it("a disabled schedule's failed manual spawn records the error without arming", async () => {
    await save({ enabled: false, nextRunAt: null });
    spawn = async () => {
        throw new Error("boom");
    };
    await service.triggerNow("s1");
    expect(await record()).toMatchObject({
        enabled: false,
        nextRunAt: null,
        lastError: "Failed to spawn session: boom",
    });
    expect(active()).toHaveLength(0);
});
it("going offline during a disabled schedule's manual trigger rejects and does not defer", async () => {
    await save({ enabled: false, nextRunAt: null });
    const run = service.triggerNow("s1");
    online = false;
    await expectRejects(run, /^Cannot trigger schedule while offline$/);
    online = true;
    await service.resumeDeferred();
    await drain();
    expect(spawned).toEqual([]);
    expect(await record()).toMatchObject({ enabled: false, nextRunAt: null, lastError: null });
    expect(active()).toHaveLength(0);
});
it("a disabled scheduler installs no timers and rejects manual triggering", async () => {
    service = makeService(false);
    await service.init();
    await service.scheduleNext("s1");
    await service.onScheduleCreated("s1");
    await service.resumeDeferred();
    await expectRejects(
        service.triggerNow("s1"),
        /^Schedules are owned by the production Taskflow instance$/,
    );
    expect(timers).toEqual([]);
    expect(spawned).toEqual([]);
});
it("shutdown cancels the wall-clock tick and init never duplicates it", async () => {
    await Promise.all([service.init(), service.init()]);
    expect(active(30_000)).toHaveLength(1);
    await service.triggerNow("s1");
    await service.init();
    expect((await record()).runningSessionId).toBe("session1");
    expect(active(30_000)).toHaveLength(1);
    service.shutdown();
    expect(active()).toHaveLength(0);
});
it("failed store reads release pending admission", async () => {
    const read = spyOn(store, "getById").mockRejectedValueOnce(new Error("read failed"));
    await expectRejects(service.triggerNow("s1"), /^read failed$/);
    read.mockRestore();
    await service.triggerNow("s1");
    expect(spawned).toHaveLength(1);
});
it("persistence failure after spawn closes the session and releases admission", async () => {
    const update = spyOn(store, "update").mockRejectedValueOnce(new Error("write failed"));
    await expectRejects(service.triggerNow("s1"), /^write failed$/);
    update.mockRestore();
    expect(closed).toEqual(["session1"]);
    expect((await record()).runningSessionId).toBeNull();
    await service.triggerNow("s1");
    expect(spawned).toHaveLength(2);
});
it("long due delays are capped and rechecked", async () => {
    await save({ nextRunAt: new Date(now + 3_000_000_000).toISOString() });
    await service.init();
    now += 2_147_483_647;
    await fireAndDrain(timer(2_147_483_647));
    expect(spawned).toHaveLength(0);
    expect(active(3_000_000_000 - 2_147_483_647)).toHaveLength(1);
});

it("deletion during registration closes the run when the caller saw no runningSessionId", async () => {
    const persisted = Promise.withResolvers<undefined>();
    const release = Promise.withResolvers<undefined>();
    const update = store.update.bind(store);
    const registration = spyOn(store, "update").mockImplementationOnce(async (id, updater) => {
        const result = await update(id, updater);
        persisted.resolve(undefined);
        await release.promise;
        return result;
    });
    const run = service.triggerNow("s1");
    await persisted.promise;
    await store.delete("s1");
    await service.onScheduleDeleted("s1", null);
    release.resolve(undefined);
    await run;
    registration.mockRestore();
    expect(closed).toEqual(["session1"]);
    expect(active()).toHaveLength(0);
    expect(await store.getById("s1")).toBeNull();
});
it("a pending overdue spawn holds neither init nor other overdue schedules", async () => {
    const overdue = new Date(start - 60_000).toISOString();
    await save({ nextRunAt: overdue });
    await store.save({ ...(await record()), id: "s2", name: "Other" });
    const pending = pendingSpawn();
    await service.init();
    for (let i = 0; i < 100 && spawned.length < 2; i++) await Bun.sleep(2);
    expect(spawned.map((s) => s.id).sort()).toEqual(["s1", "s2"]);
    pending.resolve({ sessionId: "late", isShell: false });
    await drain();
});
it("a scheduling failure is recorded once across ticks", async () => {
    await save({ expression: "rate(soon)", nextRunAt: null });
    await service.init();
    expect((await record()).lastError).toBe(
        "Failed to schedule: Invalid rate expression: rate(soon)",
    );
    const before = await readFile(file, "utf-8");
    now += 30_000;
    await fireAndDrain(timer(30_000));
    expect(await readFile(file, "utf-8")).toBe(before);
});
it("tells connected clients a schedule was deleted", async () => {
    await save();
    events.length = 0;
    await store.delete("s1");
    await service.onScheduleDeleted("s1", null);
    expect(events).toEqual([{ type: MSG.SCHEDULE_DELETED, payload: { id: "s1" } }]);
});

it("a false condition advances the due time without a session or a new lastRunAt", async () => {
    await save({ conditionScript: "exit 1", lastError: "old error" });
    let checks = 0;
    checkCondition = async () => {
        checks++;
        return false;
    };
    await service.init();
    now += 60_000;
    await fireAndDrain(timer(60_000));
    expect(checks).toBe(1);
    expect(spawned).toEqual([]);
    expect(await record()).toMatchObject({
        lastRunAt: null,
        lastError: null,
        runningSessionId: null,
        nextRunAt: new Date(now + 60_000).toISOString(),
    });
    checkCondition = async () => true;
    now += 60_000;
    await fireAndDrain(timer(60_000));
    expect(spawned).toHaveLength(1);
});
it("manual triggers respect a condition, including on a disabled schedule", async () => {
    await save({ conditionScript: "exit 1", enabled: false, nextRunAt: null });
    checkCondition = async () => false;
    await service.triggerNow("s1");
    expect(spawned).toEqual([]);
    expect(await record()).toMatchObject({ enabled: false, nextRunAt: null, lastError: null });
    checkCondition = async () => true;
    await service.triggerNow("s1");
    expect(spawned).toHaveLength(1);
});
it("a failed condition records an error and retries at the next occurrence", async () => {
    await save({ conditionScript: "exit 2" });
    checkCondition = async () => {
        throw new Error("Condition script exited with code 2");
    };
    await service.triggerNow("s1");
    expect(spawned).toEqual([]);
    expect(await record()).toMatchObject({
        lastRunAt: null,
        runningSessionId: null,
        lastError: "Condition check failed: Condition script exited with code 2",
        nextRunAt: new Date(now + 60_000).toISOString(),
    });
});
it("reserves a schedule while its condition is pending", async () => {
    await save({ conditionScript: "check" });
    const pending = Promise.withResolvers<boolean>();
    const entered = Promise.withResolvers<undefined>();
    checkCondition = () => {
        entered.resolve(undefined);
        return pending.promise;
    };
    const first = service.triggerNow("s1");
    await entered.promise;
    await expectRejects(service.triggerNow("s1"), "already running");
    pending.resolve(true);
    await first;
    expect(spawned).toHaveLength(1);
});
for (const action of ["delete", "disable", "shutdown"] as const) {
    it(`${action} cancels a pending condition without launching a session`, async () => {
        await save({ conditionScript: "check" });
        const pending = Promise.withResolvers<boolean>();
        const entered = Promise.withResolvers<AbortSignal>();
        checkCondition = (_schedule, signal) => {
            entered.resolve(signal);
            return pending.promise;
        };
        const running = service.triggerNow("s1");
        const signal = await entered.promise;
        if (action === "delete") {
            await store.delete("s1");
            await service.onScheduleDeleted("s1", null);
        } else if (action === "disable") await edit({ enabled: false });
        else service.shutdown();
        expect(signal.aborted).toBe(true);
        pending.resolve(true);
        await running;
        expect(spawned).toEqual([]);
    });
}
it.skipIf(process.platform === "win32")(
    "checks a real inbox fixture before launching",
    async () => {
        await save({ conditionScript: "test -s inbox" });
        checkCondition = (schedule, signal) =>
            runScheduleCondition(schedule.conditionScript ?? "", {
                cwd: dir,
                env: process.env,
                signal,
                shell: "/bin/sh",
            });
        await Bun.write(join(dir, "inbox"), "");
        await service.triggerNow("s1");
        expect(spawned).toEqual([]);
        await Bun.write(join(dir, "inbox"), "New item");
        await service.triggerNow("s1");
        expect(spawned).toHaveLength(1);
    },
);

describe("while held for a restart", () => {
    it("leaves a due schedule as it was and runs it once after the release", async () => {
        await save({ lastError: "earlier" });
        await service.init();
        service.setHeld(true);
        now += 60_000;
        await fireAndDrain(timer(60_000));

        expect(spawned).toHaveLength(0);
        expect(await record()).toMatchObject({
            nextRunAt: new Date(start + 60_000).toISOString(),
            lastError: "earlier",
        });
        expect(service.listRuns()).toEqual([]);

        service.setHeld(false);
        await waitForSpawn();
        await drain();
        expect(spawned).toHaveLength(1);
    });

    it("refuses Run now", async () => {
        await save();
        await service.init();
        service.setHeld(true);
        await expectRejects(
            service.triggerNow("s1"),
            "Taskflow is about to restart. Run it again afterwards.",
        );
        expect(spawned).toHaveLength(0);
    });

    it("lists a run from its condition check to its end and lets it finish", async () => {
        const check = Promise.withResolvers<boolean>();
        checkCondition = () => check.promise;
        const pending = pendingSpawn();
        await save({ conditionScript: "test -f x" });
        await service.init();
        const run = service.triggerNow("s1");
        const since = new Date(start).toISOString();
        expect(service.listRuns()).toEqual([{ scheduleId: "s1", sessionId: null, since }]);

        service.setHeld(true);
        check.resolve(true);
        await waitForSpawn();
        expect(service.listRuns()).toEqual([{ scheduleId: "s1", sessionId: null, since }]);
        pending.resolve({ sessionId: "run1", isShell: false });
        await run;
        expect(service.listRuns()).toEqual([{ scheduleId: "s1", sessionId: "run1", since }]);

        await service.handleComplete("run1");
        expect(service.listRuns()).toEqual([]);
        expect((await record()).lastError).toBeNull();
    });

    it("lets the next start run what came due", async () => {
        await save();
        await service.init();
        service.setHeld(true);
        now += 60_000;
        await fireAndDrain(timer(60_000));
        service.shutdown();
        expect(spawned).toHaveLength(0);

        service = makeService();
        await service.init();
        await waitForSpawn();
    });

    it("starts nothing on a release before it was initialized", async () => {
        await save({ nextRunAt: new Date(start).toISOString() });
        service.setHeld(true);
        service.setHeld(false);
        await drain();
        expect(spawned).toHaveLength(0);
    });
});
