// Ported from t3code (MIT): apps/server/src/mcp/McpHttpServer.ts at 6e8a3394 (JSON result shaping).
import { HTML_RENDER_MCP_SERVER } from "@taskflow/shared";
import appPackage from "../../../../../electron/package.json";
/** "dropped": the client was gone before the reply was written and the stream had ended. */
export type HandOver = "sent" | "dropped";
export interface McpToolResult {
    content: ({ type: "text"; text: string } | { type: "image"; data: string; mimeType: string })[];
    structuredContent?: Record<string, unknown>;
    isError?: boolean;
}
export interface McpTool {
    name: string;
    description: string;
    inputSchema: object;
    annotations: {
        title: string;
        readOnlyHint: boolean;
        destructiveHint: boolean;
        idempotentHint: boolean;
        openWorldHint: boolean;
    };
    call(sessionId: string, args: unknown): Promise<McpToolResult>;
}
function record(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}
const error = (id: unknown, code: number, message: string) => ({
    jsonrpc: "2.0",
    id: id ?? null,
    error: { code, message },
});
export async function handleMcpPost(
    body: unknown,
    ctx: { sessionId: string; tools: readonly McpTool[] },
): Promise<{ status: 200; json: unknown } | { status: 202 }> {
    if (typeof body === "string") {
        try {
            body = JSON.parse(body);
        } catch {
            return { status: 200, json: error(null, -32700, "Parse error") };
        }
    }
    async function dispatch(request: unknown): Promise<unknown> {
        if (
            !record(request) ||
            request.jsonrpc !== "2.0" ||
            typeof request.method !== "string" ||
            (request.id !== undefined &&
                typeof request.id !== "string" &&
                typeof request.id !== "number" &&
                request.id !== null)
        )
            return error(null, -32600, "Invalid Request");
        if (request.id === undefined) return undefined;
        const result = (value: unknown) => ({ jsonrpc: "2.0", id: request.id, result: value });
        const params = record(request.params) ? request.params : {};
        switch (request.method) {
            case "initialize":
                return result({
                    protocolVersion:
                        params.protocolVersion === "2025-03-26" ? "2025-03-26" : "2025-06-18",
                    capabilities: { tools: {} },
                    serverInfo: { name: HTML_RENDER_MCP_SERVER, version: appPackage.version },
                });
            case "ping":
                return result({});
            case "tools/list":
                return result({
                    tools: ctx.tools.map(({ call: _call, ...definition }) => definition),
                });
            case "tools/call": {
                const tool = ctx.tools.find((t) => t.name === params.name);
                if (!tool) return error(request.id, -32602, "Unknown tool");
                try {
                    return result(await tool.call(ctx.sessionId, params.arguments));
                } catch {
                    return error(request.id, -32603, "Internal error");
                }
            }
            default:
                return error(request.id, -32601, "Method not found");
        }
    }
    if (Array.isArray(body)) {
        if (!body.length) return { status: 200, json: error(null, -32600, "Invalid Request") };
        const replies: unknown[] = [];
        for (const request of body) {
            const reply = await dispatch(request);
            if (reply !== undefined) replies.push(reply);
        }
        return replies.length ? { status: 200, json: replies } : { status: 202 };
    }
    const reply = await dispatch(body);
    return reply === undefined ? { status: 202 } : { status: 200, json: reply };
}
