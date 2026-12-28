import { describe, expect, spyOn, test } from "bun:test";
import { expectRejects } from "../../../../tests/expect-rejects";
import { createMcpHandler, type HandOver, type McpTool } from "../json-rpc";
import { htmlRenderTool, htmlPreviewTool } from "../html-tools";
import { HtmlRenderError } from "../../html-render/errors";
import { createHtmlRenderLedger } from "../../html-render/render-ledger";
import { HTML_RENDER_LAYOUT_GUIDE, HTML_RENDER_THEME_GUIDE } from "@taskflow/shared";
const render = { renderId: "page-1", title: "test", height: 120 };
const preview = {
    width: 728,
    contentHeight: 900,
    capturedHeight: 900,
    consoleMessages: [],
    screenshot: {
        mimeType: "image/png" as const,
        data: new Uint8Array([137, 80]),
        width: 728,
        height: 900,
    },
};
const service = {
    ledger: createHtmlRenderLedger(),
    publish: async () => render,
    preview: async () => preview,
};
const tools = [htmlRenderTool(service), htmlPreviewTool(service)];
const never = new AbortController().signal;
const caller = { sessionId: "session", signal: never, acceptsEventStream: true };
const post = createMcpHandler(tools);
const run = (body: unknown) => post(body, caller);
test("initialize says in one short text how to ask for a key and reach other agents", async () => {
    // Codex shows only this text until it searches for tools, cut after about 250 characters.
    const instructions: unknown = expect.stringMatching(
        /^(?=.*request_secret)(?=.*chat_send)(?=.*usage_limits).{1,240}$/,
    );
    expect(await run({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} })).toMatchObject({
        json: { result: { instructions } },
    });
});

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
                    {
                        name: "html_preview",
                        description:
                            "Check HTML before html_render. Returns PNG, contentHeight, and console output. Self-contained: inline <style> and <script>. Local images as absolute paths are inlined. Remote URLs load as-is. Theme and layout rules are in html_render.",
                        inputSchema: {
                            type: "object",
                            properties: {
                                path: {
                                    type: "string",
                                    description:
                                        "Absolute path to a full HTML document, not a fragment.",
                                },
                                html: { type: "string", minLength: 1, maxLength: 512000 },
                                width: {
                                    type: "integer",
                                    description:
                                        "CSS pixels, 240 to 1600. Default 728. Use about 390 for phones.",
                                },
                                appearance: {
                                    type: "string",
                                    enum: ["dark", "light"],
                                    description: "Override viewer mode.",
                                },
                            },
                        },
                        annotations: {
                            title: "Preview HTML",
                            readOnlyHint: true,
                            destructiveHint: false,
                            idempotentHint: true,
                            openWorldHint: true,
                        },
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
        preview: async () => preview,
        publish: async () => {
            throw new HtmlRenderError("images_missing", "Missing images", ["/a.png"]);
        },
    });
    expect(
        await tool.call("session", { html: "x", title: "x", height: 120 }, { signal: never }),
    ).toMatchObject({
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

test("preview returns byte-free structured metadata, JSON text and image", async () => {
    const tool = htmlPreviewTool(service);
    const result = await tool.call("s", { html: "<html>ok" }, { signal: never });
    const metadata = { ...preview, screenshot: { mimeType: "image/png", width: 728, height: 900 } };
    expect(result).toEqual({
        structuredContent: metadata,
        content: [
            { type: "text", text: JSON.stringify(metadata) },
            { type: "image", data: "iVA=", mimeType: "image/png" },
        ],
    });
});

describe("a tool that may take minutes", () => {
    const annotations = tools[0].annotations;
    const long = (call: McpTool["call"]): McpTool => ({
        name: "wait",
        description: "waits",
        inputSchema: {},
        annotations,
        longRunning: true,
        call,
    });
    const done = async () => ({ content: [{ type: "text" as const, text: "done" }] });
    const call = { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "wait" } };

    test("isn't announced as one", async () => {
        const reply = await createMcpHandler([long(done)])(
            { jsonrpc: "2.0", id: 1, method: "tools/list" },
            caller,
        );
        expect(reply).toMatchObject({ json: { result: { tools: [{ name: "wait" }] } } });
        expect(JSON.stringify(reply)).not.toContain("longRunning");
    });

    test("needs a client that reads event streams", async () => {
        const handler = createMcpHandler([long(done)]);
        expect(await handler(call, { ...caller, acceptsEventStream: false })).toMatchObject({
            status: 406,
        });
    });

    test("can't be called in a batch", async () => {
        let called = false;
        const handler = createMcpHandler([
            long(async () => {
                called = true;
                return done();
            }),
        ]);
        expect(
            await handler([call, { jsonrpc: "2.0", id: 2, method: "ping" }], caller),
        ).toMatchObject({
            status: 200,
            json: [
                { id: 1, error: { code: -32600 } },
                { id: 2, result: {} },
            ],
        });
        expect(called).toBe(false);
    });

    test("a sign of life that can't be sent ends the call", async () => {
        const handedOver = Promise.withResolvers<HandOver>();
        const spy = spyOn(ReadableStreamDefaultController.prototype, "enqueue");
        try {
            const reply = await createMcpHandler(
                [
                    long(async (_sessionId, _args, { signal }) => {
                        spy.mockImplementation(() => {
                            throw new TypeError("Controller is already closed");
                        });
                        await new Promise((resolve) => signal.addEventListener("abort", resolve));
                        return { content: [], handedOver: async (r) => handedOver.resolve(r) };
                    }),
                ],
                { keepAliveMs: 5 },
            )(call, caller);
            expect("stream" in reply).toBe(true);
            expect(await handedOver.promise).toBe("dropped");
        } finally {
            spy.mockRestore();
        }
    }, 1000);

    test("a result that can't be written counts as dropped", async () => {
        const handedOver = Promise.withResolvers<HandOver>();
        const reply = await createMcpHandler([
            long(async () => ({
                content: [],
                structuredContent: { big: 1n },
                handedOver: async (result) => handedOver.resolve(result),
            })),
        ])(call, caller);
        if (!("stream" in reply)) throw new Error("Expected a stream");
        const spy = spyOn(console, "error").mockImplementation(() => {});
        await expectRejects(new Response(reply.stream).text());
        expect(await handedOver.promise).toBe("dropped");
        spy.mockRestore();
    }, 1000);

    test("reports a failure as an error without its text", async () => {
        const reply = await createMcpHandler([
            long(async () => {
                throw new Error("inner detail");
            }),
        ])(call, caller);
        if (!("stream" in reply)) throw new Error("Expected a stream");
        const text = await new Response(reply.stream).text();
        expect(text).toContain('"code":-32603');
        expect(text).not.toContain("inner detail");
    });
});
