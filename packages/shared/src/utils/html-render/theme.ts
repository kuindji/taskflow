// Ported from t3code (MIT): packages/shared/src/htmlRender.ts at 6e8a3394 (page theme and bridge helpers).
import Color from "colorjs.io";
import type { HtmlRenderFonts, HtmlRenderTheme } from "../../types/html-render";
import { DEFAULT_THEME_ID } from "../../constants";
import { bundledThemes } from "../../themes";
import { deriveTheme } from "../../themes/derive";
import { mixColors, contrastRatio } from "../../themes/color-utils";
import { HOST_CONTEXT_CHANGED_METHOD, THEME_FRAGMENT_KEY } from "./constants";
export const HTML_RENDER_DEFAULT_FONTS: HtmlRenderFonts = {
    sans: '-apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif',
    // Concrete names only: some engines alias `ui-monospace` to the proportional UI font.
    mono: '"SF Mono", "SFMono-Regular", Menlo, Consolas, "Liberation Mono", monospace',
};

/** Arial-metric substitutes keep measured wrapping close to client system fonts. */
export const HTML_RENDER_MEASURE_FONTS: HtmlRenderFonts = {
    sans: '"Liberation Sans", Arimo, Arial, Helvetica, sans-serif',
    mono: '"Liberation Mono", Cousine, Menlo, Consolas, monospace',
};

const defaultRecord =
    bundledThemes.find((theme) => theme.id === DEFAULT_THEME_ID) ?? bundledThemes[0];
const defaultVariables: Readonly<Record<string, string>> = {
    ...deriveTheme(defaultRecord.source).css,
};

function parsedColor(value: string): Color {
    // Color.js accepts a dangling slash as opaque, but CSS requires an alpha value.
    if (/\/\s*\)/.test(value)) throw new Error("Missing HTML render alpha value");
    const color = new Color(value);
    // CSS missing components render as zero, including alpha (CSS Color 4, section 4.4).
    if (color.alpha === null) color.alpha = 0;
    const valid = (candidate: Color) =>
        Number.isFinite(candidate.alpha) &&
        candidate.coords.every((channel) => channel === null || Number.isFinite(channel));
    // Color.js can return invalid channels or NaN alpha without throwing.
    if (!valid(color)) throw new Error("Unreadable HTML render colour");
    const rgb = color.to("srgb").toGamut();
    if (!valid(rgb)) throw new Error("Unreadable HTML render colour");
    return rgb;
}

/** Convert CSS Color 4 to opaque sRGB; only HTML rendering uses Color.js. */
function normalizedColor(value: string | undefined, fallback: string, background: string): string {
    let color: Color;
    try {
        color = parsedColor(value ?? fallback);
    } catch {
        color = parsedColor(fallback);
    }
    const hex =
        "#" +
        color.coords
            .map((channel) =>
                Math.round(Math.max(0, Math.min(1, channel ?? 0)) * 255)
                    .toString(16)
                    .padStart(2, "0"),
            )
            .join("");
    return mixColors(hex, background, color.alpha);
}

/** t3code's twenty-step push to 3:1 for lines against the page background. */
function graphicColorOn(color: string, background: string): string {
    if (contrastRatio(color, background) >= 3) return color;
    const target =
        contrastRatio("#ffffff", background) >= contrastRatio("#000000", background)
            ? "#ffffff"
            : "#000000";
    let mixed = color;
    for (let step = 1; step <= 20 && contrastRatio(mixed, background) < 3; step++)
        mixed = mixColors(target, color, step / 20);
    return mixed;
}

export function htmlRenderThemeFromCssVariables(
    vars: Readonly<Record<string, string>>,
    appearance: "dark" | "light",
    fonts: HtmlRenderFonts = HTML_RENDER_DEFAULT_FONTS,
): HtmlRenderTheme {
    const background = normalizedColor(
        vars["--background"],
        defaultVariables["--background"],
        defaultVariables["--background"],
    );
    const variables: Record<string, string> = { "--background": background };
    for (const [name, fallback] of Object.entries(defaultVariables)) {
        if (
            name === "--background" ||
            name.startsWith("--sidebar-") ||
            name.startsWith("--ansi-") ||
            // Optional tints of the app itself, set by some themes in terms of its other variables.
            name.startsWith("--message-") ||
            name.startsWith("--row-") ||
            ["--island-base", "--dialog-shell", "--window-shell-fullscreen"].includes(name)
        )
            continue;
        variables[name] = normalizedColor(vars[name], fallback, background);
    }
    variables["--accent"] = graphicColorOn(variables["--accent"], background);
    variables["--chart-1"] = graphicColorOn(variables["--chart-1"], background);
    const foreground = variables["--foreground"];
    const card = variables["--card"];
    const flat = contrastRatio(card, background) < 1.05;
    return {
        appearance,
        variables: {
            ...variables,
            "--accent-surface": mixColors(variables["--accent"], background, 0.15),
            "--accent-surface-foreground": foreground,
            "--destructive-surface": mixColors(variables["--destructive"], background, 0.14),
            "--warning-surface": mixColors(variables["--warning"], background, 0.14),
            "--code-background": flat ? mixColors(foreground, background, 0.06) : card,
            "--code-foreground": flat ? foreground : variables["--card-foreground"],
            "--chart-6": appearance === "light" ? "#65a30d" : "#a3e635",
            "--radius": "0.625rem",
            "--font-sans": fonts.sans,
            "--font-mono": fonts.mono,
        },
    };
}
export function htmlRenderThemeFragment(theme: HtmlRenderTheme): string {
    return `#${THEME_FRAGMENT_KEY}=${encodeURIComponent(JSON.stringify(theme))}`;
}

/** Appended after the theme fragment for a frame whose page must not scroll the host. */

export function htmlRenderThemeMessage(theme: HtmlRenderTheme) {
    return {
        jsonrpc: "2.0",
        method: HOST_CONTEXT_CHANGED_METHOD,
        params: { theme: theme.appearance, styles: { variables: theme.variables } },
    } as const;
}
