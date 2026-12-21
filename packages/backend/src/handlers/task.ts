import type { BrowserTabService } from "../services/browser-tab-service";
import type { SimTabService } from "../services/sim/sim-tab-service";
import { MSG } from "@taskflow/shared";
import type {
    TaskListPayload,
    TaskCreatePayload,
    TaskUpdatePayload,
    TaskArchivePayload,
    TaskUnarchivePayload,
    TaskDeletePayload,
    TaskDeleteResponse,
    TaskDisableFailedWorktreePayload,
    TaskLogListPayload,
    Task,
    TaskWorktree,
    WsEvent,
} from "@taskflow/shared";
import type { Router } from "../ws/router";
import type { TaskStore } from "../services/task-store";
import type { GitService } from "../services/git-service";
import type { FlowStore } from "../services/flow-store";
import type { FlowRunner } from "../services/flow-runner";
import type { ChangeTracker } from "../services/change-tracker";
import { filterTaskSessions } from "../services/instance-filter";
import { config } from "../config";
import { assertLaunchKey, createLaunchDedupe, launchScope } from "../services/launch-dedupe";
import { cleanupTaskWorktree } from "../services/task-worktree-cleanup";
import { canDisableFailedWorktree } from "../services/worktree-setup";

interface TaskHandlerDeps {
    browserTabService: Pick<BrowserTabService, "closeForOwner">;
    simTabService?: Pick<SimTabService, "closeForOwner">;
    router: Router;
    store: TaskStore;
    gitService: GitService;
    broadcast?: (event: WsEvent) => void;
    closeSession?: (sessionId: string) => void;
    withTaskCascadeRemoval?: <T>(
        taskId: string,
        work: () => Promise<T>,
        opts?: { beforeLocks?: () => Promise<void> },
    ) => Promise<T>;
    generateTitle?: (taskId: string, description: string, initCommand?: string) => void;
    createWorktree?: (taskId: string, nameSource: string, initCommand?: string) => void;
    flowStore?: FlowStore;
    flowRunner?: FlowRunner;
    changeTracker?: ChangeTracker;
}

export function registerTaskHandlers(deps: TaskHandlerDeps): void {
    const {
        router,
        store,
        gitService,
        broadcast,
        closeSession,
        withTaskCascadeRemoval,
        generateTitle,
        createWorktree,
        flowStore,
        flowRunner,
        changeTracker,
        browserTabService,
        simTabService,
    } = deps;
    const taskCreations = createLaunchDedupe<Task>({ ttlMs: 10 * 60_000, maxEntries: 200 });

    async function runWithTaskRemoval<T>(
        taskId: string,
        work: () => Promise<T>,
        beforeLocks?: () => Promise<void>,
    ): Promise<T> {
        if (withTaskCascadeRemoval) {
            return withTaskCascadeRemoval(taskId, work, beforeLocks ? { beforeLocks } : undefined);
        }
        if (beforeLocks) {
            await beforeLocks();
        }
        return store.withTaskCascadeLock(taskId, work);
    }

    async function failActiveFlows(taskId: string): Promise<void> {
        if (!flowStore || !flowRunner) return;
        const runs = await flowStore.getFlowRunsForOwner(taskId);
        for (const run of runs) {
            if (run.status === "running" || run.status === "paused") {
                await flowRunner.failFlowByIds(taskId, run.flowId);
            }
        }
    }

    async function stopTaskSessions(task: Task, clearPersistedSessions: boolean): Promise<void> {
        if (task.sessions.length === 0) {
            return;
        }

        if (clearPersistedSessions) {
            await store.updateTask(task.id, { sessions: [] });
        }

        for (const session of task.sessions) {
            closeSession?.(session.id);
        }

        if (clearPersistedSessions) {
            await Promise.all(
                task.sessions.map((session) => store.deleteSessionHistory(task.id, session.id)),
            );
        }
    }

    router.register(MSG.TASK_LIST, async (payload) => {
        const { projectId } = (payload ?? {}) as TaskListPayload;
        const tasks = await store.listTasks(projectId);
        return { tasks: tasks.map((t) => filterTaskSessions(t, config.instanceId)) };
    });

    router.register(MSG.TASK_CREATE, async (payload, ctx) => {
        const { projectId, parentId, title, description, worktree, initCommand, createId } =
            payload as TaskCreatePayload;
        if (createId === undefined) {
            return createTask(payload as TaskCreatePayload);
        }
        assertLaunchKey(createId, "createId");
        // A retry after a lost reply names the task the first attempt made. Identify it
        // through the dedupe, then answer with the task as stored now: its worktree may
        // have finished since the first reply.
        let created = false;
        const task = await taskCreations.run(
            `${launchScope(ctx)}:${createId}`,
            JSON.stringify([projectId, parentId, title, description, worktree, initCommand]),
            () => {
                created = true;
                return createTask(payload as TaskCreatePayload);
            },
        );
        if (created) return task;
        const current = await store.getTask(task.id);
        if (!current) throw new Error("The task from this request is no longer active");
        return filterTaskSessions(current, config.instanceId);
    });

    async function createTask(payload: TaskCreatePayload): Promise<Task> {
        const { projectId, parentId, title, description, worktree, initCommand } = payload;

        let resolvedProjectId = projectId;
        let resolvedWorktree: TaskWorktree | undefined = worktree
            ? { enabled: true, path: null, branch: null, pr: null }
            : undefined;

        if (parentId) {
            const parent = await store.getSubtaskParent(parentId);
            // Subtasks inherit parent's projectId and worktree config
            resolvedProjectId = parent.projectId;
            resolvedWorktree = { ...parent.worktree };
        } else if (!(await store.getProject(projectId))) {
            throw new Error("Project not found");
        }

        let resolvedInitCommand: string | undefined;
        if (worktree && !parentId) {
            const requestedInitCommand =
                typeof initCommand === "string" && initCommand.trim()
                    ? initCommand.trim()
                    : undefined;
            if (requestedInitCommand) {
                resolvedInitCommand = requestedInitCommand;
            } else {
                resolvedInitCommand = (await store.getProject(resolvedProjectId))
                    ?.defaultInitCommand;
            }
        }

        const task = await store.createTask({
            projectId: resolvedProjectId,
            parentId,
            title: title ?? "",
            description,
            worktree: resolvedWorktree,
            initCommand: resolvedInitCommand,
        });
        if (task.worktree.enabled && task.worktree.path && !task.parentId) {
            changeTracker?.track(task.id, task.worktree.path);
        }
        if (!title && description && generateTitle) {
            generateTitle(task.id, description, task.initCommand);
        } else if (title && task.worktree.enabled && !task.worktree.path && !task.parentId) {
            // Title was provided so generateTitle won't run — trigger worktree creation directly
            createWorktree?.(task.id, title, task.initCommand);
        }
        broadcast?.({ type: MSG.TASK_CREATED, payload: task });
        return task;
    }

    router.register(MSG.TASK_UPDATE, async (payload) => {
        const { id, ...updates } = payload as TaskUpdatePayload;
        const updated = await store.updateTask(id, updates);
        const filtered = filterTaskSessions(updated, config.instanceId);
        broadcast?.({ type: MSG.TASK_UPDATED, payload: filtered });
        return filtered;
    });

    router.register(MSG.TASK_ARCHIVE, async (payload) => {
        const { id } = payload as TaskArchivePayload;
        return runWithTaskRemoval(
            id,
            async () => {
                const task = await store.getTask(id);
                if (!task) throw new Error(`Task not found: ${id}`);

                const archivedSubtasks: Task[] = [];
                // Cascade: stop sessions and archive subtasks before parent
                if (!task.parentId) {
                    const subtasks = await store.getSubtasks(id);
                    for (const subtask of subtasks) {
                        await stopTaskSessions(subtask, true);
                        const archivedSubtask = await store.archiveTask(subtask.id);
                        archivedSubtasks.push(archivedSubtask);
                        await browserTabService.closeForOwner({ taskId: subtask.id });
                        await simTabService?.closeForOwner({ taskId: subtask.id });
                    }
                }

                await stopTaskSessions(task, true);
                const archived = await store.archiveTask(id);
                changeTracker?.untrack(id);
                await browserTabService.closeForOwner({ taskId: id });
                await simTabService?.closeForOwner({ taskId: id });
                const filtered = filterTaskSessions(archived, config.instanceId);
                // Broadcast parent first so desktop's live-list cascade removes subtasks
                // before individual subtask archive updates arrive.
                broadcast?.({ type: MSG.TASK_UPDATED, payload: filtered });
                for (const archivedSubtask of archivedSubtasks) {
                    broadcast?.({
                        type: MSG.TASK_UPDATED,
                        payload: filterTaskSessions(archivedSubtask, config.instanceId),
                    });
                }
                return filtered;
            },
            () => failActiveFlows(id),
        );
    });

    router.register(MSG.TASK_LIST_ARCHIVED, async () => {
        const tasks = await store.listArchived();
        return { tasks: tasks.map((t) => filterTaskSessions(t, config.instanceId)) };
    });

    router.register(MSG.TASK_UNARCHIVE, async (payload) => {
        const { id } = payload as TaskUnarchivePayload;
        const task = await store.unarchiveTask(id);

        // Cascade: unarchive all subtasks
        if (!task.parentId) {
            const archivedSubtasks = await store.getArchivedSubtasks(id);
            for (const subtask of archivedSubtasks) {
                await store.unarchiveTask(subtask.id);
            }
        }

        if (task.worktree.enabled && task.worktree.path && !task.parentId) {
            changeTracker?.track(task.id, task.worktree.path);
        }

        const filtered = filterTaskSessions(task, config.instanceId);
        broadcast?.({ type: MSG.TASK_UPDATED, payload: filtered });
        return filtered;
    });

    router.register(MSG.TASK_DELETE, async (payload) => {
        const { id, deleteWorktree } = payload as TaskDeletePayload;
        return runWithTaskRemoval(
            id,
            async () => {
                const task = (await store.getTask(id)) ?? (await store.getArchived(id));
                if (!task) throw new Error(`Task not found: ${id}`);

                const deletedSubtaskIds: string[] = [];
                // Cascade: delete all subtasks for top-level tasks
                if (!task.parentId) {
                    const [subtasks, archivedSubtasks] = await Promise.all([
                        store.getSubtasks(id),
                        store.getArchivedSubtasks(id),
                    ]);
                    for (const subtask of subtasks) {
                        await stopTaskSessions(subtask, false);
                        await store.deleteTask(subtask.id);
                        deletedSubtaskIds.push(subtask.id);
                        await browserTabService.closeForOwner({ taskId: subtask.id });
                        await simTabService?.closeForOwner({ taskId: subtask.id });
                    }
                    for (const subtask of archivedSubtasks) {
                        await store.deleteArchived(subtask.id);
                        deletedSubtaskIds.push(subtask.id);
                        await browserTabService.closeForOwner({ taskId: subtask.id });
                        await simTabService?.closeForOwner({ taskId: subtask.id });
                    }
                }

                if (task.status === "active") {
                    await stopTaskSessions(task, false);
                    await store.deleteTask(id);
                } else {
                    await store.deleteArchived(id);
                }
                changeTracker?.untrack(id);
                await browserTabService.closeForOwner({ taskId: id });
                await simTabService?.closeForOwner({ taskId: id });

                for (const subtaskId of deletedSubtaskIds) {
                    broadcast?.({ type: MSG.TASK_DELETED, payload: { id: subtaskId } });
                }
                broadcast?.({ type: MSG.TASK_DELETED, payload: { id } });

                const cleanupError = await cleanupTaskWorktree(task, deleteWorktree === true, {
                    store,
                    git: gitService,
                });
                if (deleteWorktree === true && task.worktree.enabled) {
                    broadcast?.({
                        type: MSG.GIT_REPO_REFS_CHANGED,
                        payload: { projectId: task.projectId },
                    });
                }
                const response: TaskDeleteResponse = cleanupError
                    ? { success: true, cleanupError }
                    : { success: true };
                return response;
            },
            () => failActiveFlows(id),
        );
    });

    router.register(MSG.TASK_DISABLE_FAILED_WORKTREE, async (payload) => {
        const { taskId } = (payload ?? {}) as TaskDisableFailedWorktreePayload;
        if (typeof taskId !== "string" || !taskId.trim()) {
            throw new Error('Field "taskId" is required');
        }
        if (!(await canDisableFailedWorktree(store, taskId))) {
            throw new Error("Task does not have a failed worktree to disable");
        }
        const task = await store.getTask(taskId);
        if (!task) throw new Error(`Task not found: ${taskId}`);
        const rootTaskId = task.parentId ?? task.id;
        // Only disable the failed worktree so future sessions run in the main checkout;
        // preserve any failed checkout on disk instead of destructively force-removing it.
        const disabledWorktree: TaskWorktree = {
            enabled: false,
            path: null,
            branch: null,
            pr: null,
        };
        const updatedRoot = await store.updateTask(rootTaskId, { worktree: disabledWorktree });
        const updatedSubtasks = await store.syncSubtaskWorktrees(rootTaskId, disabledWorktree);
        changeTracker?.untrack(rootTaskId);
        for (const item of [updatedRoot, ...updatedSubtasks]) {
            broadcast?.({
                type: MSG.TASK_UPDATED,
                payload: filterTaskSessions(item, config.instanceId),
            });
        }
        return filterTaskSessions(updatedRoot, config.instanceId);
    });

    router.register(MSG.TASK_LOG_LIST, async (payload) => {
        const { taskId } = payload as TaskLogListPayload;
        const entries = await store.getTaskLog(taskId);
        return { entries };
    });
}
