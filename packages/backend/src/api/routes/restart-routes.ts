import type { RestartCommitResult } from "@taskflow/shared";
import type { ApiRequestContext, ApiRouter } from "../router";
import type { RestartCoordinator } from "../../services/restart-coordinator";
import { DataDirChangingError } from "../../services/data-dir-gate";
import { jsonResponse, errorResponse } from "./response-helpers";

interface RestartRouteDeps {
    apiRouter: ApiRouter;
    restartCoordinator: Pick<RestartCoordinator, "begin" | "cancel" | "commit" | "status">;
}

interface RestartRequest {
    action: "wait" | "cancel" | "commit";
    waitId: string;
    force: boolean;
    withoutList: boolean;
    quitting: boolean;
}

const COMMIT_STATUS: Record<RestartCommitResult["outcome"], number> = {
    committed: 200,
    "not-ready": 409,
    "save-failed": 500,
};

function isOptionalFlag(value: unknown): value is boolean | undefined {
    return value === undefined || typeof value === "boolean";
}

async function parseRequest(req: Request): Promise<RestartRequest | null> {
    let body: unknown;
    try {
        body = await req.json();
    } catch {
        return null;
    }
    if (typeof body !== "object" || body === null) return null;
    const { action, waitId, force, withoutList, quitting } = body as Record<string, unknown>;
    if (action !== "wait" && action !== "cancel" && action !== "commit") return null;
    if (typeof waitId !== "string" || waitId === "") return null;
    if (![force, withoutList, quitting].every(isOptionalFlag)) return null;
    return {
        action,
        waitId,
        force: force === true,
        withoutList: withoutList === true,
        quitting: quitting === true,
    };
}

/** How the desktop app waits for the chats before it restarts or updates Taskflow. */
function registerRestartRoutes({ apiRouter, restartCoordinator }: RestartRouteDeps): void {
    const isLocal = (ctx: ApiRequestContext | undefined) => !ctx || ctx.principal === "local";

    apiRouter.register("GET", "/api/system/restart", async (_req, _params, ctx) => {
        if (!isLocal(ctx)) return errorResponse("Forbidden", 403);
        return jsonResponse(await restartCoordinator.status());
    });

    apiRouter.register("POST", "/api/system/restart", async (req, _params, ctx) => {
        if (!isLocal(ctx)) return errorResponse("Forbidden", 403);
        const request = await parseRequest(req);
        if (!request) return errorResponse("Invalid restart request", 400);
        const { action, waitId, force, withoutList, quitting } = request;
        if (action === "cancel") {
            return jsonResponse(await restartCoordinator.cancel(waitId, { quitting }));
        }
        if (action === "commit") {
            const result = await restartCoordinator.commit(waitId, { force, withoutList });
            return jsonResponse(result, COMMIT_STATUS[result.outcome]);
        }
        try {
            return jsonResponse(await restartCoordinator.begin(waitId));
        } catch (error) {
            if (error instanceof DataDirChangingError) return errorResponse(error.message, 503);
            throw error;
        }
    });
}

export { registerRestartRoutes };
