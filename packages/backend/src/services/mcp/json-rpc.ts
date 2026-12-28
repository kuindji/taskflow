// Ported from t3code (MIT): apps/server/src/mcp/McpHttpServer.ts at 6e8a3394 (JSON result shaping).
import { HTML_RENDER_MCP_SERVER } from "@taskflow/shared";
import appPackage from "../../../../../electron/package.json";

/**
 * Codex hides the tools behind a search and lists the server with this text only, cut after
 * about 250 characters. Without it Codex asks for a key in the chat.
 */
const INSTRUCTIONS =
    "Need an API key, password or other secret? Call request_secret. Never ask in chat. Reach other agents with chat_list and chat_send. Check weekly limits and pace with usage_limits. Show HTML with html_render and html_preview.";

/** "dropped": the client was gone before the reply was written and the stream had ended. */
export type HandOver = "sent" | "dropped";
export interface McpToolResult {
    content: ({ type: "text"; text: string } | { type: "image"; data: string; mimeType: string })[];
    structuredContent?: Record<string, unknown>;
    isError?: boolean;
    /** Only for a `longRunning` tool, and never sent: told once what became of the result. */
    handedOver?: (result: HandOver) => Promise<void>;
}

export function toolResult(value: object): McpToolResult {
    return {
        structuredContent: { ...value },
        content: [{ type: "text", text: JSON.stringify(value) }],
    };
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
    _meta?: Record<string, unknown>;
    /** May wait for minutes: answered as an event stream that is kept alive. */
    longRunning?: true;
    /** `signal` aborts when the agent gives up on the call. */
    call(sessionId: string, args: unknown, ctx: { signal: AbortSignal }): Promise<McpToolResult>;
}
interface McpCaller {
    sessionId: string;
    /** Aborts when the client drops the connection. */
    signal: AbortSignal;
    acceptsEventStream: boolean;
}
type McpReply =
    | { status: 200; json: unknown }
    | { status: 200; stream: ReadableStream<Uint8Array> }
    | { status: 202 }
    | { status: 406 };
type RequestId = string | number | null;
interface JsonRpcRequest {
    /** Absent for a notification. */
    id?: RequestId;
    method: string;
    params: Record<string, unknown>;
}
const KEEP_ALIVE_MS = 15_000;
/** The limit agents get for a call: longer than any of the tools takes by itself. */
export const MCP_CALL_LIMIT_MS = 360_000;
function record(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}
const error = (id: unknown, code: number, message: string) => ({
    jsonrpc: "2.0",
    id: id ?? null,
    error: { code, message },
});
function readRequest(request: unknown): JsonRpcRequest | null {
    if (!record(request) || request.jsonrpc !== "2.0" || typeof request.method !== "string")
        return null;
    const { id, method } = request;
    if (id !== undefined && id !== null && typeof id !== "string" && typeof id !== "number")
        return null;
    return {
        ...(id === undefined ? {} : { id }),
        method,
        params: record(request.params) ? request.params : {},
    };
}
/** Sends a sign of life until `run` has a reply. `onDrop` is called when the client goes away. */
function eventStream(
    run: () => Promise<{ reply: unknown; handedOver?: McpToolResult["handedOver"] }>,
    signal: AbortSignal,
    onDrop: () => void,
    keepAliveMs: number,
): ReadableStream<Uint8Array> {
    const encoder = new TextEncoder();
    let timer: ReturnType<typeof setInterval> | undefined;
    let open = true;
    const end = () => {
        open = false;
        clearInterval(timer);
    };
    return new ReadableStream<Uint8Array>({
        start(controller) {
            const write = (text: string) => controller.enqueue(encoder.encode(text));
            const keepAlive = () => {
                try {
                    write(": keep-alive\n\n");
                } catch {
                    end();
                    onDrop();
                }
            };
            const finish = (reply: unknown): boolean => {
                if (!open) return false;
                end();
                try {
                    write(`event: message\ndata: ${JSON.stringify(reply)}\n\n`);
                    controller.close();
                    return true;
                } catch (err) {
                    console.error("[mcp] Could not write a tool's result:", err);
                    controller.error(err);
                    return false;
                }
            };
            keepAlive();
            timer = setInterval(keepAlive, keepAliveMs);
            void run()
                .then(({ reply, handedOver }) => {
                    // A client that has cancelled the call gets a reply and ignores it.
                    const sent = finish(reply) && !signal.aborted;
                    return handedOver?.(sent ? "sent" : "dropped");
                })
                .catch((err: unknown) => {
                    console.error("[mcp] Could not finish a tool call:", err);
                });
        },
        cancel() {
            end();
            onDrop();
        },
    });
}
/** Answers the POST requests of every chat's agent. */
export function createMcpHandler(
    tools: readonly McpTool[],
    { keepAliveMs = KEEP_ALIVE_MS }: { keepAliveMs?: number } = {},
): (body: unknown, caller: McpCaller) => Promise<McpReply> {
    const running = new Set<{ sessionId: string; id: RequestId; controller: AbortController }>();

    /** Runs a tool so that the chat can cancel it by the request's id. */
    async function callTool(
        tool: McpTool,
        id: RequestId,
        args: unknown,
        caller: McpCaller,
        controller = new AbortController(),
    ): Promise<{ reply: unknown; handedOver?: McpToolResult["handedOver"] }> {
        const entry = { sessionId: caller.sessionId, id, controller };
        running.add(entry);
        try {
            const { handedOver, ...result } = await tool.call(caller.sessionId, args, {
                signal: AbortSignal.any([caller.signal, controller.signal]),
            });
            return { reply: { jsonrpc: "2.0", id, result }, handedOver };
        } catch {
            return { reply: error(id, -32603, "Internal error") };
        } finally {
            running.delete(entry);
        }
    }

    function cancel(sessionId: string, requestId: unknown): void {
        for (const call of running) {
            if (call.sessionId === sessionId && call.id === requestId) call.controller.abort();
        }
    }

    async function dispatch(body: unknown, caller: McpCaller): Promise<unknown> {
        const request = readRequest(body);
        if (!request) return error(null, -32600, "Invalid Request");
        const { id, method, params } = request;
        if (id === undefined) {
            if (method === "notifications/cancelled") cancel(caller.sessionId, params.requestId);
            return undefined;
        }
        const result = (value: unknown) => ({ jsonrpc: "2.0", id, result: value });
        switch (method) {
            case "initialize":
                return result({
                    protocolVersion:
                        params.protocolVersion === "2025-03-26" ? "2025-03-26" : "2025-06-18",
                    capabilities: { tools: {} },
                    serverInfo: { name: HTML_RENDER_MCP_SERVER, version: appPackage.version },
                    instructions: INSTRUCTIONS,
                });
            case "ping":
                return result({});
            case "tools/list":
                return result({
                    tools: tools.map(
                        ({ call: _call, longRunning: _longRunning, ...definition }) => definition,
                    ),
                });
            case "tools/call": {
                const tool = tools.find((t) => t.name === params.name);
                if (!tool) return error(id, -32602, "Unknown tool");
                if (tool.longRunning)
                    return error(id, -32600, "This tool can't be called in a batch");
                return (await callTool(tool, id, params.arguments, caller)).reply;
            }
            default:
                return error(id, -32601, "Method not found");
        }
    }

    /** The reply to a single call of a tool that may take minutes; null for anything else. */
    function longReply(body: unknown, caller: McpCaller): McpReply | null {
        const request = readRequest(body);
        if (request?.id === undefined || request.method !== "tools/call") return null;
        const { id, params } = request;
        const tool = tools.find((t) => t.name === params.name);
        if (!tool?.longRunning) return null;
        if (!caller.acceptsEventStream) return { status: 406 };
        const controller = new AbortController();
        return {
            status: 200,
            stream: eventStream(
                () => callTool(tool, id, params.arguments, caller, controller),
                AbortSignal.any([caller.signal, controller.signal]),
                () => controller.abort(),
                keepAliveMs,
            ),
        };
    }

    return async (body, caller) => {
        if (typeof body === "string") {
            try {
                body = JSON.parse(body);
            } catch {
                return { status: 200, json: error(null, -32700, "Parse error") };
            }
        }
        if (Array.isArray(body)) {
            if (!body.length) return { status: 200, json: error(null, -32600, "Invalid Request") };
            const replies: unknown[] = [];
            for (const request of body) {
                const reply = await dispatch(request, caller);
                if (reply !== undefined) replies.push(reply);
            }
            return replies.length ? { status: 200, json: replies } : { status: 202 };
        }
        const long = longReply(body, caller);
        if (long) return long;
        const reply = await dispatch(body, caller);
        return reply === undefined ? { status: 202 } : { status: 200, json: reply };
    };
}
