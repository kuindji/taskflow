import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { existsSync } from "fs";
import { mkdir, mkdtemp, realpath, rm } from "fs/promises";
import { join } from "path";
import { tmpdir } from "os";
import type { Task, TaskWorktree } from "@taskflow/shared";
import { TaskStore } from "../../src/services/task-store";
import { createBranchService } from "../../src/services/branch-service";
import { fetchOrigin } from "../../src/services/git-branches";
import { git } from "../../src/services/git-helpers";
import { createWorktreeSetup } from "../../src/services/worktree-setup";
import { GitService } from "../../src/services/git-service";
import type { PtyManager } from "../../src/services/pty-manager";
import type { CreateSessionOpts } from "../../src/services/session-lifecycle";
import { createRepoWithOrigin, type RepoWithOrigin } from "../git-repo";

class FakeGitService {
    fail = false;
    created: string[] = [];
    removed: string[] = [];
    deletedBranches: string[] = [];
    branches = new Set<string>();
    onCreateWorktree?: (repoPath: string, branch: string, path: string) => Promise<void>;

    async createWorktree(repoPath: string, branch: string, path: string): Promise<void> {
        if (this.onCreateWorktree) {
            await this.onCreateWorktree(repoPath, branch, path);
        }
        if (this.fail) throw new Error("git worktree add failed");
        if (this.branches.has(branch)) throw new Error(`branch '${branch}' already exists`);
        this.branches.add(branch);
        this.created.push(path);
    }

    async branchExists(_repoPath: string, branch: string): Promise<boolean> {
        return this.branches.has(branch);
    }

    async removeWorktree(_repoPath: string, path: string): Promise<void> {
        this.removed.push(path);
    }

    async deleteBranch(_repoPath: string, branch: string): Promise<void> {
        this.deletedBranches.push(branch);
        this.branches.delete(branch);
    }
}

describe("worktree setup", () => {
    let store: TaskStore;
    let tempDir: string;
    let projectPath: string;
    let gitService: FakeGitService;

    beforeEach(async () => {
        tempDir = await realpath(await mkdtemp(join(tmpdir(), "taskflow-worktree-setup-")));
        store = new TaskStore({
            projectsFile: join(tempDir, "projects.json"),
            tasksDir: join(tempDir, "tasks"),
            archiveDir: join(tempDir, "archive"),
            sessionLogsDir: join(tempDir, "session-logs"),
            taskLogsDir: join(tempDir, "task-logs"),
        });
        await store.init();
        projectPath = join(tempDir, "project");
        await mkdir(projectPath, { recursive: true });
        gitService = new FakeGitService();
    });

    afterEach(async () => {
        await rm(tempDir, { recursive: true, force: true });
    });

    async function parentWithPendingSubtask() {
        const project = await store.addProject({ name: "project", path: projectPath });
        const parent = await store.createTask({
            projectId: project.id,
            title: "Parent",
            description: "",
            worktree: { enabled: true, path: null, branch: null, pr: null },
        });
        // A subtask added before the worktree exists copies the pending state.
        const subtask = await store.createTask({
            projectId: project.id,
            parentId: parent.id,
            title: "Child",
            description: "",
            worktree: { ...parent.worktree },
        });
        const setup = createWorktreeSetup({
            branches: createBranchService({ taskStore: store }),
            taskStore: store,
            gitService: gitService as unknown as GitService,
            broadcast: () => {},
        });
        return { parent, subtask, setup };
    }

    it("gives subtasks created while the worktree was pending the finished worktree", async () => {
        const { parent, subtask, setup } = await parentWithPendingSubtask();

        await setup.createWorktreeForTask(parent.id, "Parent");

        const updatedParent = await store.getTask(parent.id);
        const updatedSubtask = await store.getTask(subtask.id);
        expect(updatedParent?.worktree.path).toBe(join(projectPath, ".worktrees", "parent"));
        expect(updatedSubtask?.worktree).toEqual(updatedParent?.worktree);
    });

    it("records setupError on parent and subtasks when worktree creation fails", async () => {
        const { parent, subtask, setup } = await parentWithPendingSubtask();
        gitService.fail = true;

        await setup.createWorktreeForTask(parent.id, "Parent");

        const updatedParent = await store.getTask(parent.id);
        const updatedSubtask = await store.getTask(subtask.id);
        expect(updatedParent?.worktree.enabled).toBe(true);
        expect(updatedParent?.worktree.path).toBeNull();
        expect(updatedParent?.worktree.setupError).toBe("git worktree add failed");
        expect(updatedSubtask?.worktree).toEqual(updatedParent?.worktree);
    });

    it("does not give a subtask a worktree of its own", async () => {
        const { subtask, setup } = await parentWithPendingSubtask();

        await setup.createWorktreeForTask(subtask.id, "Child title");

        expect(gitService.created).toEqual([]);
        expect((await store.getTask(subtask.id))?.worktree.path).toBeNull();
    });

    it("names the worktree after the task id when the title has no ASCII letters", async () => {
        const project = await store.addProject({ name: "project", path: projectPath });
        const task = await store.createTask({
            projectId: project.id,
            title: "Исправить ошибку",
            description: "",
            worktree: { enabled: true, path: null, branch: null, pr: null },
        });
        const setup = createWorktreeSetup({
            branches: createBranchService({ taskStore: store }),
            taskStore: store,
            gitService: gitService as unknown as GitService,
            broadcast: () => {},
        });

        await setup.createWorktreeForTask(task.id, task.title);

        const slug = `task-${task.id.slice(0, 8)}`;
        expect((await store.getTask(task.id))?.worktree).toMatchObject({
            enabled: true,
            path: join(projectPath, ".worktrees", slug),
            branch: `task/${slug}`,
        });
    });

    it("gives a task whose title matches an existing worktree a name of its own", async () => {
        const project = await store.addProject({ name: "project", path: projectPath });
        const setup = createWorktreeSetup({
            branches: createBranchService({ taskStore: store }),
            taskStore: store,
            gitService: gitService as unknown as GitService,
            broadcast: () => {},
        });
        // A leftover folder without a branch is taken too.
        await mkdir(join(projectPath, ".worktrees", "fix-login-2"), { recursive: true });
        const worktrees = [];
        for (let i = 0; i < 2; i += 1) {
            const task = await store.createTask({
                projectId: project.id,
                title: "Fix login",
                description: "",
                worktree: { enabled: true, path: null, branch: null, pr: null },
            });
            await setup.createWorktreeForTask(task.id, task.title);
            worktrees.push((await store.getTask(task.id))?.worktree);
        }

        expect(worktrees).toEqual([
            {
                enabled: true,
                path: join(projectPath, ".worktrees", "fix-login"),
                branch: "task/fix-login",
                pr: null,
            },
            {
                enabled: true,
                path: join(projectPath, ".worktrees", "fix-login-3"),
                branch: "task/fix-login-3",
                pr: null,
            },
        ]);
    });

    it("picks up a setup the backend was stopped in the middle of", async () => {
        const project = await store.addProject({ name: "project", path: projectPath });
        const interrupted = await store.createTask({
            projectId: project.id,
            title: "Slow init",
            description: "",
            worktree: { enabled: true, path: null, branch: null, pr: null },
            initCommand: "bun install",
        });
        // Stopped before the title (and so the worktree) was ready.
        const untitled = await store.createTask({
            projectId: project.id,
            title: "",
            description: "Fix login",
            worktree: { enabled: true, path: null, branch: null, pr: null },
        });

        // First run: the init shell never exits (the backend stops here).
        let started!: () => void;
        const initStarted = new Promise<void>((resolve) => (started = resolve));
        const first = createWorktreeSetup({
            branches: createBranchService({ taskStore: store }),
            taskStore: store,
            gitService: gitService as unknown as GitService,
            broadcast: () => {},
            systemShellPath: "/bin/zsh",
            ptyManager: { write: () => {} } as unknown as PtyManager,
            createSession: async () => {
                started();
                return "init";
            },
        });
        void first.createWorktreeForTask(interrupted.id, interrupted.title);
        await initStarted;
        const worktreePath = join(projectPath, ".worktrees", "slow-init");
        await mkdir(worktreePath, { recursive: true });

        // Second run after the restart.
        const written: string[] = [];
        let exited: CreateSessionOpts["onSessionExited"];
        const second = createWorktreeSetup({
            branches: createBranchService({ taskStore: store }),
            taskStore: store,
            gitService: gitService as unknown as GitService,
            broadcast: () => {},
            systemShellPath: "/bin/zsh",
            ptyManager: {
                write: (_id: string, data: string) => {
                    written.push(data);
                    exited?.("init", 0);
                },
            } as unknown as PtyManager,
            createSession: async (opts) => {
                exited = opts.onSessionExited;
                return "init";
            },
        });
        await second.resumePendingWorktrees();

        expect(gitService.created).toEqual([
            worktreePath,
            join(projectPath, ".worktrees", "fix-login"),
        ]);
        expect(written).toEqual(["bun install; exit $?\r"]);
        expect((await store.getTask(interrupted.id))?.worktree).toEqual({
            enabled: true,
            path: worktreePath,
            branch: "task/slow-init",
            pr: null,
        });
        expect((await store.getTask(untitled.id))?.worktree).toEqual({
            enabled: true,
            path: join(projectPath, ".worktrees", "fix-login"),
            branch: "task/fix-login",
            pr: null,
        });
    });

    for (const [shell, line] of [
        ["/bin/zsh", "bun install; exit $?\r"],
        ["C:\\Windows\\System32\\cmd.exe", "bun install && exit 0 || exit 1\r"],
        [
            "C:\\Program Files\\PowerShell\\7\\pwsh.exe",
            "bun install; if ($?) { exit 0 } else { exit 1 }\r",
        ],
    ] as const) {
        it(`writes the init command in ${shell} syntax`, async () => {
            const project = await store.addProject({ name: "project", path: projectPath });
            const task = await store.createTask({
                projectId: project.id,
                title: "Init",
                description: "",
                worktree: { enabled: true, path: null, branch: null, pr: null },
            });
            const written: string[] = [];
            let exited: CreateSessionOpts["onSessionExited"];
            const ptyManager = {
                write: (_id: string, data: string) => {
                    written.push(data);
                    exited?.("init", 0);
                },
            };
            const setup = createWorktreeSetup({
                branches: createBranchService({ taskStore: store }),
                taskStore: store,
                gitService: gitService as unknown as GitService,
                broadcast: () => {},
                systemShellPath: shell,
                ptyManager: ptyManager as unknown as PtyManager,
                createSession: async (opts) => {
                    exited = opts.onSessionExited;
                    return "init";
                },
            });

            await setup.createWorktreeForTask(task.id, task.title, "bun install");

            expect(written).toEqual([line]);
        });
    }

    it("gives two tasks with one title, set up at the same time, a name each", async () => {
        const project = await store.addProject({ name: "project", path: projectPath });
        const setup = createWorktreeSetup({
            branches: createBranchService({ taskStore: store }),
            taskStore: store,
            gitService: gitService as unknown as GitService,
            broadcast: () => {},
        });
        const tasks = await Promise.all(
            [1, 2].map(() =>
                store.createTask({
                    projectId: project.id,
                    title: "Same slug",
                    description: "",
                    worktree: { enabled: true, path: null, branch: null, pr: null },
                }),
            ),
        );

        await Promise.all(tasks.map((task) => setup.createWorktreeForTask(task.id, task.title)));

        const saved = await Promise.all(tasks.map((task) => store.getTask(task.id)));
        expect(saved.map((task) => task?.worktree.branch).sort()).toEqual([
            "task/same-slug",
            "task/same-slug-2",
        ]);
        expect(saved.map((task) => task?.worktree.setupError)).toEqual([undefined, undefined]);
    });

    it("preserves the checkout and claimed branch when init command fails", async () => {
        const project = await store.addProject({ name: "project", path: projectPath });
        const task = await store.createTask({
            projectId: project.id,
            title: "Dirty init",
            description: "",
            worktree: { enabled: true, path: null, branch: null, pr: null },
        });
        let exited: CreateSessionOpts["onSessionExited"];
        const setup = createWorktreeSetup({
            branches: createBranchService({ taskStore: store }),
            taskStore: store,
            gitService: gitService as unknown as GitService,
            broadcast: () => {},
            systemShellPath: "/bin/sh",
            ptyManager: {
                write: () => {
                    exited?.("init-fail", 1);
                },
            } as unknown as PtyManager,
            createSession: async (opts) => {
                exited = opts.onSessionExited;
                return "init-fail";
            },
        });

        await setup.createWorktreeForTask(task.id, task.title, "touch dirty.txt && exit 1");

        const updated = await store.getTask(task.id);
        expect(updated?.worktree.enabled).toBe(true);
        expect(updated?.worktree.path).toBeNull();
        expect(updated?.worktree.branch).toBe("task/dirty-init");
        expect(updated?.worktree.setupError).toContain("exited with code 1");
        // Must NOT force-remove the checkout or delete the branch automatically.
        expect(gitService.removed).toEqual([]);
        expect(gitService.deletedBranches).toEqual([]);
    });

    it("keeps worktree pending when shutdown cancels init shell launch", async () => {
        const project = await store.addProject({ name: "project", path: projectPath });
        const task = await store.createTask({
            projectId: project.id,
            title: "Shutdown init",
            description: "",
            worktree: { enabled: true, path: null, branch: null, pr: null },
        });
        const setup = createWorktreeSetup({
            branches: createBranchService({ taskStore: store }),
            taskStore: store,
            gitService: gitService as unknown as GitService,
            broadcast: () => {},
            systemShellPath: "/bin/sh",
            ptyManager: { write: () => {} } as unknown as PtyManager,
            createSession: async () => {
                throw new Error("Taskflow is shutting down");
            },
        });

        await setup.createWorktreeForTask(task.id, task.title, "bun install");

        const updated = await store.getTask(task.id);
        expect(updated?.worktree.enabled).toBe(true);
        expect(updated?.worktree.path).toBeNull();
        expect(updated?.worktree.branch).toBe("task/shutdown-init");
        expect(updated?.worktree.setupError).toBeUndefined();
    });

    it("separates exit onto a new line when a POSIX init command contains an inline comment", async () => {
        const project = await store.addProject({ name: "project", path: projectPath });
        const task = await store.createTask({
            projectId: project.id,
            title: "Comment init",
            description: "",
            worktree: { enabled: true, path: null, branch: null, pr: null },
        });
        const written: string[] = [];
        let exited: CreateSessionOpts["onSessionExited"];
        const setup = createWorktreeSetup({
            branches: createBranchService({ taskStore: store }),
            taskStore: store,
            gitService: gitService as unknown as GitService,
            broadcast: () => {},
            systemShellPath: "/bin/bash",
            ptyManager: {
                write: (_id: string, data: string) => {
                    written.push(data);
                    exited?.("init-comment", 0);
                },
            } as unknown as PtyManager,
            createSession: async (opts) => {
                exited = opts.onSessionExited;
                return "init-comment";
            },
        });

        await setup.createWorktreeForTask(task.id, task.title, "bun install # install deps");

        expect(written).toEqual(["bun install # install deps\nexit $?\r"]);
    });

    it("separates exit onto a new line when a POSIX init command ends with a semicolon", async () => {
        const project = await store.addProject({ name: "project", path: projectPath });
        const task = await store.createTask({
            projectId: project.id,
            title: "Semicolon init",
            description: "",
            worktree: { enabled: true, path: null, branch: null, pr: null },
        });
        const written: string[] = [];
        let exited: CreateSessionOpts["onSessionExited"];
        const setup = createWorktreeSetup({
            branches: createBranchService({ taskStore: store }),
            taskStore: store,
            gitService: gitService as unknown as GitService,
            broadcast: () => {},
            systemShellPath: "/bin/bash",
            ptyManager: {
                write: (_id: string, data: string) => {
                    written.push(data);
                    exited?.("init-semi", 0);
                },
            } as unknown as PtyManager,
            createSession: async (opts) => {
                exited = opts.onSessionExited;
                return "init-semi";
            },
        });

        await setup.createWorktreeForTask(task.id, task.title, "bun install;");

        expect(written).toEqual(["bun install;\nexit $?\r"]);
    });

    it("keeps a ready parent worktree ready when subtask synchronization fails", async () => {
        const { parent, subtask, setup } = await parentWithPendingSubtask();
        const origSync = store.syncSubtaskWorktrees.bind(store);
        store.syncSubtaskWorktrees = async () => {
            throw new Error(`Task not found: ${subtask.id}`);
        };
        try {
            await setup.createWorktreeForTask(parent.id, "Parent");
        } finally {
            store.syncSubtaskWorktrees = origSync;
        }

        const updatedParent = await store.getTask(parent.id);
        expect(updatedParent?.worktree.enabled).toBe(true);
        expect(updatedParent?.worktree.path).toBe(join(projectPath, ".worktrees", "parent"));
        expect(updatedParent?.worktree.branch).toBe("task/parent");
        expect(updatedParent?.worktree.setupError).toBeUndefined();

        // Boot recovery reconciles subtasks whose inherited worktree stayed pending
        // while their parent had already become Ready.
        expect((await store.getTask(subtask.id))?.worktree.path).toBeNull();
        await setup.resumePendingWorktrees();
        expect((await store.getTask(subtask.id))?.worktree).toEqual(updatedParent?.worktree);
    });

    it("enables interactivecomments for Zsh init commands containing an inline comment", async () => {
        const project = await store.addProject({ name: "project", path: projectPath });
        const task = await store.createTask({
            projectId: project.id,
            title: "Zsh comment init",
            description: "",
            worktree: { enabled: true, path: null, branch: null, pr: null },
        });
        const written: string[] = [];
        let exited: CreateSessionOpts["onSessionExited"];
        const setup = createWorktreeSetup({
            branches: createBranchService({ taskStore: store }),
            taskStore: store,
            gitService: gitService as unknown as GitService,
            broadcast: () => {},
            systemShellPath: "/bin/zsh",
            ptyManager: {
                write: (_id: string, data: string) => {
                    written.push(data);
                    exited?.("init-zsh-comment", 0);
                },
            } as unknown as PtyManager,
            createSession: async (opts) => {
                exited = opts.onSessionExited;
                return "init-zsh-comment";
            },
        });

        await setup.createWorktreeForTask(task.id, task.title, "cd . # establish directory");

        expect(written).toEqual([
            "setopt interactivecomments\ncd . # establish directory\nexit $?\r",
        ]);
    });

    it("removes the unused checkout when the task is deleted while git creates it", async () => {
        const { parent, subtask, setup } = await parentWithPendingSubtask();
        gitService.onCreateWorktree = async () => {
            await store.deleteTask(subtask.id);
            await store.deleteTask(parent.id);
        };

        await setup.createWorktreeForTask(parent.id, "Parent");

        expect(gitService.removed).toEqual([join(projectPath, ".worktrees", "parent")]);
        expect(gitService.deletedBranches).toEqual(["task/parent"]);
    });

    it("settles when the task is deleted during a git failure", async () => {
        const { parent, setup } = await parentWithPendingSubtask();
        gitService.fail = true;
        gitService.onCreateWorktree = () => store.deleteTask(parent.id);

        await setup.createWorktreeForTask(parent.id, "Parent");

        expect(await store.getTask(parent.id)).toBeNull();
        expect(gitService.removed).toEqual([]);
    });

    it("records on the archived task that its setup didn't finish", async () => {
        const { parent, setup } = await parentWithPendingSubtask();
        gitService.onCreateWorktree = async () => {
            await store.archiveTask(parent.id);
        };

        await setup.createWorktreeForTask(parent.id, "Parent");

        const restored = await store.unarchiveTask(parent.id);
        expect(restored.worktree).toMatchObject({ path: null, branch: "task/parent" });
        expect(restored.worktree.setupError).toContain("archived");
        expect(gitService.removed).toEqual([]);
    });
});

describe("worktree setup on an existing branch", () => {
    let r: RepoWithOrigin;
    let store: TaskStore;
    let projectId: string;
    let initRuns: Array<{ cwd: string | undefined; line: string }>;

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
        initRuns = [];
    });
    afterEach(async () => {
        await r.remove();
    });

    function setupWith(gitService = new GitService()) {
        const started = new Map<string, CreateSessionOpts>();
        return createWorktreeSetup({
            branches: createBranchService({ taskStore: store }),
            taskStore: store,
            gitService,
            broadcast: () => {},
            systemShellPath: "/bin/sh",
            ptyManager: {
                write: (id: string, line: string) => {
                    const init = started.get(id);
                    initRuns.push({ cwd: init?.cwd, line });
                    init?.onSessionExited?.(id, 0);
                },
            } as unknown as PtyManager,
            createSession: async (opts) => {
                const id = `init-${started.size}`;
                started.set(id, opts);
                return id;
            },
        });
    }
    function createTask(branch: string, rest: Partial<TaskWorktree> = {}): Promise<Task> {
        return store.createTask({
            projectId,
            title: "Title of its own",
            description: "",
            initCommand: "bun install",
            worktree: {
                enabled: true,
                path: null,
                branch,
                pr: null,
                existingBranch: true,
                ...rest,
            },
        });
    }
    async function worktreeOf(task: Task): Promise<TaskWorktree | undefined> {
        return (await store.getTask(task.id))?.worktree;
    }
    async function branchNames(): Promise<string[]> {
        const names = await r.run("for-each-ref", "--format=%(refname:lstrip=2)", "refs/heads");
        return names.trim().split("\n");
    }
    const folder = (name: string) => join(r.repo, ".worktrees", name);
    const ready = (branch: string, path: string): TaskWorktree => ({
        enabled: true,
        path,
        branch,
        pr: null,
        existingBranch: true,
    });

    it("checks the branch out in a folder with its name, and runs the init command there", async () => {
        await r.run("branch", "task/fix-login");
        const task = await createTask("task/fix-login");

        await setupWith().createWorktreeForTask(task.id, task.title);

        const path = folder("fix-login");
        expect(await worktreeOf(task)).toEqual(ready("task/fix-login", path));
        expect((await git(["branch", "--show-current"], path)).trim()).toBe("task/fix-login");
        expect(initRuns).toEqual([{ cwd: path, line: "bun install; exit $?\r" }]);
        expect(await branchNames()).toEqual(["main", "task/fix-login"]);
    });

    it("gives branches with alike or unusual names a folder each", async () => {
        const names = ["feature/a", "feature-a", "Fix/Ärger", "работа"];
        const tasks = [];
        for (const name of names) {
            await r.run("branch", name);
            tasks.push(await createTask(name));
        }
        const setup = setupWith();

        await Promise.all(tasks.map((task) => setup.createWorktreeForTask(task.id, task.title)));

        const paths = [];
        for (const [index, task] of tasks.entries()) {
            const worktree = await worktreeOf(task);
            const path = worktree?.path ?? "";
            paths.push(path);
            expect(worktree).toEqual(ready(names[index], path));
            expect((await git(["branch", "--show-current"], path)).trim()).toBe(names[index]);
        }
        expect(paths.slice(0, 2).sort()).toEqual([folder("feature-a"), folder("feature-a-2")]);
        expect(paths.slice(2)).toEqual([
            folder("fix-rger"),
            folder(`task-${tasks[3].id.slice(0, 8)}`),
        ]);
    });

    it("keeps the branch, and what the task knows of it, when the checkout fails", async () => {
        await r.run("branch", "topic");
        const task = await createTask("topic");
        const gitService = new GitService();
        gitService.addWorktreeForBranch = () => Promise.reject(new Error("disk full"));

        await setupWith(gitService).createWorktreeForTask(task.id, task.title);

        expect(await worktreeOf(task)).toEqual({
            enabled: true,
            path: null,
            branch: "topic",
            pr: null,
            existingBranch: true,
            setupPath: folder("topic"),
            setupError: "disk full",
        });
        expect(await branchNames()).toEqual(["main", "topic"]);
        expect(initRuns).toEqual([]);
    });

    it("keeps the folder on record when the init command fails", async () => {
        await r.run("branch", "topic");
        const task = await createTask("topic");
        const setup = createWorktreeSetup({
            branches: createBranchService({ taskStore: store }),
            taskStore: store,
            gitService: new GitService(),
            broadcast: () => {},
            systemShellPath: "/bin/sh",
            ptyManager: {} as unknown as PtyManager,
            createSession: () => Promise.reject(new Error("no shell")),
        });

        await setup.createWorktreeForTask(task.id, task.title);

        expect(await worktreeOf(task)).toMatchObject({
            path: null,
            branch: "topic",
            existingBranch: true,
            setupPath: folder("topic"),
            setupError: "Init command failed to start: no shell",
        });
    });

    describe("after a restart", () => {
        it("starts over with the same branch when nothing was checked out yet", async () => {
            await r.run("branch", "topic");
            const fresh = await createTask("topic");
            await setupWith().resumePendingWorktrees();
            expect(await worktreeOf(fresh)).toEqual(ready("topic", folder("topic")));

            await r.run("branch", "chosen");
            const chosen = await createTask("chosen", { setupPath: folder("chosen") });
            await setupWith().resumePendingWorktrees();
            expect(await worktreeOf(chosen)).toEqual(ready("chosen", folder("chosen")));

            expect(await branchNames()).toEqual(["chosen", "main", "topic"]);
            expect(initRuns.map(({ cwd }) => cwd)).toEqual([folder("topic"), folder("chosen")]);
        });

        it("goes on in the folder that was checked out, and fast-forwards it", async () => {
            await r.runOther("checkout", "-q", "-b", "feature-a");
            await r.commit(r.other, "a.txt", "one");
            await r.runOther("push", "-q", "origin", "feature-a");
            await fetchOrigin(r.repo);
            const path = folder("feature-a-2");
            await r.run("worktree", "add", "-q", "-b", "feature-a", path, "origin/feature-a");
            const pushed = await r.commit(r.other, "a.txt", "two");
            await r.runOther("push", "-q", "origin", "feature-a");
            await fetchOrigin(r.repo);
            const task = await createTask("feature-a", { setupPath: path });

            await setupWith().resumePendingWorktrees();

            expect(await worktreeOf(task)).toEqual(ready("feature-a", path));
            expect(await r.head(path)).toBe(pushed);
            expect(initRuns).toEqual([{ cwd: path, line: "bun install; exit $?\r" }]);
            expect(existsSync(folder("feature-a"))).toBe(false);
        });

        it("leaves a setup alone that began while the backend started", async () => {
            await r.run("branch", "topic");
            const existing = await createTask("topic");
            const ordinary = await store.createTask({
                projectId,
                title: "Plain",
                description: "",
                initCommand: "bun install",
                worktree: { enabled: true, path: null, branch: null, pr: null },
            });
            const inits: CreateSessionOpts[] = [];
            let begun!: () => void;
            const bothBegun = new Promise<void>((resolve) => (begun = resolve));
            const setup = createWorktreeSetup({
                branches: createBranchService({ taskStore: store }),
                taskStore: store,
                gitService: new GitService(),
                broadcast: () => {},
                systemShellPath: "/bin/sh",
                ptyManager: { write: () => {} } as unknown as PtyManager,
                createSession: async (opts) => {
                    inits.push(opts);
                    if (inits.length === 2) begun();
                    return `init-${inits.length}`;
                },
            });
            const setups = [existing, ordinary].map((task) =>
                setup.createWorktreeForTask(task.id, task.title),
            );
            await bothBegun;

            const resumed = setup.resumePendingWorktrees();
            // Long enough to start the init commands again.
            await Bun.sleep(300);
            expect(inits).toHaveLength(2);
            for (const init of inits) init.onSessionExited?.("init", 0);
            await Promise.all([...setups, resumed]);

            expect(await worktreeOf(existing)).toEqual(ready("topic", folder("topic")));
            expect((await worktreeOf(ordinary))?.path).toBe(folder("plain"));
        });

        it("fails when someone else has checked the branch out meanwhile", async () => {
            const mine = folder("mine");
            await r.run("worktree", "add", "-q", "-b", "topic", mine);
            const task = await createTask("topic", { setupPath: folder("topic") });

            await setupWith().resumePendingWorktrees();

            expect(await worktreeOf(task)).toMatchObject({
                path: null,
                branch: "topic",
                existingBranch: true,
                setupPath: folder("topic"),
                setupError: `Branch "topic" is checked out in ${mine}`,
            });
            expect(initRuns).toEqual([]);
            expect(existsSync(folder("topic"))).toBe(false);
        });
    });

    it("leaves the branch of another task to it, and the folder on another task's record", async () => {
        await r.runOther("push", "-q", "origin", "main:task/topic");
        await fetchOrigin(r.repo);
        const chosen = await createTask("task/topic");
        const pending = { enabled: true, path: null, branch: null, pr: null };
        const rest = { projectId, title: "Topic", description: "" };
        const ordinary = await store.createTask({ ...rest, worktree: pending });
        // Its folder was moved or deleted by hand.
        const gone = { ...pending, path: folder("feature-a"), branch: "feature/a" };
        await store.createTask({ ...rest, worktree: gone });
        await r.run("branch", "feature-a");
        const alike = await createTask("feature-a");
        const setup = setupWith();

        for (const task of [ordinary, chosen, alike]) {
            await setup.createWorktreeForTask(task.id, task.title);
        }

        expect(await worktreeOf(ordinary)).toEqual({
            enabled: true,
            path: folder("topic-2"),
            branch: "task/topic-2",
            pr: null,
        });
        expect(await worktreeOf(chosen)).toEqual(ready("task/topic", folder("topic")));
        expect(await worktreeOf(alike)).toEqual(ready("feature-a", folder("feature-a-2")));
    });

    it("removes only the worktree when the task is deleted during the setup", async () => {
        await r.run("branch", "topic");
        const task = await createTask("topic");
        const gitService = new GitService();
        const checkOut = gitService.addWorktreeForBranch.bind(gitService);
        gitService.addWorktreeForBranch = async (...args) => {
            await checkOut(...args);
            await store.deleteTask(task.id);
        };

        await setupWith(gitService).createWorktreeForTask(task.id, task.title);

        expect(existsSync(folder("topic"))).toBe(false);
        expect(await branchNames()).toEqual(["main", "topic"]);
        expect(initRuns).toEqual([]);
    });
});
