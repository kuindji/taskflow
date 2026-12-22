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
 * Revalidates an `sdk-agent` token and checks that its live owner still matches
 * the mutation target right before committing a write. Returns `true` for non-agent principals.
 */
export function isSdkAgentOwnerCurrent(
    ctx: ApiRequestContext | undefined,
    expected: { taskId?: string; projectId?: string },
): boolean {
    if (ctx?.principal !== "sdk-agent") return true;
    const liveOwner = ctx.revalidateOwner ? ctx.revalidateOwner() : ctx.owner;
    if (!liveOwner) return false;
    if (expected.taskId !== undefined) return liveOwner.taskId === expected.taskId;
    if (expected.projectId !== undefined) return liveOwner.projectId === expected.projectId;
    return false;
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

/** Whether an SDK session may check and close another session. */
type SessionControlCheck = (callerSessionId: string, targetSessionId: string) => boolean;

interface Route {
    method: string;
    pattern: RegExp;
    paramNames: string[];
    handler: RouteHandler;
}

/**
 * Default policy for `principal === "sdk-agent"` tokens.
 * Restricts SDK child processes strictly to their current dynamic owner's
 * task/project/devserver `taskflow-cli` routes, `GET /api/sessions/:sessionId/owner`
 * for their own sessionId, starting sessions, and checking or closing themselves and
 * the sessions they started. `POST /api/sessions` limits what may be started.
 */
async function isSdkAgentRouteAllowed(
    method: string,
    pathname: string,
    ctx: Extract<ApiRequestContext, { principal: "sdk-agent" }>,
    resolveTaskProjectId?: (taskId: string) => Promise<string | null>,
    canControlSession?: SessionControlCheck,
): Promise<boolean> {
    if (
        pathname.startsWith("/api/browser") ||
        pathname.startsWith("/cdp") ||
        pathname.startsWith("/api/settings") ||
        pathname.startsWith("/api/mobile") ||
        pathname.startsWith("/api/system")
    ) {
        return false;
    }

    if (pathname === "/api/mcp")
        return method === "POST" || method === "GET" || method === "DELETE";

    if (method === "GET" && pathname === "/api/cli-help") {
        return true;
    }

    const sessionOwnerMatch = /^\/api\/sessions\/([^/]+)\/owner$/.exec(pathname);
    if (sessionOwnerMatch) {
        return method === "GET" && sessionOwnerMatch[1] === ctx.sessionId;
    }

    if (method === "GET" && pathname === "/api/agents") return true;
    if (method === "POST" && pathname === "/api/sessions") return true;
    const sessionControlMatch = /^\/api\/sessions\/([^/]+)\/(status|done)$/.exec(pathname);
    if (sessionControlMatch) {
        const [, targetId, action] = sessionControlMatch;
        return (
            method === (action === "status" ? "GET" : "POST") &&
            (canControlSession?.(ctx.sessionId, targetId) ?? false)
        );
    }

    if (pathname === "/api/dev-servers" || /^\/api\/dev-servers\/[^/]+$/.test(pathname)) {
        if (ctx.owner.master) return false;
        return method === "GET" || method === "POST" || method === "DELETE";
    }

    if (ctx.owner.taskId) {
        const taskId = ctx.owner.taskId;
        if (pathname === `/api/tasks/${taskId}`) {
            return method === "GET";
        }
        if (pathname === `/api/tasks/${taskId}/log`) {
            return method === "POST";
        }
        if (
            pathname === `/api/tasks/${taskId}/attributes` ||
            new RegExp(`^/api/tasks/${escapeRegExp(taskId)}/attributes/[^/]+$`).test(pathname)
        ) {
            return (
                method === "GET" || method === "POST" || method === "PATCH" || method === "DELETE"
            );
        }

        const projectId = ctx.owner.projectId ?? (await resolveTaskProjectId?.(taskId)) ?? null;
        if (projectId) {
            if (method === "GET" && pathname === "/api/projects") return true;
            if (
                method === "GET" &&
                (pathname === `/api/projects/${projectId}/attributes` ||
                    new RegExp(`^/api/projects/${escapeRegExp(projectId)}/attributes/[^/]+$`).test(
                        pathname,
                    ))
            ) {
                return true;
            }
        }
        return false;
    }

    if (ctx.owner.projectId) {
        const projectId = ctx.owner.projectId;
        if (method === "GET" && pathname === "/api/projects") return true;
        if (
            pathname === `/api/projects/${projectId}/attributes` ||
            new RegExp(`^/api/projects/${escapeRegExp(projectId)}/attributes/[^/]+$`).test(pathname)
        ) {
            return (
                method === "GET" || method === "POST" || method === "PATCH" || method === "DELETE"
            );
        }
        return false;
    }

    return false;
}

function escapeRegExp(value: string): string {
    return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export class ApiRouter {
    private routes: Route[] = [];
    private guard: RouteGuard | null = null;
    private principalGuard: PrincipalGuard | null = null;
    private resolveTaskProjectId: ((taskId: string) => Promise<string | null>) | null = null;
    private canControlSession: SessionControlCheck | null = null;

    setGuard(guard: RouteGuard): void {
        this.guard = guard;
    }

    setPrincipalGuard(guard: PrincipalGuard): void {
        this.principalGuard = guard;
    }

    setTaskProjectResolver(resolver: (taskId: string) => Promise<string | null>): void {
        this.resolveTaskProjectId = resolver;
    }

    setSessionControlCheck(check: SessionControlCheck): void {
        this.canControlSession = check;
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

        if (ctx.principal === "sdk-agent") {
            const allowed = await isSdkAgentRouteAllowed(
                method,
                url.pathname,
                ctx,
                this.resolveTaskProjectId ?? undefined,
                this.canControlSession ?? undefined,
            );
            if (!allowed) {
                return errorResponse("Not available to SDK sessions", 403);
            }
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
