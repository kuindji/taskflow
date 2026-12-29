import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { existsSync } from "fs";
import { writeFile } from "fs/promises";
import { join } from "path";
import {
    MSG,
    type Task,
    type TaskCreatePayload,
    type TaskDeletePayload,
    type TaskWorktree,
    type WsEvent,
} from "@taskflow/shared";
import { ApiRouter } from "../../src/api/router";
import { registerTaskRoutes } from "../../src/api/routes/task-routes";
import { registerTaskHandlers } from "../../src/handlers/task";
import { createBranchService } from "../../src/services/branch-service";
import { git } from "../../src/services/git-helpers";
import { GitService } from "../../src/services/git-service";
import { TaskStore } from "../../src/services/task-store";
import { createWorktreeSetup } from "../../src/services/worktree-setup";
import { expectRejects } from "../expect-rejects";
import { createRepoWithOrigin, type RepoWithOrigin } from "../git-repo";
import { TestRouter } from "../test-router";

type CreateRequest = Partial<Omit<TaskCreatePayload, "branch">> & { branch?: unknown };
type Reply = { status: number; body: Record<string, unknown> };

for (const via of ["WebSocket", "HTTP"] as const) {
    describe(`tasks on existing branches over ${via}`, () => {
        let r: RepoWithOrigin;
        let store: TaskStore;
        let projectId: string;
        let gitService: GitService;
        let router: TestRouter;
        let apiRouter: ApiRouter;
        let generatedTitles: string[];
        let events: WsEvent[];
        let setups: Promise<void>[];

        beforeEach(async () => {
            r = await createRepoWithOrigin();
            const data = join(r.root, "data");
            store = new TaskStore({
                projectsFile: join(data, "projects.json"),
                tasksDir: join(data, "tasks"),
                archiveDir: join(data, "archive"),
                sessionLogsDir: join(data, "session-logs"),
                taskLogsDir: join(data, "task-logs"),
            });
            await store.init();
            projectId = (await store.addProject({ name: "repo", path: r.repo })).id;
            gitService = new GitService();
            router = new TestRouter();
            apiRouter = new ApiRouter();
            generatedTitles = [];
            events = [];
            setups = [];
            const branches = createBranchService({ taskStore: store });
            const broadcast = (event: WsEvent) => void events.push(event);
            const setup = createWorktreeSetup({
                taskStore: store,
                gitService,
                branches,
                broadcast,
            });
            const createWorktree = (...args: Parameters<typeof setup.createWorktreeForTask>) => {
                const done = setup.createWorktreeForTask(...args);
                setups.push(done);
                return done;
            };
            const shared = {
                gitService,
                branches,
                broadcast,
                browserTabService: { closeForOwner: async () => {} },
                generateTitle: (taskId: string) => void generatedTitles.push(taskId),
            };
            registerTaskHandlers({
                ...shared,
                router,
                store,
                createWorktree: (...args) => void createWorktree(...args),
            });
            registerTaskRoutes({
                ...shared,
                apiRouter,
                taskStore: store,
                createWorktree,
                ptyManager: {} as never,
                flowStore: { getFlowRunsForOwner: async () => [] } as never,
                flowRunner: {} as never,
            });
        });
        afterEach(async () => {
            await Promise.all(setups);
            await r.remove();
        });

        async function overHttp(method: string, path: string, body: unknown): Promise<Reply> {
            const request = new Request(`http://localhost/api${path}`, {
                method,
                body: JSON.stringify(body),
            });
            const response = await apiRouter.handle(request);
            if (!response) throw new Error("No HTTP route");
            return { status: response.status, body: (await response.json()) as Reply["body"] };
        }
        /** Replies as HTTP does; a refusal over the WebSocket has no status of its own. */
        async function overWebSocket(type: string, payload: unknown): Promise<Reply> {
            try {
                const body = (await router.handle(type, payload)) as Reply["body"];
                await Promise.all(setups);
                return { status: 201, body };
            } catch (error) {
                return { status: 0, body: { error: (error as Error).message } };
            }
        }
        function create(request: CreateRequest): Promise<Reply> {
            return via === "HTTP"
                ? overHttp("POST", `/projects/${projectId}/tasks`, request)
                : overWebSocket(MSG.TASK_CREATE, { projectId, ...request });
        }
        async function createTask(request: CreateRequest): Promise<Task> {
            const { status, body } = await create({ worktree: true, ...request });
            expect(status).toBe(201);
            const task = await store.getTask(String(body.id));
            if (!task) throw new Error("The task was not stored");
            return task;
        }
        async function remove(id: string, how: Omit<TaskDeletePayload, "id">) {
            const reply =
                via === "HTTP"
                    ? await overHttp("DELETE", `/tasks/${id}`, how)
                    : await overWebSocket(MSG.TASK_DELETE, { id, ...how });
            expect(reply.body).toEqual({ success: true });
            expect(await store.getTask(id)).toBeNull();
        }
        async function branchNames(repo = r.repo): Promise<string[]> {
            const { stdout } = Bun.spawnSync(
                ["git", "for-each-ref", "--format=%(refname:lstrip=2)", "refs/heads"],
                { cwd: repo },
            );
            return stdout.toString().trim().split("\n");
        }
        const folder = (name: string) => join(r.repo, ".worktrees", name);
        const refsChanged = () =>
            events.filter(({ type }) => type === MSG.GIT_REPO_REFS_CHANGED).length;

        describe("create", () => {
            it.if(via === "HTTP")("lists the branches for the CLI", async () => {
                const ask = async (id: string) => {
                    const url = `http://localhost/api/projects/${id}/branches`;
                    const response = await apiRouter.handle(new Request(url));
                    return { status: response?.status, body: (await response?.json()) as unknown };
                };
                const listed = await ask(projectId);
                expect(listed.status).toBe(200);
                expect(listed.body).toMatchObject({ isGitRepo: true, base: "main" });
                expect((await ask("nope")).status).toBe(404);
            });

            it("takes its title from the branch when it has none, and no title is generated", async () => {
                await r.run("branch", "task/fix-login");
                await r.run("branch", "other");
                const task = await createTask({ branch: " task/fix-login " });
                expect(task.title).toBe("fix-login");
                expect(task.description).toBe("");
                expect(task.worktree).toEqual({
                    enabled: true,
                    path: folder("fix-login"),
                    branch: "task/fix-login",
                    pr: null,
                    existingBranch: true,
                });

                const named = await createTask({
                    branch: "other",
                    title: "Mine",
                    description: "Go on",
                });
                expect(named).toMatchObject({ title: "Mine", description: "Go on" });
                expect(generatedTitles).toEqual([]);
                expect(await branchNames()).toEqual(["main", "other", "task/fix-login"]);
            });

            it("finds a branch that is only on origin and was not fetched yet", async () => {
                await r.runOther("checkout", "-q", "-b", "topic");
                const pushed = await r.commit(r.other, "topic.txt", "one");
                await r.runOther("push", "-q", "origin", "topic");
                const task = await createTask({ branch: "topic" });
                expect(await r.head(task.worktree.path ?? "")).toBe(pushed);
            });

            it("refuses what can't have a branch, and stores no task", async () => {
                await r.run("branch", "topic");
                const parent = await store.createTask({ projectId, title: "P", description: "" });
                const request = { branch: "topic", description: "x" };
                const conflict = via === "HTTP" ? 409 : 0;
                const invalid = via === "HTTP" ? 400 : 0;
                for (const [refused, status, error] of [
                    [
                        { ...request, worktree: true, parentId: parent.id },
                        invalid,
                        "A subtask shares its parent's worktree",
                    ],
                    [request, invalid, "A branch needs a worktree"],
                    [
                        { ...request, worktree: true, branch: " " },
                        invalid,
                        'Field "branch" must be a non-empty string',
                    ],
                    [
                        { ...request, worktree: true, branch: 5 },
                        invalid,
                        'Field "branch" must be a non-empty string',
                    ],
                    [
                        { ...request, worktree: true, branch: "nope" },
                        conflict,
                        'Branch "nope" was not found',
                    ],
                    [
                        { ...request, worktree: true, branch: "main" },
                        conflict,
                        `Branch "main" is checked out in ${r.repo}`,
                    ],
                ] as const) {
                    expect(await create(refused)).toEqual({ status, body: { error } });
                }
                expect(await store.listTasks()).toHaveLength(1);
            });

            it("gives the branch to one of two requests at once", async () => {
                await r.run("branch", "topic");
                const replies = await Promise.all(
                    ["A", "B"].map((title) => create({ worktree: true, branch: "topic", title })),
                );
                const [task] = await store.listTasks();
                expect(await store.listTasks()).toHaveLength(1);
                expect(replies.filter(({ status }) => status !== 201)).toEqual([
                    {
                        status: via === "HTTP" ? 409 : 0,
                        body: { error: `Branch "topic" is used by the task "${task.title}"` },
                    },
                ]);
            });
        });

        describe("delete", () => {
            it("keeps the worktree, removes it alone, or removes the branch as well", async () => {
                for (const [name, how, kept] of [
                    ["both", {}, [true, true]],
                    ["branch", { deleteWorktreeOnly: true }, [false, true]],
                    ["nothing", { deleteWorktree: true }, [false, false]],
                ] as const) {
                    const before = refsChanged();
                    const task = await createTask({ title: name, description: "x" });
                    expect(task.worktree.branch).toBe(`task/${name}`);
                    await remove(task.id, how);
                    const names = await branchNames();
                    expect([existsSync(folder(name)), names.includes(`task/${name}`)]).toEqual([
                        ...kept,
                    ]);
                    expect(refsChanged() - before).toBe(name === "both" ? 0 : 1);
                }
            });

            it("deletes the local branch of a task that was set up on it, not origin's", async () => {
                await r.run("branch", "topic");
                await r.run("push", "-q", "origin", "topic");
                const task = await createTask({ branch: "topic" });
                await remove(task.id, { deleteWorktree: true });
                expect(existsSync(folder("topic"))).toBe(false);
                expect(await branchNames()).toEqual(["main"]);
                expect(await branchNames(r.origin)).toEqual(["main", "topic"]);
            });

            it("lets a new task have the branch that was kept", async () => {
                const first = await createTask({ title: "Topic", description: "x" });
                await remove(first.id, { deleteWorktreeOnly: true });
                const second = await createTask({ branch: "task/topic" });
                expect(second.worktree.path).toBe(folder("topic"));
            });

            const failedOn = (branch: string, worktree: Partial<TaskWorktree>) =>
                store.createTask({
                    projectId,
                    title: "Failed",
                    description: "",
                    worktree: {
                        enabled: true,
                        path: null,
                        branch,
                        pr: null,
                        setupError: "init failed",
                        ...worktree,
                    },
                });

            it("never deletes a branch that was there before a setup that failed", async () => {
                await r.run("worktree", "add", "-q", "-b", "topic", folder("topic-2"));
                const task = await failedOn("topic", {
                    existingBranch: true,
                    setupPath: folder("topic-2"),
                });
                await remove(task.id, { deleteWorktree: true });
                expect(existsSync(folder("topic-2"))).toBe(false);
                expect(await branchNames()).toEqual(["main", "topic"]);
            });

            it("leaves a worktree alone that the failed setup didn't make", async () => {
                const mine = folder("mine");
                await r.run("worktree", "add", "-q", "-b", "topic", mine);
                await writeFile(join(mine, "draft.txt"), "unsaved");
                const task = await failedOn("topic", {
                    existingBranch: true,
                    setupPath: folder("topic"),
                });
                await remove(task.id, { deleteWorktree: true });
                expect(existsSync(join(mine, "draft.txt"))).toBe(true);
                expect(await branchNames()).toEqual(["main", "topic"]);
            });

            it("leaves a worktree alone that isn't the task's, at the path on its record", async () => {
                const moved = join(r.root, "moved");
                for (const [name, reason] of [
                    ["moved", `Branch "task/moved" is checked out in ${moved}`],
                    ["deleted", `another task uses ${folder("deleted")}`],
                ]) {
                    const first = await createTask({ title: name, description: "x" });
                    const path = folder(name);
                    if (name === "moved") await r.run("worktree", "move", path, moved);
                    else {
                        await r.run("worktree", "remove", path);
                        // Still in its setup: the path is not on its record yet.
                        await store.createTask({
                            projectId,
                            title: "Second",
                            description: "",
                            worktree: { enabled: true, path: null, branch: "second", pr: null },
                        });
                    }
                    const branch = name === "moved" ? "manual" : "second";
                    await r.run("worktree", "add", "-q", "-b", branch, path);
                    await writeFile(join(path, "draft.txt"), "unsaved");

                    const how = { deleteWorktreeOnly: true };
                    const { body } = await (via === "HTTP"
                        ? overHttp("DELETE", `/tasks/${first.id}`, how)
                        : overWebSocket(MSG.TASK_DELETE, { id: first.id, ...how }));

                    expect(body).toEqual({
                        success: true,
                        cleanupError: `Task deleted, but worktree cleanup failed: remove worktree: ${reason}`,
                    });
                    expect(existsSync(join(path, "draft.txt"))).toBe(true);
                }
            });

            it("leaves the old path of a moved worktree alone during a rebase, too", async () => {
                const task = await createTask({ title: "Topic", description: "x" });
                const path = folder("topic");
                const moved = join(r.root, "moved");
                await r.commit(path, "base.txt", "branch");
                await r.commit(r.repo, "base.txt", "main");
                await r.run("worktree", "move", path, moved);
                await r.run("worktree", "add", "-q", "-b", "manual", path);
                await writeFile(join(path, "draft.txt"), "unsaved");
                await expectRejects(git(["rebase", "main"], moved));

                const how = { deleteWorktreeOnly: true };
                const { body } = await (via === "HTTP"
                    ? overHttp("DELETE", `/tasks/${task.id}`, how)
                    : overWebSocket(MSG.TASK_DELETE, { id: task.id, ...how }));

                expect(body.cleanupError).toBe(
                    `Task deleted, but worktree cleanup failed: remove worktree: Branch "task/topic" is checked out in ${moved}`,
                );
                expect(existsSync(join(path, "draft.txt"))).toBe(true);
            });

            it("refuses the branch to a task that is created while it is being deleted", async () => {
                const task = await createTask({ title: "Topic", description: "x" });
                const deleteBranch = gitService.deleteBranch.bind(gitService);
                let creating: Promise<Reply> | undefined;
                gitService.deleteBranch = async (...args) => {
                    creating = create({ worktree: true, branch: "task/topic", title: "Next" });
                    // Long enough for it to see the branch, and to wait for its turn.
                    await Bun.sleep(300);
                    await deleteBranch(...args);
                };
                await remove(task.id, { deleteWorktree: true });
                expect((await creating)?.body).toEqual({
                    error: 'Branch "task/topic" was not found',
                });
                expect(await store.listTasks()).toEqual([]);
            });

            it("leaves everything to a task that got the branch before the cleanup began", async () => {
                await r.run("branch", "task/topic");
                const failed = await failedOn("task/topic", {});
                const deleteTask = store.deleteTask.bind(store);
                store.deleteTask = async (id) => {
                    await deleteTask(id);
                    await r.run("worktree", "add", "-q", folder("topic"), "task/topic");
                    await store.createTask({
                        projectId,
                        title: "Next",
                        description: "",
                        worktree: {
                            enabled: true,
                            path: folder("topic"),
                            branch: "task/topic",
                            pr: null,
                            existingBranch: true,
                        },
                    });
                };
                await remove(failed.id, { deleteWorktree: true });
                expect(existsSync(folder("topic"))).toBe(true);
                expect(await branchNames()).toEqual(["main", "task/topic"]);
            });
        });
    });
}
