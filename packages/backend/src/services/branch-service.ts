import { join } from "path";
import type {
    GitBranch,
    GitBranchesResult,
    GitBranchHold,
    GitBranchStatesResult,
    GitWorktreeEntry,
    Project,
    Task,
} from "@taskflow/shared";
import { realFolder } from "../utils/real-folder";
import { ConflictError } from "./errors";
import { fetchOrigin, readBranches, readBranchStates, repoIdentity } from "./git-branches";
import { KeyedQueue } from "./keyed-queue";
import type { TaskStore } from "./task-store";
import { isPathInsideDirectory } from "./theme-service";

interface BranchServiceDeps {
    taskStore: TaskStore;
}

type Repo = NonNullable<Awaited<ReturnType<typeof readBranches>>>;

function taskTitle(task: Task): string {
    return task.title.trim() || task.description.trim().split("\n")[0].trim();
}

/** Why a branch can't get a task. */
function branchHoldMessage(branch: string, hold: GitBranchHold): string {
    switch (hold.kind) {
        case "task":
            return `Branch "${branch}" is used by the ${hold.archived ? "archived " : ""}task "${hold.title}"`;
        case "base":
            return `Branch "${branch}" is the project's main branch`;
        case "worktree":
        case "elsewhere":
            return `Branch "${branch}" is checked out in ${hold.path}`;
    }
}

/** The existing branch a request to create a task names, if any. Throws when it can't have one. */
function requestedBranch(
    branch: unknown,
    { parentId, worktree }: { parentId?: unknown; worktree?: unknown },
): string | null {
    if (branch === undefined) return null;
    const name = typeof branch === "string" ? branch.trim() : "";
    if (!name) throw new Error('Field "branch" must be a non-empty string');
    if (parentId) throw new Error("A subtask shares its parent's worktree");
    if (worktree !== true) throw new Error("A branch needs a worktree");
    return name;
}

/** Knows which branches a project's repository has, and what each one is used for. */
function createBranchService({ taskStore }: BranchServiceDeps) {
    const repoQueue = new KeyedQueue();

    async function getProject(projectId: string): Promise<Project> {
        const project = await taskStore.getProject(projectId);
        if (!project) throw new Error("Project not found");
        return project;
    }

    /** Tasks with a worktree of their own, active ones first. */
    async function listWorktreeTasks(): Promise<Task[]> {
        // The active ones twice: a task that moves to or from the archive meanwhile is
        // written to its new folder first, so one of the reads has it.
        const tasks = new Map<string, Task>();
        for (const task of [
            ...(await taskStore.listTasks()),
            ...(await taskStore.listArchived()),
            ...(await taskStore.listTasks()),
        ]) {
            tasks.set(task.id, task);
        }
        return [...tasks.values()]
            .filter((task) => task.worktree.enabled && !task.parentId)
            .sort((a, b) => Number(a.status === "archived") - Number(b.status === "archived"));
    }

    /** Finds the task that has a branch: as its own, or because its worktree was switched to it. */
    async function createTaskFinder(project: Project, repo: Repo) {
        const tasks = await listWorktreeTasks();
        const names = new Set(repo.branches.map((branch) => branch.name));
        const identity = await repoIdentity(project.path);
        const inThisRepo = new Map([[project.id, true]]);
        for (const { projectId, worktree } of tasks) {
            if (!worktree.branch || !names.has(worktree.branch) || inThisRepo.has(projectId)) {
                continue;
            }
            const owner = await taskStore.getProject(projectId);
            inThisRepo.set(
                projectId,
                owner !== null && (await repoIdentity(owner.path)) === identity,
            );
        }
        const candidates = tasks.map((task) => ({
            task,
            branch: inThisRepo.get(task.projectId) ? task.worktree.branch : null,
            folder: task.worktree.path && realFolder(task.worktree.path),
        }));

        return (name: string, worktreePath: string | null): Task | null => {
            const folder = worktreePath && realFolder(worktreePath);
            for (const status of ["active", "archived"]) {
                const withStatus = candidates.filter(({ task }) => task.status === status);
                const found =
                    withStatus.find((candidate) => candidate.branch === name) ??
                    withStatus.find((candidate) => folder && candidate.folder === folder);
                if (found) return found.task;
            }
            return null;
        };
    }

    function holdOf(
        name: string,
        task: Task | null,
        worktree: GitWorktreeEntry | undefined,
        base: string | null,
        worktreesFolder: string,
    ): GitBranchHold | null {
        if (task) {
            return {
                kind: "task",
                taskId: task.id,
                title: taskTitle(task),
                archived: task.status === "archived",
            };
        }
        if (name === base && !worktree?.isMain) return { kind: "base" };
        if (!worktree) return null;
        const { path, isMain } = worktree;
        return !isMain && isPathInsideDirectory(worktreesFolder, realFolder(path))
            ? { kind: "worktree", path }
            : { kind: "elsewhere", path, isMain };
    }

    async function describe(
        project: Project,
        repo: Repo | null,
        originReached: boolean | null,
    ): Promise<GitBranchesResult> {
        if (!repo) {
            return {
                isGitRepo: false,
                base: null,
                originReached,
                branches: [],
                detachedWorktrees: [],
            };
        }
        const findTask = await createTaskFinder(project, repo);
        const worktreesFolder = realFolder(join(project.path, ".worktrees"));
        return {
            isGitRepo: true,
            base: repo.base,
            originReached,
            branches: repo.branches.map(({ worktreePath, ...branch }) => ({
                ...branch,
                hold: holdOf(
                    branch.name,
                    findTask(branch.name, worktreePath),
                    repo.worktrees.find((entry) => entry.path === worktreePath),
                    repo.base,
                    worktreesFolder,
                ),
            })),
            detachedWorktrees: repo.worktrees
                .filter((entry) => !entry.branch && !entry.bare)
                .map(({ path, head }) => ({ path, head })),
        };
    }

    /**
     * One at a time per repository. What waits here must not hold up the queue in turn:
     * a task's removal waits for it while it has the task's lock.
     */
    async function exclusive<T>(projectId: string, work: () => Promise<T>): Promise<T> {
        const { path } = await getProject(projectId);
        return repoQueue.run((await repoIdentity(path)) ?? realFolder(path), work);
    }

    async function findBranch(projectId: string, name: string): Promise<GitBranch | undefined> {
        const project = await getProject(projectId);
        const { branches } = await describe(project, await readBranches(project.path), null);
        return branches.find((branch) => branch.name === name);
    }

    return {
        exclusive,

        async isUsedByTask(projectId: string, branch: string): Promise<boolean> {
            return (await findBranch(projectId, branch))?.hold?.kind === "task";
        },

        /** Whether a task has the worktree in this folder, whatever other records say. */
        async isFolderUsedByTask(projectId: string, path: string): Promise<boolean> {
            const project = await getProject(projectId);
            const repo = await readBranches(project.path);
            const folder = realFolder(path);
            const worktree = repo?.worktrees.find((entry) => realFolder(entry.path) === folder);
            if (!repo || !worktree) return false;
            const findTask = await createTaskFinder(project, repo);
            return findTask(worktree.branch ?? "", worktree.path) !== null;
        },

        /** Runs `create` if the branch can get a task. Throws the reason otherwise. */
        async withFreeBranch<T>(
            projectId: string,
            branch: string,
            create: () => Promise<T>,
        ): Promise<T> {
            const { path } = await getProject(projectId);
            const known = await readBranches(path);
            if (known && !known.branches.some(({ name }) => name === branch)) {
                await fetchOrigin(path);
            }
            return exclusive(projectId, async () => {
                const found = await findBranch(projectId, branch);
                if (!found) throw new ConflictError(`Branch "${branch}" was not found`);
                if (found.hold) throw new ConflictError(branchHoldMessage(branch, found.hold));
                return create();
            });
        },

        async list(projectId: string, fetch: boolean): Promise<GitBranchesResult> {
            const project = await getProject(projectId);
            const originReached = fetch ? await fetchOrigin(project.path) : null;
            return describe(project, await readBranches(project.path), originReached);
        },

        async states(projectId: string): Promise<GitBranchStatesResult> {
            const project = await getProject(projectId);
            const repo = await readBranches(project.path);
            const [list, states] = await Promise.all([
                describe(project, repo, null),
                repo ? readBranchStates(project.path, repo) : {},
            ]);
            return { ...list, states };
        },
    };
}

type BranchService = ReturnType<typeof createBranchService>;

export { branchHoldMessage, createBranchService, requestedBranch, type BranchService };
