import { join } from "path";
import type {
    GitBranch,
    GitBranchDeletePayload,
    GitBranchDeletePreview,
    GitBranchesResult,
    GitBranchHold,
    GitBranchStatesResult,
    GitWorktreeEntry,
    Project,
    Task,
} from "@taskflow/shared";
import { realFolder } from "../utils/real-folder";
import { ConflictError } from "./errors";
import {
    deleteLocalBranch,
    deleteOriginBranch,
    fetchOrigin,
    readBases,
    readBranches,
    readBranchStates,
    readLoss,
    readOperation,
    repoIdentity,
} from "./git-branches";
import { GitQueryLimitError } from "./git-helpers";
import { GitService } from "./git-service";
import { KeyedQueue } from "./keyed-queue";
import type { TaskStore } from "./task-store";
import { isPathInsideDirectory } from "./theme-service";

interface BranchServiceDeps {
    taskStore: TaskStore;
    git?: Pick<GitService, "status" | "removeWorktree">;
    /** How long origin gets to delete a branch. */
    pushTimeoutMs?: number;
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

/** The commits that deleting the chosen copies would lose. */
function lossOf(
    lost: GitBranchDeletePreview["lost"],
    { local, origin }: GitBranchDeletePayload["remove"],
): number {
    if (local) return origin ? lost.both : lost.local;
    return origin ? lost.origin : 0;
}

/** Knows which branches a project's repository has, and what each one is used for. */
function createBranchService({
    taskStore,
    git = new GitService(),
    pushTimeoutMs = 60_000,
}: BranchServiceDeps) {
    const repoQueue = new KeyedQueue();

    async function getProject(projectId: string): Promise<Project> {
        const project = await taskStore.getProject(projectId);
        if (!project) throw new Error("Project not found");
        return project;
    }

    /** Tasks with a worktree of their own, active ones first. */
    async function listWorktreeTasks(excludeTaskId?: string): Promise<Task[]> {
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
            .filter((task) => task.worktree.enabled && !task.parentId && task.id !== excludeTaskId)
            .sort((a, b) => Number(a.status === "archived") - Number(b.status === "archived"));
    }

    /** Finds the task that has a branch: as its own, or because its worktree was switched to it. */
    async function createTaskFinder(project: Project, repo: Repo, excludeTaskId?: string) {
        const tasks = await listWorktreeTasks(excludeTaskId);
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
        excludeTaskId?: string,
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
        const findTask = await createTaskFinder(project, repo, excludeTaskId);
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

    async function findBranch(
        projectId: string,
        name: string,
        excludeTaskId?: string,
    ): Promise<GitBranch | undefined> {
        const project = await getProject(projectId);
        const { branches } = await describe(
            project,
            await readBranches(project.path),
            null,
            excludeTaskId,
        );
        return branches.find((branch) => branch.name === name);
    }

    async function countChangedFiles(worktreePath: string): Promise<number> {
        const { stagedFiles, unstagedFiles } = await git.status(worktreePath);
        return new Set([...stagedFiles, ...unstagedFiles].map((file) => file.path)).size;
    }

    /** What deleting a branch would do, as of now. Throws when it can't be deleted. */
    async function inspect(projectId: string, name: string) {
        const project = await getProject(projectId);
        const originReached = await fetchOrigin(project.path);
        const repo = await readBranches(project.path);
        const { branches } = await describe(project, repo, originReached);
        const branch = branches.find((candidate) => candidate.name === name);
        if (!repo || !branch) throw new ConflictError(`Branch "${name}" was not found`);
        const { local, origin, hold } = branch;
        if (hold && hold.kind !== "worktree") {
            throw new ConflictError(branchHoldMessage(name, hold));
        }
        const worktree = hold && repo.worktrees.find((entry) => entry.path === hold.path);
        const bases = readBases(repo, repo.base, originReached === true);
        const preview: GitBranchDeletePreview = {
            local,
            origin,
            originReached,
            ...(await readLoss(project.path, branch, bases, originReached)),
            worktree: worktree
                ? { path: worktree.path, changedFiles: await countChangedFiles(worktree.path) }
                : null,
        };
        return {
            repoPath: project.path,
            base: repo.base,
            preview,
            locked: worktree?.locked === true,
        };
    }

    /** Throws why the deletion can't start. */
    async function assertDeletable(
        { branch, remove, seen }: GitBranchDeletePayload,
        { preview, locked }: Awaited<ReturnType<typeof inspect>>,
    ): Promise<void> {
        const { local, origin, originReached, worktree, lost } = preview;
        const nothingChosen = !remove.worktree && !remove.local && !remove.origin;
        if (
            nothingChosen ||
            (remove.worktree && !worktree) ||
            (remove.local && !local) ||
            (remove.origin && !origin)
        ) {
            throw new ConflictError("Nothing to delete");
        }
        if (worktree) {
            if (remove.local && !remove.worktree) {
                throw new ConflictError(`Branch "${branch}" is checked out in ${worktree.path}`);
            }
            if (remove.worktree && locked) {
                throw new ConflictError(`The worktree ${worktree.path} is locked`);
            }
            // It can have commits that no branch has.
            const operation = await readOperation(worktree.path);
            if (operation) {
                throw new ConflictError(
                    `The worktree ${worktree.path} is in the middle of a ${operation.kind}`,
                );
            }
        }
        if (originReached === false && (remove.origin || seen.originReached !== false)) {
            throw new ConflictError("Could not reach origin. Nothing was deleted.");
        }
        const asSeen =
            local === seen.local &&
            origin === seen.origin &&
            // Written so that a number missing in the request is a refusal, too.
            lossOf(lost, remove) <= seen.lost &&
            (worktree?.changedFiles ?? 0) <= seen.changedFiles;
        if (!asSeen) {
            throw new ConflictError(`Branch "${branch}" has changed. Nothing was deleted.`);
        }
    }

    return {
        exclusive,

        async isUsedByTask(
            projectId: string,
            branch: string,
            excludeTaskId?: string,
        ): Promise<boolean> {
            return (await findBranch(projectId, branch, excludeTaskId))?.hold?.kind === "task";
        },

        /** Whether a task has the worktree in this folder, whatever other records say. */
        async isFolderUsedByTask(
            projectId: string,
            path: string,
            excludeTaskId?: string,
        ): Promise<boolean> {
            const project = await getProject(projectId);
            const repo = await readBranches(project.path);
            const folder = realFolder(path);
            const worktree = repo?.worktrees.find((entry) => realFolder(entry.path) === folder);
            if (!repo || !worktree) return false;
            const findTask = await createTaskFinder(project, repo, excludeTaskId);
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

        async deletePreview(projectId: string, branch: string): Promise<GitBranchDeletePreview> {
            return (await inspect(projectId, branch)).preview;
        },

        /** Origin's copy goes first, then the worktree, then the local copy. */
        async deleteBranch(payload: GitBranchDeletePayload): Promise<void> {
            const { projectId, branch, remove, seen } = payload;
            return exclusive(projectId, async () => {
                const found = await inspect(projectId, branch);
                await assertDeletable(payload, found);
                const { repoPath, base, preview } = found;
                const { local, origin, originReached, worktree } = preview;

                /** Looks again, because the steps before took time. */
                const assertUnchanged = async (worktreePath: string | null) => {
                    const repo = await readBranches(repoPath);
                    const now = repo?.branches.find(({ name }) => name === branch);
                    if (!repo || now?.local !== local) throw new Error("the branch has changed");
                    if (now.worktreePath !== worktreePath) {
                        throw new Error(
                            now.worktreePath
                                ? `it is checked out in ${now.worktreePath}`
                                : "it has another branch now",
                        );
                    }
                    const bases = readBases(repo, base, originReached === true);
                    const { lost } = await readLoss(repoPath, preview, bases, originReached);
                    if (lossOf(lost, remove) > seen.lost) {
                        throw new Error("more commits would be lost now");
                    }
                };

                let done = "";
                const step = async (failure: string, work: () => Promise<void>) => {
                    try {
                        await work();
                    } catch (error) {
                        const reason = error instanceof Error ? error.message : String(error);
                        const message = `${failure}: ${reason}`;
                        throw new Error(done ? `${done}. ${message}` : message, { cause: error });
                    }
                };

                if (remove.origin && origin) {
                    const failure =
                        "Nothing was deleted here. The branch on origin could not be deleted";
                    await step(failure, () =>
                        deleteOriginBranch(repoPath, branch, origin, pushTimeoutMs),
                    ).catch((error: unknown) => {
                        const cause = error instanceof Error ? error.cause : null;
                        if (!(cause instanceof GitQueryLimitError)) throw error;
                        throw new Error(
                            "Could not confirm that origin deleted the branch. Nothing was deleted here.",
                            { cause },
                        );
                    });
                    done = "Deleted on origin";
                }
                if (remove.worktree && worktree) {
                    await step("The worktree could not be removed", async () => {
                        await assertUnchanged(worktree.path);
                        const operation = await readOperation(worktree.path);
                        if (operation) {
                            throw new Error(`it is in the middle of a ${operation.kind}`);
                        }
                        if ((await countChangedFiles(worktree.path)) > seen.changedFiles) {
                            throw new Error("more files have changed");
                        }
                        await git.removeWorktree(repoPath, worktree.path);
                    });
                    done = done ? `${done} and removed the worktree` : "Removed the worktree";
                }
                if (remove.local && local) {
                    await step("The local branch could not be deleted", async () => {
                        await assertUnchanged(null);
                        await deleteLocalBranch(repoPath, branch, local);
                    });
                }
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
