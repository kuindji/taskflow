// Ported from t3code (MIT): apps/mobile/src/features/threads/HtmlRenderWebView.tsx at 6e8a3394 (htmlRenderRowHeight).
export const HTML_RENDER_HEADER_HEIGHT = 32;
export const HTML_RENDER_ROW_BOTTOM_MARGIN = 8;
export const HTML_RENDER_ROW_HORIZONTAL_PADDING = 16;

export function htmlRenderRowHeight(frameHeight: number): number {
    return HTML_RENDER_HEADER_HEIGHT + frameHeight + HTML_RENDER_ROW_BOTTOM_MARGIN;
}
