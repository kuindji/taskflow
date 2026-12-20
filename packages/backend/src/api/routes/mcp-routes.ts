import type { ApiRouter } from "../router";
import { handleMcpPost, type McpTool } from "../../services/mcp/json-rpc";
export function registerMcpRoutes(router: ApiRouter, deps: { tools: readonly McpTool[] }): void {
    for (const method of ["POST", "GET", "DELETE"])
        router.register(method, "/api/mcp", async (req, _params, ctx) => {
            if (ctx?.principal !== "sdk-agent" || req.headers.has("Origin"))
                return new Response("Forbidden", { status: 403 });
            if (method !== "POST")
                return new Response("Method not allowed", {
                    status: 405,
                    headers: { Allow: "POST" },
                });
            const reply = await handleMcpPost(await req.text(), {
                sessionId: ctx.sessionId,
                tools: deps.tools,
            });
            return reply.status === 202
                ? new Response(null, { status: 202 })
                : Response.json(reply.json);
        });
}
