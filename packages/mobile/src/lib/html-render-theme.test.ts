import { describe, expect, test } from "bun:test";
import {
    bundledThemes,
    deriveTheme,
    HTML_RENDER_DEFAULT_FONTS,
    HTML_RENDER_THEME_GUIDE,
    type AnsiColors,
    type ThemeSource,
} from "@taskflow/shared";

import { mobileHtmlRenderTheme } from "./html-render-theme";

function bundled(id: string): ThemeSource {
    const record = bundledThemes.find((theme) => theme.id === id);
    if (!record) throw new Error(`no bundled theme ${id}`);
    return record.source;
}

function ansiOf(color: string): AnsiColors {
    return {
        black: color,
        red: color,
        green: color,
        yellow: color,
        blue: color,
        magenta: color,
        cyan: color,
        white: color,
        brightBlack: color,
        brightRed: color,
        brightGreen: color,
        brightYellow: color,
        brightBlue: color,
        brightMagenta: color,
        brightCyan: color,
        brightWhite: color,
    };
}

describe("mobileHtmlRenderTheme", () => {
    test("maps a dark source to dark appearance with every guide variable and default fonts", () => {
        const source = bundled("catppuccin-mocha");
        const css = deriveTheme(source).css;
        const theme = mobileHtmlRenderTheme(css);

        expect(theme.appearance).toBe("dark");
        expect(theme.variables["--background"]).toBe(source.colors.background);
        expect(theme.variables["--font-sans"]).toBe(HTML_RENDER_DEFAULT_FONTS.sans);
        expect(theme.variables["--font-mono"]).toBe(HTML_RENDER_DEFAULT_FONTS.mono);

        const guideTokens = HTML_RENDER_THEME_GUIDE.match(/--[a-z0-9-]+/g) ?? [];
        const expectedTokens = [
            ...new Set([
                ...guideTokens,
                "--muted-foreground",
                "--card-foreground",
                "--popover-foreground",
                "--secondary-foreground",
                "--primary-foreground",
                "--accent-foreground",
                "--accent-surface",
                "--accent-surface-foreground",
                "--destructive-foreground",
                "--destructive-surface",
                "--warning-foreground",
                "--warning-surface",
                "--success-foreground",
                "--info-foreground",
                "--code-foreground",
                "--chart-1",
                "--chart-2",
                "--chart-3",
                "--chart-4",
                "--chart-5",
                "--chart-6",
            ]),
        ];
        for (const token of expectedTokens) {
            expect(theme.variables[token], token).toBeDefined();
            expect(theme.variables[token]?.length, token).toBeGreaterThan(0);
        }
    });

    test("preserves machine overrides such as --chart-1", () => {
        const source: ThemeSource = {
            ...bundled("catppuccin-mocha"),
            overrides: { "--chart-1": "#ff00aa" },
        };
        const theme = mobileHtmlRenderTheme(deriveTheme(source).css);
        expect(theme.variables["--chart-1"]).toBe("#ff00aa");
    });

    test("classifies #808080 background as light, matching desktop isLightColor", () => {
        const source: ThemeSource = {
            version: 1,
            name: "Mid Grey",
            origin: "imported",
            colors: {
                background: "#808080",
                foreground: "#111111",
                cursor: "#111111",
                cursorText: "#808080",
                selection: "#666666",
                selectionText: "#111111",
                ansi: ansiOf("#333333"),
            },
        };
        const theme = mobileHtmlRenderTheme(deriveTheme(source).css);
        expect(theme.appearance).toBe("light");
    });
});
