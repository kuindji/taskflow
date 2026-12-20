import { expect, test } from "bun:test";
import { handleMcpPost } from "../json-rpc";
import { htmlRenderTool } from "../html-tools";
import { HtmlRenderError } from "../../html-render/errors";
import { createHtmlRenderLedger } from "../../html-render/render-ledger";
import { HTML_RENDER_LAYOUT_GUIDE, HTML_RENDER_THEME_GUIDE } from "@taskflow/shared";
const render = { renderId: "page-1", title: "test", height: 120 };
const tools = [htmlRenderTool({ ledger: createHtmlRenderLedger(), publish: async () => render })];
const run = (body: unknown) => handleMcpPost(body, { sessionId: "session", tools });
test("initialize negotiates versions and advertises taskflow", async () => {
    expect(
        await run({
            jsonrpc: "2.0",
            id: 1,
            method: "initialize",
            params: { protocolVersion: "2025-03-26" },
        }),
    ).toMatchObject({
        status: 200,
        json: {
            id: 1,
            result: {
                protocolVersion: "2025-03-26",
                capabilities: { tools: {} },
                serverInfo: { name: "taskflow" },
            },
        },
    });
});
test("lists the exact ported schema, annotation and guide description", async () => {
    expect(await run({ jsonrpc: "2.0", id: 2, method: "tools/list" })).toMatchObject({
        status: 200,
        json: {
            result: {
                tools: [
                    {
                        name: "html_render",
                        inputSchema: {
                            type: "object",
                            properties: {
                                path: {
                                    type: "string",
                                    description:
                                        "Absolute path to a full HTML document, not a fragment.",
                                },
                                html: { type: "string", minLength: 1, maxLength: 512000 },
                                title: { type: "string", minLength: 1, maxLength: 200 },
                                height: {
                                    type: "integer",
                                    description:
                                        "Frame height in CSS pixels, 80 to 2000. Use the contentHeight from html_preview.",
                                },
                            },
                            required: ["title", "height"],
                        },
                        annotations: {
                            title: "Render HTML",
                            readOnlyHint: true,
                            destructiveHint: false,
                            idempotentHint: false,
                            openWorldHint: true,
                        },
                        description: `Show a finished HTML page (chart, diagram, mockup) inline in this thread, above your final reply. Do not announce or restate the page. Frame fits height to 20000px. On mobile, content past the given height scrolls. ${HTML_RENDER_LAYOUT_GUIDE} ${HTML_RENDER_THEME_GUIDE}`,
                    },
                ],
            },
        },
    });
});
test("call preserves structured result and exact text", async () => {
    const structuredContent = {
        htmlRender: render,
        message:
            "Shown to the reader above your reply. Don't mention or describe the page; reply with only what it doesn't already say.",
    };
    expect(
        await run({
            jsonrpc: "2.0",
            id: 3,
            method: "tools/call",
            params: {
                name: "html_render",
                arguments: { html: "<html>test</html>", title: "test", height: 120 },
            },
        }),
    ).toEqual({
        status: 200,
        json: {
            jsonrpc: "2.0",
            id: 3,
            result: {
                structuredContent,
                content: [{ type: "text", text: JSON.stringify(structuredContent) }],
            },
        },
    });
});
test("tool reports missing images as a tool error", async () => {
    const tool = htmlRenderTool({
        ledger: createHtmlRenderLedger(),
        publish: async () => {
            throw new HtmlRenderError("images_missing", "Missing images", ["/a.png"]);
        },
    });
    expect(await tool.call("session", { html: "x", title: "x", height: 120 })).toMatchObject({
        isError: true,
        content: [{ type: "text", text: "Missing images\n/a.png" }],
    });
});
test("notifications, batches and protocol errors", async () => {
    expect(await run({ jsonrpc: "2.0", method: "notifications/initialized" })).toEqual({
        status: 202,
    });
    expect(
        await run([
            { jsonrpc: "2.0", id: 1, method: "ping" },
            { jsonrpc: "2.0", id: 2, method: "ping" },
        ]),
    ).toMatchObject({
        status: 200,
        json: [
            { id: 1, result: {} },
            { id: 2, result: {} },
        ],
    });
    expect(await run({ jsonrpc: "2.0", id: 1, method: "foo/bar" })).toMatchObject({
        json: { error: { code: -32601 } },
    });
    expect(await run("{")).toMatchObject({ json: { error: { code: -32700 } } });
    expect(
        await run({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "other" } }),
    ).toMatchObject({ json: { error: { code: -32602 } } });
});
