import { beforeEach, afterEach, describe, expect, it, mock } from "bun:test";
import {
    MASTER_OWNER_ID,
    MSG,
    type AgentAvailability,
    type AgentLaunchOptions,
    type AppSettings,
    type SessionOwnerRef,
    type WsEvent,
    type UsageLimitAccount,
    type SessionSnapshotResponse,
} from "@taskflow/shared";
import { createBranchService } from "../../src/services/branch-service";
import type { BrowserTabService } from "../../src/services/browser-tab-service";
import { ApiRouter } from "../../src/api/router";
import { registerApiRoutes } from "../../src/api/routes";
import { SettingsStore } from "../../src/services/settings-store";
import { mkdtemp, mkdir, realpath, rm } from "fs/promises";
import { join } from "path";
import { tmpdir } from "os";
import type { CreateSessionOpts } from "../../src/services/session-lifecycle";
import { TaskStore } from "../../src/services/task-store";

class FakePtyManager {
    constructor(private readonly activeSessionIds = new Set<string>()) {}

    has(sessionId: string): boolean {
        return this.activeSessionIds.has(sessionId);
    }

    snapshot: SessionSnapshotResponse = {
        snapshot: "screen",
        lastSequence: 4,
        cursorHidden: false,
        kittyStack: [],
        mouseEncoding: "x10",
    };

    async getSnapshot(): Promise<SessionSnapshotResponse> {
        return this.snapshot;
    }

    close(): void {}
}

class FakeTrayStateTracker {
    status: "working" | "attention" | null = null;
    updates: Array<{ sessionId: string; status: "working" | "attention" | "initializing" }> = [];

    setSessionStatus(sessionId: string, status: "working" | "attention" | "initializing"): void {
        this.updates.push({ sessionId, status });
        this.status = status === "initializing" ? this.status : status;
    }

    getAggregateState(): "working" | "attention" | null {
        return this.status;
    }
}

const moveCalls: Array<{ sessionId: string; target: SessionOwnerRef }> = [];

const closeForOwner = mock(async (_owner: { taskId: string } | { projectId: string }) => {});

const sharedTestDeps = {
    cdpKeyFor: (id: string) => `key-${id}`,
    cdpGateway: {
        open: () => {},
        message: () => {},
        close: () => {},
        versionJson: async () => ({}),
        listJson: async () => [],
    },
    browserTabService: { closeForOwner } as unknown as BrowserTabService,
    sessionLifecycle: {
        createSession: async () => "",
        resumeSession: async (sessionId: string) => sessionId,
        moveSession: async (sessionId: string, target: SessionOwnerRef) => {
            if (target.taskId === "archived") throw new Error("Task not found");
            moveCalls.push({ sessionId, target });
        },
        renameSession: async () => false,
        isSdkSession: async () => false,
        closeClientSession: async () => {},
        getSessionOwner: async (sessionId: string): Promise<SessionOwnerRef | null> =>
            sessionId === "session-1" ? { taskId: "t1", projectId: "p1" } : null,
    },
    schedulerService: {} as never,
    scheduleStore: {} as never,
    shells: [],
    systemShellPath: null,
    runtimes: [],
    editors: [],
    generateScheduleName: async (prompt: string) => prompt.slice(0, 50),
    remoteAgentService: {
        getAppName: async () => "Test",
        getStatus: () => ({ running: false }),
        start: async () => ({ running: true }),
        stop: async () => ({ running: false }),
    } as never,
};

describe("api routes", () => {
    let apiRouter: ApiRouter;
    let events: WsEvent[];
    let tempDir: string;
    let trayStateTracker: FakeTrayStateTracker;
    let ptyManager: FakePtyManager;
    let accounts: UsageLimitAccount[];

    beforeEach(async () => {
        accounts = [];
        moveCalls.length = 0;
        tempDir = await mkdtemp(join(tmpdir(), "taskflow-api-routes-"));
        apiRouter = new ApiRouter();
        events = [];
        trayStateTracker = new FakeTrayStateTracker();
        ptyManager = new FakePtyManager(new Set(["session-1"]));
        registerApiRoutes({
            branches: createBranchService({ taskStore: {} as never }),
            apiRouter,
            taskStore: {} as never,
            ptyManager: ptyManager as never,
            usageLimitsService: { get: async () => ({ accounts }) },
            broadcast: (event) => {
                events.push(event);
            },
            settingsStore: new SettingsStore(join(tempDir, "settings.json")),
            flowStore: {} as never,
            flowRunner: {} as never,
            gitService: {} as never,
            agents: [],
            ...sharedTestDeps,
            trayStateTracker: trayStateTracker as never,
            notificationStore: {} as never,
        });
    });

    afterEach(async () => {
        await rm(tempDir, { recursive: true, force: true });
    });

    it("terminal and SDK agents get weekly usage and pace on both sides of the budget", async () => {
        const now = Date.now();
        const resetsAt = new Date(now + 3.5 * 86_400_000).toISOString();
        const account: UsageLimitAccount = {
            id: "codex:work",
            agent: "codex",
            label: "Work",
            plan: "Pro",
            weekly: { usedPercent: 62.5, windowMinutes: 10_080, resetsAt },
            readAt: new Date(now - 60_000).toISOString(),
            error: null,
        };
        accounts.push(account, {
            ...account,
            id: "claude:default",
            agent: "claude",
            label: "Claude",
            weekly: { usedPercent: 30, windowMinutes: 10_080, resetsAt },
        });
        const cli = await apiRouter.handle(new Request("http://localhost/api/usage-limits"));
        expect(cli?.status).toBe(200);
        const data = (await cli?.json()) as { accounts: unknown[] };
        expect(data.accounts).toMatchObject([
            {
                id: "codex:work",
                readAt: account.readAt,
                weekly: {
                    usedPercent: 62.5,
                    remainingPercent: 37.5,
                    pacePercent: 50,
                    overPacePoints: 12.5,
                    stale: false,
                    resetsAt,
                },
            },
            {
                id: "claude:default",
                weekly: { remainingPercent: 70, pacePercent: 50, overPacePoints: -20 },
            },
        ]);

        const mcp = await apiRouter.handle(
            new Request("http://localhost/api/mcp", {
                method: "POST",
                body: JSON.stringify({
                    jsonrpc: "2.0",
                    method: "tools/call",
                    id: 1,
                    params: { name: "usage_limits" },
                }),
            }),
            { principal: "sdk-agent", sessionId: "s1", owner: { master: true } },
        );
        if (!mcp) throw new Error("Missing MCP route");
        const { result } = (await mcp.json()) as {
            result: { structuredContent: unknown; content: { text: string }[] };
        };
        expect(result.structuredContent).toMatchObject({ accounts: data.accounts });
        expect(JSON.parse(result.content[0].text)).toEqual(result.structuredContent);
    });

    it("distinguishes unknown pace from stale or unavailable balances", async () => {
        const now = new Date().toISOString();
        const account: UsageLimitAccount = {
            id: "claude:default",
            agent: "claude",
            label: "Claude",
            plan: null,
            weekly: null,
            readAt: now,
            error: null,
        };
        const weekly = { usedPercent: 80, windowMinutes: 10_080, resetsAt: null };
        const error = { kind: "failed" as const, message: "Couldn't read limits", retryAt: now };
        accounts.push(
            account,
            { ...account, id: "claude:unknown", weekly },
            { ...account, id: "claude:reset", weekly: { ...weekly, resetsAt: now } },
            { ...account, id: "claude:failed", weekly, error },
        );
        const response = await apiRouter.handle(new Request("http://localhost/api/usage-limits"));
        const stale = {
            stale: true,
            remainingPercent: null,
            pacePercent: null,
            overPacePoints: null,
        };
        expect(await response?.json()).toMatchObject({
            accounts: [
                { weekly: null },
                {
                    weekly: {
                        stale: false,
                        remainingPercent: 20,
                        pacePercent: null,
                        overPacePoints: null,
                    },
                },
                { weekly: stale },
                { weekly: stale, readAt: now, error },
            ],
        });
    });

    it("the snapshot route returns the awaited snapshot", async () => {
        const response = await apiRouter.handle(
            new Request("http://localhost/api/sessions/session-1/snapshot"),
        );
        expect(response?.status).toBe(200);
        expect(await response?.json()).toEqual(ptyManager.snapshot);
    });

    it("the snapshot route returns snapshot null when the parser times out", async () => {
        ptyManager.snapshot = {
            snapshot: null,
            lastSequence: 0,
            cursorHidden: false,
            kittyStack: [],
            mouseEncoding: "x10",
        };
        const response = await apiRouter.handle(
            new Request("http://localhost/api/sessions/session-1/snapshot"),
        );
        expect(response?.status).toBe(200);
        expect(await response?.json()).toEqual(ptyManager.snapshot);
    });

    it("moves a session to the requested owner", async () => {
        const response = await apiRouter.handle(
            new Request("http://localhost/api/sessions/session-1/move", {
                method: "POST",
                body: JSON.stringify({ taskId: "t2" }),
                headers: { "Content-Type": "application/json" },
            }),
        );

        expect(response?.status).toBe(200);
        expect(moveCalls).toEqual([{ sessionId: "session-1", target: { taskId: "t2" } }]);
    });

    it("returns the move refusal as a 400 with its message", async () => {
        const response = await apiRouter.handle(
            new Request("http://localhost/api/sessions/session-1/move", {
                method: "POST",
                body: JSON.stringify({ taskId: "archived" }),
                headers: { "Content-Type": "application/json" },
            }),
        );

        expect(response?.status).toBe(400);
        expect(await response?.json()).toEqual({ error: "Task not found" });
    });

    it("reports a session's current owner, or 404", async () => {
        const found = await apiRouter.handle(
            new Request("http://localhost/api/sessions/session-1/owner", { method: "GET" }),
        );
        const missing = await apiRouter.handle(
            new Request("http://localhost/api/sessions/other/owner", { method: "GET" }),
        );

        expect(await found?.json()).toEqual({ taskId: "t1", projectId: "p1" });
        expect(missing?.status).toBe(404);
    });

    it("broadcasts explicit session status updates", async () => {
        const response = await apiRouter.handle(
            new Request("http://localhost/api/sessions/session-1/status", {
                method: "POST",
                body: JSON.stringify({ status: "working" }),
                headers: { "Content-Type": "application/json" },
            }),
        );

        expect(response?.status).toBe(200);
        expect(events).toEqual([
            {
                type: MSG.SESSION_STATUS,
                payload: { sessionId: "session-1", status: "working" },
            },
        ]);
        expect(trayStateTracker.updates).toEqual([{ sessionId: "session-1", status: "working" }]);
    });

    it("rejects invalid session statuses", async () => {
        const response = await apiRouter.handle(
            new Request("http://localhost/api/sessions/session-1/status", {
                method: "POST",
                body: JSON.stringify({ status: "busy" }),
                headers: { "Content-Type": "application/json" },
            }),
        );

        expect(response?.status).toBe(400);
        expect(events).toHaveLength(0);
    });

    it("returns the current tray aggregate state", async () => {
        trayStateTracker.status = "attention";

        const response = await apiRouter.handle(
            new Request("http://localhost/api/tray-state", { method: "GET" }),
        );

        expect(response?.status).toBe(200);
        expect(await response?.json()).toEqual({ status: "attention" });
    });
});

describe("settings routes", () => {
    let apiRouter: ApiRouter;
    let tempDir: string;
    let settingsStore: SettingsStore;

    beforeEach(async () => {
        tempDir = await mkdtemp(join(tmpdir(), "taskflow-api-settings-"));
        settingsStore = new SettingsStore(join(tempDir, "settings.json"));
        apiRouter = new ApiRouter();
        registerApiRoutes({
            branches: createBranchService({ taskStore: {} as never }),
            apiRouter,
            taskStore: {} as never,
            ptyManager: new FakePtyManager() as never,
            broadcast: () => {},
            settingsStore,
            flowStore: {} as never,
            flowRunner: {} as never,
            gitService: {} as never,
            agents: [],
            ...sharedTestDeps,
            trayStateTracker: new FakeTrayStateTracker() as never,
            notificationStore: {} as never,
        });
    });

    afterEach(async () => {
        await rm(tempDir, { recursive: true, force: true });
    });

    it("GET /api/settings returns defaults", async () => {
        const response = await apiRouter.handle(
            new Request("http://localhost/api/settings", { method: "GET" }),
        );
        expect(response).not.toBeNull();
        expect(response?.status).toBe(200);
        const body = (await response?.json()) as AppSettings;
        expect(body.layout.window.width).toBe(1400);
        expect(body.layout.panels.sidebarWidth).toBe(220);
    });

    it("GET /api/system/info tells the CLI that a task can start on a branch", async () => {
        const response = await apiRouter.handle(new Request("http://localhost/api/system/info"));
        expect(await response?.text()).toContain('"taskBranches":true');
    });

    it("PATCH /api/settings updates and returns full settings", async () => {
        const response = await apiRouter.handle(
            new Request("http://localhost/api/settings", {
                method: "PATCH",
                body: JSON.stringify({
                    layout: { window: { width: 1600, height: 1000 } },
                }),
                headers: { "Content-Type": "application/json" },
            }),
        );
        expect(response).not.toBeNull();
        expect(response?.status).toBe(200);
        const body = (await response?.json()) as AppSettings;
        expect(body.layout.window.width).toBe(1600);
        expect(body.layout.window.height).toBe(1000);
        expect(body.layout.window.isMaximized).toBe(false);
    });

    it("PATCH /api/settings rejects invalid JSON", async () => {
        const response = await apiRouter.handle(
            new Request("http://localhost/api/settings", {
                method: "PATCH",
                body: "not json",
                headers: { "Content-Type": "application/json" },
            }),
        );
        expect(response?.status).toBe(400);
    });
});

describe("flow artifact routes", () => {
    let apiRouter: ApiRouter;
    const flowRunner = {
        saveArtifact: mock(async () => {}),
    };

    beforeEach(() => {
        apiRouter = new ApiRouter();
        flowRunner.saveArtifact.mockClear();
        registerApiRoutes({
            branches: createBranchService({ taskStore: {} as never }),
            apiRouter,
            taskStore: {} as never,
            ptyManager: new FakePtyManager() as never,
            broadcast: () => {},
            settingsStore: {} as never,
            flowStore: {} as never,
            flowRunner: flowRunner as never,
            gitService: {} as never,
            agents: [],
            ...sharedTestDeps,
            trayStateTracker: new FakeTrayStateTracker() as never,
            notificationStore: {} as never,
        });
    });

    it("requires a sessionId when saving an artifact", async () => {
        const response = await apiRouter.handle(
            new Request("http://localhost/api/flow/artifact", {
                method: "POST",
                body: JSON.stringify({
                    taskId: "task-1",
                    flowId: "flow-1",
                    actionEntryId: "entry-1",
                    type: "summary",
                    text: "hello",
                }),
                headers: { "Content-Type": "application/json" },
            }),
        );

        expect(response?.status).toBe(400);
        expect(flowRunner.saveArtifact).not.toHaveBeenCalled();
    });

    it("passes the active session through to artifact saves", async () => {
        const response = await apiRouter.handle(
            new Request("http://localhost/api/flow/artifact", {
                method: "POST",
                body: JSON.stringify({
                    taskId: "task-1",
                    flowId: "flow-1",
                    actionEntryId: "entry-1",
                    sessionId: "session-1",
                    type: "summary",
                    text: 'line "one"\nline two',
                }),
                headers: { "Content-Type": "application/json" },
            }),
        );

        expect(response?.status).toBe(200);
        expect(flowRunner.saveArtifact).toHaveBeenCalledWith(
            "task-1",
            "flow-1",
            "entry-1",
            "session-1",
            {
                type: "summary",
                path: undefined,
                text: 'line "one"\nline two',
            },
        );
    });
});

describe("flow complete route", () => {
    let apiRouter: ApiRouter;
    const flowRunner = {
        completeFlow: mock(async () => {}),
        handleActionComplete: mock(async () => {}),
    };

    beforeEach(() => {
        apiRouter = new ApiRouter();
        flowRunner.completeFlow.mockClear();
        flowRunner.handleActionComplete.mockClear();
        registerApiRoutes({
            branches: createBranchService({ taskStore: {} as never }),
            apiRouter,
            taskStore: {} as never,
            ptyManager: new FakePtyManager() as never,
            broadcast: () => {},
            settingsStore: {} as never,
            flowStore: {} as never,
            flowRunner: flowRunner as never,
            gitService: {} as never,
            agents: [],
            ...sharedTestDeps,
            trayStateTracker: new FakeTrayStateTracker() as never,
            notificationStore: {} as never,
        });
    });

    it("delegates a valid request to the runner", async () => {
        const response = await apiRouter.handle(
            new Request("http://localhost/api/flow/complete", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    taskId: "task-1",
                    flowId: "flow-1",
                    sessionId: "session-1",
                }),
            }),
        );

        expect(response?.status).toBe(200);
        expect(flowRunner.completeFlow).toHaveBeenCalledWith("task-1", "flow-1", "session-1");
    });

    it("accepts a project owner", async () => {
        const response = await apiRouter.handle(
            new Request("http://localhost/api/flow/complete", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    projectId: "project-1",
                    flowId: "flow-1",
                    sessionId: "session-1",
                }),
            }),
        );

        expect(response?.status).toBe(200);
        expect(flowRunner.completeFlow).toHaveBeenCalledWith("project-1", "flow-1", "session-1");
    });

    // A flow started in the master workspace: its sessions carry no task or
    // project id, so the CLI names the master owner.
    it("completes a master-workspace flow and its steps", async () => {
        for (const path of ["complete", "action-complete"]) {
            const response = await apiRouter.handle(
                new Request(`http://localhost/api/flow/${path}`, {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({
                        master: true,
                        flowId: "flow-1",
                        sessionId: "session-1",
                    }),
                }),
            );
            expect(response?.status).toBe(200);
        }

        expect(flowRunner.completeFlow).toHaveBeenCalledWith(
            MASTER_OWNER_ID,
            "flow-1",
            "session-1",
        );
        expect(flowRunner.handleActionComplete).toHaveBeenCalledWith(
            MASTER_OWNER_ID,
            "flow-1",
            "session-1",
        );
    });

    it("rejects a request with no owner", async () => {
        const response = await apiRouter.handle(
            new Request("http://localhost/api/flow/complete", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ flowId: "flow-1", sessionId: "session-1" }),
            }),
        );

        expect(response?.status).toBe(400);
        expect(flowRunner.completeFlow).not.toHaveBeenCalled();
    });

    it("rejects a request with no sessionId", async () => {
        const response = await apiRouter.handle(
            new Request("http://localhost/api/flow/complete", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ taskId: "task-1", flowId: "flow-1" }),
            }),
        );

        expect(response?.status).toBe(400);
        expect(flowRunner.completeFlow).not.toHaveBeenCalled();
    });

    it("rejects an invalid JSON body", async () => {
        const response = await apiRouter.handle(
            new Request("http://localhost/api/flow/complete", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: "not json",
            }),
        );
        expect(response?.status).toBe(400);
        expect(flowRunner.completeFlow).not.toHaveBeenCalled();
    });
});

describe("task creation and cleanup routes", () => {
    let apiRouter: ApiRouter;
    let events: WsEvent[];
    let tempDir: string;
    let taskStore: TaskStore;
    let projectId: string;

    beforeEach(async () => {
        tempDir = await mkdtemp(join(tmpdir(), "taskflow-api-task-create-"));
        closeForOwner.mockClear();
        apiRouter = new ApiRouter();
        events = [];
        taskStore = new TaskStore({
            projectsFile: join(tempDir, "projects.json"),
            tasksDir: join(tempDir, "tasks"),
            archiveDir: join(tempDir, "archive"),
            sessionLogsDir: join(tempDir, "session-logs"),
            taskLogsDir: join(tempDir, "task-logs"),
        });
        await taskStore.init();

        const projectPath = await realpath(
            await mkdir(join(tempDir, "project"), { recursive: true }).then(() =>
                join(tempDir, "project"),
            ),
        );
        const project = await taskStore.addProject({
            name: "project",
            path: projectPath,
            defaultInitCommand: "bun install",
        });
        projectId = project.id;

        registerApiRoutes({
            branches: createBranchService({ taskStore }),
            apiRouter,
            taskStore,
            ptyManager: new FakePtyManager() as never,
            broadcast: (event) => {
                events.push(event);
            },
            settingsStore: new SettingsStore(join(tempDir, "settings.json")),
            flowStore: {
                getFlowRunsForOwner: async () => [],
                getAllActiveRuns: async () => [],
            } as never,
            flowRunner: {} as never,
            gitService: {} as never,
            agents: [],
            ...sharedTestDeps,
            trayStateTracker: new FakeTrayStateTracker() as never,
            notificationStore: {} as never,
        });
    });

    afterEach(async () => {
        await rm(tempDir, { recursive: true, force: true });
    });

    for (const action of ["archive", "delete"] as const) {
        it(`closes browser tabs for a task and its subtasks on ${action}`, async () => {
            const parent = await taskStore.createTask({
                projectId,
                title: "Parent",
                description: "",
            });
            const child = await taskStore.createTask({
                projectId,
                parentId: parent.id,
                title: "Child",
                description: "",
            });
            const archivedChild = await taskStore.createTask({
                projectId,
                parentId: parent.id,
                title: "Archived",
                description: "",
            });
            await taskStore.archiveTask(archivedChild.id);
            const response = await apiRouter.handle(
                new Request(
                    `http://localhost/api/tasks/${parent.id}${action === "archive" ? "/archive" : ""}`,
                    { method: action === "archive" ? "POST" : "DELETE" },
                ),
            );
            expect(response?.status).toBe(200);
            const expected = [
                { taskId: child.id },
                ...(action === "delete" ? [{ taskId: archivedChild.id }] : []),
                { taskId: parent.id },
            ];
            expect(closeForOwner.mock.calls.map(([owner]) => owner)).toEqual(expected);
            if (action === "archive") {
                closeForOwner.mockClear();
                const deleted = await apiRouter.handle(
                    new Request(`http://localhost/api/tasks/${parent.id}`, { method: "DELETE" }),
                );
                expect(deleted?.status).toBe(200);
                expect(closeForOwner).toHaveBeenCalledWith({ taskId: parent.id });
                expect(closeForOwner).toHaveBeenCalledWith({ taskId: child.id });
                expect(closeForOwner).toHaveBeenCalledWith({ taskId: archivedChild.id });
            }
        });
    }

    it("broadcasts a deletion so connected clients drop the task", async () => {
        const task = await taskStore.createTask({ projectId, title: "Doomed", description: "" });
        const response = await apiRouter.handle(
            new Request(`http://localhost/api/tasks/${task.id}`, { method: "DELETE" }),
        );
        expect(response?.status).toBe(200);
        expect(events).toEqual([{ type: MSG.TASK_DELETED, payload: { id: task.id } }]);
    });

    it("refuses to restore a subtask while its parent is archived", async () => {
        const parent = await taskStore.createTask({ projectId, title: "Parent", description: "" });
        const child = await taskStore.createTask({
            projectId,
            parentId: parent.id,
            title: "Child",
            description: "",
        });
        await taskStore.archiveTask(child.id);
        await taskStore.archiveTask(parent.id);

        const response = await apiRouter.handle(
            new Request(`http://localhost/api/tasks/${child.id}/unarchive`, { method: "POST" }),
        );
        expect(response?.status).toBe(409);
        expect(await taskStore.getTask(child.id)).toBeNull();
        expect((await taskStore.getArchived(child.id))?.status).toBe("archived");
        expect(events).toEqual([]);
    });

    it("closes project and task browser tabs on project removal", async () => {
        const first = await taskStore.createTask({ projectId, title: "First", description: "" });
        const second = await taskStore.createTask({ projectId, title: "Second", description: "" });
        const response = await apiRouter.handle(
            new Request(`http://localhost/api/projects/${projectId}`, { method: "DELETE" }),
        );
        expect(response?.status).toBe(200);
        expect(closeForOwner).toHaveBeenCalledTimes(3);
        expect(closeForOwner.mock.calls[0]).toEqual([{ projectId }]);
        expect(closeForOwner).toHaveBeenCalledWith({ taskId: first.id });
        expect(closeForOwner).toHaveBeenCalledWith({ taskId: second.id });
    });

    it("uses the project default init command for worktree task creation when none is provided", async () => {
        const response = await apiRouter.handle(
            new Request(`http://localhost/api/projects/${projectId}/tasks`, {
                method: "POST",
                body: JSON.stringify({
                    title: "Feature work",
                    description: "Investigate build issue",
                    worktree: true,
                }),
                headers: { "Content-Type": "application/json" },
            }),
        );

        expect(response?.status).toBe(201);
        const body = (await response?.json()) as { initCommand?: string };
        expect(body.initCommand).toBe("bun install");

        const emptyResponse = await apiRouter.handle(
            new Request(`http://localhost/api/projects/${projectId}/tasks`, {
                method: "POST",
                body: JSON.stringify({
                    title: "Feature work 2",
                    description: "Investigate another build issue",
                    worktree: true,
                    initCommand: "",
                }),
                headers: { "Content-Type": "application/json" },
            }),
        );

        expect(emptyResponse?.status).toBe(201);
        const emptyBody = (await emptyResponse?.json()) as { initCommand?: string };
        expect(emptyBody.initCommand).toBe("bun install");
    });

    it("refuses to create a task for a project that does not exist", async () => {
        const response = await apiRouter.handle(
            new Request(`http://localhost/api/projects/missing-project/tasks`, {
                method: "POST",
                body: JSON.stringify({ title: "Follow up", description: "Follow up" }),
                headers: { "Content-Type": "application/json" },
            }),
        );

        expect(response?.status).toBe(404);
        expect(await taskStore.listTasks()).toHaveLength(0);
    });
});

describe("session creation route", () => {
    let apiRouter: ApiRouter;
    let tempDir: string;
    let projectA: string;
    let projectB: string;
    let taskInB: string;
    let createdOwners: SessionOwnerRef[];
    let createdFrom: Array<Pick<CreateSessionOpts, "startedBySessionId" | "notificationsFrom">>;
    let createdOptions: (AgentLaunchOptions | undefined)[];
    let agents: AgentAvailability[];
    let settingsStore: SettingsStore;

    beforeEach(async () => {
        tempDir = await mkdtemp(join(tmpdir(), "taskflow-api-session-create-"));
        apiRouter = new ApiRouter();
        const taskStore = new TaskStore({
            projectsFile: join(tempDir, "projects.json"),
            tasksDir: join(tempDir, "tasks"),
            archiveDir: join(tempDir, "archive"),
            sessionLogsDir: join(tempDir, "session-logs"),
            taskLogsDir: join(tempDir, "task-logs"),
        });
        await taskStore.init();
        await mkdir(join(tempDir, "a"));
        await mkdir(join(tempDir, "b"));
        projectA = (await taskStore.addProject({ name: "a", path: join(tempDir, "a") })).id;
        projectB = (await taskStore.addProject({ name: "b", path: join(tempDir, "b") })).id;
        taskInB = (
            await taskStore.createTask({ projectId: projectB, title: "t", description: "do it" })
        ).id;

        createdOwners = [];
        createdOptions = [];
        createdFrom = [];
        settingsStore = new SettingsStore(join(tempDir, "settings.json"));
        agents = [
            { type: "claude", available: true, path: "claude", version: "1" },
            { type: "codex", available: false, path: "", version: "" },
        ];
        registerApiRoutes({
            branches: createBranchService({ taskStore }),
            apiRouter,
            taskStore,
            ptyManager: new FakePtyManager() as never,
            broadcast: () => {},
            settingsStore,
            flowStore: {} as never,
            flowRunner: {} as never,
            gitService: {} as never,
            agents,
            ...sharedTestDeps,
            sessionLifecycle: {
                ...sharedTestDeps.sessionLifecycle,
                createSession: async ({
                    owner,
                    agentOptions,
                    startedBySessionId,
                    notificationsFrom,
                }) => {
                    createdFrom.push({ startedBySessionId, notificationsFrom });
                    createdOwners.push(owner);
                    createdOptions.push(agentOptions);
                    return "new-session";
                },
            },
            trayStateTracker: new FakeTrayStateTracker() as never,
            notificationStore: {} as never,
        });
    });

    afterEach(async () => {
        await rm(tempDir, { recursive: true, force: true });
    });

    function post(body: Record<string, unknown>) {
        return apiRouter.handle(
            new Request("http://localhost/api/sessions", {
                method: "POST",
                body: JSON.stringify({ type: "claude", ...body }),
                headers: { "Content-Type": "application/json" },
            }),
        );
    }

    it("uses the session header for the notification setting only", async () => {
        const request = (headers: Record<string, string>) =>
            new Request("http://localhost/api/sessions", {
                method: "POST",
                body: JSON.stringify({ type: "claude", projectId: projectA }),
                headers: { "Content-Type": "application/json", ...headers },
            });
        const header = { "X-Taskflow-Session-Id": "terminal-1" };
        await apiRouter.handle(request(header));
        await apiRouter.handle(request({}));
        await apiRouter.handle(request(header), {
            principal: "sdk-agent",
            sessionId: "agent-1",
            owner: { projectId: projectA },
        });
        expect(createdFrom).toEqual([
            { startedBySessionId: undefined, notificationsFrom: "terminal-1" },
            { startedBySessionId: undefined, notificationsFrom: undefined },
            { startedBySessionId: "agent-1", notificationsFrom: "agent-1" },
        ]);
    });

    it("resolves the project from a task in another project", async () => {
        const response = await post({ taskId: taskInB });

        expect(response?.status).toBe(201);
        expect(createdOwners).toEqual([{ taskId: taskInB }]);
    });

    it("starts a project-level session in any existing project", async () => {
        const response = await post({ projectId: projectB });

        expect(response?.status).toBe(201);
        expect(createdOwners).toEqual([{ projectId: projectB }]);
    });

    it("rejects a task paired with a different project", async () => {
        const response = await post({ taskId: taskInB, projectId: projectA });

        expect(response?.status).toBe(400);
        expect(createdOwners).toEqual([]);
    });

    it("types untyped agent options with the default agent", async () => {
        const response = await post({
            type: undefined,
            projectId: projectA,
            agentOptions: { model: "haiku" },
        });

        expect(response?.status).toBe(201);
        expect(createdOptions).toEqual([{ type: "claude", model: "haiku" }]);
    });

    it("launches an agent installed after startup, and refuses one removed since", async () => {
        const request = { projectId: projectA, type: "codex" };
        expect((await post(request))?.status).toBe(400);

        Object.assign(agents[1], { available: true, path: "codex", version: "1" });
        Object.assign(agents[0], { available: false, path: "", version: "" });
        expect((await post(request))?.status).toBe(201);
        expect((await post({ projectId: projectA }))?.status).toBe(400);
        // The default agent is Claude.
        expect((await post({ projectId: projectA, type: undefined }))?.status).toBe(400);
    });

    it("checks the default agent as it is once the settings are read", async () => {
        agents[0].available = false;
        const readSettings = settingsStore.get.bind(settingsStore);
        settingsStore.get = async () => {
            const settings = await readSettings();
            agents[0].available = true;
            return settings;
        };
        expect((await post({ projectId: projectA, type: undefined }))?.status).toBe(201);
    });

    it("rejects an unknown project and a request with no owner", async () => {
        expect((await post({ projectId: "missing" }))?.status).toBe(404);
        expect((await post({}))?.status).toBe(400);
        expect(createdOwners).toEqual([]);
    });
});

describe("project reorder routes", () => {
    let apiRouter: ApiRouter;
    let tempDir: string;
    let taskStore: TaskStore;
    let events: WsEvent[];

    beforeEach(async () => {
        tempDir = await mkdtemp(join(tmpdir(), "taskflow-api-project-reorder-"));
        apiRouter = new ApiRouter();
        events = [];
        taskStore = new TaskStore({
            projectsFile: join(tempDir, "projects.json"),
            tasksDir: join(tempDir, "tasks"),
            archiveDir: join(tempDir, "archive"),
            sessionLogsDir: join(tempDir, "session-logs"),
            taskLogsDir: join(tempDir, "task-logs"),
        });
        await taskStore.init();

        registerApiRoutes({
            branches: createBranchService({ taskStore }),
            apiRouter,
            taskStore,
            ptyManager: new FakePtyManager() as never,
            broadcast: (event) => {
                events.push(event);
            },
            settingsStore: new SettingsStore(join(tempDir, "settings.json")),
            flowStore: {} as never,
            flowRunner: {} as never,
            gitService: {} as never,
            agents: [],
            ...sharedTestDeps,
            trayStateTracker: new FakeTrayStateTracker() as never,
            notificationStore: {} as never,
        });
    });

    afterEach(async () => {
        await rm(tempDir, { recursive: true, force: true });
    });

    it("PATCH /api/projects/reorder reorders projects", async () => {
        const pathA = await realpath(
            await mkdir(join(tempDir, "proj-a"), { recursive: true }).then(() =>
                join(tempDir, "proj-a"),
            ),
        );
        const pathB = await realpath(
            await mkdir(join(tempDir, "proj-b"), { recursive: true }).then(() =>
                join(tempDir, "proj-b"),
            ),
        );
        const projectA = await taskStore.addProject({ name: "a", path: pathA });
        const projectB = await taskStore.addProject({ name: "b", path: pathB });

        const res = await apiRouter.handle(
            new Request("http://localhost/api/projects/reorder", {
                method: "PATCH",
                body: JSON.stringify({ orderedIds: [projectB.id, projectA.id] }),
                headers: { "Content-Type": "application/json" },
            }),
        );
        expect(res?.status).toBe(200);
        const body = (await res?.json()) as { projects: Array<{ id: string }> };
        expect(body.projects.map((p) => p.id)).toEqual([projectB.id, projectA.id]);
        expect(events).toEqual([
            {
                type: MSG.PROJECT_REORDERED,
                payload: { orderedIds: [projectB.id, projectA.id] },
            },
        ]);
    });

    it("PATCH /api/projects/reorder returns 400 for invalid body", async () => {
        const res = await apiRouter.handle(
            new Request("http://localhost/api/projects/reorder", {
                method: "PATCH",
                body: JSON.stringify({ orderedIds: "not-an-array" }),
                headers: { "Content-Type": "application/json" },
            }),
        );
        expect(res?.status).toBe(400);
    });

    async function addProjects(names: string[]): Promise<string[]> {
        const ids: string[] = [];
        for (const name of names) {
            const dir = join(tempDir, name);
            await mkdir(dir, { recursive: true });
            const project = await taskStore.addProject({ name, path: await realpath(dir) });
            ids.push(project.id);
        }
        return ids;
    }

    function move(id: string, body: unknown): Promise<Response | null> {
        return apiRouter.handle(
            new Request(`http://localhost/api/projects/${id}/move`, {
                method: "POST",
                body: JSON.stringify(body),
                headers: { "Content-Type": "application/json" },
            }),
        );
    }

    it("POST /api/projects/:id/move places a project by position, before or after", async () => {
        const [a, b, c] = await addProjects(["a", "b", "c"]);

        let res = await move(c, { to: 1 });
        expect(res?.status).toBe(200);
        expect((await taskStore.listProjects()).map((p) => p.id)).toEqual([c, a, b]);

        res = await move(c, { after: b });
        expect(res?.status).toBe(200);
        expect((await taskStore.listProjects()).map((p) => p.id)).toEqual([a, b, c]);

        res = await move(a, { before: c });
        expect(res?.status).toBe(200);
        const body = (await res?.json()) as { projects: Array<{ id: string }> };
        expect(body.projects.map((p) => p.id)).toEqual([b, a, c]);
        expect(events.at(-1)).toEqual({
            type: MSG.PROJECT_REORDERED,
            payload: { orderedIds: [b, a, c] },
        });
    });

    it("POST /api/projects/:id/move refuses unknown ids and a missing target", async () => {
        const [a] = await addProjects(["a"]);
        expect((await move("missing", { to: 1 }))?.status).toBe(400);
        expect((await move(a, { before: "missing" }))?.status).toBe(400);
        expect((await move(a, {}))?.status).toBe(400);
        expect(events).toEqual([]);
    });
});

describe("project update routes", () => {
    let apiRouter: ApiRouter;
    let tempDir: string;
    let taskStore: TaskStore;
    let events: WsEvent[];
    let projectId: string;

    beforeEach(async () => {
        tempDir = await mkdtemp(join(tmpdir(), "taskflow-api-project-update-"));
        apiRouter = new ApiRouter();
        events = [];
        taskStore = new TaskStore({
            projectsFile: join(tempDir, "projects.json"),
            tasksDir: join(tempDir, "tasks"),
            archiveDir: join(tempDir, "archive"),
            sessionLogsDir: join(tempDir, "session-logs"),
            taskLogsDir: join(tempDir, "task-logs"),
        });
        await taskStore.init();

        const projectPath = await realpath(
            await mkdir(join(tempDir, "project"), { recursive: true }).then(() =>
                join(tempDir, "project"),
            ),
        );
        const project = await taskStore.addProject({ name: "project", path: projectPath });
        projectId = project.id;

        registerApiRoutes({
            branches: createBranchService({ taskStore }),
            apiRouter,
            taskStore,
            ptyManager: new FakePtyManager() as never,
            broadcast: (event) => {
                events.push(event);
            },
            settingsStore: new SettingsStore(join(tempDir, "settings.json")),
            flowStore: {} as never,
            flowRunner: {} as never,
            gitService: {} as never,
            agents: [],
            ...sharedTestDeps,
            trayStateTracker: new FakeTrayStateTracker() as never,
            notificationStore: {} as never,
        });
    });

    afterEach(async () => {
        await rm(tempDir, { recursive: true, force: true });
    });

    it("PATCH /api/projects/:id sets agentAccounts", async () => {
        const res = await apiRouter.handle(
            new Request(`http://localhost/api/projects/${projectId}`, {
                method: "PATCH",
                body: JSON.stringify({ agentAccounts: { codex: "x-work" } }),
                headers: { "Content-Type": "application/json" },
            }),
        );
        expect(res?.status).toBe(200);
        const body = (await res?.json()) as { agentAccounts?: Record<string, string> };
        expect(body.agentAccounts).toEqual({ codex: "x-work" });
    });

    it("PATCH /api/projects/:id returns 400 for an invalid agentAccounts shape", async () => {
        const res = await apiRouter.handle(
            new Request(`http://localhost/api/projects/${projectId}`, {
                method: "PATCH",
                body: JSON.stringify({ agentAccounts: "bad" }),
                headers: { "Content-Type": "application/json" },
            }),
        );
        expect(res?.status).toBe(400);
    });

    it("PATCH /api/projects/:id returns 400 for the inherit sentinel", async () => {
        const res = await apiRouter.handle(
            new Request(`http://localhost/api/projects/${projectId}`, {
                method: "PATCH",
                body: JSON.stringify({ agentAccounts: { claude: "inherit" } }),
                headers: { "Content-Type": "application/json" },
            }),
        );
        expect(res?.status).toBe(400);
    });

    it("PATCH /api/projects/:id keeps both overrides when two patches overlap", async () => {
        const patch = (agentAccounts: Record<string, string>) =>
            apiRouter.handle(
                new Request(`http://localhost/api/projects/${projectId}`, {
                    method: "PATCH",
                    body: JSON.stringify({ agentAccounts }),
                    headers: { "Content-Type": "application/json" },
                }),
            );
        const first = patch({ claude: "c-work" });
        const second = patch({ codex: "x-work" });
        const [resA, resB] = await Promise.all([first, second]);
        expect(resA?.status).toBe(200);
        expect(resB?.status).toBe(200);

        const res = await apiRouter.handle(new Request("http://localhost/api/projects"));
        const body = (await res?.json()) as {
            projects: Array<{ id: string; agentAccounts?: Record<string, string> }>;
        };
        const stored = body.projects.find((p) => p.id === projectId);
        expect(stored?.agentAccounts).toEqual({ claude: "c-work", codex: "x-work" });
    });
});
