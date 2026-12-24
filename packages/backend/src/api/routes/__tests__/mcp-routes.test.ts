import { createBrowserSlots } from "../../../services/html-render/browser-slots";
import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { mkdtempSync, existsSync, rmSync } from "fs";
import { join } from "path";
import { tmpdir } from "os";
import { ApiRouter } from "../../router";
import { registerMcpRoutes } from "../mcp-routes";
import { Router } from "../../../ws/router";
import { createServer } from "../../../ws/server";
import { parseUiOrigins } from "../../../ws/auth";
import { htmlRenderTool } from "../../../services/mcp/html-tools";
import { createHtmlRenderService } from "../../../services/html-render/html-render-service";
import { htmlRenderBaselineTheme } from "../../../services/html-render/baseline-theme";
import { createMediaStore } from "../../../services/media/media-store";
import type { HandOver, McpTool } from "../../../services/mcp/json-rpc";
async function start(tools: readonly McpTool[], keepAliveMs?: number) {
    const apiRouter = new ApiRouter();
    registerMcpRoutes(apiRouter, { tools, keepAliveMs });
    return createServer(
        new Router(),
        0,
        apiRouter,
        undefined,
        {
            token: "master",
            allowedOrigins: parseUiOrigins("http://localhost:5173"),
            verifyAgentToken: (t) =>
                t === "agent" || t === "agent-b"
                    ? {
                          sessionId: t === "agent" ? "session-a" : "session-b",
                          owner: { master: true },
                      }
                    : null,
            verifyMobileToken: (t) => (t === "mobile" ? { mobileSessionId: "mobile-a" } : null),
            devMobileLoopbackEnabled: true,
            tailscale: {
                getActiveAuthority: () => ({
                    authority: "machine.tail.test",
                    origin: "https://machine.tail.test",
                    magicDnsName: "machine.tail.test",
                    servePort: 443,
                }),
                getProvisionalProbeAuthority: () => null,
            },
        },
        { instanceId: "main", backendUid: "test" },
    ).start();
}
const call = {
    jsonrpc: "2.0",
    id: 1,
    method: "tools/call",
    params: {
        name: "html_render",
        arguments: { html: "<!doctype html><h1>ok</h1>", title: "check", height: 120 },
    },
};
test("real listener scopes publishing and enforces MCP principal, origin and loopback policy", async () => {
    const root = mkdtempSync(join(tmpdir(), "mcp-route-"));
    const store = createMediaStore(root, "main");
    const server = await start([
        htmlRenderTool(
            createHtmlRenderService({
                store,
                forbiddenRoots: [],
                baselineTheme: htmlRenderBaselineTheme,
                browser: {
                    installed: () => null,
                    executable: async () => {
                        throw new Error("No Chrome in this fixture");
                    },
                },
                slots: createBrowserSlots(2),
            }),
        ),
    ]);
    const url = `http://127.0.0.1:${server.port}/api/mcp`;
    const request = (token?: string, extra: Record<string, string> = {}, method = "POST") =>
        fetch(url, {
            method,
            headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...extra },
            ...(method === "POST" ? { body: JSON.stringify(call) } : {}),
        });
    try {
        const res = await request("agent");
        expect(res.status).toBe(200);
        const data = (await res.json()) as {
            result: { structuredContent: { htmlRender: { renderId: string } } };
        };
        expect(
            existsSync(
                store.path(
                    "session-a",
                    "html",
                    data.result.structuredContent.htmlRender.renderId + ".html",
                ),
            ),
        ).toBe(true);
        for (const Origin of ["null", "file://", "http://localhost:5173"])
            expect((await request("agent", { Origin })).status).toBe(403);
        expect((await request("master")).status).toBe(403);
        expect((await request("mobile")).status).toBe(403);
        expect((await request()).status).toBe(401);
        expect((await request("agent", {}, "GET")).status).toBe(405);
        expect((await request("agent", {}, "DELETE")).status).toBe(405);
        expect((await request("agent", { Host: "machine.tail.test" })).status).toBe(401);
    } finally {
        server.stop();
        rmSync(root, { recursive: true, force: true });
    }
});
test("authenticated MCP calls survive the default ten-second idle deadline", async () => {
    const tool: McpTool = {
        name: "slow",
        description: "slow",
        inputSchema: {},
        annotations: {
            title: "slow",
            readOnlyHint: true,
            destructiveHint: false,
            idempotentHint: false,
            openWorldHint: false,
        },
        call: async () => {
            await Bun.sleep(12000);
            return { content: [{ type: "text", text: "done" }] };
        },
    };
    const server = await start([tool]);
    try {
        const res = await fetch(`http://127.0.0.1:${server.port}/api/mcp`, {
            method: "POST",
            headers: { Authorization: "Bearer agent" },
            body: JSON.stringify({
                jsonrpc: "2.0",
                id: 1,
                method: "tools/call",
                params: { name: "slow" },
            }),
        });
        expect(res.status).toBe(200);
        expect(await res.json()).toMatchObject({ result: { content: [{ text: "done" }] } });
    } finally {
        server.stop();
    }
}, 30000);

describe("a tool that waits for minutes", () => {
    const KEEP_ALIVE_MS = 20;
    let server: Awaited<ReturnType<typeof start>> | undefined;
    afterEach(() => server?.stop());

    /** Ends when told to, or with "waiting" when its call is aborted. */
    function waitingTool() {
        const finish = Promise.withResolvers<string>();
        const started = Promise.withResolvers<null>();
        const handedOver = Promise.withResolvers<HandOver>();
        const tool: McpTool = {
            name: "wait",
            description: "waits",
            inputSchema: {},
            annotations: {
                title: "wait",
                readOnlyHint: false,
                destructiveHint: false,
                idempotentHint: false,
                openWorldHint: false,
            },
            longRunning: true,
            call: async (_sessionId, _args, { signal }) => {
                signal.addEventListener("abort", () => finish.resolve("waiting"));
                started.resolve(null);
                return {
                    content: [{ type: "text", text: await finish.promise }],
                    handedOver: async (result) => handedOver.resolve(result),
                };
            },
        };
        return { tool, finish, started, handedOver };
    }

    function send(
        body: object,
        init: { token?: string; accept?: string; signal?: AbortSignal } = {},
    ) {
        return fetch(`http://127.0.0.1:${server?.port}/api/mcp`, {
            method: "POST",
            headers: {
                Authorization: `Bearer ${init.token ?? "agent"}`,
                Accept: init.accept ?? "application/json, text/event-stream",
            },
            body: JSON.stringify(body),
            signal: init.signal,
        });
    }
    const wait = { jsonrpc: "2.0", id: 7, method: "tools/call", params: { name: "wait" } };
    const cancel = {
        jsonrpc: "2.0",
        method: "notifications/cancelled",
        params: { requestId: 7 },
    };

    test("keeps the connection alive, then sends the reply", async () => {
        const { tool, finish, handedOver } = waitingTool();
        server = await start([tool], KEEP_ALIVE_MS);
        const res = await send(wait);
        expect(res.headers.get("content-type")).toBe("text/event-stream");
        expect(res.headers.get("cache-control")).toBe("no-cache");
        setTimeout(() => finish.resolve("done"), KEEP_ALIVE_MS * 6);
        const text = await res.text();
        expect(text.startsWith(": keep-alive\n\n")).toBe(true);
        expect(text.split(": keep-alive\n\n").length).toBeGreaterThan(3);
        const reply = text.split(": keep-alive\n\n").at(-1);
        expect(reply).toBe(
            'event: message\ndata: {"jsonrpc":"2.0","id":7,"result":{"content":[{"type":"text","text":"done"}]}}\n\n',
        );
        expect(await handedOver.promise).toBe("sent");
    });

    test("ends when the client goes away", async () => {
        const { tool, started, handedOver } = waitingTool();
        server = await start([tool], KEEP_ALIVE_MS);
        const connection = new AbortController();
        const res = await send(wait, { signal: connection.signal });
        await started.promise;
        const reading = res.text().catch(() => "gone");
        connection.abort();
        expect(await handedOver.promise).toBe("dropped");
        await reading;
    });

    test("tells a tool that is just done that the client has gone", async () => {
        const { tool, finish, started, handedOver } = waitingTool();
        const original = tool.call;
        // Notices nothing of the drop, like an answer that is being written right then.
        tool.call = (sessionId, args) =>
            original(sessionId, args, { signal: new AbortController().signal });
        server = await start([tool], KEEP_ALIVE_MS);
        const connection = new AbortController();
        const res = await send(wait, { signal: connection.signal });
        await started.promise;
        const reading = res.text().catch(() => "gone");
        connection.abort();
        await Bun.sleep(100);
        finish.resolve("saved");
        expect(await handedOver.promise).toBe("dropped");
        await reading;
    });

    test("ends when its own chat cancels it, not when another one does", async () => {
        const { tool, started, handedOver } = waitingTool();
        server = await start([tool], KEEP_ALIVE_MS);
        const res = await send(wait);
        let ended = false;
        const text = res.text().finally(() => (ended = true));
        await started.promise;
        expect((await send(cancel, { token: "agent-b" })).status).toBe(202);
        expect((await send({ ...cancel, params: { requestId: "7" } })).status).toBe(202);
        await Bun.sleep(50);
        expect(ended).toBe(false);
        expect((await send(cancel)).status).toBe(202);
        expect(await text).toContain('"waiting"');
        // The client ignores the reply to a request it has cancelled.
        expect(await handedOver.promise).toBe("dropped");
    });

    test("is refused without an event stream in Accept", async () => {
        const { tool } = waitingTool();
        server = await start([tool], KEEP_ALIVE_MS);
        expect((await send(wait, { accept: "application/json" })).status).toBe(406);
    });

    test("other tools still answer as JSON", async () => {
        const { tool, finish } = waitingTool();
        server = await start([{ ...tool, longRunning: undefined }], KEEP_ALIVE_MS);
        finish.resolve("done");
        const res = await send(wait);
        expect(res.headers.get("content-type")).toContain("application/json");
        expect(await res.json()).toEqual({
            jsonrpc: "2.0",
            id: 7,
            result: { content: [{ type: "text", text: "done" }] },
        });
    });

    test("the server sets no idle limit for a tool call", async () => {
        const limits: unknown[] = [];
        const serve = Bun.serve;
        const spy = spyOn(Bun, "serve").mockImplementation(((
            options: Parameters<typeof serve>[0],
        ) => {
            const running = serve(options);
            const timeout = running.timeout.bind(running);
            running.timeout = (req, seconds) => {
                limits.push(seconds);
                timeout(req, seconds);
            };
            return running;
        }) as typeof serve);
        try {
            const { tool, finish } = waitingTool();
            server = await start([tool]);
            finish.resolve("done");
            await (await send(wait)).text();
            expect(limits).toEqual([0]);
        } finally {
            spy.mockRestore();
        }
    });
});
