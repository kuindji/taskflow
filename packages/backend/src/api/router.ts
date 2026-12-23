import { matchMediaRoute, type SessionOwnerRef } from "@taskflow/shared";
import { errorResponse } from "./routes/response-helpers";
import { isMobileHttpRouteAllowed } from "../ws/mobile-policy";

export type ApiPrincipal = "local" | "mobile" | "mobile-public" | "sdk-agent" | "media-token";

export type ApiRequestContext =
    | { principal: "local" }
    | { principal: "mobile"; mobileSessionId: string }
    | { principal: "mobile-public" }
    /** The signed media token in the path is the only credential. */
    | { principal: "media-token" }
    | {
          principal: "sdk-agent";
          sessionId: string;
          owner: SessionOwnerRef;
          /** Synchronously re-verifies the token and returns the session's live owner, or null if revoked. */
          revalidateOwner?: () => SessionOwnerRef | null;
      };

/**
 * Whether the caller may still write: an `sdk-agent` token can be revoked while its request
 * runs, e.g. when the phone behind the session is unpaired. Always true for other principals.
 */
export function isCallerStillAuthorized(ctx: ApiRequestContext | undefined): boolean {
    if (ctx?.principal !== "sdk-agent") return true;
    return ctx.revalidateOwner ? ctx.revalidateOwner() !== null : true;
}

type RouteHandler = (
    req: Request,
    params: Record<string, string>,
    ctx?: ApiRequestContext,
) => Promise<Response>;

/** Wraps every matched route handler, e.g. to refuse requests while the data folder moves. */
type RouteGuard = (path: string, run: () => Promise<Response>) => Promise<Response>;

/** Optional principal authorization check evaluated before a route executes. */
type PrincipalGuard = (
    req: Request,
    method: string,
    pathname: string,
    params: Record<string, string>,
    ctx: ApiRequestContext,
) => Promise<boolean> | boolean;

interface Route {
    method: string;
    pattern: RegExp;
    paramNames: string[];
    handler: RouteHandler;
}

export class ApiRouter {
    private routes: Route[] = [];
    private guard: RouteGuard | null = null;
    private principalGuard: PrincipalGuard | null = null;

    setGuard(guard: RouteGuard): void {
        this.guard = guard;
    }

    setPrincipalGuard(guard: PrincipalGuard): void {
        this.principalGuard = guard;
    }

    register(method: string, path: string, handler: RouteHandler): void {
        const paramNames: string[] = [];
        const patternStr = path.replace(/:(\w+)/g, (_, name: string) => {
            paramNames.push(name);
            return "([^/]+)";
        });
        this.routes.push({
            method: method.toUpperCase(),
            pattern: new RegExp(`^${patternStr}$`),
            paramNames,
            handler,
        });
    }

    async handle(
        req: Request,
        ctx: ApiRequestContext = { principal: "local" },
    ): Promise<Response | null> {
        const url = new URL(req.url);
        const method = req.method.toUpperCase();

        if (ctx.principal === "mobile" || ctx.principal === "mobile-public") {
            if (!isMobileHttpRouteAllowed(method, url.pathname, ctx.principal)) {
                return errorResponse("Forbidden", 403);
            }
        }

        if (ctx.principal === "media-token" && matchMediaRoute(method, url.pathname) === null) {
            return errorResponse("Forbidden", 403);
        }

        for (const route of this.routes) {
            if (route.method !== method) continue;
            const match = url.pathname.match(route.pattern);
            if (!match) continue;

            const params: Record<string, string> = {};
            route.paramNames.forEach((name, i) => {
                params[name] = match[i + 1];
            });

            if (this.principalGuard) {
                const allowed = await this.principalGuard(req, method, url.pathname, params, ctx);
                if (!allowed) {
                    return errorResponse("Forbidden", 403);
                }
            }

            const run = () => route.handler(req, params, ctx);
            return this.guard ? this.guard(url.pathname, run) : run();
        }

        return null;
    }
}
