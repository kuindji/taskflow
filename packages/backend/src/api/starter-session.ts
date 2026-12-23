import type { ApiRequestContext } from "./router";

/**
 * The session a request to start another one comes from. An SDK agent is known by its token.
 * A terminal session only says who it is, so never use this for permissions.
 */
export function starterSessionId(req: Request, ctx?: ApiRequestContext): string | undefined {
    if (ctx?.principal === "sdk-agent") return ctx.sessionId;
    return req.headers.get("X-Taskflow-Session-Id") || undefined;
}
