// Ported from t3code (MIT): apps/server/src/mcp/toolkits/html/{tools.ts,handlers.ts} at 6e8a3394 (render tool).
import {
    HTML_RENDER_LAYOUT_GUIDE,
    HTML_RENDER_THEME_GUIDE,
    HTML_RENDER_MAX_FIT_HEIGHT,
    HTML_RENDER_MIN_HEIGHT,
    HTML_RENDER_MAX_HEIGHT,
    HTML_RENDER_MAX_TITLE_LENGTH,
    HTML_RENDER_MAX_INLINE_CHARS,
} from "@taskflow/shared";
import type { HtmlRenderService } from "../html-render/html-render-service";
import { HtmlRenderError } from "../html-render/errors";
import type { McpTool } from "./json-rpc";
export function htmlRenderTool(service: HtmlRenderService): McpTool {
    return {
        name: "html_render",
        description: `Show a finished HTML page (chart, diagram, mockup) inline in this thread, above your final reply. Do not announce or restate the page. Frame fits height to ${HTML_RENDER_MAX_FIT_HEIGHT}px. On mobile, content past the given height scrolls. ${HTML_RENDER_LAYOUT_GUIDE} ${HTML_RENDER_THEME_GUIDE}`,
        inputSchema: {
            type: "object",
            properties: {
                path: {
                    type: "string",
                    description: "Absolute path to a full HTML document, not a fragment.",
                },
                html: { type: "string", minLength: 1, maxLength: HTML_RENDER_MAX_INLINE_CHARS },
                title: { type: "string", minLength: 1, maxLength: HTML_RENDER_MAX_TITLE_LENGTH },
                height: {
                    type: "integer",
                    description: `Frame height in CSS pixels, ${HTML_RENDER_MIN_HEIGHT} to ${HTML_RENDER_MAX_HEIGHT}. Use the contentHeight from html_preview.`,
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
        async call(sessionId, args) {
            try {
                if (
                    typeof args !== "object" ||
                    args === null ||
                    !("title" in args) ||
                    typeof args.title !== "string" ||
                    !("height" in args) ||
                    typeof args.height !== "number" ||
                    !Number.isInteger(args.height) ||
                    ("html" in args && typeof args.html !== "string") ||
                    ("path" in args && typeof args.path !== "string")
                )
                    throw new HtmlRenderError(
                        "invalid_request",
                        "Provide a page source, title and integer height",
                    );
                const htmlRender = await service.publish(sessionId, {
                    title: args.title,
                    height: args.height,
                    html: "html" in args ? (args.html as string) : undefined,
                    path: "path" in args ? (args.path as string) : undefined,
                });
                const structuredContent = {
                    htmlRender,
                    message:
                        "Shown to the reader above your reply. Don't mention or describe the page; reply with only what it doesn't already say.",
                };
                return {
                    structuredContent,
                    content: [{ type: "text", text: JSON.stringify(structuredContent) }],
                };
            } catch (err) {
                if (!(err instanceof HtmlRenderError)) throw err;
                return {
                    isError: true,
                    content: [
                        {
                            type: "text",
                            text: [err.message, ...(err.missingImages ?? [])].join("\n"),
                        },
                    ],
                };
            }
        },
    };
}
export function htmlPreviewTool(service: HtmlRenderService): McpTool {
    return {
        name: "html_preview",
        description:
            "Check HTML before html_render. Returns PNG, contentHeight, and console output. Self-contained: inline <style> and <script>. Local images as absolute paths are inlined. Remote URLs load as-is. Theme and layout rules are in html_render.",
        inputSchema: {
            type: "object",
            properties: {
                path: {
                    type: "string",
                    description: "Absolute path to a full HTML document, not a fragment.",
                },
                html: { type: "string", minLength: 1, maxLength: HTML_RENDER_MAX_INLINE_CHARS },
                width: {
                    type: "integer",
                    description: "CSS pixels, 240 to 1600. Default 728. Use about 390 for phones.",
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
        async call(sessionId, args) {
            try {
                if (
                    typeof args !== "object" ||
                    args === null ||
                    ("html" in args && typeof args.html !== "string") ||
                    ("path" in args && typeof args.path !== "string") ||
                    ("width" in args &&
                        (typeof args.width !== "number" || !Number.isInteger(args.width))) ||
                    ("appearance" in args &&
                        args.appearance !== "dark" &&
                        args.appearance !== "light")
                )
                    throw new HtmlRenderError(
                        "invalid_request",
                        "Provide a page source and valid preview options",
                    );
                const result = await service.preview(sessionId, {
                    html: "html" in args ? (args.html as string) : undefined,
                    path: "path" in args ? (args.path as string) : undefined,
                    width: "width" in args ? (args.width as number) : undefined,
                    appearance:
                        "appearance" in args ? (args.appearance as "dark" | "light") : undefined,
                });
                const { data, ...screenshot } = result.screenshot;
                const metadata = { ...result, screenshot };
                return {
                    structuredContent: metadata,
                    content: [
                        { type: "text", text: JSON.stringify(metadata) },
                        {
                            type: "image",
                            data: Buffer.from(data).toString("base64"),
                            mimeType: "image/png",
                        },
                    ],
                };
            } catch (err) {
                if (!(err instanceof HtmlRenderError)) throw err;
                return {
                    isError: true,
                    content: [
                        {
                            type: "text",
                            text: [err.message, ...(err.missingImages ?? [])].join("\n"),
                        },
                    ],
                };
            }
        },
    };
}
