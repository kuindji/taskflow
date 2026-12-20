// Ported from t3code (MIT): packages/provider-acp/src/server/adapter.ts at 6e8a3394 (completion render recovery).
import {
    isHtmlRenderToolName,
    readHtmlRenderReference,
    type SdkHtmlRender,
    type SdkItemStatus,
} from "@taskflow/shared";
import type { HtmlRenderTakeQuery } from "./render-ledger";
import { readToolMetadata } from "./tool-metadata";
function reportedRender(output: string | undefined): SdkHtmlRender | null {
    const metadata = readToolMetadata(output);
    return metadata ? readHtmlRenderReference(metadata.htmlRender) : null;
}

export function resolveToolHtmlRender(
    take: (query: HtmlRenderTakeQuery) => SdkHtmlRender | null,
    call: {
        toolName: string;
        status: SdkItemStatus;
        isError: boolean;
        input: unknown;
        output: string | undefined;
        previous?: { status: SdkItemStatus; htmlRender?: SdkHtmlRender };
    },
): SdkHtmlRender | undefined {
    if (!isHtmlRenderToolName(call.toolName)) return undefined;
    if (call.previous?.htmlRender) return call.previous.htmlRender;
    const reported = reportedRender(call.output);
    const query = reported ? { reportedRenderId: reported.renderId } : { input: call.input };
    if (call.status === "completed" && !call.isError) return take(query) ?? undefined;
    if (
        (call.status === "failed" || call.isError) &&
        call.previous?.status !== "completed" &&
        call.previous?.status !== "failed" &&
        reported !== null
    )
        take({ reportedRenderId: reported.renderId });
    return undefined;
}
