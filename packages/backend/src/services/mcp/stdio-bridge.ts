// Ported from t3code (MIT): apps/server/src/mcp/AcpMcpStdioBridge.ts and packages/shared/src/mcpResponsePayloads.ts at 6e8a3394 (stdio forwarding and response decoding).
import { createInterface } from "node:readline";
/** How long an event stream may still bring its reply after stdin has ended. */
const LAST_REPLY_MS = 500;
export async function runMcpStdioBridge(
    io = {
        stdin: createInterface({
            input: process.stdin,
            crlfDelay: Infinity,
        }) as AsyncIterable<string>,
        write: (line: string) => {
            process.stdout.write(line + "\n");
        },
        env: process.env as Record<string, string | undefined>,
        fetch,
    },
): Promise<void> {
    const open = new Set<{ id: unknown; streaming: boolean; controller: AbortController }>();
    const running = new Set<Promise<void>>();
    let agentGone = false;

    function writeReply(text: string): void {
        if (text.trim()) io.write(JSON.stringify(JSON.parse(text)));
    }

    async function forward(line: string, id: unknown): Promise<void> {
        const request = { id, streaming: false, controller: new AbortController() };
        const { signal } = request.controller;
        open.add(request);
        try {
            const response = await io.fetch(io.env.TASKFLOW_MCP_URL ?? "", {
                method: "POST",
                headers: {
                    Authorization: io.env.TASKFLOW_MCP_AUTHORIZATION ?? "",
                    "Content-Type": "application/json",
                    Accept: "application/json, text/event-stream",
                },
                body: line,
                signal,
            });
            if (!response.ok)
                throw new Error(`Taskflow MCP endpoint responded with HTTP ${response.status}.`);
            if (response.status === 202 || response.status === 204) {
                await response.body?.cancel();
                return;
            }
            request.streaming =
                response.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase() ===
                "text/event-stream";
            if (request.streaming && agentGone) request.controller.abort();
            const text = await response.text();
            if (signal.aborted) return;
            if (request.streaming) {
                for (const event of text.replace(/\r\n?/g, "\n").split("\n\n")) {
                    writeReply(
                        event
                            .split("\n")
                            .filter((l) => l.startsWith("data:"))
                            .map((l) => l.slice(5).replace(/^ /, ""))
                            .join("\n"),
                    );
                }
            } else writeReply(text);
        } catch (error) {
            // Nobody waits for the reply to a cancelled request.
            if (id === undefined || signal.aborted) return;
            io.write(
                JSON.stringify({
                    jsonrpc: "2.0",
                    id,
                    error: {
                        code: -32603,
                        message:
                            error instanceof Error ? error.message : "Taskflow MCP bridge failed",
                    },
                }),
            );
        } finally {
            open.delete(request);
        }
    }

    for await (const line of io.stdin) {
        if (!line.trim()) continue;
        const { id, cancels } = readLine(line);
        for (const request of open) {
            if (cancels !== undefined && request.id === cancels) request.controller.abort();
        }
        const done = forward(line, id).finally(() => running.delete(done));
        running.add(done);
    }
    // The agent has gone, so a call that waits for the owner has nobody to answer any more. Let
    // go of, it leaves its card open.
    const letGo = setTimeout(() => {
        agentGone = true;
        for (const request of open) if (request.streaming) request.controller.abort();
    }, LAST_REPLY_MS);
    await Promise.all(running);
    clearTimeout(letGo);
}

/** The id of a request, or of the one a notification cancels. */
function readLine(line: string): { id?: unknown; cancels?: unknown } {
    let message: unknown;
    try {
        message = JSON.parse(line);
    } catch {
        return {};
    }
    if (typeof message !== "object" || message === null) return {};
    if ("id" in message) return { id: message.id };
    if (
        "method" in message &&
        message.method === "notifications/cancelled" &&
        "params" in message &&
        typeof message.params === "object" &&
        message.params !== null &&
        "requestId" in message.params
    )
        return { cancels: message.params.requestId };
    return {};
}
