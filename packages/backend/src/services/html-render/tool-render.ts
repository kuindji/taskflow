// Ported from t3code (MIT): packages/provider-acp/src/server/adapter.ts at 6e8a3394 (completion render recovery).
import {
    isHtmlRenderToolName,
    readHtmlRenderReference,
    type SdkHtmlRender,
    type SdkItemStatus,
} from "@taskflow/shared";
import type { HtmlRenderTakeQuery } from "./render-ledger";
function reportedRender(output: string | undefined): SdkHtmlRender | null {
    if (!output) return null;
    const start = output.indexOf("{");
    if (start < 0) return null;
    // Parse the first balanced JSON object, allowing surrounding provider text.
    let depth = 0,
        quoted = false,
        escaped = false;
    for (let i = start; i < output.length; i++) {
        const ch = output[i];
        if (quoted) {
            if (escaped) escaped = false;
            else if (ch === "\\") escaped = true;
            else if (ch === '"') quoted = false;
        } else if (ch === '"') quoted = true;
        else if (ch === "{") depth++;
        else if (ch === "}" && --depth === 0) {
            try {
                const value: unknown = JSON.parse(output.slice(start, i + 1));
                return typeof value === "object" && value !== null && "htmlRender" in value
                    ? readHtmlRenderReference(value.htmlRender)
                    : null;
            } catch {
                return null;
            }
        }
    }
    return null;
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
