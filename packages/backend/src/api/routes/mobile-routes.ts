import type { ApiRouter } from "../router";
import type { MobileAuthService } from "../../services/mobile-auth";
import { errorResponse, jsonResponse } from "./response-helpers";

interface MobileRouteDeps {
    apiRouter: ApiRouter;
    mobileAuth?: MobileAuthService;
    connectedMobileSessionIds?: () => ReadonlySet<string>;
}

export function registerMobileRoutes(deps: MobileRouteDeps): void {
    const { apiRouter, mobileAuth, connectedMobileSessionIds } = deps;
    if (!mobileAuth) return;

    apiRouter.register("POST", "/api/mobile/pair/exchange", async (req) => {
        let parsed: unknown;
        try {
            parsed = await req.json();
        } catch {
            return errorResponse("Invalid JSON body", 400);
        }
        if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
            return errorResponse("Invalid JSON body", 400);
        }
        const body = parsed as Record<string, unknown>;

        const code = typeof body.code === "string" ? body.code : "";
        const deviceName = typeof body.deviceName === "string" ? body.deviceName : undefined;
        const result = await mobileAuth.exchangeCode(code, deviceName);

        if (!result.ok) {
            if (result.reason === "rate-limited") {
                return errorResponse("Too many pairing attempts; try again later", 429);
            }
            return errorResponse("Invalid or expired pairing code", 401);
        }

        return new Response(
            JSON.stringify({
                ok: true,
                token: result.token,
                device: result.device,
            }),
            {
                status: 200,
                headers: {
                    "Content-Type": "application/json",
                    "Cache-Control": "no-store",
                },
            },
        );
    });

    apiRouter.register("GET", "/api/mobile/auth/status", async (_req, _params, ctx) => {
        if (ctx?.principal === "mobile") {
            const device = mobileAuth.getDeviceSummary(
                ctx.mobileSessionId,
                connectedMobileSessionIds?.(),
            );
            if (!device) {
                return errorResponse("Unauthorized", 401);
            }
            return new Response(
                JSON.stringify({
                    authenticated: true,
                    device,
                }),
                {
                    status: 200,
                    headers: {
                        "Content-Type": "application/json",
                        "Cache-Control": "no-store",
                    },
                },
            );
        }
        return jsonResponse({ authenticated: true, principal: ctx?.principal ?? "local" });
    });

    apiRouter.register("POST", "/api/mobile/auth/logout", async (_req, _params, ctx) => {
        if (ctx?.principal !== "mobile") {
            return errorResponse("Forbidden", 403);
        }
        await mobileAuth.revokeDevice(ctx.mobileSessionId);
        return jsonResponse({ ok: true });
    });
}
