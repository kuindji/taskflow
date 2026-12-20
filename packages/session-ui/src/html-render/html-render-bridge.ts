// Ported from t3code (MIT): apps/web/src/components/files/BrowserDocumentFrame.tsx at 6e8a3394 (HTML render iframe message bridge).
import {
    htmlRenderResult,
    readHtmlRenderContentHeight,
    readHtmlRenderEscape,
    readHtmlRenderImageRequest,
    readHtmlRenderLinkRequest,
} from "@taskflow/shared";

export type HtmlRenderBridgeAction =
    | { kind: "height"; height: number }
    | { kind: "open-link"; url: string; reply: object }
    | { kind: "open-image"; src: string; name: string }
    | { kind: "escape" }
    | { kind: "ignore" };

export function htmlRenderBridgeAction(
    data: unknown,
    ctx: {
        fromFrame: boolean;
        frameFocused: boolean;
        userActivated: boolean;
        imageOpen: boolean;
    },
): HtmlRenderBridgeAction {
    if (!ctx.fromFrame) return { kind: "ignore" };
    const height = readHtmlRenderContentHeight(data);
    if (height !== undefined) return { kind: "height", height };
    if (!ctx.frameFocused) return { kind: "ignore" };
    if (readHtmlRenderEscape(data)) {
        return ctx.imageOpen ? { kind: "ignore" } : { kind: "escape" };
    }
    if (!ctx.userActivated) return { kind: "ignore" };
    const linkRequest = readHtmlRenderLinkRequest(data);
    if (linkRequest !== undefined) {
        return {
            kind: "open-link",
            url: linkRequest.url,
            reply: htmlRenderResult(linkRequest.id),
        };
    }
    const imageRequest = readHtmlRenderImageRequest(data);
    if (imageRequest !== undefined) {
        return { kind: "open-image", src: imageRequest.src, name: imageRequest.name };
    }
    return { kind: "ignore" };
}
