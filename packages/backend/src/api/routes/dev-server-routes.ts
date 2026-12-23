import { isCallerStillAuthorized, type ApiRequestContext, type ApiRouter } from "../router";
import type { DevServerListResponse } from "@taskflow/shared";
import type { DevServerService } from "../../services/dev-server-service";
import { DevServerInputError } from "../../services/dev-server-service";
import { ForbiddenError } from "../../services/errors";
import { jsonResponse, errorResponse } from "./response-helpers";

interface DevServerRouteDeps {
    apiRouter: ApiRouter;
    devServerService: DevServerService;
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
    const { apiRouter, devServerService } = deps;

    /** For writes: an SDK session's token can be revoked while its request runs. */
    const authorizer = (ctx: ApiRequestContext | undefined) => () => {
        if (!isCallerStillAuthorized(ctx)) throw new ForbiddenError("Forbidden");
    };

    apiRouter.register("POST", "/api/dev-servers", async (req, _params, ctx) => {
        const projectId = req.headers.get("x-taskflow-project-id");
        const taskId = req.headers.get("x-taskflow-task-id") || undefined;
        const sessionId =
            ctx?.principal === "sdk-agent"
                ? ctx.sessionId
                : req.headers.get("x-taskflow-session-id") || undefined;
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
        try {
            const devServer = await devServerService.add(
                {
                    pid: typeof pid === "number" ? pid : Number.NaN,
                    label: typeof label === "string" ? label : "",
                    projectId,
                    ...(taskId ? { taskId } : {}),
                    ...(sessionId ? { sessionId } : {}),
                },
                authorizer(ctx),
            );
            return jsonResponse(devServer, 201);
        } catch (error) {
            if (error instanceof ForbiddenError) return errorResponse("Forbidden", 403);
            if (error instanceof DevServerInputError) return errorResponse(error.message, 400);
            throw error;
        }
    });

    apiRouter.register("GET", "/api/dev-servers", async (req) => {
        const all = new URL(req.url).searchParams.get("all") === "1";
        const projectId = req.headers.get("x-taskflow-project-id");
        const taskId = req.headers.get("x-taskflow-task-id") || undefined;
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
        try {
            const removed = await devServerService.remove(params.id, authorizer(ctx));
            if (!removed) return errorResponse(NOT_FOUND, 404);
            return jsonResponse({ success: true });
        } catch (error) {
            if (error instanceof ForbiddenError) return errorResponse("Forbidden", 403);
            throw error;
        }
    });

    apiRouter.register("DELETE", "/api/dev-servers", async (req, _params, ctx) => {
        const pid = queryPid(new URL(req.url).searchParams.get("pid"));
        if (pid === null) return errorResponse(BAD_PID, 400);
        try {
            const removed = await devServerService.removeByPid(pid, authorizer(ctx));
            if (!removed) return errorResponse(NOT_FOUND, 404);
            return jsonResponse({ success: true });
        } catch (error) {
            if (error instanceof ForbiddenError) return errorResponse("Forbidden", 403);
            throw error;
        }
    });
}

export { registerDevServerRoutes };
