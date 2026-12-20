import { expect, test } from "bun:test";
import { runMcpStdioBridge } from "../stdio-bridge";
import { handleMcpPost } from "../json-rpc";
import { mkdtempSync, readdirSync, rmSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
const init = { jsonrpc: "2.0", id: 1, method: "initialize" };
async function* lines(values: unknown[]) {
    for (const value of values) yield JSON.stringify(value);
}
test("forwards in order with bearer and compatible Accept; notifications emit nothing", async () => {
    const sent: unknown[] = [],
        output: string[] = [];
    const fakeFetch: typeof fetch = Object.assign(
        async (_url: string | URL | Request, opts?: RequestInit) => {
            expect(opts?.headers).toMatchObject({
                Authorization: "Bearer test",
                Accept: "application/json, text/event-stream",
            });
            if (typeof opts?.body !== "string") throw new Error("Expected string request body");
            sent.push(JSON.parse(opts.body));
            return sent.length === 1
                ? Response.json({ jsonrpc: "2.0", id: 1, result: {} })
                : new Response(null, { status: 202 });
        },
        { preconnect: fetch.preconnect },
    );
    await runMcpStdioBridge({
        stdin: lines([init, { jsonrpc: "2.0", method: "notifications/initialized" }]),
        env: {
            TASKFLOW_MCP_URL: "http://localhost/api/mcp",
            TASKFLOW_MCP_AUTHORIZATION: "Bearer test",
        },
        fetch: fakeFetch,
        write: (line) => output.push(line),
    });
    expect(sent).toHaveLength(2);
    expect(output.map((s): unknown => JSON.parse(s))).toEqual([
        { jsonrpc: "2.0", id: 1, result: {} },
    ]);
});
test("decodes SSE events and converts HTTP/network errors to request errors", async () => {
    for (const mode of ["sse", "http", "network"]) {
        const output: string[] = [];
        const fakeFetch: typeof fetch = Object.assign(
            async () => {
                if (mode === "network") throw new Error("offline");
                return mode === "http"
                    ? new Response("Forbidden", { status: 403 })
                    : new Response('data: {"id":1,"result":{}}\n\ndata: {"id":2,"result":{}}\n\n', {
                          headers: { "Content-Type": "text/event-stream" },
                      });
            },
            { preconnect: fetch.preconnect },
        );
        await runMcpStdioBridge({
            stdin: lines([init]),
            env: {
                TASKFLOW_MCP_URL: "http://localhost/api/mcp",
                TASKFLOW_MCP_AUTHORIZATION: "Bearer test",
            },
            fetch: fakeFetch,
            write: (s) => output.push(s),
        });
        const messages = output.map((s): unknown => JSON.parse(s));
        if (mode === "sse")
            expect(messages).toEqual([
                { id: 1, result: {} },
                { id: 2, result: {} },
            ]);
        else expect(messages).toMatchObject([{ id: 1, error: { code: -32603 } }]);
    }
});
test("backend bridge subcommand exchanges messages without initializing a backend", async () => {
    const root = mkdtempSync(join(tmpdir(), "mcp-bridge-"));
    const server = Bun.serve({
        port: 0,
        fetch: async (req) => {
            const result = await handleMcpPost(await req.text(), {
                sessionId: "session",
                tools: [],
            });
            return result.status === 202
                ? new Response(null, { status: 202 })
                : Response.json(result.json);
        },
    });
    try {
        const proc = Bun.spawn(
            [process.execPath, "packages/backend/src/index.ts", "mcp-stdio-bridge"],
            {
                env: {
                    ...process.env,
                    TASKFLOW_CONFIG_DIR: root,
                    TASKFLOW_MCP_URL: `http://127.0.0.1:${server.port}`,
                    TASKFLOW_MCP_AUTHORIZATION: "Bearer test",
                },
                stdin: new Blob([
                    JSON.stringify(init) +
                        "\n" +
                        JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }) +
                        "\n",
                ]),
                stdout: "pipe",
                stderr: "pipe",
            },
        );
        const text = await new Response(proc.stdout).text();
        expect(await proc.exited).toBe(0);
        expect(
            text
                .trim()
                .split("\n")
                .map((s): unknown => JSON.parse(s)),
        ).toMatchObject([
            { id: 1, result: { serverInfo: { name: "taskflow" } } },
            { id: 2, result: { tools: [] } },
        ]);
        expect(readdirSync(root)).toEqual([]);
    } finally {
        await server.stop(true);
        rmSync(root, { recursive: true, force: true });
    }
}, 10000);
