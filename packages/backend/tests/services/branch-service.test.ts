import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdir } from "fs/promises";
import { join } from "path";
import type { GitBranchHold, Project, TaskWorktree } from "@taskflow/shared";
import { createBranchService } from "../../src/services/branch-service";
import { git } from "../../src/services/git-helpers";
import { TaskStore } from "../../src/services/task-store";
import { expectRejects } from "../expect-rejects";
import { configure, createRepoWithOrigin, type RepoWithOrigin } from "../git-repo";

let r: RepoWithOrigin;
let store: TaskStore;
let project: Project;
let service: ReturnType<typeof createBranchService>;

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
    project = await store.addProject({ name: "repo", path: r.repo });
    service = createBranchService({ taskStore: store });
});
afterEach(async () => {
    await r.remove();
});

function createTask(
    worktree: Partial<TaskWorktree>,
    rest: { projectId?: string; parentId?: string; title?: string; description?: string } = {},
) {
    return store.createTask({
        projectId: project.id,
        title: "Topic",
        description: "",
        ...rest,
        worktree: { enabled: true, path: null, branch: null, pr: null, ...worktree },
    });
}

async function holds(projectId = project.id): Promise<Record<string, GitBranchHold | null>> {
    const { branches } = await service.list(projectId, false);
    return Object.fromEntries(branches.map(({ name, hold }) => [name, hold]));
}

describe("what holds a branch", () => {
    test("a task, a worktree of nobody, a folder elsewhere, or nothing", async () => {
        const taskPath = join(r.repo, ".worktrees", "topic");
        const leftPath = join(r.repo, ".worktrees", "left");
        const outsidePath = join(r.root, "outside");
        await r.run("worktree", "add", "-q", "-b", "task/topic", taskPath);
        await r.run("worktree", "add", "-q", "-b", "left", leftPath);
        await r.run("worktree", "add", "-q", "-b", "outside", outsidePath);
        await r.run("branch", "free");
        await r.run("push", "-q", "origin", "main:free-on-origin");
        await r.run("fetch", "-q", "origin");
        const task = await createTask({ path: taskPath, branch: "task/topic" });

        expect(await holds()).toEqual({
            main: { kind: "elsewhere", path: r.repo, isMain: true },
            "task/topic": { kind: "task", taskId: task.id, title: "Topic", archived: false },
            left: { kind: "worktree", path: leftPath },
            outside: { kind: "elsewhere", path: outsidePath, isMain: false },
            free: null,
            "free-on-origin": null,
        });
    });

    test("the base, when nothing has it checked out", async () => {
        await r.run("checkout", "-q", "-b", "work");
        expect(await holds()).toEqual({
            main: { kind: "base" },
            work: { kind: "elsewhere", path: r.repo, isMain: true },
        });
    });

    test("an archived task, but an active one first", async () => {
        await r.run("branch", "topic");
        const archived = await createTask({ branch: "topic" }, { title: "Old" });
        await store.archiveTask(archived.id);
        expect((await holds()).topic).toEqual({
            kind: "task",
            taskId: archived.id,
            title: "Old",
            archived: true,
        });
        const active = await createTask({ branch: "topic" });
        expect((await holds()).topic).toMatchObject({ taskId: active.id, archived: false });
    });

    test("no task whose worktree was turned off, and no subtask", async () => {
        await r.run("branch", "topic");
        const parent = await createTask({ enabled: false, branch: "topic" });
        await createTask({ branch: "topic" }, { parentId: parent.id });
        expect((await holds()).topic).toBeNull();
    });

    test("a task holds its own branch and the one its worktree was switched to", async () => {
        const path = join(r.repo, ".worktrees", "topic");
        await r.run("worktree", "add", "-q", "-b", "topic", path);
        await git(["checkout", "-q", "-b", "other"], path);
        const task = await createTask({ path, branch: "topic" });
        expect(await holds()).toMatchObject({
            topic: { kind: "task", taskId: task.id },
            other: { kind: "task", taskId: task.id },
        });
    });

    test("the task that a branch belongs to comes before the one that has switched to it", async () => {
        const path = join(r.repo, ".worktrees", "first");
        await r.run("worktree", "add", "-q", "-b", "first", path);
        await git(["checkout", "-q", "-b", "second"], path);
        await createTask({ path, branch: "first" });
        const second = await createTask({ branch: "second" });
        expect((await holds()).second).toMatchObject({ kind: "task", taskId: second.id });
    });

    test("a task of another project counts only in the same repository", async () => {
        const folder = join(r.repo, "app");
        await mkdir(folder);
        const sub = await store.addProject({ name: "app", path: folder });
        const foreignPath = join(r.root, "foreign");
        await git(["init", "-q", "-b", "main", foreignPath], r.root);
        await configure(foreignPath);
        const foreign = await store.addProject({ name: "foreign", path: foreignPath });
        await r.run("branch", "shared");
        await r.run("branch", "foreign");
        const task = await createTask({ branch: "shared" });
        await createTask({ branch: "foreign" }, { projectId: foreign.id });

        const held = await holds(sub.id);
        expect(held.shared).toMatchObject({ kind: "task", taskId: task.id });
        expect(held.foreign).toBeNull();
    });

    test("an untitled task has the first line of its description", async () => {
        await r.run("branch", "topic");
        await createTask({ branch: "topic" }, { title: "", description: "\nFix it\nsoon" });
        expect((await holds()).topic).toMatchObject({ title: "Fix it" });
    });
});

describe("the list", () => {
    test("has the worktrees without a branch", async () => {
        const path = join(r.repo, ".worktrees", "detached");
        await r.run("worktree", "add", "-q", "--detach", path);
        const result = await service.list(project.id, false);
        expect(result.isGitRepo).toBe(true);
        expect(result.detachedWorktrees).toEqual([{ path, head: await r.head(r.repo) }]);
    });

    test("asks origin only when told to", async () => {
        await r.runOther("push", "-q", "origin", "main:new");
        const known = await service.list(project.id, false);
        expect(known.originReached).toBeNull();
        expect(known.branches.map((branch) => branch.name)).toEqual(["main"]);

        const fetched = await service.list(project.id, true);
        expect(fetched.originReached).toBe(true);
        expect(fetched.branches.map((branch) => branch.name).sort()).toEqual(["main", "new"]);
    });

    test("comes again with the states", async () => {
        await r.run("branch", "topic");
        const list = await service.list(project.id, false);
        expect(await service.states(project.id)).toEqual({
            ...list,
            states: { topic: { merged: true } },
        });
    });

    test("is empty for a folder without git", async () => {
        const path = join(r.root, "plain");
        await mkdir(path);
        const plain = await store.addProject({ name: "plain", path });
        const empty = {
            isGitRepo: false,
            base: null,
            originReached: null,
            branches: [],
            detachedWorktrees: [],
        };
        expect(await service.list(plain.id, true)).toEqual(empty);
        expect(await service.states(plain.id)).toEqual({ ...empty, states: {} });
    });

    test("refuses an unknown project", async () => {
        await expectRejects(service.list("nope", false), "Project not found");
        await expectRejects(service.states("nope"), "Project not found");
    });
});

describe("creating something on a free branch", () => {
    /** Creates the task that then has the branch. */
    const take = (branch: string, projectId = project.id) =>
        service.withFreeBranch(projectId, branch, () =>
            createTask({ branch, existingBranch: true }, { projectId, title: "New" }),
        );

    test("says why a branch is refused, and creates nothing", async () => {
        const leftPath = join(r.repo, ".worktrees", "left");
        const outsidePath = join(r.root, "outside");
        await r.run("worktree", "add", "-q", "-b", "left", leftPath);
        await r.run("worktree", "add", "-q", "-b", "outside", outsidePath);
        await r.run("branch", "used");
        await r.run("branch", "old");
        await r.run("checkout", "-q", "-b", "work");
        await createTask({ branch: "used" }, { title: "Topic" });
        const archived = await createTask({ branch: "old" }, { title: "Done" });
        await store.archiveTask(archived.id);

        for (const [branch, message] of [
            ["nope", 'Branch "nope" was not found'],
            ["used", 'Branch "used" is used by the task "Topic"'],
            ["old", 'Branch "old" is used by the archived task "Done"'],
            ["left", `Branch "left" is checked out in ${leftPath}`],
            ["outside", `Branch "outside" is checked out in ${outsidePath}`],
            ["work", `Branch "work" is checked out in ${r.repo}`],
            ["main", 'Branch "main" is the project\'s main branch'],
        ]) {
            await expectRejects(take(branch), message);
        }
        expect((await store.listTasks()).map((task) => task.title)).toEqual(["Topic"]);
    });

    test("fetches a branch that is not known here yet", async () => {
        await r.runOther("push", "-q", "origin", "main:new");
        expect(await take("new")).toMatchObject({ worktree: { branch: "new" } });
    });

    test("only one of two gets the branch, also through another project in the repository", async () => {
        const folder = join(r.repo, "app");
        await mkdir(folder);
        const sub = await store.addProject({ name: "app", path: folder });
        for (const [branch, second] of [
            ["one", project.id],
            ["two", sub.id],
        ]) {
            await r.run("branch", branch);
            const results = await Promise.allSettled([take(branch), take(branch, second)]);
            const refused = results.filter((result) => result.status === "rejected");
            expect(refused.map(({ reason }) => String(reason))).toEqual([
                `Error: Branch "${branch}" is used by the task "New"`,
            ]);
        }
        expect(await store.listTasks()).toHaveLength(2);
    });

    test("goes on after one that failed", async () => {
        await r.run("branch", "topic");
        await expectRejects(
            service.withFreeBranch(project.id, "topic", () => Promise.reject(new Error("full"))),
            "full",
        );
        await take("topic");
    });
});
