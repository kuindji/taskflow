import type { Task, TaskWorktree } from "@taskflow/shared";

export type WorktreeState = "disabled" | "pending" | "ready" | "failed";

export function getWorktreeState(worktree: TaskWorktree): WorktreeState {
    if (!worktree.enabled) return "disabled";
    if (worktree.path && !worktree.setupError) return "ready";
    if (worktree.setupError) return "failed";
    return "pending";
}

export interface FailedWorktreeRecovery {
    rootTaskId: string;
    kind: "root-failed" | "subtask-cleanup";
    error: string;
}

/**
 * Matches backend `canDisableFailedWorktree`:
 * - Root task is active and in the Failed worktree state, OR
 * - Root task is active and Disabled while any active or archived subtask
 *   under `rootTaskId` still has a Failed worktree.
 */
export function getFailedWorktreeRecovery(
    task: Task,
    activeTasks: readonly Task[],
    archivedTasks: readonly Task[],
): FailedWorktreeRecovery | null {
    const rootTaskId = task.parentId ?? task.id;
    const rootTask =
        task.id === rootTaskId
            ? task
            : activeTasks.find((candidate) => candidate.id === rootTaskId);

    if (!rootTask || rootTask.status !== "active") {
        return null;
    }

    const rootState = getWorktreeState(rootTask.worktree);
    if (rootState === "failed") {
        return {
            rootTaskId: rootTask.id,
            kind: "root-failed",
            error: rootTask.worktree.setupError ?? "Worktree setup failed",
        };
    }

    if (rootState === "disabled") {
        for (const candidate of [...activeTasks, ...archivedTasks]) {
            if (
                candidate.parentId === rootTask.id &&
                getWorktreeState(candidate.worktree) === "failed"
            ) {
                return {
                    rootTaskId: rootTask.id,
                    kind: "subtask-cleanup",
                    error:
                        candidate.worktree.setupError ??
                        "A subtask still references the failed worktree",
                };
            }
        }
    }

    return null;
}
