import { describe, expect, test } from "bun:test";
import { runMcpStdioBridge } from "../stdio-bridge";
import { createMcpHandler } from "../json-rpc";
import { mkdtempSync, readdirSync, rmSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
const init = { jsonrpc: "2.0", id: 1, method: "initialize" };
async function* lines(values: unknown[]) {
    for (const value of values) yield JSON.stringify(value);
}
test("forwards with bearer and compatible Accept; notifications emit nothing", async () => {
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
    const handler = createMcpHandler([]);
    const server = Bun.serve({
        port: 0,
        fetch: async (req) => {
            const result = await handler(await req.text(), {
                sessionId: "session",
                signal: req.signal,
                acceptsEventStream: true,
            });
            return "json" in result
                ? Response.json(result.json)
                : new Response(null, { status: result.status });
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
                // Replies may overtake each other.
                .sort()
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

describe("several requests at once", () => {
    const env = {
        TASKFLOW_MCP_URL: "http://localhost/api/mcp",
        TASKFLOW_MCP_AUTHORIZATION: "Bearer test",
    };
    const call = (id: number) => ({ jsonrpc: "2.0", id, method: "tools/call" });

    /** A bridge fed line by line. Each request stays open until the test answers it. */
    function bridge() {
        const requests: {
            body: { id?: number; method: string };
            signal: AbortSignal;
            answer: (r: Response) => void;
        }[] = [];
        const output: { id: number }[] = [];
        const queue: (string | null)[] = [];
        let wake = () => {};
        async function* stdin() {
            for (;;) {
                const next = queue.shift();
                if (next === null) return;
                if (next !== undefined) yield next;
                else await new Promise<void>((resolve) => (wake = resolve));
            }
        }
        const push = (value: string | null) => {
            queue.push(value);
            wake();
            return Bun.sleep(5);
        };
        const held: typeof fetch = Object.assign(
            (_url: string | URL | Request, opts?: RequestInit) =>
                new Promise<Response>((resolve, reject) => {
                    const { signal, body } = opts ?? {};
                    if (!signal || typeof body !== "string") throw new Error("Unexpected request");
                    signal.addEventListener("abort", () => reject(new Error("aborted")));
                    requests.push({
                        body: JSON.parse(body) as { id?: number; method: string },
                        signal,
                        answer: resolve,
                    });
                }),
            { preconnect: fetch.preconnect },
        );
        let ended = false;
        const running = runMcpStdioBridge({
            stdin: stdin(),
            env,
            fetch: held,
            write: (line) => output.push(JSON.parse(line) as { id: number }),
        }).finally(() => (ended = true));
        return {
            requests,
            output,
            send: (value: object) => push(JSON.stringify(value)),
            end: () => push(null),
            running,
            isEnded: () => ended,
        };
    }
    const json = (id: number) => Response.json({ jsonrpc: "2.0", id, result: {} });
    /** An event stream that has only sent its headers and a keep-alive so far. */
    function openStream(signal: AbortSignal) {
        let controller: ReadableStreamDefaultController<Uint8Array> | undefined;
        const encode = (text: string) => new TextEncoder().encode(text);
        const response = new Response(
            new ReadableStream<Uint8Array>({
                start(c) {
                    controller = c;
                    c.enqueue(encode(": keep-alive\n\n"));
                    signal.addEventListener("abort", () => c.error(new Error("aborted")));
                },
            }),
            { headers: { "Content-Type": "text/event-stream" } },
        );
        return {
            response,
            reply: (id: number) => {
                controller?.enqueue(
                    encode(`event: message\ndata: {"jsonrpc":"2.0","id":${id},"result":{}}\n\n`),
                );
                controller?.close();
            },
        };
    }

    test("a ping is answered while a call is open", async () => {
        const b = bridge();
        await b.send(call(1));
        await b.send({ jsonrpc: "2.0", id: 2, method: "ping" });
        b.requests[1].answer(json(2));
        await Bun.sleep(5);
        expect(b.output).toEqual([{ jsonrpc: "2.0", id: 2, result: {} }] as never);
        const stream = openStream(b.requests[0].signal);
        b.requests[0].answer(stream.response);
        stream.reply(1);
        await Bun.sleep(5);
        expect(b.output.map(({ id }) => id)).toEqual([2, 1]);
        await b.end();
        await b.running;
    });

    test("a cancel ends the right call without a reply, and is passed on", async () => {
        const b = bridge();
        await b.send(call(1));
        await b.send(call(2));
        await b.send({
            jsonrpc: "2.0",
            method: "notifications/cancelled",
            params: { requestId: 1 },
        });
        expect(b.requests.map(({ signal }) => signal.aborted)).toEqual([true, false, false]);
        expect(b.requests[2].body.method).toBe("notifications/cancelled");
        b.requests[2].answer(new Response(null, { status: 202 }));
        b.requests[1].answer(json(2));
        await b.end();
        await b.running;
        expect(b.output.map(({ id }) => id)).toEqual([2]);
    });

    test("when stdin ends, it waits for short replies", async () => {
        const b = bridge();
        await b.send(call(1));
        await b.end();
        expect(b.isEnded()).toBe(false);
        b.requests[0].answer(json(1));
        await b.running;
        expect(b.output.map(({ id }) => id)).toEqual([1]);
    });

    test("when stdin ends, it lets go of calls that wait for the owner", async () => {
        const b = bridge();
        await b.send(call(1));
        await b.send(call(2));
        b.requests[0].answer(openStream(b.requests[0].signal).response);
        await Bun.sleep(5);
        await b.end();
        await Bun.sleep(600);
        expect(b.requests[0].signal.aborted).toBe(true);
        // Starts to stream only after the end.
        b.requests[1].answer(openStream(b.requests[1].signal).response);
        await b.running;
        expect(b.requests[1].signal.aborted).toBe(true);
        expect(b.output).toEqual([]);
    });
});
