import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { mkdir, mkdtemp, realpath, rm } from "fs/promises";
import { join } from "path";
import { tmpdir } from "os";
import { TaskStore } from "../../src/services/task-store";
import { createWorktreeSetup } from "../../src/services/worktree-setup";
import type { GitService } from "../../src/services/git-service";
import type { PtyManager } from "../../src/services/pty-manager";
import type { CreateSessionOpts } from "../../src/services/session-lifecycle";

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

    it("does not record an unclaimed candidate branch when concurrent setup loses the race", async () => {
        const project = await store.addProject({ name: "project", path: projectPath });
        const taskA = await store.createTask({
            projectId: project.id,
            title: "Same slug",
            description: "",
            worktree: { enabled: true, path: null, branch: null, pr: null },
        });
        const taskB = await store.createTask({
            projectId: project.id,
            title: "Same slug",
            description: "",
            worktree: { enabled: true, path: null, branch: null, pr: null },
        });
        const setup = createWorktreeSetup({
            taskStore: store,
            gitService: gitService as unknown as GitService,
            broadcast: () => {},
        });

        let arrived = 0;
        let releaseRace!: () => void;
        const raceGate = new Promise<void>((resolve) => (releaseRace = resolve));
        gitService.onCreateWorktree = async () => {
            arrived += 1;
            if (arrived === 2) releaseRace();
            await raceGate;
        };

        await Promise.all([
            setup.createWorktreeForTask(taskA.id, taskA.title),
            setup.createWorktreeForTask(taskB.id, taskB.title),
        ]);

        const [afterA, afterB] = await Promise.all([
            store.getTask(taskA.id),
            store.getTask(taskB.id),
        ]);
        const winner = afterA?.worktree.path ? afterA : afterB;
        const loser = winner?.id === afterA?.id ? afterB : afterA;
        expect(winner?.worktree.branch).toBe("task/same-slug");
        expect(winner?.worktree.setupError).toBeUndefined();
        expect(loser?.worktree.path).toBeNull();
        expect(loser?.worktree.branch).toBeNull();
        expect(loser?.worktree.setupError).toContain("already exists");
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
