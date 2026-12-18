import type { SimPlatform } from "@taskflow/shared";
import type { ApiRouter } from "../router";
import type { SimTabService } from "../../services/sim/sim-tab-service";
import {
    SimTabConflictError,
    SimTabInputError,
    SimTabNotFoundError,
    SimUnavailableError,
} from "../../services/sim/types";
import { errorResponse, jsonResponse } from "./response-helpers";
import { resolveTabScope } from "./scope-helpers";

interface SimRouteDeps {
    apiRouter: ApiRouter;
    simTabService: SimTabService;
}

async function readBody(req: Request): Promise<unknown> {
    try {
        return await req.json();
    } catch {
        throw new SimTabInputError("Invalid JSON body");
    }
}

function parsePlatformFilter(raw: string | null): SimPlatform | undefined {
    if (raw === null || raw === "") return undefined;
    if (raw === "ios" || raw === "android") return raw;
    throw new SimTabInputError(`Invalid platform "${raw}": expected "ios" or "android"`);
}

function registerSimRoutes({ apiRouter, simTabService }: SimRouteDeps): void {
    function register(method: string, path: string, handler: Parameters<ApiRouter["register"]>[2]) {
        apiRouter.register(method, path, async (req, params) => {
            try {
                return await handler(req, params);
            } catch (error) {
                if (error instanceof SimTabInputError) return errorResponse(error.message, 400);
                if (error instanceof SimTabNotFoundError) return errorResponse(error.message, 404);
                if (error instanceof SimTabConflictError) return errorResponse(error.message, 409);
                if (error instanceof SimUnavailableError) return errorResponse(error.message, 503);
                throw error;
            }
        });
    }

    register("GET", "/api/sim/devices", async (req) => {
        const platform = parsePlatformFilter(new URL(req.url).searchParams.get("platform"));
        const devices = await simTabService.listDevices(platform);
        return jsonResponse({ devices });
    });

    register("POST", "/api/sim/tabs", async (req) => {
        const raw = await readBody(req);
        const body =
            typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>) : {};
        const platform = body.platform;
        if (platform !== "ios" && platform !== "android") {
            throw new SimTabInputError('Missing or invalid "platform": expected "ios" or "android"');
        }
        const tab = await simTabService.open({
            scope: resolveTabScope(req, body.scope, (msg) => new SimTabInputError(msg)),
            platform,
            device: typeof body.device === "string" ? body.device : "",
            ...(typeof body.label === "string" ? { label: body.label } : {}),
        });
        return jsonResponse({ tab }, 201);
    });

    register("GET", "/api/sim/tabs", async (req) => {
        const scope = resolveTabScope(
            req,
            new URL(req.url).searchParams.get("scope"),
            (msg) => new SimTabInputError(msg),
        );
        return jsonResponse(simTabService.list({ scope }));
    });

    register("DELETE", "/api/sim/tabs/:id", async (_req, params) => {
        if (!(await simTabService.close(params.id))) {
            throw new SimTabNotFoundError("Simulator tab not found");
        }
        return jsonResponse({ success: true });
    });
}

export { registerSimRoutes };
