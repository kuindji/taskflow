import type { BrowserTabService } from "../../services/browser-tab-service";
import type { SimTabService } from "../../services/sim/sim-tab-service";
import type { ApiRouter } from "../router";
import type { TaskStore } from "../../services/task-store";
import type { PtyManager } from "../../services/pty-manager";
import type { GitService } from "../../services/git-service";
import type { ChangeTracker } from "../../services/change-tracker";
import type { FlowStore } from "../../services/flow-store";
import type { FlowRunner } from "../../services/flow-runner";
import type { WikiIndexService } from "../../services/wiki-index";
import type { OwnerRemovalOptions } from "../../services/session-lifecycle";
import type { Project, WsEvent } from "@taskflow/shared";
import { getFlowRunOwnerId, MSG } from "@taskflow/shared";
import { filterProjectSessions } from "../../services/instance-filter";
import { computeMovedOrder } from "../../services/project-move";
import { config } from "../../config";
import { expandHomePath } from "../../services/platform";
import { jsonResponse, errorResponse } from "./response-helpers";
import {
    InvalidAgentAccountsError,
    mergeProjectAgentAccounts,
} from "../../services/agent-accounts";

interface ProjectRouteDeps {
    browserTabService: Pick<BrowserTabService, "closeForOwner">;
    simTabService?: Pick<SimTabService, "closeForOwner">;
    apiRouter: ApiRouter;
    taskStore: TaskStore;
    ptyManager: PtyManager;
    broadcast: (event: WsEvent) => void;
    gitService: GitService;
    changeTracker?: ChangeTracker;
    wikiIndex?: Pick<WikiIndexService, "evict">;
    flowStore?: FlowStore;
    flowRunner?: FlowRunner;
    withProjectRemoval?: <T>(
        projectId: string,
        work: () => Promise<T>,
        opts?: Pick<OwnerRemovalOptions, "beforeLocks">,
    ) => Promise<T>;
}

function registerProjectRoutes(deps: ProjectRouteDeps): void {
    const {
        apiRouter,
        taskStore,
        ptyManager,
        broadcast,
        gitService,
        changeTracker,
        wikiIndex,
        browserTabService,
        flowStore,
        flowRunner,
        withProjectRemoval,
        simTabService,
    } = deps;

    async function failActiveFlowsForProject(projectId: string): Promise<void> {
        if (!flowStore || !flowRunner) return;
        const [activeTasks, archivedTasks, activeRuns] = await Promise.all([
            taskStore.listTasks(projectId),
            taskStore.listArchived(),
            flowStore.getAllActiveRuns(),
        ]);
        const ownerIds = new Set<string>([projectId]);
        for (const task of activeTasks) ownerIds.add(task.id);
        for (const task of archivedTasks) {
            if (task.projectId === projectId) ownerIds.add(task.id);
        }
        for (const run of activeRuns) {
            const ownerId = getFlowRunOwnerId(run);
            if (ownerIds.has(ownerId)) {
                await flowRunner.failFlowByIds(ownerId, run.flowId);
            }
        }
    }

    async function runWithProjectRemoval<T>(
        projectId: string,
        work: () => Promise<T>,
        opts?: Pick<OwnerRemovalOptions, "beforeLocks">,
    ): Promise<T> {
        if (withProjectRemoval) return withProjectRemoval(projectId, work, opts);
        await opts?.beforeLocks?.();
        return taskStore.withProjectRemovalLock(projectId, work);
    }

    async function applyProjectOrder(orderedIds: string[]): Promise<Response> {
        const projects = await taskStore.reorderProjects(orderedIds);
        broadcast({ type: MSG.PROJECT_REORDERED, payload: { orderedIds } });
        return jsonResponse({
            projects: projects.map((p) => filterProjectSessions(p, config.instanceId)),
        });
    }

    apiRouter.register("GET", "/api/projects", async () => {
        const projects = await taskStore.listProjects();
        return jsonResponse({
            projects: projects.map((p) => filterProjectSessions(p, config.instanceId)),
        });
    });

    apiRouter.register("POST", "/api/projects", async (req) => {
        let body: Record<string, unknown>;
        try {
            body = (await req.json()) as Record<string, unknown>;
        } catch {
            return errorResponse("Invalid JSON body", 400);
        }

        const { path: rawPath, name } = body;
        if (typeof rawPath !== "string" || !rawPath.trim()) {
            return errorResponse('Field "path" is required and must be a non-empty string', 400);
        }
        const path = expandHomePath(rawPath.trim());

        let resolvedName = typeof name === "string" && name.trim() ? name.trim() : undefined;
        if (!resolvedName) {
            const segments = path.split("/").filter(Boolean).slice(-2).join("/");
            const branch = await gitService.getBranch(path).catch(() => null);
            resolvedName = branch ? `${segments} (${branch})` : segments;
        }

        try {
            const project = await taskStore.addProject({ name: resolvedName, path });
            changeTracker?.track(project.id, project.path);
            broadcast({
                type: MSG.PROJECT_CREATED,
                payload: filterProjectSessions(project, config.instanceId),
            });
            return jsonResponse(project, 201);
        } catch (err) {
            const message = err instanceof Error ? err.message : "Unknown error";
            console.error("[api] POST /api/projects failed:", err);
            return errorResponse(message, 500);
        }
    });

    apiRouter.register("DELETE", "/api/projects/:id", async (_req, params) => {
        try {
            return await runWithProjectRemoval(
                params.id,
                async () => {
                    const project = await taskStore.getProject(params.id);
                    if (!project) return errorResponse("Project not found", 404);

                    const tasks = await taskStore.listTasks(params.id);
                    for (const session of project.sessions) {
                        ptyManager.close(session.id);
                    }
                    for (const task of tasks) {
                        for (const session of task.sessions) {
                            ptyManager.close(session.id);
                        }
                    }
                    await taskStore.removeProject(params.id);
                    await browserTabService.closeForOwner({ projectId: params.id });
                    for (const task of tasks)
                        await browserTabService.closeForOwner({ taskId: task.id });
                    await simTabService?.closeForOwner({
                        projectId: params.id,
                        taskIds: tasks.map((task) => task.id),
                    });
                    changeTracker?.untrack(params.id);
                    for (const task of tasks) changeTracker?.untrack(task.id);
                    wikiIndex?.evict(project.path);
                    for (const task of tasks) {
                        if (task.worktree?.path) wikiIndex?.evict(task.worktree.path);
                    }
                    broadcast({ type: MSG.PROJECT_REMOVED, payload: { id: params.id } });
                    return jsonResponse({ success: true });
                },
                { beforeLocks: () => failActiveFlowsForProject(params.id) },
            );
        } catch (err) {
            const message = err instanceof Error ? err.message : "Unknown error";
            console.error("[api] DELETE /api/projects/:id failed:", err);
            return errorResponse(message, 500);
        }
    });

    apiRouter.register("PATCH", "/api/projects/reorder", async (req) => {
        let body: Record<string, unknown>;
        try {
            body = (await req.json()) as Record<string, unknown>;
        } catch {
            return errorResponse("Invalid JSON body", 400);
        }
        if (
            !Array.isArray(body.orderedIds) ||
            !body.orderedIds.every((id): id is string => typeof id === "string")
        ) {
            return errorResponse("orderedIds must be an array of strings", 400);
        }
        try {
            return await applyProjectOrder(body.orderedIds);
        } catch (err) {
            const message = err instanceof Error ? err.message : "Unknown error";
            console.error("[api] PATCH /api/projects/reorder failed:", err);
            return errorResponse(message, 500);
        }
    });

    // taskflow-cli's `project move`: the order is computed here so the shell
    // CLI does not have to read the project list out of JSON.
    apiRouter.register("POST", "/api/projects/:id/move", async (req, params) => {
        let body: Record<string, unknown>;
        try {
            body = (await req.json()) as Record<string, unknown>;
        } catch {
            return errorResponse("Invalid JSON body", 400);
        }
        const target: { to?: number; before?: string; after?: string } = {};
        if (typeof body.to === "number" && Number.isInteger(body.to)) target.to = body.to;
        else if (typeof body.before === "string") target.before = body.before;
        else if (typeof body.after === "string") target.after = body.after;
        else return errorResponse("One of to (integer), before or after is required", 400);

        let orderedIds: string[];
        try {
            const projects = await taskStore.listProjects();
            orderedIds = computeMovedOrder(
                projects.map((p) => p.id),
                params.id,
                target,
            );
        } catch (err) {
            return errorResponse(err instanceof Error ? err.message : "Unknown error", 400);
        }
        try {
            return await applyProjectOrder(orderedIds);
        } catch (err) {
            const message = err instanceof Error ? err.message : "Unknown error";
            console.error("[api] POST /api/projects/:id/move failed:", err);
            return errorResponse(message, 500);
        }
    });

    apiRouter.register("PATCH", "/api/projects/:id", async (req, params) => {
        let body: Record<string, unknown>;
        try {
            body = (await req.json()) as Record<string, unknown>;
        } catch {
            return errorResponse("Invalid JSON body", 400);
        }

        const updates: Partial<
            Pick<
                Project,
                | "name"
                | "path"
                | "hidden"
                | "defaultInitCommand"
                | "prompt"
                | "linkedProjects"
                | "agentAccounts"
            >
        > = {};
        if (typeof body.name === "string") updates.name = body.name;
        if (typeof body.path === "string") updates.path = body.path;
        if (typeof body.hidden === "boolean") updates.hidden = body.hidden;
        if (Object.prototype.hasOwnProperty.call(body, "defaultInitCommand")) {
            updates.defaultInitCommand =
                typeof body.defaultInitCommand === "string" ? body.defaultInitCommand : undefined;
        }
        if (Object.prototype.hasOwnProperty.call(body, "prompt")) {
            updates.prompt = typeof body.prompt === "string" ? body.prompt : undefined;
        }
        if (Object.prototype.hasOwnProperty.call(body, "linkedProjects")) {
            updates.linkedProjects = Array.isArray(body.linkedProjects)
                ? body.linkedProjects
                : undefined;
        }
        const hasAgentAccounts = Object.prototype.hasOwnProperty.call(body, "agentAccounts");

        if (Object.keys(updates).length === 0 && !hasAgentAccounts) {
            return errorResponse("At least one updatable field must be provided", 400);
        }

        try {
            const previousPath = updates.path
                ? (await taskStore.getProject(params.id))?.path
                : undefined;
            // Merging inside the updater keeps read-merge-write under the store's
            // projects lock, so two overlapping patches (the panel fires one per
            // dropdown) can't clobber each other's override.
            const updated = await taskStore.updateProject(params.id, (project) =>
                hasAgentAccounts
                    ? {
                          ...updates,
                          agentAccounts: mergeProjectAgentAccounts(
                              project.agentAccounts,
                              body.agentAccounts,
                          ),
                      }
                    : updates,
            );
            if (updates.path) {
                if (previousPath && previousPath !== updates.path) {
                    wikiIndex?.evict(previousPath);
                }
                changeTracker?.untrack(params.id);
                changeTracker?.track(params.id, updates.path);
            }
            if (updates.hidden === true && simTabService) {
                const tasks = await taskStore.listTasks(params.id);
                await simTabService.closeForOwner({
                    projectId: params.id,
                    taskIds: tasks.map((task) => task.id),
                });
            }
            broadcast({
                type: MSG.PROJECT_UPDATED,
                payload: filterProjectSessions(updated, config.instanceId),
            });
            return jsonResponse(filterProjectSessions(updated, config.instanceId));
        } catch (err) {
            if (err instanceof InvalidAgentAccountsError) return errorResponse(err.message, 400);
            const message = err instanceof Error ? err.message : "Unknown error";
            if (message.includes("not found")) return errorResponse(message, 404);
            console.error("[api] PATCH /api/projects/:id failed:", err);
            return errorResponse(message, 500);
        }
    });

    apiRouter.register("POST", "/api/projects/:id/fork", async (req, params) => {
        let body: Record<string, unknown>;
        try {
            body = (await req.json()) as Record<string, unknown>;
        } catch {
            return errorResponse("Invalid JSON body", 400);
        }

        const { branch, folderName } = body;
        if (typeof branch !== "string" || !branch.trim()) {
            return errorResponse('Field "branch" is required and must be a non-empty string', 400);
        }

        try {
            const project = await taskStore.getProject(params.id);
            if (!project) return errorResponse("Project not found", 404);

            const { dirname, join, resolve } = await import("path");
            const { mkdir, rm } = await import("fs/promises");

            const slugify = (b: string) =>
                b
                    .toLowerCase()
                    .replace(/[/ ]/g, "-")
                    .replace(/[^a-z0-9\-.]/g, "");

            const derivedFolder =
                typeof folderName === "string" && folderName.trim()
                    ? folderName.trim()
                    : slugify(branch);
            if (
                !derivedFolder ||
                derivedFolder === "." ||
                derivedFolder === ".." ||
                derivedFolder.includes("/") ||
                derivedFolder.includes("\\") ||
                derivedFolder.includes("\0")
            ) {
                return errorResponse("Invalid folder name", 400);
            }

            const parentDir = resolve(dirname(project.path));
            const targetPath = join(parentDir, derivedFolder);
            if (resolve(dirname(targetPath)) !== parentDir) {
                return errorResponse("Invalid folder name", 400);
            }

            const currentBranch = await gitService.getBranch(project.path);
            if (!currentBranch) return errorResponse("Could not determine current branch", 500);

            const remoteUrl = await gitService.getRemoteUrl(project.path);

            try {
                await mkdir(targetPath);
            } catch (err) {
                if (err instanceof Error && "code" in err && err.code === "EEXIST") {
                    return errorResponse(`Folder already exists: ${targetPath}`, 409);
                }
                throw err;
            }

            try {
                await gitService.clone(project.path, targetPath, currentBranch);
                await gitService.createBranch(targetPath, branch);
                if (remoteUrl) await gitService.setRemoteUrl(targetPath, remoteUrl);
            } catch (err) {
                await rm(targetPath, { recursive: true, force: true }).catch(() => {});
                throw err;
            }

            const segments = targetPath.split("/").filter(Boolean).slice(-2).join("/");
            const newName = `${segments} (${branch})`;

            const newProject = await taskStore.addProject({ name: newName, path: targetPath });
            changeTracker?.track(newProject.id, newProject.path);
            broadcast({
                type: MSG.PROJECT_CREATED,
                payload: filterProjectSessions(newProject, config.instanceId),
            });

            return jsonResponse({ project: newProject, targetPath, branch }, 201);
        } catch (err) {
            const message = err instanceof Error ? err.message : "Unknown error";
            console.error("[api] POST /api/projects/:id/fork failed:", err);
            return errorResponse(message, 500);
        }
    });
}

export { registerProjectRoutes };
export type { ProjectRouteDeps };
