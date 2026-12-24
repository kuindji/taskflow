import type { ApiRouter } from "../router";
import { createMcpHandler, type McpTool } from "../../services/mcp/json-rpc";
export function registerMcpRoutes(
    router: ApiRouter,
    deps: { tools: readonly McpTool[]; keepAliveMs?: number },
): void {
    const handle = createMcpHandler(deps.tools, { keepAliveMs: deps.keepAliveMs });
    for (const method of ["POST", "GET", "DELETE"])
        router.register(method, "/api/mcp", async (req, _params, ctx) => {
            if (ctx?.principal !== "sdk-agent" || req.headers.has("Origin"))
                return new Response("Forbidden", { status: 403 });
            if (method !== "POST")
                return new Response("Method not allowed", {
                    status: 405,
                    headers: { Allow: "POST" },
                });
            const reply = await handle(await req.text(), {
                sessionId: ctx.sessionId,
                signal: req.signal,
                acceptsEventStream:
                    req.headers.get("Accept")?.toLowerCase().includes("text/event-stream") === true,
            });
            if ("json" in reply) return Response.json(reply.json);
            if ("stream" in reply)
                return new Response(reply.stream, {
                    headers: { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" },
                });
            return new Response(
                reply.status === 406 ? "This tool answers as text/event-stream" : null,
                { status: reply.status },
            );
        });
}
