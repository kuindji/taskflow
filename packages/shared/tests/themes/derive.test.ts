import { describe, it, expect } from "bun:test";
import { bundledThemes } from "../../src/themes";
import { contrastRatio, isLightColor } from "../../src/themes/color-utils";
import { deriveTheme } from "../../src/themes/derive";
import { htmlRenderThemeFromCssVariables } from "../../src/utils/html-render/theme";
import type { AnsiColors, ThemeSource } from "../../src/types/theme";

const dracula: ThemeSource = {
    version: 1,
    name: "Dracula",
    origin: "bundled",
    colors: {
        foreground: "#f8f8f2",
        background: "#282a36",
        cursor: "#f8f8f2",
        cursorText: "#282a36",
        selection: "#44475a",
        selectionText: "#f8f8f2",
        ansi: {
            black: "#21222c",
            red: "#ff5555",
            green: "#50fa7b",
            yellow: "#f1fa8c",
            blue: "#bd93f9",
            magenta: "#ff79c6",
            cyan: "#8be9fd",
            white: "#f8f8f2",
            brightBlack: "#6272a4",
            brightRed: "#ff6e6e",
            brightGreen: "#69ff94",
            brightYellow: "#ffffa5",
            brightBlue: "#d6acff",
            brightMagenta: "#ff92df",
            brightCyan: "#a4ffff",
            brightWhite: "#ffffff",
        },
    },
};

describe("deriveTheme", () => {
    it("maps background and foreground directly", () => {
        const resolved = deriveTheme(dracula);
        expect(resolved.css["--background"]).toBe("#282a36");
        expect(resolved.css["--foreground"]).toBe("#f8f8f2");
    });

    it("maps card to ansi.black", () => {
        const resolved = deriveTheme(dracula);
        expect(resolved.css["--card"]).toBe("#21222c");
    });

    it("maps accent to ansi.blue", () => {
        const resolved = deriveTheme(dracula);
        expect(resolved.css["--accent"]).toBe("#bd93f9");
    });

    it("maps destructive to ansi.red", () => {
        const resolved = deriveTheme(dracula);
        expect(resolved.css["--destructive"]).toBe("#ff5555");
    });

    it("maps muted-foreground to ansi.brightBlack", () => {
        const resolved = deriveTheme(dracula);
        expect(resolved.css["--muted-foreground"]).toBe("#6272a4");
    });

    it("maps secondary-foreground to ansi.brightWhite", () => {
        const resolved = deriveTheme(dracula);
        expect(resolved.css["--secondary-foreground"]).toBe("#ffffff");
    });

    it("maps border directly to selection", () => {
        const resolved = deriveTheme(dracula);
        expect(resolved.css["--border"]).toBe("#44475a");
    });

    it("maps info to ansi.blue (same as accent)", () => {
        const resolved = deriveTheme(dracula);
        expect(resolved.css["--info"]).toBe("#bd93f9");
    });

    it("derives island-base as ansi.black with 50% opacity", () => {
        const resolved = deriveTheme(dracula);
        expect(resolved.css["--island-base"]).toBe("rgba(33, 34, 44, 0.5)");
    });

    it("maps chart colors: blue, green, yellow, red, magenta", () => {
        const resolved = deriveTheme(dracula);
        expect(resolved.css["--chart-1"]).toBe("#bd93f9");
        expect(resolved.css["--chart-2"]).toBe("#50fa7b");
        expect(resolved.css["--chart-3"]).toBe("#f1fa8c");
        expect(resolved.css["--chart-4"]).toBe("#ff5555");
        expect(resolved.css["--chart-5"]).toBe("#ff79c6");
    });

    it("produces xterm theme with all 20 colors", () => {
        const resolved = deriveTheme(dracula);
        expect(resolved.xterm.background).toBe("#21222c");
        expect(resolved.xterm.foreground).toBe("#f8f8f2");
        expect(resolved.xterm.cursor).toBe("#f8f8f2");
        expect(resolved.xterm.cursorAccent).toBe("#282a36");
        expect(resolved.xterm.red).toBe("#ff5555");
        expect(resolved.xterm.brightCyan).toBe("#a4ffff");
    });

    it("uses cursorText for xterm cursorAccent", () => {
        const resolved = deriveTheme({
            ...dracula,
            colors: {
                ...dracula.colors,
                cursorText: "#101010",
            },
        });

        expect(resolved.xterm.cursorAccent).toBe("#101010");
    });

    it("applies overrides over derived values", () => {
        const withOverrides: ThemeSource = {
            ...dracula,
            overrides: { "--border": "#999999" },
        };
        const resolved = deriveTheme(withOverrides);
        expect(resolved.css["--border"]).toBe("#999999");
    });

    it("preserves the source in resolved theme", () => {
        const resolved = deriveTheme(dracula);
        expect(resolved.source.name).toBe("Dracula");
    });
});

describe("bundled BST and Journal themes", () => {
    const HEX_6 = /^#[0-9a-fA-F]{6}$/;

    function getBundled(id: string) {
        const record = bundledThemes.find((t) => t.id === id);
        if (!record) throw new Error(`Missing bundled theme: ${id}`);
        return record;
    }

    it("includes baby-sleep, journal-dark, and journal-light with valid hex colours", () => {
        for (const id of ["baby-sleep", "journal-dark", "journal-light"]) {
            const { source } = getBundled(id);
            expect(source.version).toBe(1);
            expect(source.origin).toBe("bundled");
            for (const key of [
                "foreground",
                "background",
                "cursor",
                "cursorText",
                "selection",
                "selectionText",
            ] as const) {
                expect(HEX_6.test(source.colors[key])).toBe(true);
            }
            for (const key of Object.keys(source.colors.ansi) as (keyof AnsiColors)[]) {
                expect(HEX_6.test(source.colors.ansi[key])).toBe(true);
            }
        }
    });

    it("derives Baby Sleep surfaces, accent, and legible dark ANSI black", () => {
        const resolved = deriveTheme(getBundled("baby-sleep").source);
        expect(isLightColor(resolved.css["--background"])).toBe(false);
        expect(resolved.css["--background"]).toBe("#100d14");
        expect(resolved.css["--card"]).toBe("#211b27");
        expect(resolved.css["--accent"]).toBe("#ff9638");
        expect(resolved.css["--accent-foreground"]).toBe("#211309");
        expect(resolved.xterm.background).toBe("#211b27");
        expect(
            contrastRatio(resolved.xterm.black, resolved.xterm.background),
        ).toBeGreaterThanOrEqual(3);
    });

    it("derives Journal Dark surfaces, plum accent, and legible dark ANSI black", () => {
        const resolved = deriveTheme(getBundled("journal-dark").source);
        expect(isLightColor(resolved.css["--background"])).toBe(false);
        expect(resolved.css["--background"]).toBe("#090909");
        expect(resolved.css["--card"]).toBe("#1c1c1c");
        expect(resolved.css["--accent"]).toBe("#d97fa3");
        expect(resolved.css["--accent-foreground"]).toBe("#090909");
        expect(resolved.xterm.background).toBe("#1c1c1c");
        expect(
            contrastRatio(resolved.xterm.black, resolved.xterm.background),
        ).toBeGreaterThanOrEqual(3);
    });

    it("derives Journal Light surfaces, light shells, and legible xterm selection", () => {
        const resolved = deriveTheme(getBundled("journal-light").source);
        expect(isLightColor(resolved.css["--background"])).toBe(true);
        expect(isLightColor(resolved.css["--dialog-shell"])).toBe(true);
        expect(isLightColor(resolved.css["--window-shell-fullscreen"])).toBe(true);
        expect(resolved.css["--background"]).toBe("#f2ede8");
        expect(resolved.css["--card"]).toBe("#ffffff");
        expect(resolved.css["--accent"]).toBe("#873355");
        expect(resolved.css["--accent-foreground"]).toBe("#fcf4e6");
        expect(resolved.xterm.background).toBe("#ffffff");
        expect(resolved.xterm.selectionBackground).toBe("#e1d9d3");
        for (const color of [
            resolved.xterm.foreground,
            resolved.xterm.red,
            resolved.xterm.green,
            resolved.xterm.yellow,
            resolved.xterm.blue,
            resolved.xterm.magenta,
            resolved.xterm.cyan,
        ]) {
            expect(contrastRatio(color, resolved.xterm.selectionBackground)).toBeGreaterThanOrEqual(
                4.5,
            );
        }
    });

    it("keeps Baby Sleep, Journal Dark, and Journal Light borders subtle like Iceberg and Rosé Pine", () => {
        for (const id of ["baby-sleep", "journal-dark", "journal-light"]) {
            const { css } = deriveTheme(getBundled(id).source);
            const borderOnBg = contrastRatio(css["--border"], css["--background"]);
            const borderOnCard = contrastRatio(css["--border"], css["--card"]);
            expect(borderOnBg).toBeGreaterThanOrEqual(1.15);
            expect(borderOnBg).toBeLessThanOrEqual(1.45);
            expect(borderOnCard).toBeGreaterThanOrEqual(1.15);
            expect(borderOnCard).toBeLessThanOrEqual(1.45);
            expect(css["--input"]).toBe(css["--border"]);
            expect(css["--sidebar-border"]).toBe(css["--border"]);
        }
    });

    it("resolves a readable destructive foreground for every bundled theme", () => {
        for (const { source } of bundledThemes) {
            const { css } = deriveTheme(source);
            expect(
                contrastRatio(css["--destructive-foreground"], css["--destructive"]),
            ).toBeGreaterThanOrEqual(4.5);
        }
    });

    it("recomputes destructive foreground when --destructive is overridden without a foreground override", () => {
        const gruvbox = getBundled("gruvbox-dark").source;
        const resolved = deriveTheme({
            ...gruvbox,
            overrides: { "--destructive": "#f38ba8" },
        });
        expect(
            contrastRatio(resolved.css["--destructive-foreground"], resolved.css["--destructive"]),
        ).toBeGreaterThanOrEqual(4.5);
    });
});

describe("tints only some themes set", () => {
    const TINTS = [
        "--message-fill",
        "--message-border",
        "--row-selected",
        "--row-hover",
        "--row-ring",
    ] as const;

    it("Baby Sleep sets neutral ones", () => {
        const babySleep = bundledThemes.find((theme) => theme.source.name === "Baby Sleep");
        if (!babySleep) throw new Error("Baby Sleep missing");
        const { css } = deriveTheme(babySleep.source);
        expect(TINTS.map((name) => css[name])).toEqual([
            "color-mix(in srgb, var(--foreground) 9%, var(--card))",
            "transparent",
            "color-mix(in srgb, var(--foreground) 10%, transparent)",
            "color-mix(in srgb, var(--foreground) 5%, transparent)",
            "color-mix(in srgb, var(--foreground) 14%, transparent)",
        ]);
    });

    it("no other bundled theme has them, so each use keeps its own colour", () => {
        for (const { source } of bundledThemes) {
            if (source.name === "Baby Sleep") continue;
            const { css } = deriveTheme(source);
            expect(TINTS.filter((name) => name in css)).toEqual([]);
        }
    });

    it("pages in the chat don't get them", () => {
        for (const { source } of bundledThemes) {
            const { variables } = htmlRenderThemeFromCssVariables(
                { ...deriveTheme(source).css },
                "dark",
            );
            expect(TINTS.filter((name) => name in variables)).toEqual([]);
        }
    });
});
