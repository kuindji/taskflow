import { existsSync } from "fs";
import { join, win32 } from "path";
import type { TaskStore } from "./task-store";
import type { GitService } from "./git-service";
import type { Project, Task, TaskWorktree, WsEvent } from "@taskflow/shared";
import type { ChangeTracker } from "./change-tracker";
import type { PtyManager } from "./pty-manager";
import type { CreateSessionOpts } from "./session-lifecycle";
import { branchTaskTitle, MSG } from "@taskflow/shared";
import { realFolder } from "../utils/real-folder";
import { slugify } from "../utils/slugify";
import { branchHoldMessage, type BranchService } from "./branch-service";
import { filterTaskSessions } from "./instance-filter";
import { config } from "../config";

const DEFAULT_INIT_TIMEOUT_MS = 5 * 60_000;
const INIT_CLOSE_WAIT_MS = 2_000;

interface WorktreeSetupDeps {
    taskStore: TaskStore;
    gitService: GitService;
    branches: Pick<BranchService, "exclusive" | "isUsedByTask">;
    broadcast: (event: WsEvent) => void;
    changeTracker?: ChangeTracker;
    createSession?: (opts: CreateSessionOpts) => Promise<string>;
    ptyManager?: PtyManager;
    systemShellPath?: string | null;
    logToTask?: (taskId: string, type: "info" | "warning", message: string) => Promise<void>;
    initTimeoutMs?: number;
}

export function isWorktreeFailed(worktree: TaskWorktree): boolean {
    return worktree.enabled && !worktree.path && Boolean(worktree.setupError);
}

/**
 * Shared eligibility predicate for `MSG.TASK_DISABLE_FAILED_WORKTREE` (used by
 * both the WS handler and mobile principal dispatch).
 * Resolves the root task (`task.parentId ?? task.id`), requiring an active root,
 * and returns true iff the root is Failed OR the root is already Disabled while
 * any active or archived subtask under it is still Failed (making partial child
 * write failures resumable on retry).
 */
export async function canDisableFailedWorktree(
    taskStore: TaskStore,
    taskId: string,
): Promise<boolean> {
    const task = await taskStore.getTask(taskId);
    if (!task) return false;
    const rootTask = task.parentId ? await taskStore.getTask(task.parentId) : task;
    if (!rootTask || rootTask.status !== "active") return false;
    if (isWorktreeFailed(rootTask.worktree)) return true;
    if (!rootTask.worktree.enabled) {
        const [activeSubtasks, archivedSubtasks] = await Promise.all([
            taskStore.getSubtasks(rootTask.id),
            taskStore.getArchivedSubtasks(rootTask.id),
        ]);
        return [...activeSubtasks, ...archivedSubtasks].some((subtask) =>
            isWorktreeFailed(subtask.worktree),
        );
    }
    return false;
}

/**
 * The line typed into the init shell: run the command, then exit with its
 * status so the setup can tell success from failure.
 */
function initCommandLine(shellPath: string, command: string): string {
    // win32.basename splits on both separators, so it also handles POSIX paths
    const shell = win32
        .basename(shellPath)
        .replace(/\.exe$/i, "")
        .toLowerCase();
    if (shell === "cmd") return `${command} && exit 0 || exit 1`;
    // When the command contains an inline comment (#), multiple lines, or ends with
    // a list operator (; or &), separate the exit statement onto a new line so comments
    // never swallow exit and trailing semicolons never produce invalid `;;` syntax.
    const hasComment = command.includes("#");
    const needsNewline = hasComment || command.includes("\n") || /[;&]\s*$/.test(command);
    if (shell === "powershell" || shell === "pwsh") {
        return needsNewline
            ? `${command}\nif ($?) { exit 0 } else { exit 1 }`
            : `${command}; if ($?) { exit 0 } else { exit 1 }`;
    }
    // Zsh disables INTERACTIVE_COMMENTS in interactive shells by default, so `#`
    // would be passed as a literal argument unless enabled before running the command.
    const prefix = shell === "zsh" && hasComment ? "setopt interactivecomments\n" : "";
    return needsNewline ? `${prefix}${command}\nexit $?` : `${command}; exit $?`;
}

export function createWorktreeSetup(deps: WorktreeSetupDeps) {
    const {
        taskStore,
        gitService,
        branches,
        broadcast,
        changeTracker,
        createSession,
        ptyManager,
        systemShellPath,
        logToTask,
    } = deps;
    const initTimeoutMs = deps.initTimeoutMs ?? DEFAULT_INIT_TIMEOUT_MS;

    async function runInitCommand(
        taskId: string,
        worktreePath: string,
        initCommand: string,
    ): Promise<{ ok: true } | { ok: false; error: string } | { ok: false; interrupted: true }> {
        if (!createSession || !ptyManager || !systemShellPath) return { ok: true };

        let initSessionId: string | null = null;
        let resolveExit!: (code: number) => void;
        let resolved = false;
        const exitPromise = new Promise<number>((resolve) => {
            resolveExit = (code: number) => {
                if (!resolved) {
                    resolved = true;
                    resolve(code);
                }
            };
        });

        try {
            initSessionId = await createSession({
                owner: { taskId },
                type: "shell",
                shell: systemShellPath,
                cwd: worktreePath,
                label: "Init",
                onSessionExited: (_sessionId, exitCode) => {
                    resolveExit(exitCode);
                },
            });
            const capturedSessionId = initSessionId;
            // Small delay to let the PTY initialize before writing
            setTimeout(() => {
                if (resolved) return;
                try {
                    ptyManager.write(
                        capturedSessionId,
                        `${initCommandLine(systemShellPath, initCommand)}\r`,
                    );
                } catch {
                    // Session may have already exited
                    resolveExit(1);
                }
            }, 100);
        } catch (error) {
            const msg = error instanceof Error ? error.message : String(error);
            if (msg === "Taskflow is shutting down" || msg === "Session launch was cancelled") {
                return { ok: false, interrupted: true };
            }
            return { ok: false, error: `Init command failed to start: ${msg}` };
        }

        let timer: ReturnType<typeof setTimeout> | undefined;
        const timeoutPromise = new Promise<"timeout">((resolve) => {
            timer = setTimeout(() => resolve("timeout"), initTimeoutMs);
        });

        const result = await Promise.race([exitPromise, timeoutPromise]);
        clearTimeout(timer);

        if (result === "timeout") {
            if (initSessionId) {
                try {
                    ptyManager.close(initSessionId);
                } catch {
                    // Ignore close error if already exited
                }
                let closeWaitTimer: ReturnType<typeof setTimeout> | undefined;
                await Promise.race([
                    exitPromise,
                    new Promise<void>((resolve) => {
                        closeWaitTimer = setTimeout(resolve, INIT_CLOSE_WAIT_MS);
                    }),
                ]);
                clearTimeout(closeWaitTimer);
            }
            const error = `Init command timed out after 5m: ${initCommand}`;
            await logToTask?.(taskId, "warning", error);
            return { ok: false, error };
        }
        if (result !== 0) {
            const error = `Init command exited with code ${result}: ${initCommand}`;
            await logToTask?.(taskId, "warning", error);
            return { ok: false, error };
        }
        await logToTask?.(taskId, "info", `Init command completed: ${initCommand}`);
        return { ok: true };
    }

    const running = new Map<string, Promise<void>>();

    /** A task created while the backend starts can also be found by `resumePendingWorktrees`. */
    function once(taskId: string, work: () => Promise<void>): Promise<void> {
        const current = running.get(taskId);
        if (current) return current;
        const started = work().finally(() => running.delete(taskId));
        running.set(taskId, started);
        return started;
    }

    function createWorktreeForTask(
        taskId: string,
        nameSource: string,
        initCommand?: string,
    ): Promise<void> {
        return once(taskId, () => setUpWorktree(taskId, nameSource, initCommand));
    }

    async function setUpWorktree(
        taskId: string,
        nameSource: string,
        initCommand?: string,
    ): Promise<void> {
        const task = await taskStore.getTask(taskId);
        // A subtask works in its parent's worktree; setWorktree hands it over.
        if (!task || !isPending(task)) return;

        const project = await taskStore.getProject(task.projectId);
        if (!project) return;

        // What a failure is saved with: it grows as the setup claims a branch and a folder.
        let claimed: TaskWorktree = { ...task.worktree, path: null };
        const claim = async (worktree: TaskWorktree): Promise<boolean> => {
            claimed = worktree;
            // IMPORTANT: Do NOT persist worktree.path yet. If we do,
            // createSession (for the init shell) will broadcast TASK_UPDATED
            // with the path set, causing the UI to start the agent prematurely.
            // The rest lets a restart find this worktree again (resumePendingWorktrees).
            const saved = await taskStore.setWorktree(taskId, claimed);
            if (saved === "archived") {
                throw new Error("The task was archived before its worktree was ready");
            }
            return saved !== "deleted";
        };
        try {
            // One at a time, so two tasks never choose the same folder.
            const worktreePath = await branches.exclusive(project.id, () =>
                claimed.existingBranch && claimed.branch
                    ? checkOutExistingBranch(task.id, project.path, claimed, claimed.branch, claim)
                    : checkOutNewBranch(task.id, project, nameSource, claim),
            );
            if (!worktreePath) return;
            const cmd =
                typeof initCommand === "string" && initCommand.trim()
                    ? initCommand.trim()
                    : task.initCommand;
            await finishWorktree(taskId, worktreePath, claimed, cmd);
        } catch (error) {
            console.error(`Failed to create worktree for task ${taskId}:`, error);
            const setupError = error instanceof Error ? error.message : String(error);
            changeTracker?.untrack(taskId);
            await setWorktree(taskId, { ...claimed, setupError });
        }
    }

    /** `.worktrees/<name>`, with a number added while it is taken. */
    async function chooseFolder(
        taskId: string,
        projectPath: string,
        name: string,
        isTaken: (slug: string) => Promise<boolean> | boolean = () => false,
    ): Promise<{ slug: string; path: string }> {
        // A name without ASCII letters or digits slugifies to nothing
        const baseSlug = slugify(name) || `task-${taskId.slice(0, 8)}`;
        // A folder that was moved or deleted by hand is still on its task's record.
        const recorded = new Set(
            [...(await taskStore.listTasks()), ...(await taskStore.listArchived())].map(
                (task) => task.worktree.enabled && task.worktree.path,
            ),
        );
        for (let n = 1; ; n += 1) {
            const slug = n === 1 ? baseSlug : `${baseSlug}-${n}`;
            const path = join(projectPath, ".worktrees", slug);
            if (!existsSync(path) && !recorded.has(path) && !(await isTaken(slug)))
                return { slug, path };
        }
    }

    /** Returns the new worktree's folder, or null when the task was deleted meanwhile. */
    async function checkOutNewBranch(
        taskId: string,
        { id: projectId, path: projectPath }: Project,
        nameSource: string,
        claim: (worktree: TaskWorktree) => Promise<boolean>,
    ): Promise<string | null> {
        // Another task with the same title (or a kept branch or folder) may
        // already hold the name; git would refuse it and the task would run
        // in the main checkout. A task can also wait for a branch only origin has.
        const { slug, path } = await chooseFolder(
            taskId,
            projectPath,
            nameSource,
            async (candidate) =>
                (await gitService.branchExists(projectPath, `task/${candidate}`)) ||
                (await branches.isUsedByTask(projectId, `task/${candidate}`)),
        );
        const branch = `task/${slug}`;
        await gitService.createWorktree(projectPath, branch, path);
        if (await claim({ enabled: true, path: null, branch, pr: null })) return path;
        // Its record didn't name the branch yet, so deleting it couldn't clean this up.
        await removeUnusedWorktree(projectPath, path, branch, { keepBranch: false });
        return null;
    }

    /** Like `checkOutNewBranch`. Goes on with the worktree an interrupted setup already made. */
    async function checkOutExistingBranch(
        taskId: string,
        projectPath: string,
        worktree: TaskWorktree,
        branch: string,
        claim: (worktree: TaskWorktree) => Promise<boolean>,
    ): Promise<string | null> {
        const { setupPath } = worktree;
        const current = await gitService.findBranchWorktree(projectPath, branch);
        if (current && (!setupPath || realFolder(current) !== realFolder(setupPath))) {
            throw new Error(branchHoldMessage(branch, { kind: "worktree", path: current }));
        }
        let path = setupPath;
        if (!current || !path) {
            ({ path } = await chooseFolder(taskId, projectPath, branchTaskTitle(branch)));
            if (!(await claim({ ...worktree, setupPath: path }))) return null;
            await gitService.addWorktreeForBranch(projectPath, branch, path);
        }
        await gitService.fastForwardToOrigin(path, branch);
        if (await claim({ ...worktree, setupPath: path })) return path;
        await removeUnusedWorktree(projectPath, path, branch, { keepBranch: true });
        return null;
    }

    async function removeUnusedWorktree(
        projectPath: string,
        worktreePath: string,
        branch: string,
        { keepBranch }: { keepBranch: boolean },
    ): Promise<void> {
        try {
            await gitService.removeWorktree(projectPath, worktreePath);
            if (!keepBranch) await gitService.deleteBranch(projectPath, branch);
        } catch (error) {
            console.error(`Failed to remove the worktree of a deleted task (${branch}):`, error);
        }
    }

    /**
     * Run the init command in the new worktree (explicit `cwd`), then persist
     * the path and broadcast in one step; this unblocks the UI's pending
     * agent start. On failure or timeout, preserve the checkout on disk for
     * recovery and persist `setupError` (keeping what `pending` says, `branch`
     * above all, as the cleanup pointer without publishing `worktree.path`).
     */
    async function finishWorktree(
        taskId: string,
        worktreePath: string,
        pending: TaskWorktree,
        initCommand: string | undefined,
    ): Promise<void> {
        changeTracker?.track(taskId, worktreePath);
        if (initCommand) {
            const initResult = await runInitCommand(taskId, worktreePath, initCommand);
            if (!initResult.ok) {
                changeTracker?.untrack(taskId);
                if ("interrupted" in initResult) {
                    // Shutdown cancelled init shell startup before it could run: keep
                    // the worktree pending so resumePendingWorktrees() finishes on next boot.
                    return;
                }
                await setWorktree(taskId, { ...pending, setupError: initResult.error });
                return;
            }
        }
        await setWorktree(taskId, { ...pending, path: worktreePath, setupPath: undefined });
    }

    /**
     * Pick up setups a backend stop interrupted: nothing else would ever
     * finish them, and the task would wait behind the setup screen forever.
     * Tasks with `worktree.setupError` are excluded so terminal failures never loop on boot.
     */
    async function resumePendingWorktrees(): Promise<void> {
        const allTasks = await taskStore.listTasks();
        const byId = new Map(allTasks.map((t) => [t.id, t]));
        // Reconcile any subtasks whose inherited worktree fell behind a settled parent
        // (e.g. after a transient child-write failure during setWorktree).
        const staleParentIds = new Set<string>();
        for (const task of allTasks) {
            if (!task.parentId) continue;
            const parent = byId.get(task.parentId);
            if (!parent) continue;
            const parentSettled =
                !parent.worktree.enabled ||
                Boolean(parent.worktree.path) ||
                Boolean(parent.worktree.setupError);
            if (!parentSettled) continue;
            const differs =
                task.worktree.enabled !== parent.worktree.enabled ||
                task.worktree.path !== parent.worktree.path ||
                task.worktree.branch !== parent.worktree.branch ||
                task.worktree.setupError !== parent.worktree.setupError;
            if (differs) {
                staleParentIds.add(parent.id);
            }
        }
        for (const parentId of staleParentIds) {
            const parent = byId.get(parentId);
            if (!parent) continue;
            try {
                const subtasks = await taskStore.syncSubtaskWorktrees(parent.id, parent.worktree);
                for (const subtask of subtasks) {
                    broadcast({
                        type: MSG.TASK_UPDATED,
                        payload: filterTaskSessions(subtask, config.instanceId),
                    });
                }
            } catch (error) {
                console.error(
                    `Failed to reconcile subtask worktrees for parent task ${parent.id}:`,
                    error,
                );
            }
        }

        await Promise.all(
            allTasks
                .filter(isPending)
                .map((task) => once(task.id, () => resumePendingWorktree(task.id))),
        );
    }

    function isPending({ parentId, worktree }: Task): boolean {
        return !parentId && worktree.enabled && !worktree.path && !worktree.setupError;
    }

    async function resumePendingWorktree(taskId: string): Promise<void> {
        // It may have been finished since the tasks were listed.
        const task = await taskStore.getTask(taskId);
        if (!task || !isPending(task)) return;
        const { branch, existingBranch } = task.worktree;
        if (existingBranch) {
            await setUpWorktree(task.id, "", task.initCommand);
            return;
        }
        const project = branch ? await taskStore.getProject(task.projectId) : null;
        const worktreePath =
            project && branch?.startsWith("task/")
                ? join(project.path, ".worktrees", branch.slice("task/".length))
                : null;
        if (!branch || !project || !worktreePath || !existsSync(worktreePath)) {
            // Stopped before the worktree existed (e.g. during title generation).
            await setUpWorktree(task.id, task.title || task.description);
            return;
        }
        const pending = { enabled: true, path: null, branch, pr: null };
        try {
            await finishWorktree(task.id, worktreePath, pending, task.initCommand);
        } catch (error) {
            console.error(`Failed to resume worktree setup for task ${task.id}:`, error);
            const setupError = error instanceof Error ? error.message : String(error);
            changeTracker?.untrack(task.id);
            await setWorktree(task.id, { ...pending, setupError });
        }
    }

    /**
     * Persist the task's finished worktree and broadcast it, together with
     * any subtasks added while it was pending (they copied the pending state).
     * The task may have been archived or deleted meanwhile.
     */
    async function setWorktree(taskId: string, worktree: TaskWorktree): Promise<void> {
        const saved = await taskStore.setWorktree(taskId, worktree);
        if (typeof saved === "string") {
            changeTracker?.untrack(taskId);
            if (saved === "deleted") return;
        } else {
            broadcast({
                type: MSG.TASK_UPDATED,
                payload: filterTaskSessions(saved, config.instanceId),
            });
        }
        for (let attempt = 0; attempt < 2; attempt += 1) {
            try {
                const subtasks = await taskStore.syncSubtaskWorktrees(taskId, worktree);
                for (const task of subtasks) {
                    broadcast({
                        type: MSG.TASK_UPDATED,
                        payload: filterTaskSessions(task, config.instanceId),
                    });
                }
                return;
            } catch (error) {
                if (attempt === 1) {
                    console.error(
                        `Failed to sync subtask worktrees for parent task ${taskId}:`,
                        error,
                    );
                }
            }
        }
    }

    return { createWorktreeForTask, resumePendingWorktrees, setWorktree };
}
