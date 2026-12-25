import { expect, test } from "bun:test";
import {
    bundledThemes,
    chatTileOpacity,
    contrastRatio,
    deriveTheme,
    mixColors,
} from "@taskflow/shared";
import { deriveUiColors } from "./theme-colors";

const themes = bundledThemes.map(({ id, source }) => ({
    id,
    source,
    css: deriveTheme(source).css,
}));

function lowest(color: string, surfaces: string[]): number {
    return Math.min(...surfaces.map((surface) => contrastRatio(color, surface)));
}

test.each(themes)("$id: delete text is readable on its tint, on card and background", ({ css }) => {
    const text = deriveUiColors(css)["--destructive-text"];
    const surfaces = [css["--card"], css["--background"]].flatMap((base) => [
        base,
        mixColors(css["--destructive"], base, 0.1),
        mixColors(css["--destructive"], base, 0.14),
    ]);
    expect(lowest(text, surfaces)).toBeGreaterThanOrEqual(4.5);
});

test.each(themes)("$id: main button text is readable, hovered too", ({ css }) => {
    const text = deriveUiColors(css)["--accent-button-foreground"];
    const surfaces = [css["--accent"], mixColors(css["--foreground"], css["--accent"], 0.1)];
    expect(lowest(text, surfaces)).toBeGreaterThanOrEqual(4.5);
});

test.each(themes)("$id: text stays readable on the neutral highlights", ({ css }) => {
    const fg = css["--foreground"];
    const surfaces = [css["--card"], css["--background"]].flatMap((base) => [
        mixColors(fg, base, 0.08),
        mixColors(fg, base, 0.13),
    ]);
    expect(lowest(fg, surfaces)).toBeGreaterThanOrEqual(4.5);
});

test("themes whose button text is already readable keep it", () => {
    const kept = themes.filter(({ source }) => /^(Baby Sleep|Journal Light)$/i.test(source.name));
    expect(kept).toHaveLength(2);
    for (const { css } of kept) {
        expect(deriveUiColors(css)["--accent-button-foreground"]).toBe(css["--accent-foreground"]);
    }
});

test("colours that can't be read fall back to the theme's own", () => {
    const [{ source }] = bundledThemes;
    const css = deriveTheme({
        ...source,
        overrides: { "--accent": "hsl(210 60% 50%)", "--card": "oklch(0.2 0 0)" },
    }).css;
    expect(deriveUiColors(css)).toEqual({
        "--destructive-text": css["--destructive"],
        "--accent-button-foreground": css["--accent-foreground"],
        "--chat-tile-opacity": "0",
    });
});

test.each(themes)("$id: the chat tile is as strong as its accent needs on the chat", ({ css }) => {
    const opacity = chatTileOpacity(css["--accent"], css["--card"]);
    expect(opacity).toBeGreaterThan(0);
    expect(deriveUiColors(css)["--chat-tile-opacity"]).toBe(String(opacity));
});
