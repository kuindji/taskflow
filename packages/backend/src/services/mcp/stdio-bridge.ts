// Ported from t3code (MIT): apps/server/src/mcp/AcpMcpStdioBridge.ts and packages/shared/src/mcpResponsePayloads.ts at 6e8a3394 (stdio forwarding and response decoding).
import { createInterface } from "node:readline";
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
    for await (const line of io.stdin) {
        if (!line.trim()) continue;
        let request: { id?: unknown } | undefined;
        try {
            const parsed: unknown = JSON.parse(line);
            request =
                typeof parsed === "object" && parsed !== null && "id" in parsed
                    ? { id: parsed.id }
                    : undefined;
            const response = await io.fetch(io.env.TASKFLOW_MCP_URL ?? "", {
                method: "POST",
                headers: {
                    Authorization: io.env.TASKFLOW_MCP_AUTHORIZATION ?? "",
                    "Content-Type": "application/json",
                    Accept: "application/json, text/event-stream",
                },
                body: line,
            });
            if (!response.ok)
                throw new Error(`Taskflow MCP endpoint responded with HTTP ${response.status}.`);
            if (response.status === 202 || response.status === 204) {
                await response.body?.cancel();
                continue;
            }
            const text = await response.text();
            if (
                response.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase() ===
                "text/event-stream"
            ) {
                for (const event of text.replace(/\r\n?/g, "\n").split("\n\n")) {
                    const data = event
                        .split("\n")
                        .filter((l) => l.startsWith("data:"))
                        .map((l) => l.slice(5).replace(/^ /, ""))
                        .join("\n");
                    if (data.trim()) io.write(JSON.stringify(JSON.parse(data)));
                }
            } else if (text.trim()) io.write(JSON.stringify(JSON.parse(text)));
        } catch (error) {
            if (request?.id !== undefined)
                io.write(
                    JSON.stringify({
                        jsonrpc: "2.0",
                        id: request.id,
                        error: {
                            code: -32603,
                            message:
                                error instanceof Error
                                    ? error.message
                                    : "Taskflow MCP bridge failed",
                        },
                    }),
                );
        }
    }
}
