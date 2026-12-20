// Ported from t3code (MIT): apps/mobile/src/lib/htmlRenderTheme.ts at 6e8a3394 (mobileHtmlRenderTheme).
import {
    HTML_RENDER_DEFAULT_FONTS,
    htmlRenderThemeFromCssVariables,
    isLightColor,
    type CssVariables,
    type HtmlRenderTheme,
} from "@taskflow/shared";

/** WebViews cannot load bundled app fonts; use system stacks and desktop's polarity rule. */
export function mobileHtmlRenderTheme(css: CssVariables): HtmlRenderTheme {
    const appearance = isLightColor(css["--background"]) ? "light" : "dark";
    return htmlRenderThemeFromCssVariables({ ...css }, appearance, HTML_RENDER_DEFAULT_FONTS);
}
