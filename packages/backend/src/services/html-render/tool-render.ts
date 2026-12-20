// Ported from t3code (MIT): packages/provider-acp/src/server/adapter.ts at 6e8a3394 (completion render recovery).
import {
    isHtmlRenderToolName,
    readHtmlRenderReference,
    type SdkHtmlRender,
    type SdkItemStatus,
} from "@taskflow/shared";
import type { HtmlRenderTakeQuery } from "./render-ledger";
import { readToolMetadata } from "./tool-metadata";
function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** An MCP `CallToolResult` (or a wrapper's `result`/`Result`) can carry the ID when the text is a summary. */
function structuredRender(rawOutput: unknown, depth = 0): SdkHtmlRender | null {
    if (depth > 3 || !isRecord(rawOutput)) return null;
    if (isRecord(rawOutput.structuredContent)) {
        const render = readHtmlRenderReference(rawOutput.structuredContent.htmlRender);
        if (render) return render;
    }
    return structuredRender(rawOutput.result ?? rawOutput.Result, depth + 1);
}

function reportedRender(output: string | undefined, rawOutput: unknown): SdkHtmlRender | null {
    const metadata = readToolMetadata(output);
    return (
        (metadata ? readHtmlRenderReference(metadata.htmlRender) : null) ??
        structuredRender(rawOutput)
    );
}

export function resolveToolHtmlRender(
    take: (query: HtmlRenderTakeQuery) => SdkHtmlRender | null,
    call: {
        toolName: string;
        status: SdkItemStatus;
        isError: boolean;
        input: unknown;
        output: string | undefined;
        rawOutput?: unknown;
        previous?: { status: SdkItemStatus; htmlRender?: SdkHtmlRender };
    },
): SdkHtmlRender | undefined {
    if (!isHtmlRenderToolName(call.toolName)) return undefined;
    if (call.previous?.htmlRender) return call.previous.htmlRender;
    const reported = reportedRender(call.output, call.rawOutput);
    if (call.status === "completed" && !call.isError)
        // An identical call that completed first without its ID may have taken this one's
        // record by input; the identical page it left is this call's page.
        return (
            (reported ? take({ reportedRenderId: reported.renderId }) : null) ??
            take({ input: call.input }) ??
            undefined
        );
    if (
        (call.status === "failed" || call.isError) &&
        call.previous?.status !== "completed" &&
        call.previous?.status !== "failed" &&
        reported !== null
    )
        take({ reportedRenderId: reported.renderId });
    return undefined;
}
