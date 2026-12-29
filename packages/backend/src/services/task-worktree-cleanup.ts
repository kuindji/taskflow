import { existsSync } from "fs";
import { join } from "path";
import type { Project, Task, TaskDeletePayload } from "@taskflow/shared";
import { realFolder } from "../utils/real-folder";
import { branchHoldMessage, type BranchService } from "./branch-service";
import type { TaskStore } from "./task-store";
import type { GitService } from "./git-service";

type WorktreeCleanup = "keep" | "worktree" | "worktree-and-branch";

interface WorktreeCleanupDeps {
    store: Pick<TaskStore, "getProject">;
    git: Pick<GitService, "removeWorktree" | "deleteBranch" | "findBranchWorktree"> &
        Partial<Pick<GitService, "getBranch">>;
    branches: Pick<BranchService, "exclusive" | "isUsedByTask" | "isFolderUsedByTask">;
}

const PREFIX = "Task deleted, but worktree cleanup failed: ";

function errorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

function worktreeCleanupOf(
    request: Partial<Record<keyof TaskDeletePayload, unknown>>,
): WorktreeCleanup {
    if (request.deleteWorktree === true) return "worktree-and-branch";
    return request.deleteWorktreeOnly === true ? "worktree" : "keep";
}

/** The folder of a task's worktree, also of one whose setup failed; null when it has none. */
async function findCheckout(
    { worktree }: Task,
    project: Project,
    branch: string,
    git: WorktreeCleanupDeps["git"],
): Promise<string | null> {
    if (worktree.path || worktree.existingBranch) {
        const recorded = worktree.path ?? worktree.setupPath;
        const checkout = await git.findBranchWorktree(project.path, branch);
        const isThere =
            checkout && recorded ? realFolder(checkout) === realFolder(recorded) : false;
        // Someone else may have checked the branch out in a folder of their own.
        if (!worktree.path) return isThere ? checkout : null;
        // Moved by hand: what is at the old path now isn't this task's.
        if (checkout && !isThere) {
            throw new Error(branchHoldMessage(branch, { kind: "worktree", path: checkout }));
        }
        return worktree.path;
    }
    if (!branch.startsWith("task/")) return null;
    const folder = join(project.path, ".worktrees", branch.slice("task/".length));
    if (!existsSync(folder)) return null;
    // Reconstructed failed-worktree path: verify the directory still checks out this task's
    // branch before force-removing it so an unrelated worktree reusing the directory is safe.
    const checkedOut = await git.getBranch?.(folder).catch(() => null);
    return checkedOut === branch ? folder : null;
}

/** Removes what a deleted task leaves behind. Returns what went wrong, for the client. */
async function cleanupTaskWorktree(
    task: Task,
    mode: WorktreeCleanup,
    deps: WorktreeCleanupDeps,
): Promise<string | undefined> {
    const { enabled, path, branch, existingBranch } = task.worktree;
    if (task.parentId || mode === "keep" || !enabled || !branch) return;

    async function run(project: Project, name: string): Promise<string[]> {
        // The task's record is gone, so another one may have got its branch by now.
        const isUsed = await deps.branches.isUsedByTask(project.id, name);
        const errors: string[] = [];
        try {
            const checkout = await findCheckout(task, project, name, deps.git);
            // The folder too, when this task's worktree was moved, or never made.
            if (checkout && (await deps.branches.isFolderUsedByTask(project.id, checkout))) {
                if (path) throw new Error(`another task uses ${checkout}`);
            } else if (checkout) {
                await deps.git.removeWorktree(project.path, checkout);
            }
        } catch (error) {
            errors.push(`remove worktree: ${errorMessage(error)}`);
        }
        // A setup that failed never deletes a branch that was there before it.
        if (mode === "worktree" || isUsed || (existingBranch && !path)) return errors;
        try {
            await deps.git.deleteBranch(project.path, name);
        } catch (error) {
            errors.push(`delete branch: ${errorMessage(error)}`);
        }
        return errors;
    }

    try {
        const project = await deps.store.getProject(task.projectId);
        if (!project) return `${PREFIX}project not found`;
        const errors = await deps.branches.exclusive(project.id, () => run(project, branch));
        return errors.length ? `${PREFIX}${errors.join("; ")}` : undefined;
    } catch (error) {
        return `${PREFIX}${errorMessage(error)}`;
    }
}

export { cleanupTaskWorktree, worktreeCleanupOf, type WorktreeCleanupDeps };
