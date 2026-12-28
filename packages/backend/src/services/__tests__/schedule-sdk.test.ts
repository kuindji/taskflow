import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { rm } from "fs/promises";
import { join } from "path";
import {
    MSG,
    type ActionDefinition,
    type Project,
    type Schedule,
    type SessionRef,
} from "@taskflow/shared";
import { ApiRouter } from "../../api/router";
import { registerScheduleRoutes } from "../../api/routes/schedule-routes";
import { config } from "../../config";
import { expectRejects } from "../../../tests/expect-rejects";
import { createSdkSessionHarness } from "../../../tests/fake-sdk";
import { until } from "../../../tests/until";
import { scheduleSessions } from "../background-sessions";
import { FlowStore } from "../flow-store";
import { filterProjectSessions } from "../instance-filter";
import { ScheduleStore } from "../schedule-store";
import { SchedulerService } from "../scheduler-service";

type Harness = Awaited<ReturnType<typeof createSdkSessionHarness>>;

const now = new Date().toISOString();
const phone = { clientId: "c1", principal: "mobile", mobileSessionId: "mob-1" } as const;

let h: Harness;
let projectId: string;
let tracked: Set<Promise<unknown>>;
const track = (work: Promise<unknown>) => {
    tracked.add(work);
    void work.catch(() => undefined).finally(() => tracked.delete(work));
};

async function open(tempDir?: string): Promise<void> {
    h = await createSdkSessionHarness("taskflow-schedule-sdk-", { history: true, track, tempDir });
}

beforeEach(async () => {
    tracked = new Set();
    await open();
    projectId = (await h.store.addProject({ name: "proj", path: h.projectPath })).id;
});

afterEach(async () => {
    h.driver.beforeStart = null;
    await h.sdkManager.stopAllSessions();
    h.ptyManager.closeAll();
    await Promise.allSettled(tracked);
    await rm(h.tempDir, { recursive: true, force: true });
});

const storedRefs = async (): Promise<SessionRef[]> =>
    (await h.store.getProject(projectId))!.sessions;
const history = () => h.closedChats.list({ projectId });
const startTurn = async () => {
    h.driver.last().callbacks.onEvent({ type: "turn.started", turnId: "t1", startedAt: now });
    await h.queue.drain();
};
const askSomething = () => {
    const { ctx, callbacks } = h.driver.last();
    callbacks.onEvent({
        type: "request.opened",
        request: {
            requestId: "r1",
            sessionId: ctx.sessionId,
            turnId: "t1",
            kind: "approval",
            requestKind: "command",
            title: "Run",
            createdAt: now,
            options: ["allow_once", "deny"],
        },
    });
};

describe("a hidden chat", () => {
    let exits: number[];
    const launch = () =>
        h.lifecycle.createSession({
            owner: { projectId },
            type: "claude",
            mode: "sdk",
            internal: true,
            label: "[Scheduled] Nightly",
            prompt: "Work",
            onSessionExited: (_id, code) => exits.push(code),
        });

    /** What told clients about this session, except that it is in history now. */
    const mentions = (id: string) =>
        h.broadcasts
            .filter((event) => JSON.stringify(event).includes(id))
            .map((event) => event.type)
            .filter((type) => type !== MSG.CLOSED_CHATS_CHANGED);

    beforeEach(() => {
        exits = [];
    });

    test("is stored, but no client hears of it through its whole life", async () => {
        const starting = Promise.withResolvers<undefined>();
        const release = Promise.withResolvers<undefined>();
        h.driver.beforeStart = () => {
            starting.resolve(undefined);
            return release.promise;
        };
        const launching = launch();
        await starting.promise;
        expect(h.sdkManager.listActivity()).toEqual([]);
        release.resolve(undefined);
        const id = await launching;

        expect(await storedRefs()).toMatchObject([{ id, internal: true, mode: "sdk" }]);
        const project = (await h.store.getProject(projectId)) as Project;
        expect(filterProjectSessions(project, config.instanceId).sessions).toEqual([]);

        await startTurn();
        askSomething();
        expect(h.sdkManager.listActivity()).toEqual([]);
        for (const ctx of [undefined, phone]) {
            const pending = await h.router.handle(MSG.SDK_PENDING_REQUESTS_LIST, {}, ctx);
            expect(JSON.stringify(pending)).not.toContain(id);
        }
        expect(h.sdkManager.getPendingRequestCounts()).toEqual({});
        expect(h.sdkManager.getGlobalSessionStatuses()).toEqual({});
        expect(h.tray.getSessionStatus(id)).toBe("idle");
        expect(await h.lifecycle.isSessionMobileEligible(id)).toBe(false);
        expect(h.lifecycle.isSessionVisibleToMobileBroadcast(id)).toBe(false);

        await h.lifecycle.closeManagedSession(id);
        expect(await storedRefs()).toEqual([]);
        expect(history()).toMatchObject([{ ref: { id, label: "[Scheduled] Nightly" } }]);
        expect(history()[0].ref).not.toHaveProperty("internal");
        expect(history()[0].ref.automatedOpening).toBe(true);
        expect(mentions(id)).toEqual([]);
        expect(h.sdkManager.isInternal(id)).toBe(false);
    });

    test("can't be moved, and doesn't send its prompt by itself", async () => {
        const id = await launch();
        await expectRejects(h.lifecycle.moveSession(id, { master: true }), "can't be moved");
        expect(h.driver.last().handle.prompts).toEqual([]);
        await h.lifecycle.startInternalChat(id, "Work");
        expect(h.driver.last().handle.prompts).toHaveLength(1);
    });

    test("reports that its agent exited, without telling the clients", async () => {
        const id = await launch();
        await startTurn();
        h.driver.last().callbacks.onExit(4);
        await until(() => history().length === 1);
        expect(exits).toEqual([4]);
        expect(mentions(id)).toEqual([]);
        expect(h.sdkManager.isInternal(id)).toBe(false);
    });

    test("is forgotten when its launch fails", async () => {
        let id = "";
        h.driver.beforeStart = (ctx) => {
            id = ctx.sessionId;
            return Promise.reject(new Error("no agent"));
        };
        await expectRejects(launch(), "no agent");
        expect(h.sdkManager.isInternal(id)).toBe(false);
    });

    test("left by an earlier start goes into history; those of other instances stay", async () => {
        const id = await launch();
        await startTurn();
        await h.lifecycle.prepareForShutdown();
        await h.queue.drain();
        const [ref] = await storedRefs();
        await h.store.updateProject(projectId, {
            sessions: [
                { ...ref, bootId: "earlier" },
                { ...ref, id: "other", instance: "another", bootId: "earlier" },
            ],
        });
        await open(h.tempDir);
        await h.lifecycle.retireStaleInternalChats();
        expect((await storedRefs()).map((stored) => stored.id)).toEqual(["other"]);
        expect(history().map((entry) => entry.ref.id)).toEqual([id]);

        await h.closedChats.patch(id, (entry) => ({
            ...entry,
            ref: { ...entry.ref, nativeSessionId: "native-1" },
        }));
        await h.lifecycle.restoreClosedChat(id);
        const project = (await h.store.getProject(projectId)) as Project;
        expect(filterProjectSessions(project, config.instanceId).sessions).toMatchObject([
            { id, state: "live" },
        ]);
        expect(h.sdkManager.isInternal(id)).toBe(false);
    });
});

describe("an SDK schedule", () => {
    let schedules: ScheduleStore;
    let scheduler: SchedulerService;
    let flowStore: FlowStore;
    let api: ApiRouter;
    /** Timers the scheduler set, by delay. */
    let timers: Map<number, () => void>;
    let checkCondition: () => Promise<boolean>;

    const base: Schedule = {
        id: "s1",
        projectId: "",
        name: "Nightly",
        prompt: "Work",
        agentType: "claude",
        sessionMode: "sdk",
        expression: "rate(1 hour)",
        expressionType: "rate",
        timeout: 30,
        enabled: true,
        lastRunAt: null,
        lastError: null,
        nextRunAt: new Date(Date.now() + 3_600_000).toISOString(),
        runningSessionId: null,
        createdAt: now,
        updatedAt: now,
    };

    beforeEach(async () => {
        schedules = new ScheduleStore(join(h.tempDir, "schedules.json"));
        flowStore = new FlowStore(join(h.tempDir, "flows"), join(h.tempDir, "flow-runs"));
        await flowStore.init();
        timers = new Map();
        checkCondition = async () => true;
        scheduler = new SchedulerService({
            scheduleStore: schedules,
            ...scheduleSessions({
                lifecycle: h.lifecycle,
                track,
                shellPath: "/bin/sh",
                onExit: (id, code) => scheduler.handleSessionExit(id, code),
                onTurnFailed: (id, error) => scheduler.handleTurnFailed(id, error),
                getActions: () => flowStore.getActions(),
                getSettings: () => h.settingsStore.get(),
            }),
            track,
            checkCondition: () => checkCondition(),
            broadcast: () => {},
            isOnline: () => true,
            schedule: (callback, delay) => {
                timers.set(delay, callback);
                return () => timers.delete(delay);
            },
        });
        api = new ApiRouter();
        registerScheduleRoutes({
            apiRouter: api,
            flowStore,
            scheduleStore: schedules,
            schedulerService: scheduler,
            generateScheduleName: async () => "Job",
        });
    });

    afterEach(() => scheduler.shutdown());

    const run = async (overrides: Partial<Schedule> = {}): Promise<string | null> => {
        await schedules.save({ ...base, projectId, ...overrides });
        await scheduler.triggerNow("s1");
        return (await schedule()).runningSessionId;
    };
    const schedule = async () => (await schedules.getById("s1"))!;
    const ended = () => until(async () => (await schedule()).runningSessionId === null);

    test("completes into history without an error, after its request was answered", async () => {
        const id = await run();
        await startTurn();
        const { handle } = h.driver.last();
        expect(handle.prompts[0]).toContain("Work");
        const response = await api.handle(
            new Request("http://localhost/api/schedules/complete", {
                method: "POST",
                body: JSON.stringify({ sessionId: id }),
            }),
        );
        expect(response?.status).toBe(200);
        expect(handle.closed).toBe(false);
        await until(() => history().length === 1);
        expect(history()[0].ref).toMatchObject({ id: id!, label: "[Scheduled] Nightly" });
        expect(await schedule()).toMatchObject({ runningSessionId: null, lastError: null });
    });

    test("sends the prompt only once the run is stored and its timeout is set", async () => {
        const update = schedules.update.bind(schedules);
        schedules.update = async (...args) => {
            await Bun.sleep(50);
            return update(...args);
        };
        let seen: { running: string | null; armed: boolean } | undefined;
        h.driver.configureHandle = (handle) => {
            const send = handle.sendPrompt.bind(handle);
            handle.sendPrompt = async (text, images) => {
                await send(text, images);
                seen = {
                    running: (await schedule()).runningSessionId,
                    armed: timers.has(30 * 60_000),
                };
                await scheduler.handleComplete(seen.running!);
            };
        };
        const id = await run();
        await ended();
        expect(seen).toEqual({ running: expect.any(String) as string, armed: true });
        expect(id === null || id === seen?.running).toBe(true);
        expect((await schedule()).lastError).toBeNull();
        await until(() => scheduler.listRuns().length === 0);
    });

    test("a prompt the chat refuses ends the run at once", async () => {
        await run({ prompt: "" });
        await ended();
        expect((await schedule()).lastError).toContain("Prompt is empty");
        await until(() => h.driver.last().handle.closed);
        await Promise.all(tracked);
        // Nothing was sent, so there is nothing to keep.
        expect(history()).toEqual([]);
        expect(await storedRefs()).toEqual([]);
    });

    test.each(["condition check", "agent start"])(
        "a restart that waits since the %s doesn't hold back the prompt",
        async (moment) => {
            const hold = async () => {
                h.sdkManager.setSendingHeld(true);
                scheduler.setHeld(true);
                return true;
            };
            if (moment === "agent start") h.driver.beforeStart = async () => void (await hold());
            else checkCondition = hold;
            await run({ conditionScript: "true" });
            await until(() => h.driver.last().handle.prompts.length === 1);
        },
    );

    test("a shutdown does hold it back", async () => {
        h.driver.beforeStart = async () => h.sdkManager.beginStopping();
        await run().catch(() => undefined);
        await Bun.sleep(20);
        expect(h.driver.last().handle.prompts).toEqual([]);
    });

    test("a timeout closes it, also while it is asking something", async () => {
        const id = await run();
        await startTurn();
        askSomething();
        timers.get(30 * 60_000)!();
        await ended();
        expect((await schedule()).lastError).toBe("Timed out after 30 minutes");
        await until(() => history().length === 1);
        expect(history()[0].ref.id).toBe(id!);
    });

    test("a failed turn ends the run with its error, as nobody can answer it", async () => {
        await run();
        await startTurn();
        h.driver.last().callbacks.onEvent({
            type: "turn.completed",
            turnId: "t1",
            status: "failed",
            finishedAt: now,
            error: "Usage limit reached",
        });
        await ended();
        expect((await schedule()).lastError).toBe("Usage limit reached");
        await until(() => history().length === 1);
    });

    test.each([
        ["completed", (id: string) => scheduler.handleComplete(id)],
        ["timed out", async () => timers.get(30 * 60_000)!()],
    ])("a run that %s is stopped before an overdue one starts", async (_name, end) => {
        const stopped = Promise.withResolvers<undefined>();
        h.driver.configureHandle = (handle) => {
            const close = handle.close.bind(handle);
            handle.close = async () => {
                await stopped.promise;
                return close();
            };
        };
        const id = await run();
        await startTurn();
        h.driver.configureHandle = null;
        await schedules.update("s1", (s) => ({ ...s, nextRunAt: new Date(0).toISOString() }));
        await end(id!);
        await ended();
        await Bun.sleep(400);
        expect(h.driver.instances).toHaveLength(1);
        stopped.resolve(undefined);
        await until(() => h.driver.instances.length === 2);
    });

    test("quitting while a finished run closes leaves the overdue one due", async () => {
        const id = await run();
        await startTurn();
        const due = new Date(0).toISOString();
        await schedules.update("s1", (s) => ({ ...s, nextRunAt: due }));
        await scheduler.handleComplete(id!);
        scheduler.setHeld(true);
        await h.lifecycle.prepareForShutdown();
        await until(() => scheduler.listRuns().length === 0);
        await Promise.all(tracked);
        expect(await schedule()).toMatchObject({ nextRunAt: due, lastError: null });
    });

    test("an agent that exits by itself is an error", async () => {
        await run();
        await startTurn();
        h.driver.last().callbacks.onExit(7);
        await ended();
        expect((await schedule()).lastError).toBe("Agent exited unexpectedly with code 7");
    });

    test("without a mode it stays a hidden terminal; an SDK action makes it a chat", async () => {
        await h.settingsStore.update({ general: { defaultSessionMode: "sdk" } });
        const terminal = await run({ sessionMode: undefined });
        expect(h.ptyManager.has(terminal!)).toBe(true);
        expect(h.driver.instances).toHaveLength(0);
        await scheduler.handleComplete(terminal!);

        const action: ActionDefinition = {
            id: "a1",
            name: "Review",
            prompt: "Review it",
            sessionType: "claude",
            sessionMode: "sdk",
            createdAt: now,
            updatedAt: now,
        };
        await flowStore.saveAction(action);
        await run({ sessionMode: undefined, actionId: "a1" });
        await until(() => h.driver.last().handle.prompts.length === 1);
        expect(h.driver.last().handle.prompts[0]).toContain("Review it");
    });
});
