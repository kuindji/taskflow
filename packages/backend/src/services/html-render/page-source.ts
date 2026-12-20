// Ported from t3code (MIT): apps/server/src/htmlRender/HtmlRender.ts at 6e8a3394 (local page preparation).
import { HTML_RENDER_MAX_PAGE_BYTES } from "@taskflow/shared";
import { readLocalFile } from "./local-file";
import { HtmlRenderError } from "./errors";
export async function readPageFile(
    path: string,
    forbiddenRoots: readonly string[],
): Promise<string> {
    const result = await readLocalFile(path, {
        forbiddenRoots,
        maxBytes: HTML_RENDER_MAX_PAGE_BYTES,
    });
    if (!result.ok)
        throw new HtmlRenderError(
            result.reason === "not_regular" ? "invalid_request" : result.reason,
            "Cannot read HTML document",
        );
    const text = new TextDecoder().decode(result.bytes);
    if (!/\.html?$/i.test(result.canonical) || !/^\s*<(?:!doctype\s+html|html)[\s>]/i.test(text))
        throw new HtmlRenderError(
            "invalid_request",
            "Expected a regular .html document starting with <!doctype html> or <html>",
        );
    return text;
}
