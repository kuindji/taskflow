import { createBrowserSlots } from "../../../services/html-render/browser-slots";
import { expect, test } from "bun:test";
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
import type { McpTool } from "../../../services/mcp/json-rpc";
async function start(tools: readonly McpTool[]) {
    const apiRouter = new ApiRouter();
    registerMcpRoutes(apiRouter, { tools });
    return createServer(
        new Router(),
        0,
        apiRouter,
        undefined,
        {
            token: "master",
            allowedOrigins: parseUiOrigins("http://localhost:5173"),
            verifyAgentToken: (t) =>
                t === "agent" ? { sessionId: "session-a", owner: { master: true } } : null,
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
