// Ported from t3code (MIT): packages/shared/src/htmlRender.ts at 6e8a3394 (page theme and bridge helpers).
import { mediaReadOrigin } from "../media-route";
import { escape, nativeOpenImage } from "./assets.generated";
import {
    HTML_RENDER_MAX_TITLE_LENGTH,
    SIZE_CHANGED_METHOD,
    OPEN_LINK_METHOD,
    OPEN_IMAGE_METHOD,
    KEY_DOWN_METHOD,
    CONTAIN_SCROLL_FRAGMENT_KEY,
} from "./constants";
export const HTML_RENDER_ESCAPE_SCRIPT = `<script>${escape}</script>`;
export const HTML_RENDER_NATIVE_OPEN_IMAGE_SCRIPT = `${nativeOpenImage}true;`;
export const HTML_RENDER_CONTAIN_SCROLL_FRAGMENT = `&${CONTAIN_SCROLL_FRAGMENT_KEY}`;
export function readHtmlRenderContentHeight(data: unknown): number | undefined {
    if (typeof data !== "object" || data === null) return undefined;
    const { jsonrpc, method, params } = data as Record<string, unknown>;
    if (jsonrpc !== "2.0" || method !== SIZE_CHANGED_METHOD) return undefined;
    const height =
        typeof params === "object" && params !== null
            ? (params as { height?: unknown }).height
            : undefined;
    return typeof height === "number" && Number.isFinite(height) && height > 0 ? height : undefined;
}

export function readHtmlRenderLinkRequest(
    data: unknown,
): { id: string | number; url: string } | undefined {
    if (typeof data !== "object" || data === null) return undefined;
    const { jsonrpc, id, method, params } = data as Record<string, unknown>;
    if (
        jsonrpc !== "2.0" ||
        method !== OPEN_LINK_METHOD ||
        (typeof id !== "string" && typeof id !== "number") ||
        typeof params !== "object" ||
        params === null
    )
        return undefined;
    const { url } = params as Record<string, unknown>;
    return typeof url === "string" && /^https?:\/\//i.test(url) ? { id, url } : undefined;
}
/** Media the backend took out of the page: a signed URL on the page's own origin. */
function isPageMedia(src: string, pageUrl: string | undefined): boolean {
    const origin = mediaReadOrigin(src);
    return origin !== null && pageUrl !== undefined && origin === mediaReadOrigin(pageUrl);
}
/** `pageUrl` (the page's own address) also allows images the backend serves apart from the page. */
export function readHtmlRenderImageRequest(
    data: unknown,
    pageUrl?: string,
): { src: string; name: string } | undefined {
    if (typeof data !== "object" || data === null) return undefined;
    const { jsonrpc, method, params } = data as Record<string, unknown>;
    if (
        jsonrpc !== "2.0" ||
        method !== OPEN_IMAGE_METHOD ||
        typeof params !== "object" ||
        params === null
    )
        return undefined;
    const { src, name } = params as Record<string, unknown>;
    if (typeof src !== "string") return undefined;
    if (!/^data:image\/[a-z0-9.+-]+[;,]/i.test(src) && !isPageMedia(src, pageUrl)) return undefined;
    const trimmed = typeof name === "string" ? name.trim() : "";
    let label = "";
    for (const segment of trimmed) {
        if (label.length + segment.length > HTML_RENDER_MAX_TITLE_LENGTH) break;
        label += segment;
    }
    return { src, name: label || "Image" };
}
export function readHtmlRenderEscape(data: unknown): boolean {
    if (typeof data !== "object" || data === null) return false;
    const { jsonrpc, method, params } = data as Record<string, unknown>;
    if (
        jsonrpc !== "2.0" ||
        method !== KEY_DOWN_METHOD ||
        typeof params !== "object" ||
        params === null
    )
        return false;
    const { key, code } = params as Record<string, unknown>;
    return typeof key === "string" && typeof code === "string" && key === "Escape";
}
export function htmlRenderResult(id: string | number): object {
    return { jsonrpc: "2.0", id, result: {} };
}
