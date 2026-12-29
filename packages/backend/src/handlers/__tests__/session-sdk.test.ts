import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdir, rm, writeFile } from "fs/promises";
import { join, relative } from "path";
import {
    MSG,
    type SdkCommand,
    type SdkPendingRequestsListResponse,
    type SessionCreateResponse,
    type SessionRef,
    type Task,
    type WsEvent,
} from "@taskflow/shared";
import { config } from "../../config";
import { TestRouter } from "../../../tests/test-router";
import { deferred } from "../../../tests/deferred";
import { expectRejects } from "../../../tests/expect-rejects";
import { TaskStore } from "../../services/task-store";
import { SettingsStore } from "../../services/settings-store";
import { TrayStateTracker } from "../../services/tray-state-tracker";
import { KeyedQueue } from "../../services/keyed-queue";
import { createSessionLifecycle, type InFlightLaunch } from "../../services/session-lifecycle";
import { SdkSessionManager } from "../../services/sdk/sdk-session-manager";
import type { SdkDriverHandle, SdkSessionDriver } from "../../services/sdk/types";
import {
    NO_CONVERSATIONS,
    createSdkSessionHarness,
    FakePtyManager,
    FakeSdkDriver,
    FakeSdkHandle,
} from "../../../tests/fake-sdk";
import type { TerminalViewers } from "../../services/terminal-viewers";
import { registerSessionHandlers } from "../session";
import { registerTaskHandlers } from "../task";
import { registerProjectHandlers } from "../project";
import { createWorktreeSetup } from "../../services/worktree-setup";
import { createBranchService } from "../../services/branch-service";
import { cleanupTaskWorktree } from "../../services/task-worktree-cleanup";
import { filterTaskSessions } from "../../services/instance-filter";
import type { GitService } from "../../services/git-service";
import type { PtyManager } from "../../services/pty-manager";
import { ApiRouter } from "../../api/router";
import { registerApiRoutes } from "../../api/routes";
import { Router, type ClientContext } from "../../ws/router";
import { createServer } from "../../ws/server";
import { parseUiOrigins } from "../../ws/auth";

describe("SDK session handlers, lifecycle, worktree states, and teardown", () => {
    let tempDir: string;
    let projectPath: string;
    let store: TaskStore;
    let settingsStore: SettingsStore;
    let ptyManager: FakePtyManager;
    let terminalViewers: TerminalViewers;
    let tray: TrayStateTracker;
    let queue: KeyedQueue;
    let driver: FakeSdkDriver;
    let broadcasts: WsEvent[];
    let router: TestRouter;
    let sdkManager: SdkSessionManager;
    let lifecycle: ReturnType<typeof createSessionLifecycle>;
    let projectId: string;
    let activeMobileSessions: Set<string>;

    beforeEach(async () => {
        ({
            tempDir,
            projectPath,
            store,
            settingsStore,
            ptyManager,
            terminalViewers,
            tray,
            queue,
            driver,
            broadcasts,
            router,
            sdkManager,
            lifecycle,
            activeMobileSessions,
        } = await createSdkSessionHarness("taskflow-session-sdk-"));

        const browserTabService = { closeForOwner: async () => {} };
        const fakeGit = {
            getBranch: async () => "main",
            removeWorktree: async () => {},
            deleteBranch: async () => {},
        } as unknown as GitService;

        registerTaskHandlers({
            branches: createBranchService({ taskStore: store }),
            router,
            store,
            gitService: fakeGit,
            browserTabService,
            broadcast: (ev) => broadcasts.push(ev),
            closeSession: (id) => ptyManager.close(id),
            withTaskCascadeRemoval: (taskId, work, opts) =>
                lifecycle.withTaskCascadeRemoval(taskId, work, opts),
        });
        registerProjectHandlers(
            router,
            store,
            fakeGit,
            browserTabService,
            (id) => ptyManager.close(id),
            undefined,
            (ev) => broadcasts.push(ev),
            (pid, work) => lifecycle.withProjectRemoval(pid, work),
        );

        const project = await store.addProject({ name: "proj", path: projectPath });
        projectId = project.id;
    });

    afterEach(async () => {
        await sdkManager.stopAllSessions();
        await rm(tempDir, { recursive: true, force: true });
    });

    test("creates SDK session with prompt in disabled worktree, rejects pending worktree, rejects PTY messages, and never passes master token", async () => {
        const disabledTask = await store.createTask({
            projectId,
            title: "Normal task",
            description: "desc",
            worktree: { enabled: false, path: null, branch: null, pr: null },
        });
        const pendingTask = await store.createTask({
            projectId,
            title: "Pending WT",
            description: "desc",
            worktree: { enabled: true, path: null, branch: "task/pending", pr: null },
        });

        await expectRejects(
            router.handle(MSG.SESSION_CREATE, {
                taskId: pendingTask.id,
                type: "claude",
                mode: "sdk",
            }),
            "Task worktree is still being prepared",
        );

        await expectRejects(
            router.handle(MSG.SESSION_CREATE, {
                taskId: disabledTask.id,
                type: "pi",
                mode: "sdk",
            }),
            "SDK mode is not supported",
        );

        const created = (await router.handle(MSG.SESSION_CREATE, {
            taskId: disabledTask.id,
            type: "claude",
            mode: "sdk",
            prompt: "Investigate test suite",
        })) as SessionCreateResponse;
        expect(created.mode).toBe("sdk");

        const inst = driver.last();
        expect(inst.ctx.cwd).toBe(projectPath);
        expect(inst.ctx.env.TASKFLOW_API_TOKEN).toBeTruthy();
        expect(inst.ctx.env.TASKFLOW_API_TOKEN).not.toBe("master-token-secret");
        expect(sdkManager.verifyAgentToken(inst.ctx.env.TASKFLOW_API_TOKEN)).toEqual({
            sessionId: created.sessionId,
            owner: { taskId: disabledTask.id },
        });
        expect(inst.handle.prompts).toEqual(["Investigate test suite"]);

        // PTY-only WS messages are rejected on SDK sessions
        await expectRejects(
            router.handle(MSG.SESSION_INPUT, { sessionId: created.sessionId, data: "ls\r" }),
            "PTY operations are not supported on SDK sessions",
        );
        await expectRejects(
            router.handle(MSG.TERMINAL_RESIZE, {
                sessionId: created.sessionId,
                cols: 80,
                rows: 24,
            }),
            "PTY operations are not supported on SDK sessions",
        );
        await expectRejects(
            router.handle(MSG.SESSION_SNAPSHOT, { sessionId: created.sessionId }),
            "PTY operations are not supported on SDK sessions",
        );
        await expectRejects(
            router.handle(MSG.SESSION_HISTORY, {
                taskId: disabledTask.id,
                sessionId: created.sessionId,
            }),
            "PTY operations are not supported on SDK sessions",
        );
    });

    describe("SESSION_SET_NOTIFICATIONS", () => {
        const set = (sessionId: string, notifications: unknown, ctx?: ClientContext) =>
            router.handle(MSG.SESSION_SET_NOTIFICATIONS, { sessionId, notifications }, ctx);
        const create = async (owner: Record<string, unknown>, mode = "sdk") => {
            const payload = { ...owner, type: "claude", mode };
            const created = await router.handle(MSG.SESSION_CREATE, payload);
            return (created as SessionCreateResponse).sessionId;
        };
        const sessionsIn = (type: string) =>
            broadcasts
                .filter((event) => event.type === type)
                .map((event) => (event.payload as { sessions: SessionRef[] }).sessions[0]);

        test("stores on, off and default, and tells every client", async () => {
            const task = await store.createTask({ projectId, title: "Task", description: "" });
            const owners = [
                { owner: { taskId: task.id }, type: MSG.TASK_UPDATED },
                { owner: { projectId }, type: MSG.PROJECT_UPDATED },
            ];
            for (const { owner, type } of owners) {
                const sessionId = await create(owner);
                for (const value of ["on", "off", null] as const) {
                    broadcasts.length = 0;
                    expect(await set(sessionId, value)).toEqual({ success: true });
                    const expected = value ?? undefined;
                    expect((await lifecycle.findChat(sessionId))?.ref.notifications).toBe(expected);
                    const sent = sessionsIn(type);
                    expect(sent).toHaveLength(1);
                    expect(sent[0]).toMatchObject({ id: sessionId });
                    expect(sent[0]?.notifications).toBe(expected);
                }
            }
        });

        test("refuses another value and an unknown session", async () => {
            const sessionId = await create({ projectId });
            await set(sessionId, "on");
            for (const value of ["default", true, undefined, ""]) {
                await expectRejects(set(sessionId, value), "Invalid notifications value");
            }
            expect((await lifecycle.findChat(sessionId))?.ref.notifications).toBe("on");
            await expectRejects(set("missing", "on"), "Session not found: missing");
        });

        test("a paired phone may set it wherever it can rename", async () => {
            const phone: ClientContext = {
                clientId: "c1",
                principal: "mobile",
                mobileSessionId: "mob-1",
            };
            const chat = await create({ projectId });
            const terminal = await create({ projectId }, "cli");
            const master = await create({ master: true });

            for (const id of [chat, terminal, master]) {
                await set(id, "on", phone);
                expect((await lifecycle.findChat(id))?.ref.notifications).toBe("on");
            }
            activeMobileSessions.delete("mob-1");
            await expectRejects(set(chat, "off", phone), "Mobile session has been revoked");
        });
    });

    test("lists the agent's commands on request, without an event or a log entry", async () => {
        const task = await store.createTask({ projectId, title: "Commands", description: "" });
        const command: SdkCommand = { name: "compact", description: "Free up", kind: "command" };
        driver.configureHandle = (handle) => {
            handle.commands = [command];
        };
        const { sessionId } = (await router.handle(MSG.SESSION_CREATE, {
            taskId: task.id,
            type: "claude",
            mode: "sdk",
        })) as SessionCreateResponse;
        broadcasts.length = 0;

        const response = await router.handle(MSG.SDK_SESSION_COMMANDS, { sessionId });
        expect(response).toEqual({ commands: [command] });
        expect(broadcasts).toEqual([]);
        const log = await store.readSdkSessionEvents(task.id, sessionId);
        expect(log.join("\n")).not.toContain("compact");
    });

    test("the pending list says since when chats wait, Master chats included, for mobile too", async () => {
        const task = await store.createTask({ projectId, title: "Waiting", description: "" });
        const startedAt = "2026-12-23T10:00:00.000Z";
        const openedAt = "2026-12-23T10:01:00.000Z";
        const create = async (owner: { taskId: string } | { master: true }, waits: boolean) => {
            const { sessionId } = (await router.handle(MSG.SESSION_CREATE, {
                ...owner,
                type: "claude",
                mode: "sdk",
            })) as SessionCreateResponse;
            const { callbacks } = driver.last();
            callbacks.onEvent({ type: "turn.started", turnId: "t1", startedAt });
            if (waits) {
                callbacks.onEvent({
                    type: "request.opened",
                    request: {
                        requestId: `r-${sessionId}`,
                        sessionId,
                        turnId: "t1",
                        kind: "user_input",
                        createdAt: openedAt,
                        questions: [],
                    },
                });
            } else {
                callbacks.onEvent({
                    type: "turn.completed",
                    turnId: "t1",
                    status: "completed",
                    finishedAt: openedAt,
                });
            }
            return sessionId;
        };
        const before = Date.now();
        const waiting = await create({ taskId: task.id }, true);
        const finished = await create({ taskId: task.id }, false);
        const master = await create({ master: true }, true);
        const masterFinished = await create({ master: true }, false);

        const local = (await router.handle(
            MSG.SDK_PENDING_REQUESTS_LIST,
            {},
        )) as SdkPendingRequestsListResponse;
        expect(local.since).toEqual({ [waiting]: openedAt, [master]: openedAt });
        expect(Object.keys(local.outcomeTimes ?? {}).sort()).toEqual(
            [finished, masterFinished].sort(),
        );
        for (const at of Object.values(local.outcomeTimes ?? {})) {
            expect(Date.parse(at)).toBeGreaterThanOrEqual(before);
            expect(Date.parse(at)).toBeLessThanOrEqual(Date.now());
        }
        const mobile = (await router.handle(
            MSG.SDK_PENDING_REQUESTS_LIST,
            {},
            { clientId: "m1", principal: "mobile", mobileSessionId: "mob-1" },
        )) as SdkPendingRequestsListResponse;
        expect(mobile.since).toEqual(local.since);
        expect(mobile.outcomeTimes).toEqual(local.outcomeTimes);
    });

    test("worktree init-timeout and nonzero-exit set setupError, block CLI+SDK launches, cancel pending starts, and support atomic + partial-failure retry disable", async () => {
        // 1) Init timeout stops init shell, records setupError, skips resumePendingWorktrees
        const timeoutTask = await store.createTask({
            projectId,
            title: "Timeout task",
            description: "",
            worktree: { enabled: true, path: null, branch: null, pr: null },
            initCommand: "sleep 999",
        });
        const activeChild = await store.createTask({
            projectId,
            parentId: timeoutTask.id,
            title: "Active child",
            description: "",
            worktree: { ...timeoutTask.worktree },
        });
        const archivedChild = await store.createTask({
            projectId,
            parentId: timeoutTask.id,
            title: "Archived child",
            description: "",
            worktree: { ...timeoutTask.worktree },
        });
        await store.archiveTask(archivedChild.id);

        const createdWorktrees: string[] = [];
        const removedWorktrees: string[] = [];
        const deletedBranches: string[] = [];
        const fakeGit = {
            createWorktree: async (_repo: string, _branch: string, wtPath: string) => {
                await mkdir(wtPath, { recursive: true });
                createdWorktrees.push(wtPath);
            },
            branchExists: async () => false,
            removeWorktree: async (_repo: string, wtPath: string) => {
                removedWorktrees.push(wtPath);
            },
            deleteBranch: async (_repo: string, branch: string) => {
                deletedBranches.push(branch);
            },
        } as unknown as GitService;

        let initExitCallback: ((id: string, code: number) => void) | undefined;
        const closedInitSessionIds: string[] = [];
        const fakeInitPty = {
            write: () => {},
            close: (id: string) => {
                closedInitSessionIds.push(id);
                initExitCallback?.(id, 137);
            },
        } as unknown as PtyManager;

        const setup = createWorktreeSetup({
            branches: createBranchService({ taskStore: store }),
            taskStore: store,
            gitService: fakeGit,
            broadcast: (ev) => broadcasts.push(ev),
            ptyManager: fakeInitPty,
            systemShellPath: "/bin/sh",
            initTimeoutMs: 30,
            createSession: async (opts) => {
                initExitCallback = opts.onSessionExited;
                return "init-pty-1";
            },
        });

        await setup.createWorktreeForTask(timeoutTask.id, timeoutTask.title, "sleep 999");
        expect(closedInitSessionIds).toEqual(["init-pty-1"]);
        // Failed checkout and claimed branch are preserved for recovery until explicit disable/delete.
        expect(removedWorktrees).toEqual([]);
        expect(deletedBranches).toEqual([]);

        const failedRoot = await store.getTask(timeoutTask.id);
        expect(failedRoot).not.toBeNull();
        if (!failedRoot) throw new Error("expected failedRoot");
        expect(failedRoot.worktree.enabled).toBe(true);
        expect(failedRoot.worktree.path).toBeNull();
        expect(failedRoot.worktree.branch).toBe("task/timeout-task");
        expect(failedRoot.worktree.setupError).toContain("timed out");
        expect((await store.getTask(activeChild.id))?.worktree.setupError).toContain("timed out");
        expect((await store.getArchived(archivedChild.id))?.worktree.setupError).toContain(
            "timed out",
        );

        // Workspace spinner condition exits when setupError is set
        const worktreePending =
            failedRoot.worktree.enabled &&
            !failedRoot.worktree.path &&
            !failedRoot.worktree.setupError;
        expect(worktreePending).toBe(false);

        // resumePendingWorktrees skips failed tasks
        const beforeCount = createdWorktrees.length;
        await setup.resumePendingWorktrees();
        expect(createdWorktrees.length).toBe(beforeCount);

        // BOTH CLI and SDK agent launches are rejected while failed
        await expectRejects(
            router.handle(MSG.SESSION_CREATE, {
                taskId: timeoutTask.id,
                type: "claude",
                mode: "cli",
            }),
            "timed out",
        );
        await expectRejects(
            router.handle(MSG.SESSION_CREATE, {
                taskId: timeoutTask.id,
                type: "claude",
                mode: "sdk",
            }),
            "timed out",
        );

        // 2) Nonzero exit also sets setupError
        const nonzeroTask = await store.createTask({
            projectId,
            title: "Nonzero task",
            description: "",
            worktree: { enabled: true, path: null, branch: null, pr: null },
            initCommand: "exit 2",
        });
        const nonzeroSetup = createWorktreeSetup({
            branches: createBranchService({ taskStore: store }),
            taskStore: store,
            gitService: fakeGit,
            broadcast: () => {},
            ptyManager: {
                write: (_id: string) => initExitCallback?.("init-pty-2", 2),
                close: () => {},
            } as unknown as PtyManager,
            systemShellPath: "/bin/sh",
            createSession: async (opts) => {
                initExitCallback = opts.onSessionExited;
                return "init-pty-2";
            },
        });
        await nonzeroSetup.createWorktreeForTask(nonzeroTask.id, nonzeroTask.title, "exit 2");
        expect((await store.getTask(nonzeroTask.id))?.worktree.setupError).toContain("code 2");

        // Invoking TASK_DISABLE_FAILED_WORKTREE on nonzeroTask clears it to Disabled
        await router.handle(MSG.TASK_DISABLE_FAILED_WORKTREE, { taskId: nonzeroTask.id });
        expect((await store.getTask(nonzeroTask.id))?.worktree).toEqual({
            enabled: false,
            path: null,
            branch: null,
            pr: null,
        });

        // 3) Partial-failure retry test for active subtask failure on attempt 1
        const origUpdateTask = store.updateTask.bind(store);
        let failActiveOnce = true;
        store.updateTask = async (id, updates) => {
            if (id === activeChild.id && failActiveOnce) {
                failActiveOnce = false;
                throw new Error("Simulated active child disk write failure");
            }
            return origUpdateTask(id, updates);
        };
        // Invoke from failed subtask on attempt 1: root becomes Disabled, activeChild stays Failed!
        await expectRejects(
            router.handle(MSG.TASK_DISABLE_FAILED_WORKTREE, { taskId: activeChild.id }),
            "Simulated active child disk write failure",
        );
        store.updateTask = origUpdateTask;
        expect((await store.getTask(timeoutTask.id))?.worktree.enabled).toBe(false);
        expect((await store.getTask(activeChild.id))?.worktree.setupError).toContain("timed out");

        // 4) Partial-failure retry test for archived subtask failure on attempt 1b
        const origUpdateArchived = store.updateArchived.bind(store);
        let failArchivedOnce = true;
        store.updateArchived = async (id, updates) => {
            if (id === archivedChild.id && failArchivedOnce) {
                failArchivedOnce = false;
                throw new Error("Simulated archived child disk write failure");
            }
            return origUpdateArchived(id, updates);
        };
        await expectRejects(
            router.handle(MSG.TASK_DISABLE_FAILED_WORKTREE, { taskId: timeoutTask.id }),
            "Simulated archived child disk write failure",
        );
        store.updateArchived = origUpdateArchived;
        expect((await store.getTask(activeChild.id))?.worktree.enabled).toBe(false);
        expect((await store.getArchived(archivedChild.id))?.worktree.setupError).toContain(
            "timed out",
        );

        // Retry from the already-Disabled root converges the ENTIRE active + archived family to Disabled!
        await router.handle(MSG.TASK_DISABLE_FAILED_WORKTREE, { taskId: timeoutTask.id });
        expect((await store.getTask(timeoutTask.id))?.worktree).toEqual({
            enabled: false,
            path: null,
            branch: null,
            pr: null,
        });
        expect((await store.getTask(activeChild.id))?.worktree).toEqual({
            enabled: false,
            path: null,
            branch: null,
            pr: null,
        });
        expect((await store.getArchived(archivedChild.id))?.worktree).toEqual({
            enabled: false,
            path: null,
            branch: null,
            pr: null,
        });

        // Once completely disabled, calling again is rejected
        await expectRejects(
            router.handle(MSG.TASK_DISABLE_FAILED_WORKTREE, { taskId: timeoutTask.id }),
            "does not have a failed worktree",
        );
    });

    test("three-phase non-reentrant resumeSession restores saved agentOptions verbatim and closeClientSession awaits teardown without deadlock", async () => {
        const task = await store.createTask({ projectId, title: "Resume test", description: "" });
        const savedOptions = {
            type: "claude" as const,
            model: "claude-old-model",
            permissionMode: "acceptEdits" as const,
        };
        const created = (await router.handle(MSG.SESSION_CREATE, {
            taskId: task.id,
            type: "claude",
            mode: "sdk",
            agentOptions: savedOptions,
        })) as SessionCreateResponse;

        // Change default settings AFTER initial launch; resume must keep original saved agentOptions verbatim
        await settingsStore.update({
            claude: {
                defaultModel: "claude-newer-model",
                defaultEffort: "max",
                permissionMode: "plan",
                autoCompactTokens: 200_000,
            },
        });

        // Simulate restart: persist event, mark interrupted, stop live handle
        const firstInst = driver.last();
        firstInst.callbacks.onEvent({
            type: "turn.started",
            turnId: "t1",
            startedAt: "2026-12-11T10:00:00.000Z",
        });
        await lifecycle.prepareForShutdown();

        // Create a fresh lifecycle on the same store to simulate reboot
        const rebootQueue = new KeyedQueue();
        const rebootLifecycle = createSessionLifecycle({
            apiToken: "master-token-secret",
            ptyManager: ptyManager as unknown as PtyManager,
            taskStore: store,
            settingsStore,
            broadcast: (ev) => broadcasts.push(ev),
            getPort: () => 4567,
            detectedEditors: [],
            trayStateTracker: tray,
            sessionQueue: rebootQueue,
        });
        const rebootSdkManager = new SdkSessionManager({
            taskStore: store,
            trayStateTracker: tray,
            broadcast: (ev) => broadcasts.push(ev),
            sendToClient: () => true,
            sessionQueue: rebootQueue,
            getLiveOrStartingOwner: (id) => rebootLifecycle.getLiveOrStartingOwner(id),
            drivers: [driver],
        });
        rebootLifecycle.setSdkSessionManager(rebootSdkManager);
        const rebootRouter = new TestRouter();
        registerSessionHandlers({
            systemShellPath: null,
            router: rebootRouter,
            ptyManager: ptyManager as unknown as PtyManager,
            terminalViewers,
            taskStore: store,
            sessionLifecycle: rebootLifecycle,
            sdkSessionManager: rebootSdkManager,
        });

        // Three-phase non-reentrant resumeSession
        const resumed = (await rebootRouter.handle(MSG.SESSION_RESUME, {
            sessionId: created.sessionId,
        })) as { sessionId: string };
        expect(resumed.sessionId).toBe(created.sessionId);

        const resumedInst = driver.last();
        // Saved agentOptions restored verbatim without re-merging newer defaultEffort: "max"
        expect(resumedInst.ctx.agentOptions).toEqual(savedOptions);
        // The auto-compact limit isn't part of the chat: a resume takes the current one.
        expect(firstInst.ctx.env.CLAUDE_CODE_AUTO_COMPACT_WINDOW).toBeUndefined();
        expect(resumedInst.ctx.env.CLAUDE_CODE_AUTO_COMPACT_WINDOW).toBe("200000");
        const agentToken = resumedInst.ctx.env.TASKFLOW_API_TOKEN;
        expect(rebootSdkManager.verifyAgentToken(agentToken)).not.toBeNull();

        // Open a pending approval, gate handle.close(), and run MSG.SESSION_CLOSE
        resumedInst.callbacks.onEvent({
            type: "request.opened",
            request: {
                requestId: "req-close",
                sessionId: created.sessionId,
                turnId: "t2",
                kind: "approval",
                requestKind: "command",
                title: "Confirm",
                createdAt: "2026-12-11T10:05:00.000Z",
                options: ["allow_once", "deny"],
            },
        });
        let releaseClose!: () => void;
        resumedInst.handle.closeGate = new Promise<void>((resolve) => {
            releaseClose = resolve;
        });

        let closeFinished = false;
        const closePromise = rebootRouter
            .handle(MSG.SESSION_CLOSE, { sessionId: created.sessionId })
            .then(() => {
                closeFinished = true;
            });

        await Bun.sleep(15);
        expect(closeFinished).toBe(false);
        expect(rebootSdkManager.verifyAgentToken(agentToken)).toBeNull();
        expect(rebootSdkManager.getPendingRequestCounts()).toEqual({});

        releaseClose();
        await closePromise;
        expect(closeFinished).toBe(true);
        expect(resumedInst.handle.closed).toBe(true);
        expect((await store.getTask(task.id))?.sessions).toEqual([]);
        expect(await store.readSdkSessionEvents(task.id, created.sessionId)).toEqual([]);
        expect(
            broadcasts.some(
                (ev) =>
                    ev.type === MSG.SESSION_EXITED &&
                    (ev.payload as { sessionId?: string }).sessionId === created.sessionId,
            ),
        ).toBe(true);
    });

    test("driver exit during suspended owner write on SESSION_RESUME keeps interrupted ref visible across task, project, and master owners and preserves .sdk.jsonl", async () => {
        const task = await store.createTask({ projectId, title: "Suspend task", description: "" });

        const makeInterrupted = (id: string): SessionRef => ({
            id,
            type: "claude",
            mode: "sdk",
            label: `Interrupted ${id}`,
            createdAt: "2026-12-11T09:00:00.000Z",
            instance: config.instanceId,
            bootId: "old-boot",
            state: "interrupted",
            nativeSessionId: `native-${id}`,
            cwd: projectPath,
            agentOptions: { type: "claude", model: "sonnet" },
        });

        // 1) Task owner
        const taskSessId = "sdk-task-resume";
        await store.updateTask(task.id, { sessions: [makeInterrupted(taskSessId)] });
        await store.appendSdkSessionEvents(task.id, taskSessId, [
            JSON.stringify({
                v: 1,
                timestamp: "2026-12-11T09:00:00.000Z",
                event: {
                    type: "turn.started",
                    turnId: "t0",
                    startedAt: "2026-12-11T09:00:00.000Z",
                },
            }),
        ]);

        const origUpdateTask = store.updateTask.bind(store);
        let releaseTaskWrite!: () => void;
        let taskWriteEntered!: () => void;
        const taskWriteStarted = new Promise<void>((r) => (taskWriteEntered = r));
        let interceptTaskOnce = true;
        store.updateTask = async (id, updates) => {
            const res = await origUpdateTask(id, updates);
            if (id === task.id && interceptTaskOnce) {
                interceptTaskOnce = false;
                taskWriteEntered();
                await new Promise<void>((r) => (releaseTaskWrite = r));
            }
            return res;
        };

        const taskResumePromise = router.handle(
            MSG.SESSION_RESUME,
            { sessionId: taskSessId },
            { clientId: "m1", principal: "mobile", mobileSessionId: "mob-1" },
        );
        await taskWriteStarted;
        // During suspended write: TASK_LIST must project the original interrupted ref, NOT tentative live!
        const listDuringTaskWrite = (await router.handle(MSG.TASK_LIST, {})) as { tasks: Task[] };
        const tRef = listDuringTaskWrite.tasks.find((t) => t.id === task.id)?.sessions[0];
        expect(tRef?.state).toBe("interrupted");

        // Driver exits while owner write is suspended (pairing STILL active!)
        driver.last().callbacks.onExit(1);
        releaseTaskWrite();
        await expectRejects(taskResumePromise, "exited before session was published");
        await queue.drain();
        // Original interrupted ref restored and .sdk.jsonl preserved!
        expect((await store.getTask(task.id))?.sessions[0]?.state).toBe("interrupted");
        expect(await store.readSdkSessionEvents(task.id, taskSessId)).toHaveLength(1);
        store.updateTask = origUpdateTask;

        // 2) Project owner
        const projSessId = "sdk-proj-resume";
        await store.updateProject(projectId, { sessions: [makeInterrupted(projSessId)] });
        await store.appendSdkSessionEvents(projectId, projSessId, [
            JSON.stringify({
                v: 1,
                timestamp: "2026-12-11T09:00:00.000Z",
                event: {
                    type: "turn.started",
                    turnId: "t0",
                    startedAt: "2026-12-11T09:00:00.000Z",
                },
            }),
        ]);

        const origUpdateProject = store.updateProject.bind(store);
        let releaseProjWrite!: () => void;
        let projWriteEntered!: () => void;
        const projWriteStarted = new Promise<void>((r) => (projWriteEntered = r));
        let interceptProjOnce = true;
        store.updateProject = async (id, updates) => {
            const res = await origUpdateProject(id, updates);
            if (id === projectId && interceptProjOnce) {
                interceptProjOnce = false;
                projWriteEntered();
                await new Promise<void>((r) => (releaseProjWrite = r));
            }
            return res;
        };

        const projResumePromise = router.handle(
            MSG.SESSION_RESUME,
            { sessionId: projSessId },
            { clientId: "m1", principal: "mobile", mobileSessionId: "mob-1" },
        );
        await projWriteStarted;
        const projListDuring = (await router.handle(MSG.PROJECT_LIST, {})) as {
            projects: Array<{ id: string; sessions: SessionRef[] }>;
        };
        expect(projListDuring.projects.find((p) => p.id === projectId)?.sessions[0]?.state).toBe(
            "interrupted",
        );

        driver.last().callbacks.onExit(1);
        releaseProjWrite();
        await expectRejects(projResumePromise, "exited before session was published");
        await queue.drain();
        expect((await store.getProject(projectId))?.sessions[0]?.state).toBe("interrupted");
        expect(await store.readSdkSessionEvents(projectId, projSessId)).toHaveLength(1);
        store.updateProject = origUpdateProject;

        // 3) Master owner: MASTER_SESSIONS_LIST, closing another Master session, AND launching another Master CLI session
        // during the suspended write/rollback window MUST ALL emit the original interrupted ref — never tentative live!
        const masterSdkId = "sdk-master-resume";
        await store.addMasterSession(makeInterrupted(masterSdkId));
        await store.appendSdkSessionEvents("master", masterSdkId, [
            JSON.stringify({
                v: 1,
                timestamp: "2026-12-11T09:00:00.000Z",
                event: {
                    type: "turn.started",
                    turnId: "t0",
                    startedAt: "2026-12-11T09:00:00.000Z",
                },
            }),
        ]);
        const otherMasterCli = (await router.handle(MSG.SESSION_CREATE, {
            master: true,
            type: "claude",
            mode: "cli",
        })) as SessionCreateResponse;

        const origUpdateMaster = store.updateMasterSession.bind(store);
        let releaseMasterWrite!: () => void;
        let masterWriteEntered!: () => void;
        const masterWriteStarted = new Promise<void>((r) => (masterWriteEntered = r));
        let interceptMasterOnce = true;
        store.updateMasterSession = async (id, updates) => {
            await origUpdateMaster(id, updates);
            if (id === masterSdkId && interceptMasterOnce) {
                interceptMasterOnce = false;
                masterWriteEntered();
                await new Promise<void>((r) => (releaseMasterWrite = r));
            }
        };

        broadcasts.length = 0;
        const masterResumePromise = router.handle(MSG.SESSION_RESUME, { sessionId: masterSdkId });
        await masterWriteStarted;

        // (a) MASTER_SESSIONS_LIST during suspended write
        const masterListDuring = (await router.handle(MSG.MASTER_SESSIONS_LIST, {})) as {
            sessions: SessionRef[];
        };
        expect(masterListDuring.sessions.find((s) => s.id === masterSdkId)?.state).toBe(
            "interrupted",
        );

        // (b) Closing another Master session via MSG.SESSION_CLOSE during suspended write
        await router.handle(MSG.SESSION_CLOSE, { sessionId: otherMasterCli.sessionId });

        // (c) Launching another Master CLI session during suspended write
        await router.handle(MSG.SESSION_CREATE, { master: true, type: "claude", mode: "cli" });

        // Assert EVERY MASTER_SESSIONS_LIST broadcast emitted during the suspended window showed "interrupted"
        const masterBroadcasts = broadcasts.filter((e) => e.type === MSG.MASTER_SESSIONS_LIST);
        expect(masterBroadcasts.length).toBeGreaterThanOrEqual(2);
        for (const ev of masterBroadcasts) {
            const sessions = (ev.payload as { sessions: SessionRef[] }).sessions;
            const ref = sessions.find((s) => s.id === masterSdkId);
            expect(ref?.state).toBe("interrupted");
        }

        // Driver exits before publish -> rollback restores interrupted ref and preserves .sdk.jsonl
        driver.last().callbacks.onExit(1);
        releaseMasterWrite();
        await expectRejects(masterResumePromise, "exited before session was published");
        await queue.drain();
        expect(store.getMasterSessions().find((s) => s.id === masterSdkId)?.state).toBe(
            "interrupted",
        );
        expect(await store.readSdkSessionEvents("master", masterSdkId)).toHaveLength(1);
        store.updateMasterSession = origUpdateMaster;
    });

    /** The real HTTP API over this harness, with the master token `M…M` and live session tokens. */
    async function startApi() {
        const apiRouter = new ApiRouter();
        registerApiRoutes({
            branches: createBranchService({ taskStore: store }),
            apiRouter,
            taskStore: store,
            ptyManager: ptyManager as unknown as PtyManager,
            broadcast: () => {},
            settingsStore,
            flowStore: {
                getActions: async () => [
                    { id: "review", name: "Review", sessionType: "claude", prompt: "Review it" },
                ],
            } as never,
            flowRunner: {} as never,
            gitService: {} as never,
            agents: [
                { type: "claude", available: true, path: "claude", version: "1" },
                { type: "pi", available: true, path: "pi", version: "1" },
            ],
            sessionLifecycle: lifecycle,
            schedulerService: {} as never,
            trayStateTracker: tray,
            notificationStore: {} as never,
            browserTabService: { closeForOwner: async () => {} } as never,
            cdpGateway: {
                open: () => {},
                message: () => {},
                close: () => {},
                versionJson: async () => ({}),
                listJson: async () => [],
            },
            cdpKeyFor: () => "k",
            scheduleStore: {} as never,
            shells: [],
            systemShellPath: null,
            runtimes: [],
            editors: [],
            generateScheduleName: async () => "n",
            remoteAgentService: {} as never,
            isSendingHeld: () => sdkManager.isSendingHeld(),
        });

        const wsRouter = new Router();
        const server = createServer(
            wsRouter,
            0,
            apiRouter,
            undefined,
            {
                token: "M".repeat(43),
                allowedOrigins: parseUiOrigins(undefined),
                verifyAgentToken: (t) => sdkManager.verifyAgentToken(t),
            },
            { instanceId: config.instanceId, backendUid: "uid-move" },
        );
        const started = await server.start();
        const call = (
            token: string,
            method: string,
            path: string,
            body?: unknown,
            headers: Record<string, string> = {},
        ) =>
            fetch(`http://127.0.0.1:${started.port}${path}`, {
                method,
                headers: {
                    Authorization: `Bearer ${token}`,
                    "Content-Type": "application/json",
                    ...headers,
                },
                ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
            });
        return { port: started.port, stop: started.stop, call };
    }

    describe("sessions started by an SDK session", () => {
        const MASTER = "M".repeat(43);
        let api: Awaited<ReturnType<typeof startApi>>;

        beforeEach(async () => {
            api = await startApi();
        });
        afterEach(() => api.stop());

        async function startParent(ctx?: ClientContext) {
            const task = await store.createTask({ projectId, title: "Parent", description: "" });
            const { sessionId } = (await router.handle(
                MSG.SESSION_CREATE,
                { taskId: task.id, type: "claude", mode: "sdk" },
                ctx,
            )) as SessionCreateResponse;
            reportMode("acceptEdits");
            return { task, sessionId, token: driver.last().ctx.env.TASKFLOW_API_TOKEN };
        }

        /** What the driver reports once the agent is up. */
        function reportMode(permissionMode: string) {
            driver.last().callbacks.onEvent({ type: "session.config", config: { permissionMode } });
        }

        async function startChild(token: string, body: Record<string, unknown> = { projectId }) {
            const res = await api.call(token, "POST", "/api/sessions", { type: "claude", ...body });
            expect(res.status).toBe(201);
            const { sessionId } = (await res.json()) as { sessionId: string };
            reportMode("acceptEdits");
            return { sessionId, token: driver.last().ctx.env.TASKFLOW_API_TOKEN };
        }

        async function until(done: () => boolean) {
            for (let i = 0; i < 100 && !done(); i++) await Bun.sleep(20);
            expect(done()).toBe(true);
        }

        test("start as SDK sessions by default, with a token of their own", async () => {
            const parent = await startParent();
            const child = await startChild(parent.token, { projectId, prompt: "next step" });

            expect(sdkManager.has(child.sessionId)).toBe(true);
            expect(ptyManager.has(child.sessionId)).toBe(false);
            expect(driver.last().handle.prompts).toEqual(["next step"]);
            expect(child.token).not.toBe(parent.token);
            expect(child.token).not.toBe("master-token-secret");

            const sibling = await store.createTask({ projectId, title: "Other", description: "" });
            await startChild(parent.token, { taskId: sibling.id });
            expect((await api.call(parent.token, "GET", "/api/agents")).status).toBe(200);
        });

        test("say so when they start only after a restart, and only to the chat that starts them", async () => {
            const parent = await startParent();
            const start = async (token: string, mode = "sdk") => {
                const body = { projectId, type: "claude", mode, prompt: "next step" };
                const res = await api.call(token, "POST", "/api/sessions", body);
                expect(res.status).toBe(201);
                return (await res.json()) as { sessionId: string; notice?: string };
            };
            expect((await start(parent.token)).notice).toBeUndefined();

            sdkManager.setSendingHeld(true);
            expect((await start(parent.token)).notice).toBe(
                "Taskflow is about to restart. The new chat starts afterwards. End your turn now instead of waiting for it.",
            );
            expect(driver.last().handle.prompts).toEqual([]);
            expect((await start(MASTER)).notice).toBeUndefined();
            // It starts at once.
            expect((await start(parent.token, "cli")).notice).toBeUndefined();
        });

        test("start as CLI sessions when asked", async () => {
            const parent = await startParent();
            const started = driver.instances.length;
            const res = await api.call(parent.token, "POST", "/api/sessions", {
                projectId,
                type: "claude",
                mode: "cli",
            });

            expect(res.status).toBe(201);
            const { sessionId } = (await res.json()) as { sessionId: string };
            expect(ptyManager.has(sessionId)).toBe(true);
            expect(driver.instances.length).toBe(started);
        });

        test("use the access and effort from Settings, not the parent's", async () => {
            const parent = await startParent();
            const settings = await settingsStore.get();
            await settingsStore.update({
                claude: {
                    ...settings.claude,
                    permissionMode: "bypassPermissions",
                    defaultEffort: "high",
                },
            });

            await startChild(parent.token);
            expect(driver.last().ctx.agentOptions).toMatchObject({
                permissionMode: "bypassPermissions",
                effort: "high",
            });
        });

        test("can be asked for with more access than Settings and the parent have", async () => {
            const settings = await settingsStore.get();
            await settingsStore.update({
                claude: { ...settings.claude, permissionMode: "manual" },
            });
            const parent = await startParent();
            await startChild(parent.token, {
                projectId,
                agentOptions: { type: "claude", permissionMode: "bypassPermissions" },
            });
            expect(driver.last().ctx.agentOptions).toMatchObject({
                permissionMode: "bypassPermissions",
            });
        });

        test("may be in another project, also when a phone started the parent", async () => {
            const otherPath = join(tempDir, "other");
            await mkdir(otherPath, { recursive: true });
            const other = await store.addProject({ name: "other", path: otherPath });
            await store.updateProject(other.id, { hidden: true });
            const fromPhone = { clientId: "c1", principal: "mobile", mobileSessionId: "mob-1" };
            for (const ctx of [undefined, fromPhone as ClientContext]) {
                const parent = await startParent(ctx);
                const child = await startChild(parent.token, { projectId: other.id });
                expect(sdkManager.has(child.sessionId)).toBe(true);
            }
        });

        test("may be started by a startup hook, before the parent is live", async () => {
            const statuses: number[] = [];
            driver.beforeStart = async (ctx) => {
                driver.beforeStart = null;
                const res = await api.call(ctx.env.TASKFLOW_API_TOKEN, "POST", "/api/sessions", {
                    projectId,
                    type: "claude",
                });
                statuses.push(res.status);
            };
            await startParent();
            expect(statuses).toEqual([201]);
        });

        test("may be started from the master workspace", async () => {
            await router.handle(MSG.SESSION_CREATE, { master: true, type: "claude", mode: "sdk" });
            await startChild(driver.last().ctx.env.TASKFLOW_API_TOKEN);
        });

        test("name an agent without SDK mode in a 400", async () => {
            const parent = await startParent();
            const res = await api.call(parent.token, "POST", "/api/sessions", {
                projectId,
                type: "pi",
            });
            expect(res.status).toBe(400);
        });

        test("can be checked and closed by any SDK session, but not without a token", async () => {
            const parent = await startParent();
            const child = await startChild(parent.token);
            const stranger = await startParent();
            const path = `/api/sessions/${child.sessionId}`;

            expect((await api.call("nobody", "GET", `${path}/status`)).status).toBe(401);
            expect((await api.call("nobody", "POST", `${path}/done`)).status).toBe(401);
            expect(sdkManager.has(child.sessionId)).toBe(true);

            expect((await api.call(stranger.token, "GET", `${path}/status`)).status).toBe(200);
            expect((await api.call(stranger.token, "POST", `${path}/done`)).status).toBe(200);
            expect(sdkManager.has(child.sessionId)).toBe(false);
        });

        test("outlive a parent that closes itself, and the parent gets its answer first", async () => {
            const parent = await startParent();
            const child = await startChild(parent.token);

            const res = await api.call(
                parent.token,
                "POST",
                `/api/sessions/${parent.sessionId}/done`,
            );
            expect(res.status).toBe(200);
            await until(() => !sdkManager.has(parent.sessionId));
            expect(sdkManager.has(child.sessionId)).toBe(true);
            expect(
                (await api.call(child.token, "GET", `/api/sessions/${child.sessionId}/status`))
                    .status,
            ).toBe(200);
        });

        test("lose their access with the phone that started the chain", async () => {
            const parent = await startParent({
                clientId: "c1",
                principal: "mobile",
                mobileSessionId: "mob-1",
            });
            const child = await startChild(parent.token);
            const grandchild = await startChild(child.token);
            // The link has to survive the parent.
            await router.handle(MSG.SESSION_CLOSE, { sessionId: parent.sessionId });
            const local = await startParent();

            sdkManager.revokeAgentTokensForMobileSession("mob-1");

            expect(sdkManager.verifyAgentToken(child.token)).toBeNull();
            expect(sdkManager.verifyAgentToken(grandchild.token)).toBeNull();
            expect(sdkManager.verifyAgentToken(local.token)).not.toBeNull();
        });

        test("keep the parent's phone when they are resumed, not only started", async () => {
            const parent = await startParent({
                clientId: "c1",
                principal: "mobile",
                mobileSessionId: "mob-1",
            });
            const task = await store.createTask({ projectId, title: "Old", description: "" });
            await store.updateTask(task.id, {
                sessions: [
                    {
                        id: "interrupted-1",
                        type: "claude",
                        mode: "sdk",
                        label: "Old",
                        createdAt: "2026-12-22T09:00:00.000Z",
                        instance: config.instanceId,
                        bootId: "old-boot",
                        state: "interrupted",
                        nativeSessionId: "native-1",
                        cwd: projectPath,
                        agentOptions: { type: "claude" },
                    },
                ],
            });

            const res = await api.call(parent.token, "POST", "/api/sessions/interrupted-1/resume");
            expect(res.status).toBe(200);
            const token = driver.last().ctx.env.TASKFLOW_API_TOKEN;
            expect(sdkManager.verifyAgentToken(token)?.sessionId).toBe("interrupted-1");

            sdkManager.revokeAgentTokensForMobileSession("mob-1");
            expect(sdkManager.verifyAgentToken(token)).toBeNull();
        });

        test("don't start as CLI sessions when the phone loses its pairing on the way", async () => {
            const parent = await startParent({
                clientId: "c1",
                principal: "mobile",
                mobileSessionId: "mob-1",
            });
            // Registered after the first pairing check, right before the terminal starts.
            const register = tray.registerSession.bind(tray);
            tray.registerSession = (...args) => {
                activeMobileSessions.delete("mob-1");
                register(...args);
            };

            const res = await api.call(parent.token, "POST", "/api/sessions", {
                projectId,
                type: "claude",
                mode: "cli",
            });
            expect(res.ok).toBe(false);
            expect(ptyManager.list()).toEqual([]);
        });

        test("are not started for a phone that lost its pairing", async () => {
            const parent = await startParent({
                clientId: "c1",
                principal: "mobile",
                mobileSessionId: "mob-1",
            });
            activeMobileSessions.delete("mob-1");
            const started = driver.instances.length;

            const res = await api.call(parent.token, "POST", "/api/sessions", {
                projectId,
                type: "claude",
            });
            expect(res.ok).toBe(false);
            expect(driver.instances.length).toBe(started);
        });

        test("stop starting when the phone loses its pairing on the way", async () => {
            const parent = await startParent({
                clientId: "c1",
                principal: "mobile",
                mobileSessionId: "mob-1",
            });
            driver.beforeStart = async () => {
                activeMobileSessions.delete("mob-1");
            };

            const res = await api.call(parent.token, "POST", "/api/sessions", {
                projectId,
                type: "claude",
                prompt: "next step",
            });
            expect(res.ok).toBe(false);
            expect(driver.last().handle.prompts).toEqual([]);
            expect((await store.getProject(projectId))?.sessions).toEqual([]);
        });

        test("don't get their first prompt once the phone lost its pairing", async () => {
            const parent = await startParent({
                clientId: "c1",
                principal: "mobile",
                mobileSessionId: "mob-1",
            });
            // The first project update is the one that publishes the child.
            broadcasts.push = (...events) => {
                if (events.some((ev) => ev.type === MSG.PROJECT_UPDATED)) {
                    activeMobileSessions.delete("mob-1");
                }
                return Array.prototype.push.apply(broadcasts, events);
            };

            await startChild(parent.token, { projectId, prompt: "next step" });
            expect(activeMobileSessions.has("mob-1")).toBe(false);
            expect(driver.last().handle.prompts).toEqual([]);
        });

        test("are refused for a task id that is a path to another file", async () => {
            const parent = await startParent();
            const planted = join(projectPath, "planted");
            const taskId = relative(join(tempDir, "tasks"), planted);
            await writeFile(`${planted}.json`, JSON.stringify({ ...parent.task, id: taskId }));
            expect((await store.getTask(taskId))?.projectId).toBe(projectId);
            const started = driver.instances.length;

            const res = await api.call(parent.token, "POST", "/api/sessions", {
                taskId,
                type: "claude",
            });
            expect(res.status).toBe(400);
            expect(driver.instances.length).toBe(started);
        });

        test("stay open when the parent loses its token while the close waits", async () => {
            const parent = await startParent();
            const child = await startChild(parent.token);
            let release!: () => void;
            const gate = new Promise<void>((resolve) => {
                release = resolve;
            });
            void queue.run(child.sessionId, () => gate);
            const close = lifecycle.closeClientSession;
            let waiting = false;
            lifecycle.closeClientSession = (...args) => {
                const closing = close(...args);
                waiting = true;
                return closing;
            };

            const closing = api.call(parent.token, "POST", `/api/sessions/${child.sessionId}/done`);
            await until(() => waiting);
            sdkManager.revokeAgentToken(parent.sessionId);
            release();

            expect((await closing).status).toBe(403);
            expect(sdkManager.has(child.sessionId)).toBe(true);
            expect(sdkManager.isClosing(child.sessionId)).toBe(false);
        });

        describe("copy the notification setting", () => {
            const settingOf = async (id: string) =>
                (await lifecycle.findChat(id))?.ref.notifications;
            const START = "/api/sessions";
            const RUN = "/api/flow-actions/review/run";

            /** `from`: the session named in the header, as the CLI sends it. */
            async function start(
                token: string,
                { path = START, mode = "sdk", from }: Record<string, string | undefined> = {},
            ) {
                const body = { projectId, type: "claude", mode };
                const headers: Record<string, string> = from
                    ? { "X-Taskflow-Session-Id": from }
                    : {};
                const res = await api.call(token, "POST", path, body, headers);
                expect(res.status).toBe(201);
                return ((await res.json()) as { sessionId: string }).sessionId;
            }

            for (const path of [START, RUN]) {
                test(`of the SDK chat that starts them (${path})`, async () => {
                    const parent = await startParent();
                    expect(await settingOf(await start(parent.token, { path }))).toBeUndefined();
                    for (const value of ["on", "off"] as const) {
                        await lifecycle.setSessionNotifications(parent.sessionId, value);
                        expect(await settingOf(await start(parent.token, { path }))).toBe(value);
                    }
                });

                test(`of the terminal session in the header (${path})`, async () => {
                    const terminal = await start(MASTER, { mode: "cli" });
                    await lifecycle.setSessionNotifications(terminal, "on");
                    expect(await settingOf(await start(MASTER, { path, from: terminal }))).toBe(
                        "on",
                    );
                    for (const from of [undefined, "unknown"]) {
                        expect(
                            await settingOf(await start(MASTER, { path, from })),
                        ).toBeUndefined();
                    }
                });

                test(`of the caller, whatever session an SDK agent names (${path})`, async () => {
                    const parent = await startParent();
                    const stranger = await startParent();
                    await lifecycle.setSessionNotifications(parent.sessionId, "on");
                    await lifecycle.setSessionNotifications(stranger.sessionId, "off");
                    const from = stranger.sessionId;
                    expect(await settingOf(await start(parent.token, { path, from }))).toBe("on");
                });
            }

            test("along a chain of SDK, terminal and SDK", async () => {
                const parent = await startParent();
                await lifecycle.setSessionNotifications(parent.sessionId, "on");
                const terminal = await start(parent.token, { mode: "cli" });
                const last = await start(MASTER, { from: terminal });
                expect(await settingOf(terminal)).toBe("on");
                expect(await settingOf(last)).toBe("on");
            });

            test("only once: a later change stays with the chat that starts them", async () => {
                const parent = await startParent();
                await lifecycle.setSessionNotifications(parent.sessionId, "on");
                const child = await start(parent.token);
                await lifecycle.setSessionNotifications(parent.sessionId, "off");
                expect(await settingOf(child)).toBe("on");
            });

            test("of a chat that is itself still starting", async () => {
                const parent = await startParent();
                await lifecycle.setSessionNotifications(parent.sessionId, "on");
                const children: string[] = [];
                driver.beforeStart = async (ctx) => {
                    driver.beforeStart = null;
                    children.push(await start(ctx.env.TASKFLOW_API_TOKEN));
                };
                await start(parent.token);
                expect(children).toHaveLength(1);
                expect(await settingOf(children[0])).toBe("on");
            });

            test("but not when the owner, a flow or a schedule starts them", async () => {
                const parent = await startParent();
                await lifecycle.setSessionNotifications(parent.sessionId, "on");
                const { sessionId } = (await router.handle(MSG.SESSION_CREATE, {
                    projectId,
                    type: "claude",
                    mode: "sdk",
                })) as SessionCreateResponse;
                const scheduled = { owner: { projectId }, type: "claude" } as const;
                const ids = [
                    sessionId,
                    await lifecycle.createSession(scheduled),
                    await lifecycle.createSession({
                        ...scheduled,
                        flow: { flowId: "f1", actionEntryId: "a1" },
                    }),
                ];
                for (const id of ids) expect(await settingOf(id)).toBeUndefined();
            });
        });

        test("the app's own token still defaults to CLI and can close an SDK session", async () => {
            const parent = await startParent();
            const res = await api.call(MASTER, "POST", `/api/sessions/${parent.sessionId}/done`);
            expect(res.status).toBe(200);
            expect(sdkManager.has(parent.sessionId)).toBe(false);
        });
    });

    test("a resumed Claude chat's driver is told whether the chat had a turn", async () => {
        const start = async (withTurn: boolean) => {
            const task = await store.createTask({ projectId, title: "Chat", description: "" });
            const id = await lifecycle.createSession({
                owner: { taskId: task.id },
                type: "claude",
                mode: "sdk",
            });
            if (withTurn) {
                driver.last().callbacks.onEvent({
                    type: "turn.started",
                    turnId: "t1",
                    startedAt: new Date().toISOString(),
                });
            }
            return id;
        };
        const unused = await start(false);
        const used = await start(true);
        await lifecycle.prepareForShutdown();

        const rebooted = await createSdkSessionHarness("unused", { tempDir });
        for (const [id, hadTurn] of [
            [unused, false],
            [used, true],
        ] as const) {
            await rebooted.lifecycle.resumeSession(id);
            const { ctx } = rebooted.driver.last();
            expect(ctx.resumeNativeSessionId).toBe(id);
            expect(ctx.resumeHasPriorTurns).toBe(hadTurn);
        }
        await rebooted.sdkManager.stopAllSessions();
    });

    test("a chat resumed before the one that started it can be given back to it", async () => {
        const task = await store.createTask({ projectId, title: "Chain", description: "" });
        const start = (startedBySessionId?: string) =>
            lifecycle.createSession({
                owner: { taskId: task.id },
                type: "claude",
                mode: "sdk",
                startedBySessionId,
            });
        const parent = await start();
        const child = await start(parent);
        expect(sdkManager.getStartedBy(child)).toBe(parent);
        expect(sdkManager.getStartedBy(parent)).toBeNull();
        await lifecycle.prepareForShutdown();

        const rebooted = await createSdkSessionHarness("chain", { tempDir });
        await rebooted.lifecycle.resumeSession(child);
        expect(rebooted.sdkManager.getStartedBy(child)).toBeNull();
        rebooted.sdkManager.restoreStartedBy(child, parent);
        await rebooted.lifecycle.resumeSession(parent);
        expect(rebooted.sdkManager.getStartedBy(child)).toBe(parent);
        expect(rebooted.sdkManager.getStartedBy(parent)).toBeNull();
        await rebooted.sdkManager.stopAllSessions();
    });

    test("a chat whose agent exits while a shutdown waits for a launch stays, with its message", async () => {
        const task = await store.createTask({ projectId, title: "Exit", description: "" });
        const sessionId = await lifecycle.createSession({
            owner: { taskId: task.id },
            type: "claude",
            mode: "sdk",
        });
        const { handle, callbacks } = driver.last();
        const reply = deferred();
        handle.promptGate = reply.promise;
        const send = sdkManager.sendPrompt(sessionId, "unconfirmed").catch((err: unknown) => err);

        const shutdown = lifecycle.prepareForShutdown();
        callbacks.onExit(1);
        reply.reject(new Error("process gone"));
        await Promise.all([shutdown, send]);
        const [ref] = (await store.getTask(task.id))?.sessions ?? [];
        expect(ref).toMatchObject({ id: sessionId, state: "interrupted" });
        const records = await store.readSdkSessionEvents(task.id, sessionId);
        expect(records.at(-1)).toContain('"unconfirmed"');
    });

    describe("a chat created while sending is held", () => {
        /** Queue checkpoints wait for the gate; false makes them fail. */
        function gateQueueWrites() {
            const append = store.appendSdkSessionEvents.bind(store);
            const reached = deferred();
            const gate = Promise.withResolvers<boolean>();
            store.appendSdkSessionEvents = async (ownerId, sessionId, lines) => {
                if (lines.some((line) => line.includes('"queue.checkpoint"'))) {
                    reached.resolve();
                    if (!(await gate.promise)) throw new Error("disk full");
                }
                await append(ownerId, sessionId, lines);
            };
            return { reached: reached.promise, finish: gate.resolve };
        }

        test("is reported as created only once its first prompt is saved", async () => {
            const task = await store.createTask({ projectId, title: "Held", description: "" });
            sdkManager.setSendingHeld(true);
            const writes = gateQueueWrites();
            let created: string | null = null;
            const creating = lifecycle
                .createSession({
                    owner: { taskId: task.id },
                    type: "claude",
                    mode: "sdk",
                    prompt: "first",
                })
                .then((id) => (created = id));
            await writes.reached;
            await Bun.sleep(5);
            expect(created).toBeNull();
            writes.finish(true);
            const sessionId = await creating;
            expect(driver.last().handle.prompts).toEqual([]);
            expect((await store.getTask(task.id))?.sessions.map((s) => s.id)).toEqual([sessionId]);

            sdkManager.setSendingHeld(false);
            for (let i = 0; i < 200 && driver.last().handle.prompts.length === 0; i += 1) {
                await Bun.sleep(5);
            }
            expect(driver.last().handle.prompts).toEqual(["first"]);
        });

        test("fails and leaves nothing behind when its first prompt can't be saved", async () => {
            const task = await store.createTask({ projectId, title: "Held", description: "" });
            sdkManager.setSendingHeld(true);
            gateQueueWrites().finish(false);
            await expectRejects(
                lifecycle.createSession({
                    owner: { taskId: task.id },
                    type: "claude",
                    mode: "sdk",
                    prompt: "first",
                }),
                "disk full",
            );
            expect((await store.getTask(task.id))?.sessions).toEqual([]);
            expect(sdkManager.listActivity()).toEqual([]);
            expect(driver.last().handle.closed).toBe(true);
        });

        test("fails when the agent exits before its first prompt is saved", async () => {
            const task = await store.createTask({ projectId, title: "Held", description: "" });
            sdkManager.setSendingHeld(true);
            const writes = gateQueueWrites();
            const creating = lifecycle.createSession({
                owner: { taskId: task.id },
                type: "claude",
                mode: "sdk",
                prompt: "first",
            });
            await writes.reached;
            driver.last().callbacks.onExit(1);
            writes.finish(true);
            await expectRejects(creating, "exited before its first message was saved");
            await queue.drain();
            expect((await store.getTask(task.id))?.sessions).toEqual([]);
        });

        test("doesn't wait for the driver when sending isn't held", async () => {
            const task = await store.createTask({ projectId, title: "Normal", description: "" });
            const reply = deferred();
            driver.configureHandle = (handle) => {
                handle.promptGate = reply.promise;
            };
            await lifecycle.createSession({
                owner: { taskId: task.id },
                type: "claude",
                mode: "sdk",
                prompt: "first",
            });
            expect(driver.last().handle.prompts).toEqual(["first"]);
            reply.resolve();
        });
    });

    test("moving SDK session updates GET /api/sessions/:id/owner and task-log access", async () => {
        const taskA = await store.createTask({ projectId, title: "Task A", description: "" });
        const taskB = await store.createTask({ projectId, title: "Task B", description: "" });

        const started = await startApi();
        try {
            const created = (await router.handle(MSG.SESSION_CREATE, {
                taskId: taskA.id,
                type: "claude",
                mode: "sdk",
            })) as SessionCreateResponse;
            const agentToken = driver.last().ctx.env.TASKFLOW_API_TOKEN;
            const headers = {
                Authorization: `Bearer ${agentToken}`,
                "Content-Type": "application/json",
            };

            // Move session from Task A to Task B
            await router.handle(MSG.SESSION_MOVE, {
                sessionId: created.sessionId,
                taskId: taskB.id,
            });

            const ownerRes = await fetch(
                `http://127.0.0.1:${started.port}/api/sessions/${created.sessionId}/owner`,
                { headers },
            );
            expect(ownerRes.status).toBe(200);
            expect(await ownerRes.json()).toEqual({ taskId: taskB.id, projectId });

            // The token follows no owner: both task logs stay open to it
            expect(
                (
                    await fetch(`http://127.0.0.1:${started.port}/api/tasks/${taskB.id}/log`, {
                        method: "POST",
                        headers,
                        body: JSON.stringify({ type: "info", message: "logged to B" }),
                    })
                ).status,
            ).toBe(201);
            expect(
                (
                    await fetch(`http://127.0.0.1:${started.port}/api/tasks/${taskA.id}/log`, {
                        method: "POST",
                        headers,
                        body: JSON.stringify({ type: "info", message: "logged to A" }),
                    })
                ).status,
            ).toBe(201);

            // HTTP POST /api/sessions defaults to CLI mode even when SDK driver exists
            const httpCreate = await fetch(`http://127.0.0.1:${started.port}/api/sessions`, {
                method: "POST",
                headers: {
                    Authorization: `Bearer ${"M".repeat(43)}`,
                    "Content-Type": "application/json",
                },
                body: JSON.stringify({ taskId: taskA.id, type: "claude" }),
            });
            expect(httpCreate.status).toBe(201);
            const { sessionId: httpSid } = (await httpCreate.json()) as { sessionId: string };
            expect(ptyManager.has(httpSid)).toBe(true);
            expect(sdkManager.has(httpSid)).toBe(false);
        } finally {
            started.stop();
        }
    });

    test("concurrency: moveSession racing TASK_ARCHIVE and PROJECT_REMOVE never deadlocks, and removal fence cleans up committed + in-flight launches", async () => {
        const taskA = await store.createTask({ projectId, title: "Race A", description: "" });
        const taskB = await store.createTask({ projectId, title: "Race B", description: "" });

        const s1 = (await router.handle(MSG.SESSION_CREATE, {
            taskId: taskA.id,
            type: "claude",
            mode: "sdk",
        })) as SessionCreateResponse;
        const h1 = driver.last().handle;

        // Race moveSession (A -> B) against TASK_ARCHIVE(A)
        const [moveOutcome, archiveOutcome] = await Promise.allSettled([
            router.handle(MSG.SESSION_MOVE, { sessionId: s1.sessionId, taskId: taskB.id }),
            router.handle(MSG.TASK_ARCHIVE, { id: taskA.id }),
        ]);
        expect(archiveOutcome.status).toBe("fulfilled");
        // Either move happened before archive (session now live in B) or archive fenced first (move rejected & h1 stopped).
        if (moveOutcome.status === "rejected") {
            expect(h1.closed).toBe(true);
        } else {
            expect(
                (await store.getTask(taskB.id))?.sessions.some((s) => s.id === s1.sessionId),
            ).toBe(true);
        }

        // Test (a) committed ref stopped AND (b) in-flight async launch cancelled/cleaned on PROJECT_REMOVE
        const taskC = await store.createTask({ projectId, title: "InFlight", description: "" });
        await router.handle(MSG.SESSION_CREATE, {
            taskId: taskC.id,
            type: "claude",
            mode: "sdk",
        });
        const committedHandle = driver.last().handle;

        let releaseInFlightStart!: () => void;
        let inFlightEntered!: () => void;
        const inFlightEnteredPromise = new Promise<void>((r) => (inFlightEntered = r));
        driver.beforeStart = async () => {
            inFlightEntered();
            await new Promise<void>((r) => (releaseInFlightStart = r));
        };

        const inFlightCreateError = router
            .handle(MSG.SESSION_CREATE, {
                taskId: taskC.id,
                type: "claude",
                mode: "sdk",
            })
            .then(
                () => null,
                (err: unknown) => err,
            );
        await inFlightEnteredPromise;
        driver.beforeStart = null;

        // Start desktop MSG.PROJECT_REMOVE while the second launch is still spawning!
        const removePromise = router.handle(MSG.PROJECT_REMOVE, { id: projectId });
        await Bun.sleep(15);
        releaseInFlightStart();

        const launchErr = await inFlightCreateError;
        expect(launchErr).toBeInstanceOf(Error);
        expect((launchErr as Error).message).toContain("cancelled");
        await removePromise;

        expect(committedHandle.closed).toBe(true);
        expect(sdkManager.activeSessionCount()).toBe(0);
        expect(await store.getProject(projectId)).toBeNull();
    });

    test("defensive merge in drainOwnerSessionsForRemoval stops a controlled settled start handle's sessionId", async () => {
        const task = await store.createTask({ projectId, title: "Settled merge", description: "" });
        const created = (await router.handle(MSG.SESSION_CREATE, {
            taskId: task.id,
            type: "claude",
            mode: "sdk",
        })) as SessionCreateResponse;
        const handle = driver.last().handle;

        // Remove persisted ref to simulate a start whose sessionId was NOT in the persisted snapshot
        // yet settled during drain and reported settledSessionId on its InFlightLaunch handle.
        await store.updateTask(task.id, { sessions: [] });

        let resolveDone!: () => void;
        const done = new Promise<void>((r) => (resolveDone = r));
        const controlledHandle: InFlightLaunch = {
            sessionId: "placeholder-id",
            ownerKey: `task:${task.id}`,
            cancelled: false,
            cancel() {
                controlledHandle.cancelled = true;
                controlledHandle.settledSessionId = created.sessionId;
                resolveDone();
            },
            done,
            resolveDone,
        };

        const releaseFence = await lifecycle.drainOwnerSessionsForRemoval(
            [`task:${task.id}`],
            [controlledHandle],
        );
        releaseFence();

        expect(handle.closed).toBe(true);
        expect(sdkManager.has(created.sessionId)).toBe(false);
    });

    test("DataDirMigrator busy check counts SDK sessions and POST /api/system/shutdown triggers graceful drain", async () => {
        const task = await store.createTask({ projectId, title: "Shutdown test", description: "" });
        const created = (await router.handle(MSG.SESSION_CREATE, {
            taskId: task.id,
            type: "claude",
            mode: "sdk",
        })) as SessionCreateResponse;
        const inst = driver.last();

        // Busy check reflects running SDK session
        expect(sdkManager.activeSessionCount()).toBe(1);

        // Active turn + open pending approval
        inst.callbacks.onEvent({
            type: "turn.started",
            turnId: "turn-shutdown",
            startedAt: "2026-12-11T10:00:00.000Z",
        });
        inst.callbacks.onEvent({
            type: "request.opened",
            request: {
                requestId: "req-shutdown",
                sessionId: created.sessionId,
                turnId: "turn-shutdown",
                kind: "approval",
                requestKind: "command",
                title: "Approve",
                createdAt: "2026-12-11T10:00:01.000Z",
                options: ["allow_once", "deny"],
            },
        });

        // Wire POST /api/system/shutdown on real HTTP server
        const masterToken = "S".repeat(43);
        let resolveShutdownDone!: () => void;
        const shutdownDone = new Promise<void>((r) => (resolveShutdownDone = r));

        const apiRouter = new ApiRouter();
        registerApiRoutes({
            branches: createBranchService({ taskStore: store }),
            apiRouter,
            taskStore: store,
            ptyManager: ptyManager as unknown as PtyManager,
            broadcast: () => {},
            settingsStore,
            flowStore: {} as never,
            flowRunner: {} as never,
            gitService: {} as never,
            agents: [],
            sessionLifecycle: lifecycle,
            schedulerService: {} as never,
            trayStateTracker: tray,
            notificationStore: {} as never,
            browserTabService: { closeForOwner: async () => {} } as never,
            cdpGateway: {
                open: () => {},
                message: () => {},
                close: () => {},
                versionJson: async () => ({}),
                listJson: async () => [],
            },
            cdpKeyFor: () => "k",
            scheduleStore: {} as never,
            shells: [],
            systemShellPath: null,
            runtimes: [],
            editors: [],
            generateScheduleName: async () => "n",
            remoteAgentService: {} as never,
            requestShutdown: () => {
                void lifecycle.prepareForShutdown().then(() => {
                    resolveShutdownDone();
                });
            },
        });

        const server = createServer(
            new Router(),
            0,
            apiRouter,
            undefined,
            {
                token: masterToken,
                allowedOrigins: parseUiOrigins(undefined),
                verifyAgentToken: (t) => sdkManager.verifyAgentToken(t),
            },
            { instanceId: config.instanceId, backendUid: "uid-shutdown" },
        );
        const started = await server.start();
        try {
            // Local principal triggers graceful shutdown and receives 202
            const shutdownRes = await fetch(
                `http://127.0.0.1:${started.port}/api/system/shutdown`,
                {
                    method: "POST",
                    headers: { Authorization: `Bearer ${masterToken}` },
                },
            );
            expect(shutdownRes.status).toBe(202);
            await shutdownDone;

            expect(inst.handle.closed).toBe(true);
            expect(sdkManager.activeSessionCount()).toBe(0);
            expect((await store.getTask(task.id))?.sessions[0]?.state).toBe("interrupted");
        } finally {
            started.stop();
        }
    });

    test("CLI terminal input stays synchronous and strictly ordered without async store scans", async () => {
        const task = await store.createTask({ projectId, title: "Input order", description: "" });
        const cli = (await router.handle(MSG.SESSION_CREATE, {
            taskId: task.id,
            type: "claude",
            mode: "cli",
        })) as SessionCreateResponse;

        const origListTasks = store.listTasks.bind(store);
        let calls = 0;
        store.listTasks = async (pid?: string) => {
            calls += 1;
            if (calls === 1) await Bun.sleep(40);
            return origListTasks(pid);
        };

        await Promise.all([
            router.handle(MSG.SESSION_INPUT, { sessionId: cli.sessionId, data: "a" }),
            router.handle(MSG.SESSION_INPUT, { sessionId: cli.sessionId, data: "b" }),
        ]);
        store.listTasks = origListTasks;
        expect(ptyManager.writes.map((w) => w.data)).toEqual(["a", "b"]);
        expect(calls).toBe(0);
    });

    test("project removal fences launches on tasks created while removal is draining, and early resume failure releases SDK reservation", async () => {
        // 1) Early resume failure releases SDK activeSessionCount reservation
        const pendingTask = await store.createTask({
            projectId,
            title: "Pending resume",
            description: "",
            worktree: { enabled: true, path: null, branch: "task/pending-res", pr: null },
        });
        await store.updateTask(pendingTask.id, {
            sessions: [
                {
                    id: "sdk-resume-early-fail",
                    type: "claude",
                    mode: "sdk",
                    label: "Claude SDK",
                    createdAt: "2026-12-11T09:00:00.000Z",
                    instance: config.instanceId,
                    bootId: "old-boot",
                    state: "interrupted",
                    nativeSessionId: "native-early",
                    cwd: projectPath,
                },
            ],
        });
        await expectRejects(
            router.handle(MSG.SESSION_RESUME, { sessionId: "sdk-resume-early-fail" }),
            "Task worktree is still being prepared",
        );
        expect(sdkManager.activeSessionCount()).toBe(0);

        // 2) Task created while PROJECT_REMOVE is draining cannot launch an orphaned SDK session
        const existingTask = await store.createTask({
            projectId,
            title: "Existing",
            description: "",
        });
        await router.handle(MSG.SESSION_CREATE, {
            taskId: existingTask.id,
            type: "claude",
            mode: "sdk",
        });
        const existingHandle = driver.last().handle;
        let releaseClose!: () => void;
        existingHandle.closeGate = new Promise<void>((r) => (releaseClose = r));

        const removePromise = router.handle(MSG.PROJECT_REMOVE, { id: projectId });
        await Bun.sleep(15);

        const lateTask = await store.createTask({ projectId, title: "Late task", description: "" });
        await expectRejects(
            router.handle(MSG.SESSION_CREATE, {
                taskId: lateTask.id,
                type: "claude",
                mode: "sdk",
            }),
            "Owner is being removed",
        );

        releaseClose();
        await removePromise;
        expect(sdkManager.activeSessionCount()).toBe(0);
    });

    test("SDK launch finishes without waiting for a pending initial turn and session moves respect project removal fences", async () => {
        // 1) Initial prompt blocked waiting for approval must not block SESSION_CREATE or owner removal/shutdown
        const task = await store.createTask({ projectId, title: "Pending turn", description: "" });
        let releasePrompt!: () => void;
        const promptGate = new Promise<void>((r) => (releasePrompt = r));
        driver.configureHandle = (handle) => {
            handle.promptGate = promptGate;
        };

        const created = (await router.handle(MSG.SESSION_CREATE, {
            taskId: task.id,
            type: "claude",
            mode: "sdk",
            prompt: "Run command requiring approval",
        })) as SessionCreateResponse;
        driver.configureHandle = null;

        const inst = driver.last();
        expect(created.mode).toBe("sdk");
        expect(inst.handle.prompts).toEqual(["Run command requiring approval"]);

        // Owner removal must close the driver immediately without waiting on promptGate
        await lifecycle.withTaskCascadeRemoval(
            task.id,
            async () => {
                await store.deleteTask(task.id);
            },
            { chats: "delete" },
        );
        expect(inst.handle.closed).toBe(true);
        expect(sdkManager.activeSessionCount()).toBe(0);
        releasePrompt();

        // 2) Moving a live SDK session from another project into a task created while project removal is draining is rejected
        const otherProjectPath = join(tempDir, "project-other");
        await mkdir(otherProjectPath, { recursive: true });
        const otherProject = await store.addProject({ name: "other", path: otherProjectPath });
        const sourceTask = await store.createTask({
            projectId: otherProject.id,
            title: "Source",
            description: "",
        });
        const sourceSession = (await router.handle(MSG.SESSION_CREATE, {
            taskId: sourceTask.id,
            type: "claude",
            mode: "sdk",
        })) as SessionCreateResponse;

        const targetTask = await store.createTask({
            projectId,
            title: "Existing in doomed project",
            description: "",
        });
        await router.handle(MSG.SESSION_CREATE, {
            taskId: targetTask.id,
            type: "claude",
            mode: "sdk",
        });
        const doomedHandle = driver.last().handle;
        let releaseDoomedClose!: () => void;
        doomedHandle.closeGate = new Promise<void>((r) => (releaseDoomedClose = r));

        const removePromise = router.handle(MSG.PROJECT_REMOVE, { id: projectId });
        await Bun.sleep(15);

        const lateDestTask = await store.createTask({
            projectId,
            title: "Late destination",
            description: "",
        });
        await expectRejects(
            lifecycle.moveSession(sourceSession.sessionId, { taskId: lateDestTask.id }),
            "Owner is being removed",
        );

        releaseDoomedClose();
        await removePromise;
        // Source session stays intact in otherProject, not orphaned in removed project
        expect(lifecycle.getLiveOrStartingOwner(sourceSession.sessionId)).toEqual({
            taskId: sourceTask.id,
        });
    });

    test("TASK_DISABLE_FAILED_WORKTREE preserves checkout, stalled SDK start is cancellable, subtasks respect parent removal fences, startup events do not leak before publish, and archive deletes SDK logs", async () => {
        // 1) TASK_DISABLE_FAILED_WORKTREE disables failed worktree without calling removeWorktree/deleteBranch
        const failedTask = await store.createTask({
            projectId,
            title: "Dirty failed wt",
            description: "",
            worktree: {
                enabled: true,
                path: null,
                branch: "task/dirty-failed-wt",
                pr: null,
                setupError: "Init command exited with code 1",
            },
        });
        const disabled = (await router.handle(MSG.TASK_DISABLE_FAILED_WORKTREE, {
            taskId: failedTask.id,
        })) as Task;
        expect(disabled.worktree.enabled).toBe(false);
        expect(disabled.worktree.setupError).toBeUndefined();

        // 2) Stalled driver.start() is cancellable during owner removal, receives abort signal, and closes late handle
        const stalledTask = await store.createTask({
            projectId,
            title: "Stalled start",
            description: "",
        });
        let startSignal: AbortSignal | undefined;
        let releaseStalledStart!: () => void;
        const stalledStartGate = new Promise<void>((r) => (releaseStalledStart = r));
        driver.beforeStart = async (ctx) => {
            startSignal = ctx.signal;
            await stalledStartGate;
        };

        const stalledCreateError = router
            .handle(MSG.SESSION_CREATE, {
                taskId: stalledTask.id,
                type: "claude",
                mode: "sdk",
            })
            .then(
                () => null,
                (err: unknown) => err,
            );
        await Bun.sleep(15);

        await lifecycle.withTaskCascadeRemoval(
            stalledTask.id,
            async () => {
                await store.deleteTask(stalledTask.id);
            },
            { chats: "delete" },
        );
        expect(startSignal?.aborted).toBe(true);
        const stalledErr = await stalledCreateError;
        expect(stalledErr).toBeInstanceOf(Error);
        expect((stalledErr as Error).message).toContain("cancelled");
        driver.beforeStart = null;
        // Late handle resolution after cancellation must close the handle automatically
        releaseStalledStart();
        await Bun.sleep(15);
        expect(driver.last().handle.closed).toBe(true);

        // 3) Subtask created while parent removal is draining cannot launch or receive a moved SDK session
        const parentTask = await store.createTask({
            projectId,
            title: "Parent draining",
            description: "",
        });
        const parentSess = (await router.handle(MSG.SESSION_CREATE, {
            taskId: parentTask.id,
            type: "claude",
            mode: "sdk",
        })) as SessionCreateResponse;
        const parentHandle = driver.last().handle;
        let releaseParentClose!: () => void;
        parentHandle.closeGate = new Promise<void>((r) => (releaseParentClose = r));

        // Also seed a live session on another task to attempt moving into the late subtask
        const bystanderTask = await store.createTask({
            projectId,
            title: "Bystander",
            description: "",
        });
        const bystanderSess = (await router.handle(MSG.SESSION_CREATE, {
            taskId: bystanderTask.id,
            type: "claude",
            mode: "sdk",
        })) as SessionCreateResponse;

        // Emit a real event on parentSess so its .sdk.jsonl exists before archive
        const parentInst = driver.instances.find((i) => i.ctx.sessionId === parentSess.sessionId);
        parentInst?.callbacks.onEvent({
            type: "turn.started",
            turnId: "turn-archive",
            startedAt: "2026-12-11T10:00:00.000Z",
        });
        await queue.drain();
        expect(
            (await store.readSdkSessionEvents(parentTask.id, parentSess.sessionId)).length,
        ).toBeGreaterThan(0);

        const archivePromise = router.handle(MSG.TASK_ARCHIVE, { id: parentTask.id });
        await Bun.sleep(15);

        const lateSubtask = await store.createTask({
            projectId,
            parentId: parentTask.id,
            title: "Late subtask",
            description: "",
        });
        await expectRejects(
            router.handle(MSG.SESSION_CREATE, {
                taskId: lateSubtask.id,
                type: "claude",
                mode: "sdk",
            }),
            "Owner is being removed",
        );
        await expectRejects(
            lifecycle.moveSession(bystanderSess.sessionId, { taskId: lateSubtask.id }),
            "Owner is being removed",
        );

        releaseParentClose();
        await archivePromise;
        // 5) Archiving the parent task deletes its SDK transcript
        expect(await store.readSdkSessionEvents(parentTask.id, parentSess.sessionId)).toEqual([]);

        // 4) Startup events emitted during driver.start() are NOT persisted if pre-publish exit rolls back
        const rollbackTask = await store.createTask({
            projectId,
            title: "Startup rollback",
            description: "",
        });
        await store.appendSdkSessionEvents(rollbackTask.id, "sdk-no-leak", [
            JSON.stringify({
                v: 1,
                timestamp: "2026-12-11T09:00:00.000Z",
                event: {
                    type: "turn.started",
                    turnId: "orig-turn",
                    startedAt: "2026-12-11T09:00:00.000Z",
                },
            }),
        ]);
        await store.updateTask(rollbackTask.id, {
            sessions: [
                {
                    id: "sdk-no-leak",
                    type: "claude",
                    mode: "sdk",
                    label: "Claude SDK",
                    createdAt: "2026-12-11T09:00:00.000Z",
                    instance: config.instanceId,
                    bootId: "old-boot",
                    state: "interrupted",
                    nativeSessionId: "native-no-leak",
                    cwd: projectPath,
                },
            ],
        });

        driver.beforeStart = async (_ctx, callbacks) => {
            callbacks.onEvent({
                type: "turn.started",
                turnId: "leaked-startup-turn",
                startedAt: "2026-12-11T10:00:00.000Z",
            });
            callbacks.onExit(1);
        };
        await expectRejects(
            router.handle(MSG.SESSION_RESUME, { sessionId: "sdk-no-leak" }),
            "SDK driver exited before session was published",
        );
        driver.beforeStart = null;
        await queue.drain();
        const afterRollbackEvents = await store.readSdkSessionEvents(
            rollbackTask.id,
            "sdk-no-leak",
        );
        expect(afterRollbackEvents).toHaveLength(1);
        expect(afterRollbackEvents[0]).toContain("orig-turn");
        expect(afterRollbackEvents[0]).not.toContain("leaked-startup-turn");
    });

    test("avoids flow-removal deadlock, fences project removal before listing tasks, and cancels in-flight SDK resume on SESSION_CLOSE", async () => {
        // 1) Closing an interrupted SDK session during an in-flight resume cancels startup cleanly
        const closeResumeTask = await store.createTask({
            projectId,
            title: "Close during resume",
            description: "",
        });
        await store.appendSdkSessionEvents(closeResumeTask.id, "sdk-close-resume", [
            JSON.stringify({
                v: 1,
                timestamp: "2026-12-11T09:00:00.000Z",
                event: {
                    type: "turn.started",
                    turnId: "t-old",
                    startedAt: "2026-12-11T09:00:00.000Z",
                },
            }),
        ]);
        await store.updateTask(closeResumeTask.id, {
            sessions: [
                {
                    id: "sdk-close-resume",
                    type: "claude",
                    mode: "sdk",
                    label: "Claude SDK",
                    createdAt: "2026-12-11T09:00:00.000Z",
                    instance: config.instanceId,
                    bootId: "old-boot",
                    state: "interrupted",
                    nativeSessionId: "native-close-resume",
                    cwd: projectPath,
                },
            ],
        });

        let resumeEntered!: () => void;
        const resumeEnteredPromise = new Promise<void>((r) => (resumeEntered = r));
        let releaseResumeStart!: () => void;
        driver.beforeStart = async () => {
            resumeEntered();
            await new Promise<void>((r) => (releaseResumeStart = r));
        };

        const resumeErrorPromise = router
            .handle(MSG.SESSION_RESUME, { sessionId: "sdk-close-resume" })
            .then(
                () => null,
                (err: unknown) => err,
            );
        await resumeEnteredPromise;
        driver.beforeStart = null;

        await router.handle(MSG.SESSION_CLOSE, { sessionId: "sdk-close-resume" });
        const resumeErr = await resumeErrorPromise;
        expect(resumeErr).toBeInstanceOf(Error);
        expect((resumeErr as Error).message).toContain("cancelled");
        releaseResumeStart();
        await Bun.sleep(15);

        expect((await store.getTask(closeResumeTask.id))?.sessions).toEqual([]);
        expect(await store.readSdkSessionEvents(closeResumeTask.id, "sdk-close-resume")).toEqual(
            [],
        );
        expect(sdkManager.activeSessionCount()).toBe(0);

        // 2) Flow holding its own lock while launching a session does not deadlock against task removal failing active flows
        const flowTask = await store.createTask({
            projectId,
            title: "Flow deadlock check",
            description: "",
        });
        const flowLock = new KeyedQueue();
        let flowStepEntered!: () => void;
        const flowStepEnteredPromise = new Promise<void>((r) => (flowStepEntered = r));
        let releaseFlowBeforeCreate!: () => void;
        const flowGate = new Promise<void>((r) => (releaseFlowBeforeCreate = r));

        const flowRunPromise = flowLock.run(flowTask.id, async () => {
            flowStepEntered();
            await flowGate;
            // Flow tries to start a session while holding flowLock after removal fence is active
            await expectRejects(
                lifecycle.createSession({
                    owner: { taskId: flowTask.id },
                    type: "claude",
                    mode: "sdk",
                }),
                "Owner is being removed",
            );
        });
        await flowStepEnteredPromise;

        const removalPromise = lifecycle.withTaskCascadeRemoval(
            flowTask.id,
            async () => {
                await store.archiveTask(flowTask.id);
            },
            {
                chats: "delete",
                beforeLocks: async () => {
                    // Release flow to call createSession while still holding flowLock,
                    // then wait on flowLock just like flowRunner.failFlowByIds does.
                    releaseFlowBeforeCreate();
                    await flowLock.run(flowTask.id, async () => {});
                },
            },
        );
        await Promise.all([flowRunPromise, removalPromise]);
        expect((await store.getArchived(flowTask.id))?.status).toBe("archived");

        // 3) withProjectRemoval installs the project fence BEFORE listing tasks
        const otherProjectPath = join(tempDir, "project-fence-order");
        await mkdir(otherProjectPath, { recursive: true });
        const otherProject = await store.addProject({ name: "other-fo", path: otherProjectPath });
        const srcTask = await store.createTask({
            projectId: otherProject.id,
            title: "Move source",
            description: "",
        });
        const srcSess = (await router.handle(MSG.SESSION_CREATE, {
            taskId: srcTask.id,
            type: "claude",
            mode: "sdk",
        })) as SessionCreateResponse;

        const origListTasks = store.listTasks.bind(store);
        let movePromise: Promise<unknown> | undefined;
        let intercepted = false;
        store.listTasks = async (pid?: string) => {
            if (pid === projectId && !intercepted) {
                intercepted = true;
                const raceTask = await store.createTask({
                    projectId,
                    title: "Race task during listTasks",
                    description: "",
                });
                movePromise = lifecycle
                    .moveSession(srcSess.sessionId, { taskId: raceTask.id })
                    .then(
                        () => null,
                        (err: unknown) => err,
                    );
            }
            return origListTasks(pid);
        };

        try {
            await router.handle(MSG.PROJECT_REMOVE, { id: projectId });
        } finally {
            store.listTasks = origListTasks;
        }
        const moveAttemptError: unknown = await movePromise;
        expect(moveAttemptError).toBeInstanceOf(Error);
        expect((moveAttemptError as Error).message).toContain("Owner is being removed");
        expect(lifecycle.getLiveOrStartingOwner(srcSess.sessionId)).toEqual({
            taskId: srcTask.id,
        });
    });

    test("cancels native discovery lock wait on shutdown, closes same-turn cancelled SDK handle, keeps failed teardown visible for retry, and skips full scan on live PTY close", async () => {
        // 1) Closing a known live PTY session skips store.listTasks()
        const ptyTask = await store.createTask({
            projectId,
            title: "Live PTY close",
            description: "",
        });
        const cli = (await router.handle(MSG.SESSION_CREATE, {
            taskId: ptyTask.id,
            type: "shell",
            shell: "/bin/sh",
        })) as SessionCreateResponse;
        const origListTasks = store.listTasks.bind(store);
        let listTasksCalls = 0;
        store.listTasks = async (pid?: string) => {
            listTasksCalls += 1;
            return origListTasks(pid);
        };
        try {
            await router.handle(MSG.SESSION_CLOSE, { sessionId: cli.sessionId });
        } finally {
            store.listTasks = origListTasks;
        }
        expect(listTasksCalls).toBe(0);

        // 2) Failed SDK teardown during SESSION_CLOSE keeps published ref visible for retry
        let failClose = true;
        const retrySdkManager = new SdkSessionManager({
            taskStore: store,
            trayStateTracker: tray,
            broadcast: (ev) => broadcasts.push(ev),
            sendToClient: () => true,
            sessionQueue: queue,
            getLiveOrStartingOwner: (id) => retryLifecycle.getLiveOrStartingOwner(id),
            drivers: [driver],
            stopProcess: async (pid) =>
                failClose
                    ? { status: "failed", error: `cannot kill ${pid}` }
                    : { status: "stopped" },
            stopTimeoutMs: 20,
            coalesceWindowMs: 10,
        });
        const retryLifecycle = createSessionLifecycle({
            apiToken: "master-token-secret",
            ptyManager: ptyManager as unknown as PtyManager,
            taskStore: store,
            settingsStore,
            broadcast: (ev) => broadcasts.push(ev),
            getPort: () => 4567,
            detectedEditors: [],
            trayStateTracker: tray,
            sessionQueue: queue,
            nativeSessionDiscovery: NO_CONVERSATIONS,
        });
        retryLifecycle.setSdkSessionManager(retrySdkManager);

        const retryTask = await store.createTask({
            projectId,
            title: "Retry close",
            description: "",
        });
        driver.configureHandle = (h) => {
            h.close = () => (failClose ? new Promise<void>(() => {}) : Promise.resolve());
        };
        driver.beforeStart = async (_ctx, callbacks) => {
            callbacks.onChildPid?.(88123, "2026-12-11T10:00:00.000Z");
        };
        const retrySess = await retryLifecycle.createSessionWithMeta({
            owner: { taskId: retryTask.id },
            type: "claude",
            mode: "sdk",
        });
        driver.configureHandle = null;
        driver.beforeStart = null;

        await expectRejects(
            retryLifecycle.closeClientSession(retrySess.sessionId),
            "cannot kill 88123",
        );
        // Ref must remain visible as live so the user can retry closing it
        const visibleAfterFail = filterTaskSessions(
            (await store.getTask(retryTask.id)) as Task,
            config.instanceId,
        );
        expect(visibleAfterFail.sessions.some((s) => s.id === retrySess.sessionId)).toBe(true);

        failClose = false;
        await retryLifecycle.closeClientSession(retrySess.sessionId);
        expect((await store.getTask(retryTask.id))?.sessions).toEqual([]);

        // 3) Same-turn cancellation + driver.start() resolution still closes the losing handle
        const raceTask = await store.createTask({
            projectId,
            title: "Same turn race",
            description: "",
        });
        const raceDriver = new FakeSdkDriver();
        let resolveSameTurn!: (h: FakeSdkHandle) => void;
        let sameTurnEntered!: () => void;
        const sameTurnEnteredPromise = new Promise<void>((r) => (sameTurnEntered = r));
        const sameTurnHandle = new FakeSdkHandle();
        raceDriver.start = () => {
            sameTurnEntered();
            return new Promise<SdkDriverHandle>((resolve) => {
                resolveSameTurn = resolve;
            });
        };
        retrySdkManager.registerDriver(raceDriver);

        const raceErrPromise = retryLifecycle
            .createSessionWithMeta({
                owner: { taskId: raceTask.id },
                type: "claude",
                mode: "sdk",
            })
            .then(
                () => null,
                (err: unknown) => err,
            );
        await sameTurnEnteredPromise;

        // Trigger removal (which calls cancel()) and resolve start() in the exact same turn
        const drainPromise = retryLifecycle.withTaskCascadeRemoval(
            raceTask.id,
            async () => {
                await store.deleteTask(raceTask.id);
            },
            { chats: "delete" },
        );
        resolveSameTurn(sameTurnHandle);
        await drainPromise;
        await Bun.sleep(10);
        expect(await raceErrPromise).toBeInstanceOf(Error);
        expect(sameTurnHandle.closed).toBe(true);

        // 4) Native discovery lock wait unblocks immediately on prepareForShutdown()
        let releaseDiscoveryLock!: () => void;
        let lockReleased = false;
        let acquireEntered!: () => void;
        const acquireEnteredPromise = new Promise<void>((r) => (acquireEntered = r));
        const shutdownLifecycle = createSessionLifecycle({
            apiToken: "master-token-secret",
            ptyManager: ptyManager as unknown as PtyManager,
            taskStore: store,
            settingsStore,
            broadcast: () => {},
            getPort: () => 4567,
            detectedEditors: [],
            trayStateTracker: tray,
            sessionQueue: queue,
            nativeSessionDiscovery: {
                ...NO_CONVERSATIONS,
                acquire: () => {
                    acquireEntered();
                    return new Promise<() => Promise<void>>((resolve) => {
                        releaseDiscoveryLock = () =>
                            resolve(async () => {
                                lockReleased = true;
                            });
                    });
                },
            },
        });
        const cliTask = await store.createTask({
            projectId,
            title: "Native lock wait",
            description: "",
        });
        const cliLaunchErr = shutdownLifecycle
            .createSession({ owner: { taskId: cliTask.id }, type: "codex", mode: "cli" })
            .then(
                () => null,
                (err: unknown) => err,
            );
        await acquireEnteredPromise;
        await shutdownLifecycle.prepareForShutdown();
        const cliErr = await cliLaunchErr;
        expect(cliErr).toBeInstanceOf(Error);
        expect((cliErr as Error).message).toContain("cancelled");

        // When the abandoned lock eventually resolves, it releases itself immediately
        releaseDiscoveryLock();
        await Bun.sleep(10);
        expect(lockReleased).toBe(true);

        // 5) Removal snapshot failure releases owner fences so subsequent launches succeed
        const fenceRecoveryTask = await store.createTask({
            projectId,
            title: "Fence recovery",
            description: "",
        });
        const origGetTask = store.getTask.bind(store);
        let failOnce = true;
        store.getTask = async (id: string) => {
            if (id === fenceRecoveryTask.id && failOnce) {
                failOnce = false;
                throw new Error("transient storage failure");
            }
            return origGetTask(id);
        };
        try {
            await expectRejects(
                lifecycle.drainOwnerSessionsForRemoval([`task:${fenceRecoveryTask.id}`]),
                "transient storage failure",
            );
        } finally {
            store.getTask = origGetTask;
        }
        const recoveredSession = (await router.handle(MSG.SESSION_CREATE, {
            taskId: fenceRecoveryTask.id,
            type: "claude",
            mode: "sdk",
        })) as SessionCreateResponse;
        expect(recoveredSession.mode).toBe("sdk");
        const recoveredHandle = driver.last().handle;

        // 6) prepareForShutdown() still stops all SDK drivers even if markBootSessionsInterrupted throws
        const origMark = store.markBootSessionsInterrupted.bind(store);
        store.markBootSessionsInterrupted = async () => {
            throw new Error("ENOSPC: no space left on device");
        };
        try {
            await expectRejects(lifecycle.prepareForShutdown(), "ENOSPC");
        } finally {
            store.markBootSessionsInterrupted = origMark;
        }
        expect(recoveredHandle.closed).toBe(true);
        expect(sdkManager.activeSessionCount()).toBe(0);
    });

    test("SESSION_HISTORY skips full task scans for PTYs and Codex SDK resume preserves saved reasoningEffort verbatim", async () => {
        // 1) SESSION_HISTORY on live or interrupted PTY skips store.listTasks()
        const histTask = await store.createTask({
            projectId,
            title: "History fast path",
            description: "",
        });
        const histPty = (await router.handle(MSG.SESSION_CREATE, {
            taskId: histTask.id,
            type: "shell",
            shell: "/bin/sh",
        })) as SessionCreateResponse;
        const origListForHistory = store.listTasks.bind(store);
        let historyListCalls = 0;
        store.listTasks = async (pid?: string) => {
            historyListCalls += 1;
            return origListForHistory(pid);
        };
        try {
            await router.handle(MSG.SESSION_HISTORY, {
                taskId: histTask.id,
                sessionId: histPty.sessionId,
            });
            ptyManager.close(histPty.sessionId);
            await router.handle(MSG.SESSION_HISTORY, {
                taskId: histTask.id,
                sessionId: histPty.sessionId,
            });
        } finally {
            store.listTasks = origListForHistory;
        }
        expect(historyListCalls).toBe(0);

        // 8) Resuming a Codex SDK session preserves saved reasoningEffort verbatim without re-running model discovery normalization
        const codexLifecycle = createSessionLifecycle({
            apiToken: "master-token-secret",
            ptyManager: ptyManager as unknown as PtyManager,
            taskStore: store,
            settingsStore,
            broadcast: () => {},
            getPort: () => 4567,
            detectedEditors: [],
            trayStateTracker: tray,
            sessionQueue: queue,
            discoverCodexModels: async () => ({
                models: [
                    {
                        id: "codex-default",
                        model: "codex-default",
                        displayName: "Codex Default",
                        description: "",
                        hidden: false,
                        isDefault: true,
                        inputModalities: ["text"],
                        supportedReasoningEfforts: [{ reasoningEffort: "low", description: "" }],
                        defaultReasoningEffort: "low",
                    },
                ],
                account: { state: "unknown" },
            }),
        });
        const codexDriver = new FakeSdkDriver();
        const codexSdkManager = new SdkSessionManager({
            taskStore: store,
            trayStateTracker: tray,
            broadcast: () => {},
            sendToClient: () => true,
            sessionQueue: queue,
            getLiveOrStartingOwner: (id) => codexLifecycle.getLiveOrStartingOwner(id),
            drivers: [codexDriver],
        });
        codexLifecycle.setSdkSessionManager(codexSdkManager);

        const codexTask = await store.createTask({
            projectId,
            title: "Codex resume effort",
            description: "",
        });
        await store.updateTask(codexTask.id, {
            sessions: [
                {
                    id: "codex-saved-effort",
                    type: "codex",
                    mode: "sdk",
                    label: "Codex SDK",
                    createdAt: "2026-12-11T09:00:00.000Z",
                    instance: config.instanceId,
                    bootId: "old-boot",
                    state: "interrupted",
                    nativeSessionId: "codex-native-1",
                    cwd: projectPath,
                    agentOptions: { type: "codex", reasoningEffort: "high" },
                },
            ],
        });
        await codexLifecycle.resumeSession("codex-saved-effort");
        expect(codexDriver.last().ctx.agentOptions).toEqual({
            type: "codex",
            reasoningEffort: "high",
        });
        await codexSdkManager.stopAllSessions();

        // 3) SDK sessions get the same browser instructions as CLI sessions
        expect(codexDriver.last().ctx.systemPrompt).toContain("taskflow-cli browser open");

        // 4) Failed worktree cleanup verifies checkout branch before force-removing derived path
        const derivedDir = join(projectPath, ".worktrees", "failed-slug");
        await mkdir(derivedDir, { recursive: true });
        const failedWtTask = await store.createTask({
            projectId,
            title: "Failed wt",
            description: "",
            worktree: {
                enabled: true,
                path: null,
                branch: "task/failed-slug",
                pr: null,
                setupError: "init failed",
            },
        });
        const removedDirs: string[] = [];
        const deletedBranches: string[] = [];
        await cleanupTaskWorktree(failedWtTask, "worktree-and-branch", {
            store,
            branches: createBranchService({ taskStore: store }),
            git: {
                findBranchWorktree: async () => null,
                getBranch: async () => "task/other-owner",
                removeWorktree: async (_repo, p) => {
                    removedDirs.push(p);
                },
                deleteBranch: async (_repo, b) => {
                    deletedBranches.push(b);
                },
            },
        });
        expect(removedDirs).toEqual([]);
        expect(deletedBranches).toEqual(["task/failed-slug"]);

        // Matching branch allows cleanup of the failed checkout
        await cleanupTaskWorktree(failedWtTask, "worktree-and-branch", {
            store,
            branches: createBranchService({ taskStore: store }),
            git: {
                findBranchWorktree: async () => null,
                getBranch: async () => "task/failed-slug",
                removeWorktree: async (_repo, p) => {
                    removedDirs.push(p);
                },
                deleteBranch: async (_repo, b) => {
                    deletedBranches.push(b);
                },
            },
        });
        expect(removedDirs).toEqual([derivedDir]);

        // 5) Post-publish unhide failure does not break SDK launch response or skip initial prompt
        await store.updateProject(projectId, { hidden: true });
        const unhideTask = await store.createTask({
            projectId,
            title: "Hidden project launch",
            description: "",
        });
        const origUpdateProject = store.updateProject.bind(store);
        store.updateProject = async (id, updates) => {
            if (id === projectId && typeof updates === "object" && "hidden" in updates) {
                throw new Error("transient project write failure");
            }
            return origUpdateProject(id, updates);
        };
        try {
            const launched = (await router.handle(MSG.SESSION_CREATE, {
                taskId: unhideTask.id,
                type: "claude",
                mode: "sdk",
                prompt: "still run initial prompt",
            })) as SessionCreateResponse;
            expect(launched.mode).toBe("sdk");
            expect(driver.last().handle.prompts).toEqual(["still run initial prompt"]);
        } finally {
            store.updateProject = origUpdateProject;
        }

        // 6) Terminal editor sessions remain allowed on a task with a failed worktree
        const editorLifecycle = createSessionLifecycle({
            apiToken: "master-token-secret",
            ptyManager: ptyManager as unknown as PtyManager,
            taskStore: store,
            settingsStore,
            broadcast: () => {},
            getPort: () => 4567,
            detectedEditors: [{ id: "nvim", name: "Neovim", command: "nvim", type: "internal" }],
            trayStateTracker: tray,
            sessionQueue: queue,
        });
        const editorSession = await editorLifecycle.createSessionWithMeta({
            owner: { taskId: failedWtTask.id },
            type: "editor",
            editorId: "nvim",
            filePath: join(projectPath, "README.md"),
        });
        expect(editorSession.mode).toBe("cli");
        ptyManager.close(editorSession.sessionId);

        // 7) Cancelling an unpublished CLI resume on shutdown preserves the original interrupted ref & history
        const cliResumeTask = await store.createTask({
            projectId,
            title: "CLI resume cancel",
            description: "",
        });
        await store.appendSessionOutput(cliResumeTask.id, "cli-res-cancel", 1, "saved output\n");
        await store.updateTask(cliResumeTask.id, {
            sessions: [
                {
                    id: "cli-res-cancel",
                    type: "claude",
                    mode: "cli",
                    label: "Claude CLI",
                    createdAt: "2026-12-11T09:00:00.000Z",
                    instance: config.instanceId,
                    bootId: "old-boot",
                    state: "interrupted",
                    nativeSessionId: "native-cli-res",
                    cwd: projectPath,
                },
            ],
        });

        const cliCancelLifecycle = createSessionLifecycle({
            apiToken: "master-token-secret",
            ptyManager: ptyManager as unknown as PtyManager,
            taskStore: store,
            settingsStore,
            broadcast: () => {},
            getPort: () => 4567,
            detectedEditors: [],
            trayStateTracker: tray,
            sessionQueue: queue,
        });

        const origSpawn = ptyManager.spawn.bind(ptyManager);
        let triggerShutdownDuringPublish = true;
        let shutdownPromise: Promise<void> | undefined;
        ptyManager.spawn = (opts) => {
            const spawnedId = origSpawn(opts);
            if (opts.id === "cli-res-cancel" && triggerShutdownDuringPublish) {
                triggerShutdownDuringPublish = false;
                // Start shutdown right after PTY spawns, before owner ref is updated!
                shutdownPromise = cliCancelLifecycle.prepareForShutdown();
            }
            return spawnedId;
        };
        try {
            await expectRejects(
                cliCancelLifecycle.resumeSession("cli-res-cancel"),
                "Taskflow is shutting down",
            );
            await shutdownPromise;
        } finally {
            ptyManager.spawn = origSpawn;
        }
        await queue.drain();
        const preservedTask = await store.getTask(cliResumeTask.id);
        expect(preservedTask?.sessions).toHaveLength(1);
        expect(preservedTask?.sessions[0]?.state).toBe("interrupted");
        const preservedHistory = await store.getSessionHistory(cliResumeTask.id, "cli-res-cancel");
        expect(preservedHistory.data).toContain("saved output");

        // 8) Resumed CLI PTY exiting while the owner write is in flight stays hidden as `interrupted`
        // for concurrent readers and rolls back without broadcasting `live`
        const earlyExitBroadcasts: WsEvent[] = [];
        const earlyExitLifecycle = createSessionLifecycle({
            apiToken: "master-token-secret",
            ptyManager: ptyManager as unknown as PtyManager,
            taskStore: store,
            settingsStore,
            broadcast: (ev) => earlyExitBroadcasts.push(ev),
            getPort: () => 4567,
            detectedEditors: [],
            trayStateTracker: tray,
            sessionQueue: queue,
        });
        const origUpdateTask = store.updateTask.bind(store);
        let exitedDuringWrite = false;
        let visibleStateDuringWrite: string | undefined;
        store.updateTask = async (id, updates) => {
            const res = await origUpdateTask(id, updates);
            if (id === cliResumeTask.id && !exitedDuringWrite) {
                exitedDuringWrite = true;
                // Concurrent list/get reader sees `interrupted`, never the tentative `live` state
                const filtered = filterTaskSessions(res, config.instanceId);
                visibleStateDuringWrite = filtered.sessions[0]?.state;
                ptyManager.close("cli-res-cancel");
            }
            return res;
        };
        try {
            await expectRejects(
                earlyExitLifecycle.resumeSession("cli-res-cancel"),
                "CLI session exited before publication",
            );
        } finally {
            store.updateTask = origUpdateTask;
        }
        await queue.drain();
        expect(visibleStateDuringWrite).toBe("interrupted");
        // No live TASK_UPDATED or SESSION_STATUS broadcast was emitted before rollback
        expect(earlyExitBroadcasts.filter((ev) => ev.type === MSG.TASK_UPDATED)).toEqual([]);
        expect(earlyExitBroadcasts.filter((ev) => ev.type === MSG.SESSION_STATUS)).toEqual([]);
        const afterEarlyExit = await store.getTask(cliResumeTask.id);
        expect(afterEarlyExit?.sessions).toHaveLength(1);
        expect(afterEarlyExit?.sessions[0]?.state).toBe("interrupted");
        expect((await store.getSessionHistory(cliResumeTask.id, "cli-res-cancel")).data).toContain(
            "saved output",
        );

        // 9) SDK driver exiting after registration but before publication still has handle.close() called on rollback
        const sdkPrePublishTask = await store.createTask({
            projectId,
            title: "SDK pre-publish exit rollback",
            description: "",
        });
        const sdkRollbackLifecycle = createSessionLifecycle({
            apiToken: "master-token-secret",
            ptyManager: ptyManager as unknown as PtyManager,
            taskStore: store,
            settingsStore,
            broadcast: () => {},
            getPort: () => 4567,
            detectedEditors: [],
            trayStateTracker: tray,
            sessionQueue: queue,
        });
        const sdkRollbackDriver = new FakeSdkDriver();
        const sdkRollbackManager = new SdkSessionManager({
            taskStore: store,
            trayStateTracker: tray,
            broadcast: () => {},
            sendToClient: () => true,
            sessionQueue: queue,
            getLiveOrStartingOwner: (id) => sdkRollbackLifecycle.getLiveOrStartingOwner(id),
            drivers: [sdkRollbackDriver],
        });
        sdkRollbackLifecycle.setSdkSessionManager(sdkRollbackManager);
        let firedSdkExit = false;
        store.updateTask = async (id, updates) => {
            const res = await origUpdateTask(id, updates);
            if (id === sdkPrePublishTask.id && !firedSdkExit) {
                firedSdkExit = true;
                sdkRollbackDriver.last().callbacks.onExit(1);
            }
            return res;
        };
        try {
            await expectRejects(
                sdkRollbackLifecycle.createSessionWithMeta({
                    owner: { taskId: sdkPrePublishTask.id },
                    type: "claude",
                    mode: "sdk",
                }),
                "SDK driver exited before session was published",
            );
        } finally {
            store.updateTask = origUpdateTask;
        }
        await queue.drain();
        const rolledBackInstance = sdkRollbackDriver.last();
        expect(rolledBackInstance.handle.closed).toBe(true);
        expect(sdkRollbackManager.has(rolledBackInstance.ctx.sessionId)).toBe(false);
        expect(
            sdkRollbackManager.verifyAgentToken(
                rolledBackInstance.ctx.env.TASKFLOW_API_TOKEN ?? "",
            ),
        ).toBeNull();

        // 10) Startup approval emitted before publication is not masked by `initializing` status
        const startupApprovalTask = await store.createTask({
            projectId,
            title: "SDK startup approval",
            description: "",
        });
        const startupStatusEvents: WsEvent[] = [];
        const startupLifecycle = createSessionLifecycle({
            apiToken: "master-token-secret",
            ptyManager: ptyManager as unknown as PtyManager,
            taskStore: store,
            settingsStore,
            broadcast: (ev) => startupStatusEvents.push(ev),
            getPort: () => 4567,
            detectedEditors: [],
            trayStateTracker: tray,
            sessionQueue: queue,
        });
        const startupApprovalDriver: SdkSessionDriver = {
            supportedAgents: ["claude"],
            async start(ctx, callbacks) {
                callbacks.onEvent({
                    type: "request.opened",
                    request: {
                        requestId: "req-startup-1",
                        sessionId: ctx.sessionId,
                        turnId: "turn-startup-1",
                        kind: "approval",
                        requestKind: "permission",
                        title: "Allow tool use",
                        createdAt: "2026-12-11T10:00:00.000Z",
                        options: ["allow_once", "deny"],
                    },
                });
                return new FakeSdkHandle();
            },
        };
        const startupManager = new SdkSessionManager({
            taskStore: store,
            trayStateTracker: tray,
            broadcast: (ev) => startupStatusEvents.push(ev),
            sendToClient: () => true,
            sessionQueue: queue,
            getLiveOrStartingOwner: (id) => startupLifecycle.getLiveOrStartingOwner(id),
            drivers: [startupApprovalDriver],
        });
        startupLifecycle.setSdkSessionManager(startupManager);
        const startupRes = await startupLifecycle.createSessionWithMeta({
            owner: { taskId: startupApprovalTask.id },
            type: "claude",
            mode: "sdk",
        });
        const statusesForSession = startupStatusEvents
            .filter(
                (ev) =>
                    ev.type === MSG.SESSION_STATUS &&
                    (ev.payload as { sessionId?: string }).sessionId === startupRes.sessionId,
            )
            .map((ev) => (ev.payload as { status: string }).status);
        expect(statusesForSession.length).toBeGreaterThan(0);
        expect(statusesForSession[statusesForSession.length - 1]).toBe("attention");
        expect(statusesForSession).not.toContain("initializing");
        const lastStartupStatus = startupStatusEvents
            .filter(
                (ev) =>
                    ev.type === MSG.SESSION_STATUS &&
                    (ev.payload as { sessionId?: string }).sessionId === startupRes.sessionId,
            )
            .at(-1)?.payload as { outcome?: string | null } | undefined;
        expect(lastStartupStatus && "outcome" in lastStartupStatus).toBe(true);
        expect(tray.getSessionStatus(startupRes.sessionId)).toBe("attention");
        await startupManager.stopAllSessions();

        // 11) Cancelling startup of a managesProcessTree driver awaits its startup tree-stop
        // before owner removal proceeds (even if manager.forceStopPid would see parent as "gone")
        const cancelTreeTask = await store.createTask({
            projectId,
            title: "Cancel startup tree wait",
            description: "",
        });
        let releaseStartupCleanup: () => void = () => {};
        let markCancelTreeEntered: () => void = () => {};
        const cancelTreeEntered = new Promise<void>((resolve) => {
            markCancelTreeEntered = resolve;
        });
        let startupCleanupFinished = false;
        let forceStopCalls = 0;
        const cancelTreeDriver: SdkSessionDriver = {
            supportedAgents: ["claude"],
            managesProcessTree: true,
            async start(ctx, callbacks) {
                callbacks.onChildPid?.(9301, new Date().toISOString());
                const abortPromise = new Promise<void>((resolve) => {
                    if (ctx.signal?.aborted) {
                        resolve();
                        return;
                    }
                    ctx.signal?.addEventListener("abort", () => resolve(), { once: true });
                });
                markCancelTreeEntered();
                await abortPromise;
                await new Promise<void>((resolve) => {
                    releaseStartupCleanup = resolve;
                });
                startupCleanupFinished = true;
                throw new Error("Claude SDK startup was aborted");
            },
        };
        const cancelTreeLifecycle = createSessionLifecycle({
            apiToken: "master-token-secret",
            ptyManager: ptyManager as unknown as PtyManager,
            taskStore: store,
            settingsStore,
            broadcast: () => {},
            getPort: () => 4000,
            detectedEditors: [],
            trayStateTracker: tray,
            sessionQueue: queue,
        });
        const cancelTreeManager = new SdkSessionManager({
            taskStore: store,
            trayStateTracker: tray,
            broadcast: () => {},
            sendToClient: () => true,
            sessionQueue: queue,
            getLiveOrStartingOwner: (id) => cancelTreeLifecycle.getLiveOrStartingOwner(id),
            drivers: [cancelTreeDriver],
            stopProcess: async () => {
                forceStopCalls += 1;
                return { status: "gone" };
            },
        });
        cancelTreeLifecycle.setSdkSessionManager(cancelTreeManager);

        const launchP = cancelTreeLifecycle
            .createSessionWithMeta({
                owner: { taskId: cancelTreeTask.id },
                type: "claude",
                mode: "sdk",
            })
            .catch((e: unknown) => e);
        await cancelTreeEntered;

        let removalWorkRan = false;
        const removeP = cancelTreeLifecycle.withTaskCascadeRemoval(
            cancelTreeTask.id,
            async () => {
                removalWorkRan = true;
                await store.deleteTask(cancelTreeTask.id);
            },
            { chats: "delete" },
        );
        await Bun.sleep(30);
        // Owner removal MUST NOT run until the driver's startup tree teardown completes!
        expect(removalWorkRan).toBe(false);
        expect(forceStopCalls).toBe(0);

        releaseStartupCleanup();
        await removeP;
        await launchP;
        expect(startupCleanupFinished).toBe(true);
        expect(removalWorkRan).toBe(true);

        // 12) Closing an interrupted managesProcessTree session while its resume is in-flight
        // and startup teardown fails retains the failure and surfaces it without deleting history.
        const failedTeardownTask = await store.createTask({
            projectId,
            title: "Retain failed startup teardown on close",
            description: "",
        });
        const interruptedRef: SessionRef = {
            id: "interrupted-teardown-fail",
            type: "claude",
            mode: "sdk",
            label: "Claude SDK",
            createdAt: new Date().toISOString(),
            instance: config.instanceId,
            state: "interrupted",
            cwd: projectPath,
            nativeSessionId: "00000000-0000-4000-8000-000000000999",
        };
        await store.updateTask(failedTeardownTask.id, (t) => ({
            ...t,
            sessions: [...t.sessions, interruptedRef],
        }));
        await store.appendSdkSessionEvents(failedTeardownTask.id, interruptedRef.id, [
            JSON.stringify({
                seq: 1,
                sessionId: interruptedRef.id,
                timestamp: new Date().toISOString(),
                event: {
                    type: "turn.started",
                    turnId: "t-old",
                    startedAt: new Date().toISOString(),
                },
            }),
        ]);

        let failStartCalls = 0;
        let retryTeardownAttempts = 0;
        let allowRetryTeardownSuccess = false;
        let replacementClosed = false;
        let markFailTeardownEntered: () => void = () => {};
        const failTeardownEntered = new Promise<void>((resolve) => {
            markFailTeardownEntered = resolve;
        });
        const failTeardownDriver: SdkSessionDriver = {
            supportedAgents: ["claude"],
            managesProcessTree: true,
            async start(ctx, callbacks) {
                failStartCalls += 1;
                if (failStartCalls === 1) {
                    callbacks.onChildPid?.(9302, new Date().toISOString());
                    const abortPromise = new Promise<void>((resolve) => {
                        if (ctx.signal?.aborted) {
                            resolve();
                            return;
                        }
                        ctx.signal?.addEventListener("abort", () => resolve(), { once: true });
                    });
                    markFailTeardownEntered();
                    await abortPromise;
                    const err = new Error("descendant survived startup abort") as Error & {
                        retryTeardown?: () => Promise<void>;
                    };
                    err.name = "SdkStartupTeardownError";
                    err.retryTeardown = async () => {
                        retryTeardownAttempts += 1;
                        if (!allowRetryTeardownSuccess) {
                            throw new Error("descendant survived startup abort");
                        }
                    };
                    throw err;
                }
                callbacks.onChildPid?.(9303, new Date().toISOString());
                return {
                    managesProcessTree: true,
                    sendPrompt: async () => {},
                    interrupt: async () => {},
                    respondRequest: async () => {},
                    setConfig: async () => {},
                    close: async () => {
                        replacementClosed = true;
                    },
                    getPid: () => 9303,
                };
            },
        };
        const failTeardownLifecycle = createSessionLifecycle({
            apiToken: "master-token-secret",
            ptyManager: ptyManager as unknown as PtyManager,
            taskStore: store,
            settingsStore,
            broadcast: () => {},
            getPort: () => 4000,
            detectedEditors: [],
            trayStateTracker: tray,
            sessionQueue: queue,
        });
        const failTeardownManager = new SdkSessionManager({
            taskStore: store,
            trayStateTracker: tray,
            broadcast: () => {},
            sendToClient: () => true,
            sessionQueue: queue,
            getLiveOrStartingOwner: (id) => failTeardownLifecycle.getLiveOrStartingOwner(id),
            drivers: [failTeardownDriver],
        });
        failTeardownLifecycle.setSdkSessionManager(failTeardownManager);

        const resumeFailP = failTeardownLifecycle
            .resumeSession(interruptedRef.id)
            .catch((e: unknown) => e);
        await failTeardownEntered;

        // Concurrent close while resume is in-flight MUST reject with the teardown error
        // and MUST NOT delete SessionRef or .sdk.jsonl!
        await expectRejects(
            failTeardownLifecycle.closeClientSession(interruptedRef.id),
            /descendant survived startup abort/,
        );
        await resumeFailP;

        const taskAfterFirstClose = await store.getTask(failedTeardownTask.id);
        expect(taskAfterFirstClose?.sessions.some((s) => s.id === interruptedRef.id)).toBe(true);
        expect(
            await store.readSdkSessionEvents(failedTeardownTask.id, interruptedRef.id),
        ).toHaveLength(1);

        // Subsequent close retry MUST STILL surface the retained failed teardown and keep history!
        await expectRejects(
            failTeardownLifecycle.closeClientSession(interruptedRef.id),
            /descendant survived startup abort/,
        );
        const taskAfterSecondClose = await store.getTask(failedTeardownTask.id);
        expect(taskAfterSecondClose?.sessions.some((s) => s.id === interruptedRef.id)).toBe(true);
        expect(
            await store.readSdkSessionEvents(failedTeardownTask.id, interruptedRef.id),
        ).toHaveLength(1);

        // Attempting to resume while prior startup teardown is STILL unresolved MUST reject
        // WITHOUT spawning a replacement Claude process!
        await expectRejects(
            failTeardownLifecycle.resumeSession(interruptedRef.id),
            /descendant survived startup abort/,
        );
        expect(failStartCalls).toBe(1);
        expect(retryTeardownAttempts).toBeGreaterThanOrEqual(2);

        // Once retryTeardown succeeds, resume safely launches a replacement and closing stops it!
        allowRetryTeardownSuccess = true;
        await failTeardownLifecycle.resumeSession(interruptedRef.id);
        expect(failStartCalls).toBe(2);
        await failTeardownLifecycle.closeClientSession(interruptedRef.id);
        expect(replacementClosed).toBe(true);
        const taskAfterFinalClose = await store.getTask(failedTeardownTask.id);
        expect(taskAfterFinalClose?.sessions.some((s) => s.id === interruptedRef.id)).toBe(false);

        // 13) Retrying owner removal after a cancelled UNPUBLISHED launch failed startup teardown
        // still discovers the failed launch by owner and retries teardown until it succeeds.
        const unpubFailTask = await store.createTask({
            projectId,
            title: "Unpublished failed startup teardown retry on archive",
            description: "",
        });
        let unpubRetryCalls = 0;
        let allowUnpubRetrySuccess = false;
        let markUnpubFailEntered: () => void = () => {};
        const unpubFailEntered = new Promise<void>((resolve) => {
            markUnpubFailEntered = resolve;
        });
        const unpubFailDriver: SdkSessionDriver = {
            supportedAgents: ["claude"],
            managesProcessTree: true,
            async start(ctx, callbacks) {
                callbacks.onChildPid?.(9304, new Date().toISOString());
                const abortPromise = new Promise<void>((resolve) => {
                    if (ctx.signal?.aborted) {
                        resolve();
                        return;
                    }
                    ctx.signal?.addEventListener("abort", () => resolve(), { once: true });
                });
                markUnpubFailEntered();
                await abortPromise;
                const err = new Error("unpublished child still alive") as Error & {
                    retryTeardown?: () => Promise<void>;
                };
                err.name = "SdkStartupTeardownError";
                err.retryTeardown = async () => {
                    unpubRetryCalls += 1;
                    if (!allowUnpubRetrySuccess) {
                        throw new Error("unpublished child still alive");
                    }
                };
                throw err;
            },
        };
        const unpubFailLifecycle = createSessionLifecycle({
            apiToken: "master-token-secret",
            ptyManager: ptyManager as unknown as PtyManager,
            taskStore: store,
            settingsStore,
            broadcast: () => {},
            getPort: () => 4000,
            detectedEditors: [],
            trayStateTracker: tray,
            sessionQueue: queue,
        });
        const unpubFailManager = new SdkSessionManager({
            taskStore: store,
            trayStateTracker: tray,
            broadcast: () => {},
            sendToClient: () => true,
            sessionQueue: queue,
            getLiveOrStartingOwner: (id) => unpubFailLifecycle.getLiveOrStartingOwner(id),
            drivers: [unpubFailDriver],
        });
        unpubFailLifecycle.setSdkSessionManager(unpubFailManager);

        const unpubLaunchP = unpubFailLifecycle
            .createSessionWithMeta({
                owner: { taskId: unpubFailTask.id },
                type: "claude",
                mode: "sdk",
            })
            .catch((e: unknown) => e);
        await unpubFailEntered;

        let unpubRemovalRan = false;
        // 1st removal cancels the unpublished launch and rejects on startup teardown failure
        await expectRejects(
            unpubFailLifecycle.withTaskCascadeRemoval(
                unpubFailTask.id,
                async () => {
                    unpubRemovalRan = true;
                },
                { chats: "delete" },
            ),
            /unpublished child still alive/,
        );
        await unpubLaunchP;
        expect(unpubRemovalRan).toBe(false);
        // Even though SdkSessionManager reports 0 active sessions for the failed unpublished
        // launch, lifecycle reports the unresolved startup teardown so data-folder changes block.
        expect(unpubFailManager.activeSessionCount()).toBe(0);
        expect(unpubFailLifecycle.unresolvedStartupTeardownCount()).toBe(1);

        // 2nd removal retry (launch is no longer inFlight and never wrote a SessionRef!)
        // MUST STILL invoke retryTeardown and reject without running removal work!
        await expectRejects(
            unpubFailLifecycle.withTaskCascadeRemoval(
                unpubFailTask.id,
                async () => {
                    unpubRemovalRan = true;
                },
                { chats: "delete" },
            ),
            /unpublished child still alive/,
        );
        expect(unpubRetryCalls).toBe(1);
        expect(unpubRemovalRan).toBe(false);

        // 3rd removal retry succeeds once retryTeardown confirms teardown!
        allowUnpubRetrySuccess = true;
        await unpubFailLifecycle.withTaskCascadeRemoval(
            unpubFailTask.id,
            async () => {
                unpubRemovalRan = true;
            },
            { chats: "delete" },
        );
        expect(unpubRetryCalls).toBe(2);
        expect(unpubRemovalRan).toBe(true);
        expect(unpubFailLifecycle.unresolvedStartupTeardownCount()).toBe(0);

        // 14) Failed teardown during PUBLICATION ROLLBACK for a managesProcessTree driver
        // retains the rollback teardown in failedStartupTeardowns (with ownerKeys + retry),
        // blocking replacement resume and owner removal until teardown succeeds!
        const rollbackFailTask = await store.createTask({
            projectId,
            title: "Publication rollback failed teardown retention",
            description: "",
        });
        let rollbackCloseCalls = 0;
        let allowRollbackCloseSuccess = false;
        let rollbackStartCalls = 0;
        const rollbackFailDriver: SdkSessionDriver = {
            supportedAgents: ["claude"],
            managesProcessTree: true,
            async start(_ctx, callbacks) {
                rollbackStartCalls += 1;
                callbacks.onChildPid?.(9305, new Date().toISOString());
                return {
                    managesProcessTree: true,
                    sendPrompt: async () => {},
                    interrupt: async () => {},
                    respondRequest: async () => {},
                    setConfig: async () => {},
                    close: async () => {
                        rollbackCloseCalls += 1;
                        if (!allowRollbackCloseSuccess) {
                            throw new Error("rollback teardown failed");
                        }
                    },
                    getPid: () => 9305,
                };
            },
        };
        const rollbackFailLifecycle = createSessionLifecycle({
            apiToken: "master-token-secret",
            ptyManager: ptyManager as unknown as PtyManager,
            taskStore: store,
            settingsStore,
            broadcast: () => {},
            getPort: () => 4000,
            detectedEditors: [],
            trayStateTracker: tray,
            sessionQueue: queue,
        });
        const rollbackFailManager = new SdkSessionManager({
            taskStore: store,
            trayStateTracker: tray,
            broadcast: () => {},
            sendToClient: () => true,
            sessionQueue: queue,
            getLiveOrStartingOwner: (id) => rollbackFailLifecycle.getLiveOrStartingOwner(id),
            drivers: [rollbackFailDriver],
        });
        rollbackFailLifecycle.setSdkSessionManager(rollbackFailManager);

        // Force publication to fail while writing the task ref so rollback calls manager.stopSession()
        const origUpdateTaskForRollback = store.updateTask.bind(store);
        store.updateTask = async (id, updater) => {
            if (id === rollbackFailTask.id) {
                throw new Error("simulated publication disk failure");
            }
            return origUpdateTaskForRollback(id, updater);
        };
        try {
            await expectRejects(
                rollbackFailLifecycle.createSessionWithMeta({
                    owner: { taskId: rollbackFailTask.id },
                    type: "claude",
                    mode: "sdk",
                }),
                /rollback teardown failed/,
            );
        } finally {
            store.updateTask = origUpdateTaskForRollback;
        }
        expect(rollbackStartCalls).toBe(1);
        expect(rollbackCloseCalls).toBe(1);

        // Owner removal MUST discover the failed unpublished launch via ownerKeys and retry teardown!
        let rollbackArchiveRan = false;
        await expectRejects(
            rollbackFailLifecycle.withTaskCascadeRemoval(
                rollbackFailTask.id,
                async () => {
                    rollbackArchiveRan = true;
                },
                { chats: "delete" },
            ),
            /rollback teardown failed/,
        );
        expect(rollbackCloseCalls).toBe(2);
        expect(rollbackArchiveRan).toBe(false);

        // Once close() succeeds, owner removal retries teardown, clears it, and completes cleanly!
        allowRollbackCloseSuccess = true;
        // Also verify recheckUnresolvedStartupTeardowns() clears BOTH failedStartupTeardowns
        // AND the retained unpublished liveSessions entry before activeSessionCount() is checked!
        expect(rollbackFailManager.activeSessionCount()).toBe(1);
        expect(await rollbackFailLifecycle.recheckUnresolvedStartupTeardowns()).toBe(0);
        expect(rollbackFailManager.activeSessionCount()).toBe(0);
        await rollbackFailLifecycle.withTaskCascadeRemoval(
            rollbackFailTask.id,
            async () => {
                rollbackArchiveRan = true;
            },
            { chats: "delete" },
        );
        expect(rollbackCloseCalls).toBe(3);
        expect(rollbackArchiveRan).toBe(true);

        // 15) prepareForShutdown() retries retained failedStartupTeardowns from cancelled launches
        const shutdownRetryTask = await store.createTask({
            projectId,
            title: "Shutdown retries retained unpublished teardown",
            description: "",
        });
        let shutdownRetryCalls = 0;
        let markShutdownRetryEntered: () => void = () => {};
        const shutdownRetryEntered = new Promise<void>((resolve) => {
            markShutdownRetryEntered = resolve;
        });
        const shutdownRetryDriver: SdkSessionDriver = {
            supportedAgents: ["claude"],
            managesProcessTree: true,
            async start(ctx, callbacks) {
                callbacks.onChildPid?.(9306, new Date().toISOString());
                const abortPromise = new Promise<void>((resolve) => {
                    if (ctx.signal?.aborted) {
                        resolve();
                        return;
                    }
                    ctx.signal?.addEventListener("abort", () => resolve(), { once: true });
                });
                markShutdownRetryEntered();
                await abortPromise;
                const err = new Error("transient lookup failure on shutdown cancel") as Error & {
                    retryTeardown?: () => Promise<void>;
                };
                err.name = "SdkStartupTeardownError";
                err.retryTeardown = async () => {
                    shutdownRetryCalls += 1;
                };
                throw err;
            },
        };
        const shutdownRetryLifecycle = createSessionLifecycle({
            apiToken: "master-token-secret",
            ptyManager: ptyManager as unknown as PtyManager,
            taskStore: store,
            settingsStore,
            broadcast: () => {},
            getPort: () => 4000,
            detectedEditors: [],
            trayStateTracker: tray,
            sessionQueue: queue,
        });
        const shutdownRetryManager = new SdkSessionManager({
            taskStore: store,
            trayStateTracker: tray,
            broadcast: () => {},
            sendToClient: () => true,
            sessionQueue: queue,
            getLiveOrStartingOwner: (id) => shutdownRetryLifecycle.getLiveOrStartingOwner(id),
            drivers: [shutdownRetryDriver],
        });
        shutdownRetryLifecycle.setSdkSessionManager(shutdownRetryManager);

        const shutdownLaunchP = shutdownRetryLifecycle
            .createSessionWithMeta({
                owner: { taskId: shutdownRetryTask.id },
                type: "claude",
                mode: "sdk",
            })
            .catch((e: unknown) => e);
        await shutdownRetryEntered;

        await shutdownRetryLifecycle.prepareForShutdown();
        await shutdownLaunchP;
        expect(shutdownRetryCalls).toBe(1);

        // 16) recheckUnresolvedStartupTeardowns() stays non-zero while process cleanup still fails,
        //     and recovers to 0 once cleanup succeeds so data-folder changes are unblocked.
        const recheckTask = await store.createTask({
            projectId,
            title: "Data-folder recheck retained startup teardown",
            description: "",
        });
        let recheckRetryCalls = 0;
        let allowRecheckSuccess = false;
        const recheckDriver: SdkSessionDriver = {
            supportedAgents: ["claude"],
            managesProcessTree: true,
            async start(_ctx, callbacks) {
                callbacks.onChildPid?.(9307, new Date().toISOString());
                const err = new Error("initial startup teardown timed out") as Error & {
                    retryTeardown?: () => Promise<void>;
                };
                err.name = "SdkStartupTeardownError";
                err.retryTeardown = async () => {
                    recheckRetryCalls += 1;
                    if (!allowRecheckSuccess) {
                        throw new Error("descendant still alive");
                    }
                };
                throw err;
            },
        };
        const recheckLifecycle = createSessionLifecycle({
            apiToken: "master-token-secret",
            ptyManager: ptyManager as unknown as PtyManager,
            taskStore: store,
            settingsStore,
            broadcast: () => {},
            getPort: () => 4000,
            detectedEditors: [],
            trayStateTracker: tray,
            sessionQueue: queue,
        });
        const recheckManager = new SdkSessionManager({
            taskStore: store,
            trayStateTracker: tray,
            broadcast: () => {},
            sendToClient: () => true,
            sessionQueue: queue,
            getLiveOrStartingOwner: (id) => recheckLifecycle.getLiveOrStartingOwner(id),
            drivers: [recheckDriver],
        });
        recheckLifecycle.setSdkSessionManager(recheckManager);

        await expectRejects(
            recheckLifecycle.createSessionWithMeta({
                owner: { taskId: recheckTask.id },
                type: "claude",
                mode: "sdk",
            }),
            /initial startup teardown timed out/,
        );
        expect(recheckManager.activeSessionCount()).toBe(0);

        // Still genuinely unresolved -> recheck retries and continues blocking
        expect(await recheckLifecycle.recheckUnresolvedStartupTeardowns()).toBe(1);
        expect(recheckRetryCalls).toBe(1);

        // Process tree stops -> next recheck confirms cleanup and unblocks data-folder changes!
        allowRecheckSuccess = true;
        expect(await recheckLifecycle.recheckUnresolvedStartupTeardowns()).toBe(0);
        expect(recheckRetryCalls).toBe(2);
        expect(recheckLifecycle.unresolvedStartupTeardownCount()).toBe(0);

        // 17) Pre-publication process exit (onProcessExit before delayed onExit) blocks
        //     publication on resume and preserves the existing interrupted `.sdk.jsonl`!
        const prePubTask = await store.createTask({
            projectId,
            title: "Pre-publish onProcessExit preserves resumed transcript",
            description: "",
        });
        const resumeSid = "s-r34-prepub-resume";
        await store.appendSdkSessionEvents(prePubTask.id, resumeSid, [
            JSON.stringify({
                v: 1,
                timestamp: "2026-12-12T08:00:00.000Z",
                event: {
                    type: "turn.started",
                    turnId: "t-old",
                    startedAt: "2026-12-12T08:00:00.000Z",
                },
            }),
        ]);
        await store.updateTask(prePubTask.id, (t) => ({
            ...t,
            sessions: [
                {
                    id: resumeSid,
                    type: "claude",
                    mode: "sdk",
                    label: "Claude",
                    createdAt: "2026-12-12T08:00:00.000Z",
                    instance: config.instanceId,
                    bootId: "old-boot",
                    state: "interrupted",
                    cwd: projectPath,
                    nativeSessionId: "00000000-0000-4000-8000-000000000340",
                },
            ],
        }));

        let fireDelayedExit: () => void = () => {};
        const prePubDriver: SdkSessionDriver = {
            supportedAgents: ["claude"],
            managesProcessTree: true,
            async start(_ctx, callbacks) {
                callbacks.onChildPid?.(9340, new Date().toISOString());
                // Simulate process crashing right as start() resolves while descendant
                // teardown delays onExit() until after publication attempts to commit!
                callbacks.onProcessExit?.();
                fireDelayedExit = () => callbacks.onExit(1, "crashed");
                return {
                    managesProcessTree: true,
                    sendPrompt: async () => {},
                    interrupt: async () => {},
                    respondRequest: async () => {},
                    close: async () => {},
                    getPid: () => 9340,
                };
            },
        };
        const prePubLifecycle = createSessionLifecycle({
            apiToken: "master-token-secret",
            ptyManager: ptyManager as unknown as PtyManager,
            taskStore: store,
            settingsStore,
            broadcast: () => {},
            getPort: () => 4000,
            detectedEditors: [],
            trayStateTracker: tray,
            sessionQueue: queue,
        });
        const prePubManager = new SdkSessionManager({
            taskStore: store,
            trayStateTracker: tray,
            broadcast: () => {},
            sendToClient: () => true,
            sessionQueue: queue,
            getLiveOrStartingOwner: (id) => prePubLifecycle.getLiveOrStartingOwner(id),
            drivers: [prePubDriver],
        });
        prePubLifecycle.setSdkSessionManager(prePubManager);

        await expectRejects(prePubLifecycle.resumeSession(resumeSid), /exited before/i);
        fireDelayedExit();
        await queue.run(resumeSid, async () => {});

        // Resumed interrupted ref and its `.sdk.jsonl` transcript MUST remain intact!
        const prePubPreservedTask = await store.getTask(prePubTask.id);
        expect(prePubPreservedTask?.sessions.find((s) => s.id === resumeSid)?.state).toBe(
            "interrupted",
        );
        const prePubPreservedHistory = await store.readSdkSessionEvents(prePubTask.id, resumeSid);
        expect(prePubPreservedHistory).toHaveLength(1);
    });
});
