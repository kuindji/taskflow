import {
    deriveTheme,
    bundledThemes,
    htmlRenderThemeFromCssVariables,
    HTML_RENDER_DEFAULT_FONTS,
    type HtmlRenderFonts,
    type HtmlRenderTheme,
} from "@taskflow/shared";

export function htmlRenderBaselineTheme(fonts: HtmlRenderFonts = HTML_RENDER_DEFAULT_FONTS): {
    dark: HtmlRenderTheme;
    light: HtmlRenderTheme;
} {
    const dark = bundledThemes.find((t) => t.id === "ayu");
    const light = bundledThemes.find((t) => t.id === "journal-light");
    if (!dark || !light) throw new Error("Missing built-in HTML render baseline themes");
    return {
        dark: htmlRenderThemeFromCssVariables({ ...deriveTheme(dark.source).css }, "dark", fonts),
        light: htmlRenderThemeFromCssVariables(
            { ...deriveTheme(light.source).css },
            "light",
            fonts,
        ),
    };
}
