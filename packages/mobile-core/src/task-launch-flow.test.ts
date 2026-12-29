import { describe, expect, test } from "bun:test";
import { MSG, type Task, type TaskWorktree, type WsEvent } from "@taskflow/shared";
import type { SdkTransport } from "@taskflow/session-ui/core";
import {
    createTaskLaunchFlow,
    type TaskLaunchFlowState,
    type TaskLaunchInput,
} from "./task-launch-flow";

interface SentRequest {
    type: string;
    payload: Record<string, unknown>;
    timeoutMs: number | undefined;
    resolve: (value: unknown) => void;
    reject: (err: Error) => void;
}

class FakeTransport implements SdkTransport {
    readonly requests: SentRequest[] = [];
    private readonly eventHandlers = new Set<(event: WsEvent) => void>();
    private readonly reconnectHandlers = new Set<() => void>();
    /** Event subscriptions active at the moment each request was sent. */
    readonly subscribersAtSend: number[] = [];

    sendRequest<TRes>(type: string, payload: unknown, timeoutMs?: number): Promise<TRes> {
        return new Promise<TRes>((resolve, reject) => {
            this.subscribersAtSend.push(this.eventHandlers.size);
            this.requests.push({
                type,
                payload: payload as Record<string, unknown>,
                timeoutMs,
                resolve: (value) => resolve(value as TRes),
                reject,
            });
        });
    }

    subscribeEvents(handler: (event: WsEvent) => void): () => void {
        this.eventHandlers.add(handler);
        return () => {
            this.eventHandlers.delete(handler);
        };
    }

    onReconnect(handler: () => void): () => void {
        this.reconnectHandlers.add(handler);
        return () => {
            this.reconnectHandlers.delete(handler);
        };
    }

    emit(event: WsEvent): void {
        for (const handler of this.eventHandlers) handler(event);
    }

    reconnect(): void {
        for (const handler of this.reconnectHandlers) handler();
    }

    get subscriberCount(): number {
        return this.eventHandlers.size + this.reconnectHandlers.size;
    }

    last(type: string): SentRequest {
        const found = [...this.requests].reverse().find((r) => r.type === type);
        if (!found) throw new Error(`no ${type} request`);
        return found;
    }

    ofType(type: string): SentRequest[] {
        return this.requests.filter((r) => r.type === type);
    }
}

function worktree(overrides: Partial<TaskWorktree> = {}): TaskWorktree {
    return { enabled: true, path: null, branch: null, pr: null, ...overrides };
}

function makeTask(overrides: Partial<Task> = {}): Task {
    return {
        id: "t1",
        projectId: "p1",
        title: "Fix it",
        description: "Fix it",
        notes: "",
        worktree: worktree(),
        sessions: [],
        attributes: [],
        createdAt: "2026-12-16T00:00:00Z",
        status: "active",
        archivedAt: null,
        pinned: false,
        ...overrides,
    };
}

const READY = worktree({ path: "/wt/t1", branch: "task/t1" });
const FAILED = worktree({ setupError: "git worktree add failed" });

function flush(): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, 0));
}

function setup() {
    const transport = new FakeTransport();
    const upserts: Task[] = [];
    const opened: Array<{ taskId: string; sessionId?: string }> = [];
    const flow = createTaskLaunchFlow({
        transport,
        upsertTask: (task) => upserts.push(task),
        onOpened: (taskId, sessionId) => opened.push({ taskId, sessionId }),
    });
    const phases: TaskLaunchFlowState["phase"][] = [];
    flow.subscribe((state) => phases.push(state.phase));
    return { transport, flow, upserts, opened, phases };
}

const INPUT: TaskLaunchInput = {
    projectId: "p1",
    title: " Fix it ",
    description: "",
    worktree: true,
    branch: null,
    agentType: "claude",
};

const ON_BRANCH: TaskLaunchInput = { ...INPUT, title: "", branch: "native-app" };

describe("createTaskLaunchFlow", () => {
    test("subscribes before TASK_CREATE and applies an update that beats the reply", async () => {
        const { transport, flow, opened } = setup();
        void flow.start(INPUT);
        const create = transport.last(MSG.TASK_CREATE);
        expect(transport.subscribersAtSend[0]).toBe(1);
        expect(create.payload).toMatchObject({
            projectId: "p1",
            title: "Fix it",
            description: "Fix it",
            worktree: true,
        });
        expect(typeof create.payload.createId).toBe("string");
        expect(flow.getState().phase).toBe("creating");

        // The worktree is ready before the create reply arrives.
        transport.emit({ type: MSG.TASK_UPDATED, payload: makeTask({ worktree: READY }) });
        create.resolve(makeTask());
        await flush();

        expect(flow.getState().phase).toBe("launching-session");
        const launch = transport.last(MSG.SESSION_CREATE);
        expect(launch.payload).toMatchObject({ taskId: "t1", type: "claude", mode: "sdk" });
        launch.resolve({ sessionId: "s1" });
        await flush();
        expect(opened).toEqual([{ taskId: "t1", sessionId: "s1" }]);
        expect(flow.getState()).toEqual({ phase: "idle" });
        expect(transport.subscriberCount).toBe(0);
    });

    test("worktree: false launches straight away", async () => {
        const { transport, flow, opened } = setup();
        void flow.start({ ...INPUT, worktree: false });
        expect(transport.last(MSG.TASK_CREATE).payload.worktree).toBe(false);
        transport
            .last(MSG.TASK_CREATE)
            .resolve(makeTask({ worktree: worktree({ enabled: false }) }));
        await flush();
        transport.last(MSG.SESSION_CREATE).resolve({ sessionId: "s1" });
        await flush();
        expect(opened).toEqual([{ taskId: "t1", sessionId: "s1" }]);
    });

    test("waits for a pending worktree, then launches", async () => {
        const { transport, flow, opened, phases, upserts } = setup();
        void flow.start(INPUT);
        transport.last(MSG.TASK_CREATE).resolve(makeTask());
        await flush();
        expect(flow.getState().phase).toBe("waiting-worktree");
        expect(transport.ofType(MSG.SESSION_CREATE)).toHaveLength(0);

        // Another task's update is ignored.
        transport.emit({
            type: MSG.TASK_UPDATED,
            payload: makeTask({ id: "t2", worktree: READY }),
        });
        expect(flow.getState().phase).toBe("waiting-worktree");

        transport.emit({ type: MSG.TASK_UPDATED, payload: makeTask({ worktree: READY }) });
        expect(flow.getState().phase).toBe("launching-session");
        transport.last(MSG.SESSION_CREATE).resolve({ sessionId: "s9" });
        await flush();

        expect(opened).toEqual([{ taskId: "t1", sessionId: "s9" }]);
        expect(phases).toEqual(["creating", "waiting-worktree", "launching-session", "idle"]);
        expect(upserts.map((t) => t.worktree.path)).toEqual([null, "/wt/t1"]);
    });

    test("a failed worktree waits for an explicit main-checkout start", async () => {
        const { transport, flow, opened } = setup();
        void flow.start(INPUT);
        transport.last(MSG.TASK_CREATE).resolve(makeTask());
        await flush();
        transport.emit({ type: MSG.TASK_UPDATED, payload: makeTask({ worktree: FAILED }) });
        expect(flow.getState()).toMatchObject({
            phase: "worktree-failed",
            error: "git worktree add failed",
        });

        const disabling = flow.useMainCheckout();
        expect(flow.getState().phase).toBe("disabling-worktree");
        const disable = transport.last(MSG.TASK_DISABLE_FAILED_WORKTREE);
        expect(disable.payload).toEqual({ taskId: "t1" });
        disable.resolve(makeTask({ worktree: worktree({ enabled: false }) }));
        await disabling;

        expect(flow.getState().phase).toBe("main-checkout-ready");
        expect(transport.ofType(MSG.SESSION_CREATE)).toHaveLength(0);

        void flow.startInMainCheckout();
        expect(flow.getState().phase).toBe("launching-session");
        transport.last(MSG.SESSION_CREATE).resolve({ sessionId: "s1" });
        await flush();
        expect(opened).toEqual([{ taskId: "t1", sessionId: "s1" }]);
    });

    test("stops waiting with task-unavailable if the task is archived, deleted, or missing after reconnect", async () => {
        // 1. Archived via TASK_UPDATED
        {
            const { transport, flow } = setup();
            void flow.start(INPUT);
            transport.last(MSG.TASK_CREATE).resolve(makeTask());
            await flush();
            transport.emit({
                type: MSG.TASK_UPDATED,
                payload: makeTask({ status: "archived", archivedAt: "2026-12-17T00:00:00Z" }),
            });
            expect(flow.getState().phase).toBe("task-unavailable");
            expect(transport.subscriberCount).toBe(0);
        }

        // 2. Deleted via TASK_DELETED
        {
            const { transport, flow } = setup();
            void flow.start(INPUT);
            transport.last(MSG.TASK_CREATE).resolve(makeTask());
            await flush();
            transport.emit({ type: MSG.TASK_DELETED, payload: { id: "t1" } });
            expect(flow.getState().phase).toBe("task-unavailable");
            expect(transport.subscriberCount).toBe(0);
        }

        // 3. Absent from TASK_LIST after reconnect
        {
            const { transport, flow } = setup();
            void flow.start(INPUT);
            transport.last(MSG.TASK_CREATE).resolve(makeTask());
            await flush();
            transport.reconnect();
            transport.last(MSG.TASK_LIST).resolve({ tasks: [] });
            await flush();
            expect(flow.getState().phase).toBe("task-unavailable");
            expect(transport.subscriberCount).toBe(0);
        }
    });

    test("a failed disable returns to worktree-failed with the error", async () => {
        const { transport, flow } = setup();
        void flow.start(INPUT);
        transport.last(MSG.TASK_CREATE).resolve(makeTask({ worktree: FAILED }));
        await flush();
        const disabling = flow.useMainCheckout();
        transport.last(MSG.TASK_DISABLE_FAILED_WORKTREE).reject(new Error("busy"));
        await flush();
        transport.last(MSG.TASK_LIST).resolve({ tasks: [makeTask({ worktree: FAILED })] });
        await disabling;
        expect(flow.getState()).toMatchObject({
            phase: "worktree-failed",
            error: "git worktree add failed",
            actionError: "busy",
        });
    });

    test("a disable whose reply was lost reconciles via TASK_LIST into main-checkout-ready", async () => {
        const { transport, flow, opened } = setup();
        void flow.start(INPUT);
        transport.last(MSG.TASK_CREATE).resolve(makeTask({ worktree: FAILED }));
        await flush();

        // Backend succeeded, reply lost; retry gets rejected because worktree is already disabled.
        const disabling = flow.useMainCheckout();
        transport
            .last(MSG.TASK_DISABLE_FAILED_WORKTREE)
            .reject(new Error("Task does not have a failed worktree to disable"));
        await flush();
        transport
            .last(MSG.TASK_LIST)
            .resolve({ tasks: [makeTask({ worktree: worktree({ enabled: false }) })] });
        await disabling;

        expect(flow.getState().phase).toBe("main-checkout-ready");
        expect(transport.ofType(MSG.SESSION_CREATE)).toHaveLength(0);

        void flow.startInMainCheckout();
        transport.last(MSG.SESSION_CREATE).resolve({ sessionId: "s1" });
        await flush();
        expect(opened).toEqual([{ taskId: "t1", sessionId: "s1" }]);
    });

    test("retryLaunch reuses the failed launch's launchId", async () => {
        const { transport, flow, opened } = setup();
        void flow.start({ ...INPUT, worktree: false });
        transport
            .last(MSG.TASK_CREATE)
            .resolve(makeTask({ worktree: worktree({ enabled: false }) }));
        await flush();
        const first = transport.last(MSG.SESSION_CREATE);
        first.reject(new Error("connection lost"));
        await flush();
        const failed = flow.getState();
        expect(failed).toMatchObject({ phase: "session-launch-failed", error: "connection lost" });
        if (failed.phase !== "session-launch-failed") throw new Error("unexpected phase");
        expect(failed.launchId).toBe(first.payload.launchId as string);

        void flow.retryLaunch();
        const second = transport.last(MSG.SESSION_CREATE);
        expect(second).not.toBe(first);
        expect(second.payload.launchId).toBe(first.payload.launchId);
        second.resolve({ sessionId: "s1" });
        await flush();
        expect(opened).toEqual([{ taskId: "t1", sessionId: "s1" }]);
    });

    test("a lost create reply keeps its createId for retryCreate; a new start gets a new one", async () => {
        const { transport, flow } = setup();
        void flow.start(INPUT);
        const first = transport.last(MSG.TASK_CREATE);
        first.reject(new Error("connection lost"));
        await flush();
        expect(flow.getState()).toMatchObject({
            phase: "create-failed",
            createId: first.payload.createId,
            error: "connection lost",
        });
        expect(transport.subscriberCount).toBe(0);

        void flow.retryCreate();
        const second = transport.last(MSG.TASK_CREATE);
        expect(second.payload).toEqual(first.payload);
        second.reject(new Error("connection lost"));
        await flush();

        void flow.start({ ...INPUT, title: "Fix it properly" });
        const third = transport.last(MSG.TASK_CREATE);
        expect(third.payload.title).toBe("Fix it properly");
        expect(third.payload.createId).not.toBe(first.payload.createId);
    });

    test("on reconnect while waiting, refetches TASK_LIST and re-evaluates the task", async () => {
        const { transport, flow } = setup();
        void flow.start(INPUT);
        transport.last(MSG.TASK_CREATE).resolve(makeTask());
        await flush();
        expect(flow.getState().phase).toBe("waiting-worktree");

        transport.reconnect();
        transport
            .last(MSG.TASK_LIST)
            .resolve({ tasks: [makeTask({ id: "t0" }), makeTask({ worktree: READY })] });
        await flush();
        expect(flow.getState().phase).toBe("launching-session");
    });

    test("a requested worktree disabled externally while waiting requires explicit main-checkout confirmation", async () => {
        const { transport, flow, opened } = setup();
        void flow.start(INPUT); // INPUT.worktree === true
        transport.last(MSG.TASK_CREATE).resolve(makeTask());
        await flush();
        expect(flow.getState().phase).toBe("waiting-worktree");

        // Reconnect discovers the worktree was disabled on the Mac while offline.
        transport.reconnect();
        transport
            .last(MSG.TASK_LIST)
            .resolve({ tasks: [makeTask({ worktree: worktree({ enabled: false }) })] });
        await flush();

        expect(flow.getState().phase).toBe("main-checkout-ready");
        expect(transport.ofType(MSG.SESSION_CREATE)).toHaveLength(0);
        expect(opened).toEqual([]);

        void flow.startInMainCheckout();
        expect(flow.getState().phase).toBe("launching-session");
        transport.last(MSG.SESSION_CREATE).resolve({ sessionId: "s1" });
        await flush();
        expect(opened).toEqual([{ taskId: "t1", sessionId: "s1" }]);
    });

    test("cancel drops late replies and stays idle", async () => {
        const { transport, flow, opened, upserts } = setup();
        void flow.start(INPUT);
        flow.cancel();
        expect(flow.getState()).toEqual({ phase: "idle" });
        expect(transport.subscriberCount).toBe(0);

        transport.last(MSG.TASK_CREATE).resolve(makeTask({ worktree: READY }));
        await flush();
        expect(flow.getState()).toEqual({ phase: "idle" });
        expect(transport.ofType(MSG.SESSION_CREATE)).toHaveLength(0);
        expect(opened).toEqual([]);
        expect(upserts).toEqual([]);
    });

    test("cancel during a launch drops its result", async () => {
        const { transport, flow, opened } = setup();
        void flow.start({ ...INPUT, worktree: false });
        transport
            .last(MSG.TASK_CREATE)
            .resolve(makeTask({ worktree: worktree({ enabled: false }) }));
        await flush();
        flow.cancel();
        transport.last(MSG.SESSION_CREATE).resolve({ sessionId: "s1" });
        await flush();
        expect(opened).toEqual([]);
        expect(flow.getState()).toEqual({ phase: "idle" });
    });

    test("agentType null opens the task without a session", async () => {
        const { transport, flow, opened } = setup();
        void flow.start({ ...INPUT, agentType: null });
        transport.last(MSG.TASK_CREATE).resolve(makeTask());
        await flush();
        expect(opened).toEqual([{ taskId: "t1", sessionId: undefined }]);
        expect(transport.ofType(MSG.SESSION_CREATE)).toHaveLength(0);
        expect(flow.getState()).toEqual({ phase: "idle" });
    });

    test("without a branch the request has none, and nothing is asked first", () => {
        const { transport, flow } = setup();
        void flow.start(INPUT);
        expect(transport.requests.map((r) => r.type)).toEqual([MSG.TASK_CREATE]);
        expect(transport.last(MSG.TASK_CREATE).payload).not.toHaveProperty("branch");
        expect(transport.last(MSG.TASK_CREATE).timeoutMs).toBeUndefined();
    });

    test("a branch is sent once the machine has shown that it knows branches", async () => {
        const { transport, flow, opened } = setup();
        void flow.start(ON_BRANCH);
        expect(flow.getState().phase).toBe("creating");
        expect(transport.ofType(MSG.TASK_CREATE)).toEqual([]);
        const list = transport.last(MSG.GIT_BRANCHES);
        expect(list.payload).toEqual({ projectId: "p1", fetch: false });
        expect(list.timeoutMs).toBe(120_000);
        list.resolve({ isGitRepo: true, branches: [] });
        await flush();

        const create = transport.last(MSG.TASK_CREATE);
        expect(create.payload).toEqual({
            projectId: "p1",
            description: "",
            worktree: true,
            branch: "native-app",
            createId: create.payload.createId,
        });
        expect(create.timeoutMs).toBe(120_000);
        create.resolve(makeTask({ worktree: READY }));
        await flush();
        transport.last(MSG.SESSION_CREATE).resolve({ sessionId: "s1" });
        await flush();
        expect(opened).toEqual([{ taskId: "t1", sessionId: "s1" }]);
    });

    test("with a branch, a title doesn't become the description", async () => {
        const { transport, flow } = setup();
        void flow.start({ ...ON_BRANCH, title: " Native " });
        transport.last(MSG.GIT_BRANCHES).resolve({});
        await flush();
        expect(transport.last(MSG.TASK_CREATE).payload).toMatchObject({
            title: "Native",
            description: "",
        });
    });

    test("a retry asks again and sends the same branch and createId", async () => {
        const { transport, flow } = setup();
        void flow.start(ON_BRANCH);
        transport.last(MSG.GIT_BRANCHES).resolve({});
        await flush();
        const first = transport.last(MSG.TASK_CREATE);
        first.reject(new Error("connection lost"));
        await flush();

        void flow.retryCreate();
        expect(transport.ofType(MSG.GIT_BRANCHES)).toHaveLength(2);
        expect(transport.ofType(MSG.TASK_CREATE)).toHaveLength(1);
        transport.last(MSG.GIT_BRANCHES).resolve({});
        await flush();
        expect(transport.ofType(MSG.TASK_CREATE)).toHaveLength(2);
        expect(transport.last(MSG.TASK_CREATE).payload).toEqual(first.payload);
    });

    test("a machine that doesn't know branches gets no create, also not on a retry", async () => {
        for (const answer of [
            "No handler for message type: git:branches",
            'Message type "git:branches" is not permitted for mobile',
        ]) {
            const { transport, flow } = setup();
            void flow.start(ON_BRANCH);
            for (let attempt = 0; attempt < 2; attempt++) {
                transport.last(MSG.GIT_BRANCHES).reject(new Error(answer));
                await flush();
                expect(flow.getState()).toMatchObject({
                    phase: "create-failed",
                    error: "Update Taskflow on this machine to use an existing branch.",
                });
                expect(transport.subscriberCount).toBe(0);
                void flow.retryCreate();
            }
            expect(transport.ofType(MSG.GIT_BRANCHES)).toHaveLength(3);
            expect(transport.ofType(MSG.TASK_CREATE)).toEqual([]);
        }
    });

    test("another failure of that question stops the create, too", async () => {
        const { transport, flow } = setup();
        void flow.start(ON_BRANCH);
        transport.last(MSG.GIT_BRANCHES).reject(new Error("connection lost"));
        await flush();
        expect(flow.getState()).toMatchObject({ phase: "create-failed", error: "connection lost" });
        expect(transport.ofType(MSG.TASK_CREATE)).toEqual([]);
    });

    test("a run cancelled during that question creates nothing", async () => {
        const { transport, flow } = setup();
        void flow.start(ON_BRANCH);
        flow.cancel();
        transport.last(MSG.GIT_BRANCHES).resolve({});
        await flush();
        expect(flow.getState()).toEqual({ phase: "idle" });
        expect(transport.ofType(MSG.TASK_CREATE)).toEqual([]);
    });

    test("actions outside their phase are ignored", async () => {
        const { transport, flow } = setup();
        await flow.useMainCheckout();
        await flow.startInMainCheckout();
        await flow.retryLaunch();
        await flow.retryCreate();
        expect(transport.requests).toEqual([]);

        void flow.start(INPUT);
        void flow.start(INPUT);
        expect(transport.ofType(MSG.TASK_CREATE)).toHaveLength(1);
    });
});
