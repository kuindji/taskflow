import { existsSync } from "fs";
import type { BrowserTabService } from "../../services/browser-tab-service";
import type { SimTabService } from "../../services/sim/sim-tab-service";
import { isCallerStillAuthorized, type ApiRouter } from "../router";
import type { TaskStore } from "../../services/task-store";
import type { PtyManager } from "../../services/pty-manager";
import type { GitService } from "../../services/git-service";
import type { ChangeTracker } from "../../services/change-tracker";
import type { FlowStore } from "../../services/flow-store";
import type { FlowRunner } from "../../services/flow-runner";
import type {
    Task,
    TaskDeletePayload,
    TaskDeleteResponse,
    TaskLogEntryType,
    TaskWorktree,
    WsEvent,
} from "@taskflow/shared";
import { branchTaskTitle, getFlowRunOwnerId, MSG, resolveAttributes } from "@taskflow/shared";
import { filterTaskSessions } from "../../services/instance-filter";
import { config } from "../../config";
import type { OwnerRemovalOptions } from "../../services/session-lifecycle";
import { requestedBranch, type BranchService } from "../../services/branch-service";
import {
    cleanupTaskWorktree,
    worktreeCleanupOf,
    type WorktreeCleanupDeps,
} from "../../services/task-worktree-cleanup";
import { ConflictError, ForbiddenError } from "../../services/errors";
import { jsonResponse, errorResponse } from "./response-helpers";

interface TaskRouteDeps {
    browserTabService: Pick<BrowserTabService, "closeForOwner">;
    simTabService?: Pick<SimTabService, "closeForOwner">;
    apiRouter: ApiRouter;
    taskStore: TaskStore;
    ptyManager: PtyManager;
    broadcast: (event: WsEvent) => void;
    gitService: GitService;
    branches: WorktreeCleanupDeps["branches"] & Pick<BranchService, "withFreeBranch">;
    changeTracker?: ChangeTracker;
    flowStore: FlowStore;
    flowRunner: FlowRunner;
    generateTitle?: (taskId: string, description: string, initCommand?: string) => void;
    createWorktree?: (taskId: string, nameSource: string, initCommand?: string) => Promise<void>;
    withTaskCascadeRemoval?: <T>(
        taskId: string,
        work: () => Promise<T>,
        opts: OwnerRemovalOptions,
    ) => Promise<T>;
}

/**
 * Normalize a file path to be relative to the repo root.
 * Handles absolute paths, worktree paths, and already-relative paths.
 */
function normalizeFilePath(
    inputPath: string,
    projectPath: string,
    worktreePath?: string | null,
): string {
    const normalize = (p: string) => p.replace(/\\/g, "/").replace(/\/+$/, "");

    const normProject = normalize(projectPath);
    const normWorktree = worktreePath ? normalize(worktreePath) : null;
    let p = normalize(inputPath);

    // Strip absolute worktree path prefix first (more specific than project path)
    if (normWorktree && (p === normWorktree || p.startsWith(normWorktree + "/"))) {
        p = p.slice(normWorktree.length).replace(/^\//, "");
    }
    // Strip absolute project path prefix
    else if (p === normProject || p.startsWith(normProject + "/")) {
        p = p.slice(normProject.length).replace(/^\//, "");
    }

    // Strip relative .worktrees/<segment>/ prefix
    const worktreeRelPrefix = /^\.worktrees\/[^/]+\//;
    if (worktreeRelPrefix.test(p)) {
        p = p.replace(worktreeRelPrefix, "");
    }

    return p;
}

function registerTaskRoutes(deps: TaskRouteDeps): void {
    const {
        apiRouter,
        taskStore,
        ptyManager,
        broadcast,
        gitService,
        branches,
        changeTracker,
        browserTabService,
        simTabService,
        flowStore,
        flowRunner,
        generateTitle,
        createWorktree,
        withTaskCascadeRemoval,
    } = deps;

    async function failActiveFlows(taskId: string): Promise<void> {
        const [subtasks, archivedSubtasks, activeRuns] = await Promise.all([
            taskStore.getSubtasks(taskId),
            taskStore.getArchivedSubtasks(taskId),
            flowStore.getAllActiveRuns(),
        ]);
        const ownerIds = new Set<string>([taskId]);
        for (const subtask of subtasks) ownerIds.add(subtask.id);
        for (const subtask of archivedSubtasks) ownerIds.add(subtask.id);
        for (const run of activeRuns) {
            const ownerId = getFlowRunOwnerId(run);
            if (ownerIds.has(ownerId)) {
                await flowRunner.failFlowByIds(ownerId, run.flowId);
            }
        }
    }

    async function runWithTaskRemoval<T>(
        taskId: string,
        work: () => Promise<T>,
        opts: OwnerRemovalOptions,
    ): Promise<T> {
        if (withTaskCascadeRemoval) return withTaskCascadeRemoval(taskId, work, opts);
        await opts.beforeLocks?.();
        return taskStore.withTaskCascadeLock(taskId, work);
    }

    /** The session lifecycle retires them itself; this is for a backend without one. */
    async function clearTaskSessions(task: Task): Promise<void> {
        if (withTaskCascadeRemoval || task.sessions.length === 0) return;
        await taskStore.updateTask(task.id, { sessions: [] });
        for (const session of task.sessions) ptyManager.close(session.id);
        await Promise.all(
            task.sessions.map((session) => taskStore.deleteSessionHistory(task.id, session.id)),
        );
    }

    const allowedLogTypes = new Set<TaskLogEntryType>([
        "info",
        "commit",
        "warning",
        "error",
        "file",
    ]);

    apiRouter.register("PATCH", "/api/tasks/:taskId", async (req, params) => {
        let body: Record<string, unknown>;
        try {
            body = (await req.json()) as Record<string, unknown>;
        } catch {
            return errorResponse("Invalid JSON body", 400);
        }

        const stringFields = ["title", "description", "notes"] as const;
        const updates: Partial<Pick<Task, "title" | "description" | "notes" | "pinned">> = {};
        for (const field of stringFields) {
            if (field in body) {
                const value = body[field];
                if (typeof value !== "string") {
                    return errorResponse(`Field "${field}" must be a string`, 400);
                }
                updates[field] = value;
            }
        }
        if ("pinned" in body) {
            if (typeof body.pinned !== "boolean") {
                return errorResponse('Field "pinned" must be a boolean', 400);
            }
            updates.pinned = body.pinned;
        }

        if (Object.keys(updates).length === 0) {
            return errorResponse("No valid fields to update", 400);
        }

        try {
            const updated = await taskStore.updateTask(params.taskId, updates);
            const filtered = filterTaskSessions(updated, config.instanceId);
            broadcast({ type: MSG.TASK_UPDATED, payload: filtered });
            return jsonResponse(filtered);
        } catch (err) {
            const message = err instanceof Error ? err.message : "Unknown error";
            if (message.includes("not found")) {
                return errorResponse(message, 404);
            }
            console.error("[api] PATCH /api/tasks/:taskId failed:", err);
            return errorResponse(message, 500);
        }
    });

    apiRouter.register("PATCH", "/api/tasks/:taskId/worktree", async (req, params) => {
        let body: Record<string, unknown>;
        try {
            body = (await req.json()) as Record<string, unknown>;
        } catch {
            return errorResponse("Invalid JSON body", 400);
        }

        if (typeof body.enabled !== "boolean") {
            return errorResponse('Field "enabled" must be a boolean', 400);
        }

        try {
            const task = await taskStore.getTask(params.taskId);
            if (!task) {
                return errorResponse(`Task not found: ${params.taskId}`, 404);
            }
            if (task.parentId) {
                return errorResponse("A subtask shares its parent's worktree", 400);
            }

            if (!body.enabled) {
                if (!task.worktree.enabled) {
                    return errorResponse("Worktree is already disabled", 400);
                }

                const project = await taskStore.getProject(task.projectId);
                if (!project) {
                    return errorResponse(`Project not found: ${task.projectId}`, 404);
                }

                const disableResult = await branches.exclusive(project.id, async () => {
                    const current = await taskStore.getTask(params.taskId);
                    if (!current) {
                        return { error: errorResponse(`Task not found: ${params.taskId}`, 404) };
                    }
                    if (!current.worktree.enabled) {
                        return { error: errorResponse("Worktree is already disabled", 400) };
                    }

                    const { path: wtPath, branch: wtBranch, existingBranch } = current.worktree;

                    if (wtBranch) {
                        const merged = await gitService.isBranchMerged(project.path, wtBranch);
                        if (!merged) {
                            return {
                                error: errorResponse(
                                    `Branch "${wtBranch}" has not been merged`,
                                    409,
                                ),
                            };
                        }
                    }

                    if (wtPath && existsSync(wtPath)) {
                        const { stagedFiles, unstagedFiles } = await gitService.status(wtPath);
                        if (stagedFiles.length + unstagedFiles.length > 0) {
                            return {
                                error: errorResponse(
                                    `The worktree has uncommitted changes. Commit or discard them first: ${wtPath}`,
                                    409,
                                ),
                            };
                        }
                    }

                    const isBranchUsedElsewhere = wtBranch
                        ? await branches.isUsedByTask(project.id, wtBranch, current.id)
                        : false;
                    const isFolderUsedElsewhere = wtPath
                        ? await branches.isFolderUsedByTask(project.id, wtPath, current.id)
                        : false;

                    if (wtPath) {
                        if (isFolderUsedElsewhere) {
                            return {
                                error: errorResponse(
                                    `Another task uses worktree folder ${wtPath}`,
                                    409,
                                ),
                            };
                        }
                        await gitService.removeWorktree(project.path, wtPath);
                    }
                    if (wtBranch && !existingBranch && !isBranchUsedElsewhere) {
                        await gitService.deleteBranch(project.path, wtBranch);
                    }

                    return { error: null, removedRefs: Boolean(wtPath || wtBranch) };
                });
                if (disableResult.error) return disableResult.error;

                changeTracker?.untrack(params.taskId);
                const disabledWorktree: TaskWorktree = {
                    enabled: false,
                    path: null,
                    branch: null,
                    pr: null,
                };
                const updated = await taskStore.updateTask(params.taskId, () => ({
                    worktree: disabledWorktree,
                }));
                for (const subtask of await taskStore.syncSubtaskWorktrees(
                    params.taskId,
                    disabledWorktree,
                )) {
                    broadcast({
                        type: MSG.TASK_UPDATED,
                        payload: filterTaskSessions(subtask, config.instanceId),
                    });
                }
                if (disableResult.removedRefs) {
                    broadcast({
                        type: MSG.GIT_REPO_REFS_CHANGED,
                        payload: { projectId: task.projectId },
                    });
                }
                const filtered = filterTaskSessions(updated, config.instanceId);
                broadcast({ type: MSG.TASK_UPDATED, payload: filtered });
                return jsonResponse(filtered);
            }

            if (task.worktree.enabled) {
                return errorResponse("Worktree is already enabled", 400);
            }
            if (!task.worktree.path || !existsSync(task.worktree.path)) {
                return errorResponse(
                    "Cannot re-enable worktree because its directory no longer exists",
                    409,
                );
            }

            const updated = await taskStore.updateTask(params.taskId, (current) => ({
                worktree: { ...current.worktree, enabled: true },
            }));
            if (updated.worktree.path) {
                changeTracker?.track(params.taskId, updated.worktree.path);
            }
            for (const subtask of await taskStore.syncSubtaskWorktrees(
                params.taskId,
                updated.worktree,
            )) {
                broadcast({
                    type: MSG.TASK_UPDATED,
                    payload: filterTaskSessions(subtask, config.instanceId),
                });
            }
            const filtered = filterTaskSessions(updated, config.instanceId);
            broadcast({ type: MSG.TASK_UPDATED, payload: filtered });
            return jsonResponse(filtered);
        } catch (err) {
            const message = err instanceof Error ? err.message : "Unknown error";
            console.error("[api] PATCH /api/tasks/:taskId/worktree failed:", err);
            return errorResponse(message, 500);
        }
    });

    apiRouter.register("GET", "/api/tasks/archived", async () => {
        const tasks = await taskStore.listArchived();
        return jsonResponse({
            tasks: tasks.map((t) => filterTaskSessions(t, config.instanceId)),
        });
    });

    apiRouter.register("GET", "/api/tasks/:taskId", async (_req, params) => {
        try {
            const task = await taskStore.getTask(params.taskId);
            if (!task) {
                return errorResponse(`Task not found: ${params.taskId}`, 404);
            }
            const log = await taskStore.getTaskLog(params.taskId);
            // `task.attributes` is this record's own list — the only one the
            // task-scoped write commands can touch. Agents also need the
            // effective set, so surface the project -> parent -> task merge
            // alongside it rather than conflating the two.
            const layers = await taskStore.resolveTaskAttributeLayers(params.taskId);
            return jsonResponse({
                task: filterTaskSessions(task, config.instanceId),
                resolvedAttributes: resolveAttributes(layers),
                log,
            });
        } catch (err) {
            const message = err instanceof Error ? err.message : "Unknown error";
            console.error("[api] GET /api/tasks/:taskId failed:", err);
            return errorResponse(message, 500);
        }
    });

    apiRouter.register("POST", "/api/tasks/:taskId/log", async (req, params, ctx) => {
        let body: Record<string, unknown>;
        try {
            body = (await req.json()) as Record<string, unknown>;
        } catch {
            return errorResponse("Invalid JSON body", 400);
        }

        const type = body.type;
        if (typeof type !== "string" || !allowedLogTypes.has(type as TaskLogEntryType)) {
            return errorResponse(
                'Field "type" must be one of: info, commit, warning, error, file',
                400,
            );
        }

        const message = body.message;
        if (typeof message !== "string" || !message.trim()) {
            return errorResponse('Field "message" is required and must be a non-empty string', 400);
        }

        const sessionId =
            ctx?.principal === "sdk-agent"
                ? ctx.sessionId
                : typeof body.sessionId === "string"
                  ? body.sessionId
                  : (req.headers.get("x-taskflow-session-id") ?? "unknown");

        let meta: Record<string, string> | undefined;
        if (body.meta && typeof body.meta === "object" && !Array.isArray(body.meta)) {
            meta = {};
            for (const [k, v] of Object.entries(body.meta as Record<string, unknown>)) {
                if (typeof v === "string") {
                    meta[k] = v;
                }
            }
        }

        try {
            const task = await taskStore.getTask(params.taskId);
            if (!task) {
                return errorResponse(`Task not found: ${params.taskId}`, 404);
            }

            let normalizedMessage = message.trim();

            if (type === "file") {
                const project = await taskStore.getProject(task.projectId);
                if (!project) {
                    return errorResponse(`Project not found for task: ${params.taskId}`, 500);
                }
                normalizedMessage = normalizeFilePath(
                    normalizedMessage,
                    project.path,
                    task.worktree.path,
                );
                // Uniqueness: skip duplicate file paths
                const existingLog = await taskStore.getTaskLog(params.taskId);
                const duplicate = existingLog.find(
                    (e) => e.type === "file" && e.message === normalizedMessage,
                );
                if (duplicate) {
                    return jsonResponse({ entry: duplicate }, 200);
                }
            }

            const entry = await taskStore.appendTaskLog(
                params.taskId,
                sessionId,
                type as TaskLogEntryType,
                normalizedMessage,
                meta,
                () => {
                    if (!isCallerStillAuthorized(ctx)) {
                        throw new ForbiddenError("Forbidden");
                    }
                },
            );

            broadcast({
                type: MSG.TASK_LOG_ADDED,
                payload: { taskId: params.taskId, entry },
            });

            return jsonResponse({ entry }, 201);
        } catch (err) {
            if (err instanceof ForbiddenError) {
                return errorResponse("Forbidden", 403);
            }
            const msg = err instanceof Error ? err.message : "Unknown error";
            console.error("[api] POST /api/tasks/:taskId/log failed:", err);
            return errorResponse(msg, 500);
        }
    });

    // ── Task archive / unarchive / delete ──────────────────────────

    apiRouter.register("POST", "/api/tasks/:taskId/archive", async (_req, params) => {
        try {
            return await runWithTaskRemoval(
                params.taskId,
                async () => {
                    const task = await taskStore.getTask(params.taskId);
                    if (!task) return errorResponse(`Task not found: ${params.taskId}`, 404);

                    const archivedSubtasks: Task[] = [];
                    // Cascade: stop sessions and archive subtasks before parent
                    if (!task.parentId) {
                        const subtasks = await taskStore.getSubtasks(task.id);
                        for (const subtask of subtasks) {
                            await clearTaskSessions(subtask);
                            const archivedSubtask = await taskStore.archiveTask(subtask.id);
                            archivedSubtasks.push(archivedSubtask);
                            await browserTabService.closeForOwner({ taskId: subtask.id });
                            await simTabService?.closeForOwner({ taskId: subtask.id });
                        }
                    }

                    await clearTaskSessions(task);
                    const archived = await taskStore.archiveTask(params.taskId);
                    changeTracker?.untrack(params.taskId);
                    await browserTabService.closeForOwner({ taskId: params.taskId });
                    await simTabService?.closeForOwner({ taskId: params.taskId });
                    const filtered = filterTaskSessions(archived, config.instanceId);
                    // Broadcast parent first so desktop's live-list cascade removes subtasks
                    // before individual subtask archive updates arrive.
                    broadcast({ type: MSG.TASK_UPDATED, payload: filtered });
                    for (const archivedSubtask of archivedSubtasks) {
                        broadcast({
                            type: MSG.TASK_UPDATED,
                            payload: filterTaskSessions(archivedSubtask, config.instanceId),
                        });
                    }
                    return jsonResponse(filtered);
                },
                { chats: "keep", beforeLocks: () => failActiveFlows(params.taskId) },
            );
        } catch (err) {
            const message = err instanceof Error ? err.message : "Unknown error";
            console.error("[api] POST /api/tasks/:taskId/archive failed:", err);
            return errorResponse(message, 500);
        }
    });

    apiRouter.register("POST", "/api/tasks/:taskId/unarchive", async (_req, params) => {
        try {
            const task = await taskStore.unarchiveTask(params.taskId);

            if (!task.parentId) {
                const archivedSubtasks = await taskStore.getArchivedSubtasks(params.taskId);
                for (const subtask of archivedSubtasks) {
                    await taskStore.unarchiveTask(subtask.id);
                }
            }

            if (task.worktree.enabled && task.worktree.path && !task.parentId) {
                changeTracker?.track(task.id, task.worktree.path);
            }

            const filtered = filterTaskSessions(task, config.instanceId);
            broadcast({ type: MSG.TASK_UPDATED, payload: filtered });
            return jsonResponse(filtered);
        } catch (err) {
            const message = err instanceof Error ? err.message : "Unknown error";
            if (err instanceof ConflictError) return errorResponse(message, 409);
            if (message.includes("not found")) return errorResponse(message, 404);
            console.error("[api] POST /api/tasks/:taskId/unarchive failed:", err);
            return errorResponse(message, 500);
        }
    });

    apiRouter.register("DELETE", "/api/tasks/:taskId", async (req, params) => {
        let body: Record<string, unknown> = {};
        try {
            const text = await req.text();
            if (text) body = JSON.parse(text) as Record<string, unknown>;
        } catch {
            // No body is fine for DELETE
        }

        const cleanup = worktreeCleanupOf(body);

        try {
            return await runWithTaskRemoval(
                params.taskId,
                async () => {
                    const task =
                        (await taskStore.getTask(params.taskId)) ??
                        (await taskStore.getArchived(params.taskId));
                    if (!task) return errorResponse(`Task not found: ${params.taskId}`, 404);

                    // Cascade: delete subtasks
                    if (!task.parentId) {
                        const [subtasks, archivedSubtasks] = await Promise.all([
                            taskStore.getSubtasks(params.taskId),
                            taskStore.getArchivedSubtasks(params.taskId),
                        ]);
                        for (const subtask of subtasks) {
                            for (const session of subtask.sessions) ptyManager.close(session.id);
                            await taskStore.deleteTask(subtask.id);
                            await browserTabService.closeForOwner({ taskId: subtask.id });
                            await simTabService?.closeForOwner({ taskId: subtask.id });
                        }
                        for (const subtask of archivedSubtasks) {
                            await taskStore.deleteArchived(subtask.id);
                            await browserTabService.closeForOwner({ taskId: subtask.id });
                            await simTabService?.closeForOwner({ taskId: subtask.id });
                        }
                    }

                    if (task.status === "active") {
                        for (const session of task.sessions) ptyManager.close(session.id);
                        await taskStore.deleteTask(params.taskId);
                    } else {
                        await taskStore.deleteArchived(params.taskId);
                    }
                    changeTracker?.untrack(params.taskId);
                    await browserTabService.closeForOwner({ taskId: params.taskId });
                    await simTabService?.closeForOwner({ taskId: params.taskId });
                    // Clients drop the task's subtasks with it, as they do for their own deletes.
                    const deleted: Pick<TaskDeletePayload, "id"> = { id: params.taskId };
                    broadcast({ type: MSG.TASK_DELETED, payload: deleted });

                    const cleanupError = await cleanupTaskWorktree(task, cleanup, {
                        store: taskStore,
                        git: gitService,
                        branches,
                    });
                    if (cleanup !== "keep" && task.worktree.enabled) {
                        broadcast({
                            type: MSG.GIT_REPO_REFS_CHANGED,
                            payload: { projectId: task.projectId },
                        });
                    }
                    const response: TaskDeleteResponse = cleanupError
                        ? { success: true, cleanupError }
                        : { success: true };
                    return jsonResponse(response);
                },
                { chats: "delete", beforeLocks: () => failActiveFlows(params.taskId) },
            );
        } catch (err) {
            const message = err instanceof Error ? err.message : "Unknown error";
            console.error("[api] DELETE /api/tasks/:taskId failed:", err);
            return errorResponse(message, 500);
        }
    });

    // ── Task creation (under project) ──────────────────────────────

    apiRouter.register("GET", "/api/projects/:projectId/tasks", async (_req, params) => {
        try {
            const tasks = await taskStore.listTasks(params.projectId);
            return jsonResponse({
                tasks: tasks.map((t) => filterTaskSessions(t, config.instanceId)),
            });
        } catch (err) {
            const message = err instanceof Error ? err.message : "Unknown error";
            console.error("[api] GET /api/projects/:projectId/tasks failed:", err);
            return errorResponse(message, 500);
        }
    });

    apiRouter.register("POST", "/api/projects/:projectId/tasks", async (req, params) => {
        let body: Record<string, unknown>;
        try {
            body = (await req.json()) as Record<string, unknown>;
        } catch {
            return errorResponse("Invalid JSON body", 400);
        }

        let branch: string | null;
        try {
            branch = requestedBranch(body.branch, body);
        } catch (err) {
            return errorResponse(err instanceof Error ? err.message : "Invalid branch", 400);
        }

        const description = body.description ?? (branch ? "" : undefined);
        if (typeof description !== "string" || (!description.trim() && !branch)) {
            return errorResponse(
                'Field "description" is required and must be a non-empty string',
                400,
            );
        }

        const title =
            typeof body.title === "string" && body.title.trim()
                ? body.title.trim()
                : branch
                  ? branchTaskTitle(branch)
                  : undefined;

        let parent: Task | undefined;
        if (body.parentId !== undefined) {
            if (typeof body.parentId !== "string" || !body.parentId) {
                return errorResponse('Field "parentId" must be a non-empty string', 400);
            }
            try {
                parent = await taskStore.getSubtaskParent(body.parentId);
            } catch (err) {
                return errorResponse(err instanceof Error ? err.message : "Invalid parent", 400);
            }
        }

        // A subtask shares its parent's project and worktree; it never gets its own.
        const worktree: TaskWorktree | undefined =
            !parent && body.worktree === true
                ? {
                      enabled: true,
                      path: null,
                      branch,
                      pr: null,
                      ...(branch && { existingBranch: true }),
                  }
                : undefined;

        const requestedInitCommand =
            typeof body.initCommand === "string" && body.initCommand.trim()
                ? body.initCommand.trim()
                : undefined;

        try {
            // A subtask takes its parent's project; a top-level task needs an existing one.
            const project = parent ? undefined : await taskStore.getProject(params.projectId);
            if (!parent && !project) return errorResponse("Project not found", 404);

            const resolvedInitCommand = worktree
                ? (requestedInitCommand ?? project?.defaultInitCommand)
                : undefined;
            const create = () =>
                taskStore.createTask({
                    projectId: parent?.projectId ?? params.projectId,
                    parentId: parent?.id,
                    title: title ?? "",
                    description: description.trim(),
                    worktree: parent ? { ...parent.worktree } : worktree,
                    initCommand: resolvedInitCommand,
                });
            let task = branch
                ? await branches.withFreeBranch(params.projectId, branch, create)
                : await create();

            if (worktree && createWorktree) {
                // Await worktree creation so the CLI blocks until the worktree is ready.
                // This ensures `agent run --task <id>` starts in the correct directory.
                await createWorktree(task.id, title ?? description.trim(), task.initCommand);
                task = (await taskStore.getTask(task.id)) ?? task;
            }

            if (!title && generateTitle) {
                generateTitle(task.id, description.trim(), task.initCommand);
            }

            broadcast({ type: MSG.TASK_CREATED, payload: task });
            return jsonResponse(task, 201);
        } catch (err) {
            const message = err instanceof Error ? err.message : "Unknown error";
            if (err instanceof ConflictError) return errorResponse(message, 409);
            console.error("[api] POST /api/projects/:projectId/tasks failed:", err);
            return errorResponse(message, 500);
        }
    });
}

export { registerTaskRoutes };
export type { TaskRouteDeps };
