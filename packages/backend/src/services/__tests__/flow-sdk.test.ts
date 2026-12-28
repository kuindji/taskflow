import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { rm } from "fs/promises";
import { join } from "path";
import {
    MSG,
    type FlowDefinition,
    type FlowRun,
    type SavedSessionMode,
    type SessionRef,
} from "@taskflow/shared";
import { ApiRouter } from "../../api/router";
import { registerFlowRoutes } from "../../api/routes/flow-routes";
import { createSdkSessionHarness } from "../../../tests/fake-sdk";
import { expectRejects } from "../../../tests/expect-rejects";
import { until } from "../../../tests/until";
import { flowSessions } from "../background-sessions";
import { FlowRunner } from "../flow-runner";
import { FlowStore } from "../flow-store";

type Harness = Awaited<ReturnType<typeof createSdkSessionHarness>>;

const now = new Date().toISOString();

function twoSteps(sessionMode: SavedSessionMode | undefined = "sdk"): FlowDefinition {
    const step = (id: string) => ({
        id,
        inline: { name: id, prompt: `Do ${id}`, sessionType: "claude" as const, sessionMode },
    });
    return {
        id: "flow-1",
        name: "Flow",
        description: "",
        actions: [step("one"), step("two")],
        createdAt: now,
        updatedAt: now,
    };
}

describe("SDK flow steps", () => {
    let h: Harness;
    let taskId: string;
    let flowStore: FlowStore;
    let runner: FlowRunner;
    let api: ApiRouter;
    let tracked: Set<Promise<unknown>>;
    const track = (work: Promise<unknown>) => {
        tracked.add(work);
        void work.catch(() => undefined).finally(() => tracked.delete(work));
    };

    /** A backend over the harness's files, wired as in `index.ts`. */
    async function wire(): Promise<void> {
        flowStore = new FlowStore(join(h.tempDir, "flows"), join(h.tempDir, "flow-runs"));
        await flowStore.init();
        runner = new FlowRunner({
            flowStore,
            ...flowSessions({
                lifecycle: h.lifecycle,
                track,
                shellPath: "/bin/sh",
                onExit: (id, code) => runner.handleSessionExit(id, code),
            }),
            track,
            broadcast: () => {},
            getOwnerDescription: async () => "The task",
        });
        h.lifecycle.setRecoveredSessionResumeHandler((session) =>
            runner.prepareInterruptedSessionResume(session),
        );
        h.lifecycle.setRecoveredSessionExitHandler((session, _owner, code) => {
            track(runner.handleSessionExit(session.id, code));
        });
        api = new ApiRouter();
        registerFlowRoutes({
            apiRouter: api,
            taskStore: h.store,
            flowStore,
            flowRunner: runner,
            scheduleStore: {} as never,
            broadcast: () => {},
            agents: [],
            sessionLifecycle: h.lifecycle,
        });
    }

    beforeEach(async () => {
        tracked = new Set();
        h = await createSdkSessionHarness("taskflow-flow-sdk-", { history: true, track });
        const project = await h.store.addProject({ name: "proj", path: h.projectPath });
        const task = await h.store.createTask({
            projectId: project.id,
            title: "Task",
            description: "",
            worktree: { enabled: false, path: null, branch: null, pr: null },
        });
        taskId = task.id;
        await wire();
    });

    afterEach(async () => {
        h.driver.beforeStart = null;
        await h.sdkManager.stopAllSessions();
        h.ptyManager.closeAll();
        await Promise.allSettled(tracked);
        await rm(h.tempDir, { recursive: true, force: true });
    });

    const start = async (flow = twoSteps()) => {
        await flowStore.saveFlow(flow);
        await runner.startFlow({ taskId }, flow);
        return current();
    };
    const run = async (): Promise<FlowRun> => (await flowStore.getFlowRun(taskId, "flow-1"))!;
    const current = async (): Promise<string> => {
        const { actions, currentActionIndex } = await run();
        return actions[currentActionIndex].sessionId!;
    };
    const refs = async (): Promise<SessionRef[]> => (await h.store.getTask(taskId))!.sessions;
    const inHistory = () => h.closedChats.list({ taskId }).map((entry) => entry.ref.id);
    /** The agent took its prompt and is working. */
    const working = async () => {
        const { handle, callbacks } = h.driver.last();
        await until(() => handle.prompts.length === 1);
        callbacks.onEvent({ type: "turn.started", turnId: "t1", startedAt: now });
        await h.queue.drain();
        return handle;
    };
    const post = async (path: string, sessionId: string) =>
        (await api.handle(
            new Request(`http://localhost/api/flow/${path}`, {
                method: "POST",
                body: JSON.stringify({ taskId, flowId: "flow-1", sessionId }),
            }),
        ))!;

    describe("launch", () => {
        test("a step's chat knows its flow", async () => {
            const sessionId = await start();
            const { ctx, handle } = h.driver.last();
            expect(ctx.env).toMatchObject({
                TASKFLOW_FLOW_ID: "flow-1",
                TASKFLOW_ACTION_ENTRY_ID: "one",
            });
            expect(ctx.systemPrompt).toContain("taskflow-cli action complete");
            expect(ctx.systemPrompt).toContain("## Task Description");
            expect(await refs()).toMatchObject([
                { id: sessionId, mode: "sdk", flow: { flowId: "flow-1", actionEntryId: "one" } },
            ]);
            await until(() => handle.prompts.length === 1);
            expect(handle.prompts[0]).toContain("Do one");
        });

        test("a step without a mode stays a terminal, a Default one follows the setting", async () => {
            await h.settingsStore.update({ general: { defaultSessionMode: "sdk" } });
            const flow = twoSteps();
            delete flow.actions[0].inline!.sessionMode;
            flow.actions[1].inline!.sessionMode = "default";
            const first = await start(flow);
            expect((await refs())[0].mode).not.toBe("sdk");
            await runner.handleActionComplete(taskId, "flow-1", first);
            expect((await refs()).at(-1)?.mode).toBe("sdk");
        });

        test("shells and editors in a flow still refuse SDK", async () => {
            const flow = { flowId: "f", actionEntryId: "e" };
            await expectRejects(
                h.lifecycle.createSession({
                    owner: { taskId },
                    type: "shell",
                    shell: "/bin/sh",
                    mode: "sdk",
                    flow,
                }),
                "SDK mode is not supported",
            );
        });
    });

    describe("completing a step", () => {
        test("starts the next chat and moves this one into history once", async () => {
            const first = await start();
            const firstHandle = await working();
            await runner.handleActionComplete(taskId, "flow-1", first);
            const second = await current();
            expect(second).not.toBe(first);
            await until(() => inHistory().length === 1);
            expect(firstHandle.closed).toBe(true);
            await Promise.all(tracked);
            expect(inHistory()).toEqual([first]);
            expect((await refs()).map((ref) => ref.id)).toEqual([second]);
            expect((await run()).status).toBe("running");
            expect(h.closedChats.get(first)?.ref).not.toHaveProperty("flow");
            expect(h.closedChats.get(first)?.ref.automatedOpening).toBe(true);
        });

        test.each(["action-complete", "complete"])(
            "%s answers before the calling chat is closed",
            async (path) => {
                const first = await start();
                const { handle } = h.driver.last();
                h.driver.beforeStart = () => Bun.sleep(400);
                expect((await post(path, first)).status).toBe(200);
                expect(handle.closed).toBe(false);
                await until(() => handle.closed);
                await Promise.all(tracked);
                expect((await run()).status).toBe(path === "complete" ? "completed" : "running");
            },
        );

        test("closes the calling chat also when the next step can't start", async () => {
            const first = await start();
            const { handle } = h.driver.last();
            h.driver.beforeStart = () => Promise.reject(new Error("no agent"));
            expect((await post("action-complete", first)).status).toBe(500);
            await until(() => handle.closed);
            expect(await run()).toMatchObject({
                status: "paused",
                actions: [{ status: "completed" }, { status: "failed" }],
            });
        });
    });

    describe("ending a step from outside", () => {
        test.each([
            ["pause", () => runner.pauseFlow(taskId, "flow-1"), "paused"],
            ["skip", () => runner.skipAction(taskId, "flow-1"), "running"],
            ["jump", () => runner.jumpToAction(taskId, "flow-1", 1), "running"],
            ["stop", () => runner.stopFlow(taskId, "flow-1"), "failed"],
        ] as const)("%s closes the running chat", async (_name, act, status) => {
            const first = await start();
            const { handle } = h.driver.last();
            await act();
            await until(() => handle.closed);
            await Promise.all(tracked);
            expect((await run()).status).toBe(status);
            expect((await refs()).some((ref) => ref.id === first)).toBe(false);
        });

        test.each([
            ["the agent exits", () => h.driver.last().callbacks.onExit(3)],
            [
                "the owner closes the chat",
                (id: string) => h.router.handle(MSG.SESSION_CLOSE, { sessionId: id }),
            ],
        ])("when %s, the step failed and the run is paused", async (_name, end) => {
            const first = await start();
            await end(first);
            await until(async () => (await run()).status === "paused");
            expect((await run()).actions[0].status).toBe("failed");
        });
    });

    describe("restart", () => {
        async function restart(): Promise<string> {
            const first = await start();
            await working();
            h.driver.last().callbacks.onNativeSessionId("native-1");
            await until(async () => (await refs())[0].nativeSessionId === "native-1");
            await h.lifecycle.prepareForShutdown();
            await h.sdkManager.stopAllSessions();
            await h.queue.drain();
            h = await createSdkSessionHarness("", {
                history: true,
                track,
                tempDir: h.tempDir,
            });
            await wire();
            await runner.recoverInterruptedRuns(new Set([first]));
            expect((await run()).status).toBe("paused");
            return first;
        }

        test("resuming the chat sets the run going, and it can still complete the step", async () => {
            const first = await restart();
            await h.lifecycle.resumeSession(first);
            expect((await run()).status).toBe("running");
            expect(h.driver.last().ctx.env.TASKFLOW_ACTION_ENTRY_ID).toBe("one");
            await runner.handleActionComplete(taskId, "flow-1", first);
            expect((await run()).currentActionIndex).toBe(1);
        });

        test("a resumed chat still knows how to complete its step", async () => {
            const first = await restart();
            await h.lifecycle.resumeSession(first);
            expect(h.driver.last().ctx.systemPrompt).toContain("taskflow-cli action complete");
        });

        test("once its interrupted chat is closed, resuming the flow starts the step again", async () => {
            const first = await restart();
            await expectRejects(runner.resumeFlow(taskId, "flow-1"), "from its tab");
            await h.router.handle(MSG.SESSION_CLOSE, { sessionId: first });
            await runner.resumeFlow(taskId, "flow-1");
            expect((await run()).status).toBe("running");
            const again = await current();
            expect(again).not.toBe(first);
            expect((await refs()).map((ref) => ref.id)).toEqual([again]);
        });

        test("a pause while the chat is being resumed ends paused, with nothing left waiting", async () => {
            const first = await restart();
            let release!: () => void;
            const started = new Promise<void>((entered) => {
                h.driver.beforeStart = () => {
                    entered();
                    return new Promise((resolve) => (release = resolve));
                };
            });
            const resuming = h.lifecycle.resumeSession(first).catch((error: unknown) => error);
            await started;
            await runner.pauseFlow(taskId, "flow-1");
            release();
            expect(await resuming).toBeInstanceOf(Error);
            await Promise.all(tracked);
            expect((await run()).status).toBe("paused");
            // The owner lock is free again.
            await runner.stopFlow(taskId, "flow-1");
            expect((await run()).status).toBe("failed");
        });
    });

    test("what an exit saves is tracked, its move into history too", async () => {
        await start();
        await working();
        const save = flowStore.saveFlowRun.bind(flowStore);
        flowStore.saveFlowRun = async (value) => {
            await Bun.sleep(50);
            await save(value);
        };
        const put = h.closedChats.put.bind(h.closedChats);
        h.closedChats.put = async (entry) => {
            await Bun.sleep(100);
            await put(entry);
        };
        h.driver.last().callbacks.onExit(1);
        await Bun.sleep(0);
        await Promise.all(tracked);
        expect((await run()).status).toBe("paused");
        expect(inHistory()).toHaveLength(1);
    });
});
