import { existsSync } from "fs";
import { join } from "path";
import type { Task } from "@taskflow/shared";
import type { TaskStore } from "./task-store";
import type { GitService } from "./git-service";

async function cleanupTaskWorktree(
    task: Task,
    deleteWorktree: boolean,
    deps: {
        store: Pick<TaskStore, "getProject">;
        git: Pick<GitService, "removeWorktree" | "deleteBranch"> &
            Partial<Pick<GitService, "getBranch">>;
    },
): Promise<string | undefined> {
    if (task.parentId || !deleteWorktree || !task.worktree.enabled || !task.worktree.branch) return;
    const prefix = "Task deleted, but worktree cleanup failed: ";
    const errors: string[] = [];
    const message = (error: unknown) => (error instanceof Error ? error.message : String(error));
    let project;
    try {
        project = await deps.store.getProject(task.projectId);
    } catch (error) {
        return `${prefix}${message(error)}`;
    }
    if (!project) return `${prefix}project not found`;

    const derivedPath =
        task.worktree.path ??
        (task.worktree.branch.startsWith("task/")
            ? join(project.path, ".worktrees", task.worktree.branch.slice("task/".length))
            : null);

    let shouldRemoveCheckout = Boolean(task.worktree.path);
    if (!shouldRemoveCheckout && derivedPath && existsSync(derivedPath)) {
        // Reconstructed failed-worktree path: verify the directory still checks out this task's
        // branch before force-removing it so an unrelated worktree reusing the directory is safe.
        const currentBranch = deps.git.getBranch
            ? await deps.git.getBranch(derivedPath).catch(() => null)
            : null;
        shouldRemoveCheckout = currentBranch === task.worktree.branch;
    }

    if (derivedPath && shouldRemoveCheckout) {
        try {
            await deps.git.removeWorktree(project.path, derivedPath);
        } catch (error) {
            errors.push(`remove worktree: ${message(error)}`);
        }
    }
    try {
        await deps.git.deleteBranch(project.path, task.worktree.branch);
    } catch (error) {
        errors.push(`delete branch: ${message(error)}`);
    }
    return errors.length ? `${prefix}${errors.join("; ")}` : undefined;
}

export { cleanupTaskWorktree };
