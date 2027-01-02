import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { mkdir, mkdtemp, realpath, rm } from "fs/promises";
import { join } from "path";
import { tmpdir } from "os";
import type { Task, WsEvent } from "@taskflow/shared";
import { MSG } from "@taskflow/shared";
import { createBranchService } from "../../src/services/branch-service";
import type { GitService } from "../../src/services/git-service";
import { ApiRouter } from "../../src/api/router";
import { TaskStore } from "../../src/services/task-store";
import { registerTaskRoutes } from "../../src/api/routes/task-routes";

describe("HTTP task worktree cleanup", () => {
    let root: string;
    let store: TaskStore;
    let router: ApiRouter;
    let projectId: string;
    let removed: string[];
    let branches: string[];
    let closed: string[];
    let hold: Promise<void> | undefined;
    let removeError: Error | undefined;
    let branchError: Error | undefined;
    let changedFiles: string[];
    let broadcasted: WsEvent[];
    beforeEach(async () => {
        root = await realpath(await mkdtemp(join(tmpdir(), "taskflow-http-cleanup-")));
        store = new TaskStore({
            projectsFile: join(root, "projects.json"),
            tasksDir: join(root, "tasks"),
            archiveDir: join(root, "archive"),
            sessionLogsDir: join(root, "sessions"),
            taskLogsDir: join(root, "logs"),
        });
        await store.init();
        await mkdir(join(root, "repo"));
        projectId = (await store.addProject({ path: join(root, "repo") })).id;
        removed = [];
        branches = [];
        closed = [];
        hold = undefined;
        removeError = undefined;
        branchError = undefined;
        changedFiles = [];
        broadcasted = [];
        const gitService = {
            async isBranchMerged() {
                return true;
            },
            async status() {
                return { stagedFiles: [], unstagedFiles: changedFiles.map((path) => ({ path })) };
            },
            async findBranchWorktree() {
                return null;
            },
            async removeWorktree(_repo: string, path: string) {
                removed.push(path);
                await hold;
                if (removeError) throw removeError;
            },
            async deleteBranch(_repo: string, branch: string) {
                branches.push(branch);
                if (branchError) throw branchError;
            },
        };
        router = new ApiRouter();
        registerTaskRoutes({
            branches: createBranchService({ taskStore: store }),
            apiRouter: router,
            taskStore: store,
            browserTabService: {
                closeForOwner: async (owner) => {
                    if ("taskId" in owner) closed.push(owner.taskId);
                },
            },
            gitService: gitService as unknown as GitService,
            ptyManager: {} as never,
            broadcast: (event) => {
                broadcasted.push(event);
            },
            flowStore: {
                getFlowRunsForOwner: async () => [],
                getAllActiveRuns: async () => [],
            } as never,
            flowRunner: {} as never,
        });
    });
    afterEach(async () => {
        await rm(root, { recursive: true, force: true });
    });
    async function task(parentId?: string): Promise<Task> {
        return store.createTask({
            projectId,
            title: "Cleanup",
            description: "",
            parentId,
            worktree: {
                enabled: true,
                path: join(root, "linked"),
                branch: "task/cleanup",
                pr: null,
            },
        });
    }
    async function remove(id: string): Promise<Response> {
        const response = await router.handle(
            new Request(`http://localhost/api/tasks/${id}`, {
                method: "DELETE",
                body: JSON.stringify({ deleteWorktree: true }),
            }),
        );
        if (!response) throw new Error("No HTTP route");
        return response;
    }
    it("delete waits for worktree cleanup before replying", async () => {
        const record = await task();
        let release = () => {};
        hold = new Promise<void>((resolve) => {
            release = resolve;
        });
        let replied = false;
        const pending = remove(record.id).then((response) => {
            replied = true;
            return response;
        });
        while (removed.length === 0) await Bun.sleep(1);
        try {
            expect(await store.getTask(record.id)).toBeNull();
            expect(closed).toContain(record.id);
            expect(replied).toBe(false);
        } finally {
            release();
            await pending;
        }
    });
    it("branch deletion still runs after removal fails", async () => {
        const record = await task();
        removeError = new Error("remove denied");
        const response = await remove(record.id);
        expect(response.status).toBe(200);
        expect(await response.json()).toEqual({
            success: true,
            cleanupError:
                "Task deleted, but worktree cleanup failed: remove worktree: remove denied",
        });
        expect(branches).toEqual(["task/cleanup"]);
    });
    it("both cleanup failures reach the response", async () => {
        const record = await task();
        removeError = new Error("remove denied");
        branchError = new Error("branch denied");
        const response = await remove(record.id);
        expect(response.status).toBe(200);
        expect(await response.json()).toEqual({
            success: true,
            cleanupError:
                "Task deleted, but worktree cleanup failed: remove worktree: remove denied; delete branch: branch denied",
        });
    });
    it("cleanup failure does not undo task deletion", async () => {
        const record = await task();
        branchError = new Error("branch denied");
        const response = await remove(record.id);
        expect(response.status).toBe(200);
        expect(await response.json()).toEqual({
            success: true,
            cleanupError: "Task deleted, but worktree cleanup failed: delete branch: branch denied",
        });
        expect(await store.getTask(record.id)).toBeNull();
    });
    it("subtask deletion never removes the shared worktree", async () => {
        const parent = await task();
        const child = await task(parent.id);
        expect(await (await remove(child.id)).json()).toEqual({ success: true });
        expect(removed).toEqual([]);
        expect(branches).toEqual([]);
        expect(await store.getTask(parent.id)).not.toBeNull();
    });
    it("disabling a subtask's worktree never removes the shared worktree", async () => {
        const parent = await task();
        const child = await task(parent.id);
        const response = await router.handle(
            new Request(`http://localhost/api/tasks/${child.id}/worktree`, {
                method: "PATCH",
                body: JSON.stringify({ enabled: false }),
            }),
        );
        expect(response?.status).toBe(400);
        expect(removed).toEqual([]);
        expect(branches).toEqual([]);
        expect((await store.getTask(child.id))?.worktree.enabled).toBe(true);
    });
    it("disabling a parent's worktree disables it on its subtasks", async () => {
        const parent = await task();
        const child = await task(parent.id);
        const archivedChild = await task(parent.id);
        await store.archiveTask(archivedChild.id);
        const response = await router.handle(
            new Request(`http://localhost/api/tasks/${parent.id}/worktree`, {
                method: "PATCH",
                body: JSON.stringify({ enabled: false }),
            }),
        );
        expect(response?.status).toBe(200);
        expect(removed).toEqual([join(root, "linked")]);
        expect((await store.getTask(child.id))?.worktree.enabled).toBe(false);
        expect((await store.getArchived(archivedChild.id))?.worktree.enabled).toBe(false);
    });
    it("disabling a worktree refuses to throw away uncommitted files", async () => {
        const record = await task();
        await mkdir(join(root, "linked"));
        changedFiles = ["draft.ts"];
        const disable = () =>
            router.handle(
                new Request(`http://localhost/api/tasks/${record.id}/worktree`, {
                    method: "PATCH",
                    body: JSON.stringify({ enabled: false }),
                }),
            );
        const response = await disable();
        expect(response?.status).toBe(409);
        expect(await response?.text()).toContain("uncommitted");
        expect(removed).toEqual([]);
        expect(branches).toEqual([]);
        expect((await store.getTask(record.id))?.worktree.enabled).toBe(true);

        changedFiles = [];
        expect((await disable())?.status).toBe(200);
        expect(removed).toEqual([join(root, "linked")]);
    });
    async function create(body: Record<string, unknown>): Promise<Response> {
        const response = await router.handle(
            new Request(`http://localhost/api/projects/${projectId}/tasks`, {
                method: "POST",
                body: JSON.stringify(body),
            }),
        );
        if (!response) throw new Error("No HTTP route");
        return response;
    }
    it("creating a task with parentId makes a subtask on the parent's worktree", async () => {
        const parent = await task();
        const response = await create({ description: "Follow-up", parentId: parent.id });
        expect(response.status).toBe(201);
        const created = (await response.json()) as Task;
        expect(created.parentId).toBe(parent.id);
        expect(created.worktree).toEqual(parent.worktree);
        expect((await store.getTask(created.id))?.parentId).toBe(parent.id);
    });
    it("creating a task under a missing or nested parent is rejected", async () => {
        const parent = await task();
        const child = await task(parent.id);
        expect((await create({ description: "x", parentId: "missing" })).status).toBe(400);
        expect((await create({ description: "x", parentId: child.id })).status).toBe(400);
        expect(await store.getSubtasks(child.id)).toEqual([]);
    });
    it("disabling a worktree preserves existingBranch, clears metadata on success, and rejects re-enable when missing", async () => {
        const record = await store.createTask({
            projectId,
            title: "Existing",
            description: "",
            worktree: {
                enabled: true,
                path: join(root, "linked"),
                branch: "feature/existing",
                pr: { number: 1, url: "https://example.com/1" },
                existingBranch: true,
            },
        });
        const disableRes = await router.handle(
            new Request(`http://localhost/api/tasks/${record.id}/worktree`, {
                method: "PATCH",
                body: JSON.stringify({ enabled: false }),
            }),
        );
        expect(disableRes?.status).toBe(200);
        expect(removed).toEqual([join(root, "linked")]);
        expect(branches).toEqual([]);
        const updated = await store.getTask(record.id);
        expect(updated?.worktree).toEqual({ enabled: false, path: null, branch: null, pr: null });

        const reenableRes = await router.handle(
            new Request(`http://localhost/api/tasks/${record.id}/worktree`, {
                method: "PATCH",
                body: JSON.stringify({ enabled: true }),
            }),
        );
        expect(reenableRes?.status).toBe(409);
    });
    it("disabling a worktree propagates removal failures without clearing metadata", async () => {
        const record = await task();
        removeError = new Error("worktree locked");
        const res = await router.handle(
            new Request(`http://localhost/api/tasks/${record.id}/worktree`, {
                method: "PATCH",
                body: JSON.stringify({ enabled: false }),
            }),
        );
        expect(res?.status).toBe(500);
        const still = await store.getTask(record.id);
        expect(still?.worktree.enabled).toBe(true);
        expect(still?.worktree.path).toBe(join(root, "linked"));
    });
    it("archiving a parent task over HTTP broadcasts TASK_UPDATED for archived subtasks too", async () => {
        const parent = await task();
        const child = await task(parent.id);
        broadcasted = [];
        const res = await router.handle(
            new Request(`http://localhost/api/tasks/${parent.id}/archive`, { method: "POST" }),
        );
        expect(res?.status).toBe(200);
        const updatedIds = broadcasted
            .filter((e) => e.type === MSG.TASK_UPDATED)
            .map((e) => (e.payload as Task).id);
        expect(updatedIds).toEqual([parent.id, child.id]);
    });
});
