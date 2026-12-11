import { isSdkAgentOwnerCurrent, type ApiRequestContext, type ApiRouter } from "../router";
import type { DevServerListResponse } from "@taskflow/shared";
import type { DevServerService } from "../../services/dev-server-service";
import type { TaskStore } from "../../services/task-store";
import { DevServerForbiddenError, DevServerInputError } from "../../services/dev-server-service";
import type { DevServerOwnerScope } from "../../services/dev-server-store";
import { jsonResponse, errorResponse } from "./response-helpers";

interface DevServerRouteDeps {
    apiRouter: ApiRouter;
    devServerService: DevServerService;
    taskStore?: TaskStore;
}

const MISSING_PROJECT = "Missing required header: x-taskflow-project-id";
const NOT_FOUND = "Dev server not found";
const BAD_PID = "Field 'pid' must be a positive integer";

function bodyField(body: unknown, name: string): unknown {
    if (typeof body !== "object" || body === null) return undefined;
    return (body as Record<string, unknown>)[name];
}

/** `?pid=` as a positive integer, or null. Digits only: "1.5", "-5" and "1e3" are refused. */
function queryPid(raw: string | null): number | null {
    if (raw === null || !/^\d+$/.test(raw)) return null;
    const pid = Number(raw);
    return Number.isSafeInteger(pid) && pid > 0 ? pid : null;
}

function registerDevServerRoutes(deps: DevServerRouteDeps): void {
    const { apiRouter, devServerService, taskStore } = deps;

    async function resolveAgentScope(
        ctx: Extract<ApiRequestContext, { principal: "sdk-agent" }>,
    ): Promise<DevServerOwnerScope | null> {
        if (ctx.owner.taskId) {
            const taskId = ctx.owner.taskId;
            const projectId = ctx.owner.projectId ?? (await taskStore?.getTask(taskId))?.projectId;
            if (!projectId) return null;
            return {
                projectId,
                taskId,
                assertAuthorized: () => {
                    if (!isSdkAgentOwnerCurrent(ctx, { taskId })) {
                        throw new DevServerForbiddenError("Forbidden");
                    }
                },
            };
        }
        if (ctx.owner.projectId) {
            const projectId = ctx.owner.projectId;
            return {
                projectId,
                assertAuthorized: () => {
                    if (!isSdkAgentOwnerCurrent(ctx, { projectId })) {
                        throw new DevServerForbiddenError("Forbidden");
                    }
                },
            };
        }
        return null;
    }

    apiRouter.register("POST", "/api/dev-servers", async (req, _params, ctx) => {
        let projectId = req.headers.get("x-taskflow-project-id");
        let taskId = req.headers.get("x-taskflow-task-id") || undefined;
        let sessionId = req.headers.get("x-taskflow-session-id") || undefined;
        let scope: DevServerOwnerScope | undefined;
        if (ctx?.principal === "sdk-agent") {
            const resolved = await resolveAgentScope(ctx);
            if (!resolved) return errorResponse("Forbidden", 403);
            if (projectId && projectId !== resolved.projectId)
                return errorResponse("Forbidden", 403);
            if (taskId && taskId !== resolved.taskId) return errorResponse("Forbidden", 403);
            if (sessionId && sessionId !== ctx.sessionId) return errorResponse("Forbidden", 403);
            projectId = resolved.projectId;
            taskId = resolved.taskId;
            sessionId = ctx.sessionId;
            scope = resolved;
        }
        if (!projectId) return errorResponse(MISSING_PROJECT, 400);

        let body: unknown;
        try {
            body = await req.json();
        } catch {
            return errorResponse("Invalid JSON body", 400);
        }

        // Wrong JSON types become values the service refuses with its own message.
        const pid = bodyField(body, "pid");
        const label = bodyField(body, "label");
        if (
            scope &&
            !isSdkAgentOwnerCurrent(
                ctx,
                scope.taskId ? { taskId: scope.taskId } : { projectId: scope.projectId },
            )
        ) {
            return errorResponse("Forbidden", 403);
        }
        try {
            const devServer = await devServerService.add(
                {
                    pid: typeof pid === "number" ? pid : Number.NaN,
                    label: typeof label === "string" ? label : "",
                    projectId,
                    ...(taskId ? { taskId } : {}),
                    ...(sessionId ? { sessionId } : {}),
                },
                scope,
            );
            return jsonResponse(devServer, 201);
        } catch (error) {
            if (error instanceof DevServerForbiddenError) return errorResponse("Forbidden", 403);
            if (error instanceof DevServerInputError) return errorResponse(error.message, 400);
            throw error;
        }
    });

    apiRouter.register("GET", "/api/dev-servers", async (req, _params, ctx) => {
        const all = new URL(req.url).searchParams.get("all") === "1";
        let projectId = req.headers.get("x-taskflow-project-id");
        let taskId = req.headers.get("x-taskflow-task-id") || undefined;
        if (ctx?.principal === "sdk-agent") {
            if (all) return errorResponse("Forbidden", 403);
            const scope = await resolveAgentScope(ctx);
            if (!scope) return errorResponse("Forbidden", 403);
            if (projectId && projectId !== scope.projectId) return errorResponse("Forbidden", 403);
            if (taskId && taskId !== scope.taskId) return errorResponse("Forbidden", 403);
            projectId = scope.projectId;
            taskId = scope.taskId;
        }
        if (!all && !projectId) return errorResponse(MISSING_PROJECT, 400);

        const devServers = await devServerService.list();
        const response: DevServerListResponse = {
            devServers: all
                ? devServers
                : devServers.filter((server) =>
                      taskId
                          ? server.taskId === taskId
                          : server.projectId === projectId && !server.taskId,
                  ),
        };
        return jsonResponse(response);
    });

    apiRouter.register("DELETE", "/api/dev-servers/:id", async (_req, params, ctx) => {
        let scope: DevServerOwnerScope | undefined;
        if (ctx?.principal === "sdk-agent") {
            const resolved = await resolveAgentScope(ctx);
            if (!resolved) return errorResponse("Forbidden", 403);
            if (
                !isSdkAgentOwnerCurrent(
                    ctx,
                    resolved.taskId
                        ? { taskId: resolved.taskId }
                        : { projectId: resolved.projectId },
                )
            ) {
                return errorResponse("Forbidden", 403);
            }
            scope = resolved;
        }
        try {
            const removed = await devServerService.remove(params.id, scope);
            if (!removed) return errorResponse(NOT_FOUND, 404);
            return jsonResponse({ success: true });
        } catch (error) {
            if (error instanceof DevServerForbiddenError) return errorResponse("Forbidden", 403);
            throw error;
        }
    });

    apiRouter.register("DELETE", "/api/dev-servers", async (req, _params, ctx) => {
        const pid = queryPid(new URL(req.url).searchParams.get("pid"));
        if (pid === null) return errorResponse(BAD_PID, 400);
        let scope: DevServerOwnerScope | undefined;
        if (ctx?.principal === "sdk-agent") {
            const resolved = await resolveAgentScope(ctx);
            if (!resolved) return errorResponse("Forbidden", 403);
            if (
                !isSdkAgentOwnerCurrent(
                    ctx,
                    resolved.taskId
                        ? { taskId: resolved.taskId }
                        : { projectId: resolved.projectId },
                )
            ) {
                return errorResponse("Forbidden", 403);
            }
            scope = resolved;
        }
        try {
            const removed = await devServerService.removeByPid(pid, scope);
            if (!removed) return errorResponse(NOT_FOUND, 404);
            return jsonResponse({ success: true });
        } catch (error) {
            if (error instanceof DevServerForbiddenError) return errorResponse("Forbidden", 403);
            throw error;
        }
    });
}

export { registerDevServerRoutes };
