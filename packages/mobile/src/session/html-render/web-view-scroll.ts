// Ported from t3code (MIT): apps/mobile/src/features/threads/HtmlRenderWebView.tsx at 6e8a3394 (WebView scroll and gesture rules).
export interface PageOverflow {
    x: boolean;
    y: boolean;
}

export function webViewScrollProps(
    nested: boolean,
    overflow: PageOverflow,
): {
    scrollEnabled: boolean;
    nestedScrollEnabled: boolean;
    bounces: boolean;
    showsVerticalScrollIndicator: boolean;
    showsHorizontalScrollIndicator: boolean;
} {
    return {
        scrollEnabled: !nested || overflow.x || overflow.y,
        nestedScrollEnabled: nested && overflow.y,
        bounces: !nested,
        showsVerticalScrollIndicator: !nested,
        showsHorizontalScrollIndicator: !nested,
    };
}
