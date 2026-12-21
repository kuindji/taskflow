import { describe, expect, test } from "bun:test";
import { bundledThemes } from "./index";
import { contrastRatio, isLightColor, mixColors } from "./color-utils";
import { deriveTheme } from "./derive";
import type { ThemeSource } from "../types/theme";

const ANSI_KEYS = [
    "--ansi-red",
    "--ansi-green",
    "--ansi-yellow",
    "--ansi-blue",
    "--ansi-magenta",
    "--ansi-cyan",
    "--ansi-accent",
] as const;

describe("deriveTheme ANSI chat tokens", () => {
    for (const { id, source } of bundledThemes) {
        test(`${id} meets 4.5:1 across ANSI chat tokens, comments, and balloons`, () => {
            const { css } = deriveTheme(source);
            const bg = css["--background"];
            const card = css["--card"];
            const fg = css["--foreground"];
            const liftedCard = mixColors(fg, card, 0.04);

            for (const key of ANSI_KEYS) {
                const color = css[key];
                expect(contrastRatio(color, bg)).toBeGreaterThanOrEqual(4.5);
                expect(contrastRatio(color, card)).toBeGreaterThanOrEqual(4.5);
                expect(contrastRatio(color, liftedCard)).toBeGreaterThanOrEqual(4.5);
                expect(contrastRatio(color, mixColors(color, card, 0.14))).toBeGreaterThanOrEqual(
                    4.5,
                );
            }

            // Inline code mixes cyan over card (12% <= 14% badge tint).
            const inlineCodeBg = mixColors(css["--ansi-cyan"], card, 0.12);
            expect(contrastRatio(css["--ansi-cyan"], inlineCodeBg)).toBeGreaterThanOrEqual(4.5);

            // Code comments meet 4.5:1 on background, card, and lifted code blocks.
            expect(contrastRatio(css["--ansi-comment"], bg)).toBeGreaterThanOrEqual(4.5);
            expect(contrastRatio(css["--ansi-comment"], card)).toBeGreaterThanOrEqual(4.5);
            expect(contrastRatio(css["--ansi-comment"], liftedCard)).toBeGreaterThanOrEqual(4.5);

            // Success and destructive button fills stay legible.
            expect(
                contrastRatio(css["--success-foreground"], css["--success"]),
            ).toBeGreaterThanOrEqual(4.5);
            expect(
                contrastRatio(css["--destructive-foreground"], css["--destructive"]),
            ).toBeGreaterThanOrEqual(4.5);

            // User balloon mixes accent over card (desktop) and background (mobile).
            expect(
                contrastRatio(fg, mixColors(css["--accent"], card, 0.13)),
            ).toBeGreaterThanOrEqual(4.5);
            expect(contrastRatio(fg, mixColors(css["--accent"], bg, 0.13))).toBeGreaterThanOrEqual(
                4.5,
            );
        });
    }

    test("imported light theme with black ansi.black keeps legible balloon and ANSI tokens", () => {
        const importedLight: ThemeSource = {
            version: 1,
            name: "Imported Light",
            origin: "imported",
            colors: {
                background: "#fafafa",
                foreground: "#222222",
                cursor: "#222222",
                cursorText: "#fafafa",
                selection: "#e0e0e0",
                selectionText: "#222222",
                ansi: {
                    black: "#000000",
                    red: "#d32f2f",
                    green: "#388e3c",
                    yellow: "#fbc02d",
                    blue: "#1976d2",
                    magenta: "#8e24aa",
                    cyan: "#0097a7",
                    white: "#757575",
                    brightBlack: "#9e9e9e",
                    brightRed: "#e57373",
                    brightGreen: "#81c784",
                    brightYellow: "#fff176",
                    brightBlue: "#64b5f6",
                    brightMagenta: "#ba68c8",
                    brightCyan: "#4dd0e1",
                    brightWhite: "#424242",
                },
            },
        };
        const { css } = deriveTheme(importedLight);
        expect(isLightColor(css["--background"])).toBe(true);
        expect(isLightColor(css["--card"])).toBe(true);
        expect(contrastRatio(css["--foreground"], css["--card"])).toBeGreaterThanOrEqual(4.5);
        const balloonBg = mixColors(css["--accent"], css["--card"], 0.13);
        expect(contrastRatio(css["--foreground"], balloonBg)).toBeGreaterThanOrEqual(4.5);
        for (const key of ANSI_KEYS) {
            expect(contrastRatio(css[key], css["--background"])).toBeGreaterThanOrEqual(4.5);
            expect(contrastRatio(css[key], css["--card"])).toBeGreaterThanOrEqual(4.5);
        }
        expect(contrastRatio(css["--ansi-comment"], css["--card"])).toBeGreaterThanOrEqual(4.5);
    });
});
