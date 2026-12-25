import { describe, it, expect } from "bun:test";
import { bundledThemes } from "../../src/themes";
import { deriveTheme } from "../../src/themes/derive";
import {
    chatTileOpacity,
    contrastRatio,
    hexToRgba,
    isLightColor,
    lighten,
    mixColors,
    parseCssColor,
} from "../../src/themes/color-utils";

describe("lighten", () => {
    it("lightens a dark color by 10%", () => {
        const result = lighten("#44475a", 0.1);
        // Each channel increases by (255 - channel) * 0.1
        // R: 68 + (255-68)*0.1 = 68 + 18.7 = 87 → #57
        // G: 71 + (255-71)*0.1 = 71 + 18.4 = 89 → #59
        // B: 90 + (255-90)*0.1 = 90 + 16.5 = 107 → #6b
        expect(result).toBe("#57596b");
    });

    it("does not exceed #ffffff", () => {
        expect(lighten("#ffffff", 0.5)).toBe("#ffffff");
    });

    it("lightens black", () => {
        expect(lighten("#000000", 0.5)).toBe("#808080");
    });
});

describe("hexToRgba", () => {
    it("converts hex to rgba string", () => {
        expect(hexToRgba("#1e1e2e", 0.5)).toBe("rgba(30, 30, 46, 0.5)");
    });

    it("handles full opacity", () => {
        expect(hexToRgba("#ff0000", 1)).toBe("rgba(255, 0, 0, 1)");
    });
});

describe("mixColors", () => {
    it("takes `amount` of the first colour", () => {
        expect(mixColors("#ff0000", "#0000ff", 0.25)).toBe("#4000bf");
    });

    it("returns the first colour at amount 1", () => {
        expect(mixColors("#000000", "#ffffff", 1)).toBe("#000000");
    });

    it("reads rgb() inputs", () => {
        expect(mixColors("rgb(255, 255, 255)", "#000000", 0.5)).toBe("#808080");
    });
});

describe("contrastRatio", () => {
    it("is 21 for black on white", () => {
        expect(Math.round(contrastRatio("#000000", "#ffffff"))).toBe(21);
    });

    it("is 1 for a colour on itself", () => {
        expect(contrastRatio("#7f3a21", "#7f3a21")).toBe(1);
    });
});

describe("parseCssColor", () => {
    it("parses hex forms", () => {
        expect(parseCssColor("#abc")).toEqual({ r: 170, g: 187, b: 204, a: 1 });
        expect(parseCssColor("#aabbcc")).toEqual({ r: 170, g: 187, b: 204, a: 1 });
        expect(parseCssColor("#aabbcc80")).toEqual({ r: 170, g: 187, b: 204, a: 128 / 255 });
    });

    it("parses rgb() and rgba() in comma and space syntax", () => {
        expect(parseCssColor("rgb(250, 250, 250)")).toEqual({ r: 250, g: 250, b: 250, a: 1 });
        expect(parseCssColor("rgba(0,0,0,0.5)")).toEqual({ r: 0, g: 0, b: 0, a: 0.5 });
        expect(parseCssColor("rgb(250 250 250 / 50%)")).toEqual({ r: 250, g: 250, b: 250, a: 0.5 });
    });

    it("reads arguments split over lines", () => {
        expect(parseCssColor("rgb(\n  255 255 255 / 50%\n)")).toEqual(
            parseCssColor("rgb(255 255 255 / 50%)"),
        );
    });

    it("clamps channels outside 0-255", () => {
        expect(parseCssColor("rgb(34 53 -2)")).toEqual({ r: 34, g: 53, b: 0, a: 1 });
        expect(parseCssColor("rgb(300, 0, 0)")).toEqual({ r: 255, g: 0, b: 0, a: 1 });
    });

    it("reads signed and leading-dot numbers", () => {
        expect(parseCssColor("rgba(255,255,255,+.08)")).toEqual({
            r: 255,
            g: 255,
            b: 255,
            a: 0.08,
        });
        expect(parseCssColor("rgb(.5% 50% 0%)")?.g).toBe(127.5);
        expect(parseCssColor("rgba(255 255 255 / 8e-2)")).toEqual(
            parseCssColor("rgba(255 255 255 / .08)"),
        );
    });

    it("scales percentage channels", () => {
        expect(parseCssColor("rgb(100% 0% 50%)")).toEqual({ r: 255, g: 0, b: 127.5, a: 1 });
        expect(parseCssColor("rgba(100%, 0%, 0%, 0.5)")).toEqual({ r: 255, g: 0, b: 0, a: 0.5 });
    });

    it("gives null for anything else", () => {
        expect(parseCssColor("oklch(0.7 0.1 200)")).toBeNull();
        expect(parseCssColor("var(--x)")).toBeNull();
        expect(parseCssColor("")).toBeNull();
        expect(parseCssColor("#ggg")).toBeNull();
        expect(parseCssColor("rgb(1, 2)")).toBeNull();
    });
});

describe("isLightColor", () => {
    it("identifies light backgrounds", () => {
        expect(isLightColor("#ffffff")).toBe(true);
        expect(isLightColor("#f2ede8")).toBe(true);
        expect(isLightColor("rgb(242, 237, 232)")).toBe(true);
    });

    it("identifies dark backgrounds", () => {
        expect(isLightColor("#000000")).toBe(false);
        expect(isLightColor("#100d14")).toBe(false);
        expect(isLightColor("#090909")).toBe(false);
        expect(isLightColor("#1e1e2e")).toBe(false);
    });

    it("falls back to dark for unreadable values", () => {
        expect(isLightColor("")).toBe(false);
        expect(isLightColor("var(--background)")).toBe(false);
    });
});

describe("chatTileOpacity", () => {
    it.each(bundledThemes)("$id: the tile stays very faint", ({ source }) => {
        const { css } = deriveTheme(source);
        const opacity = chatTileOpacity(css["--accent"], css["--card"]);
        expect(opacity).toBeGreaterThan(0.025);
        expect(opacity).toBeLessThan(0.07);
    });

    it("gives Baby Sleep the strength the owner approved, on desktop and on the phone", () => {
        expect(chatTileOpacity("#ff9638", "#211b27")).toBeCloseTo(0.04, 2);
        expect(chatTileOpacity("#ff9638", "#100d14")).toBeCloseTo(0.051, 2);
    });

    it("stops at the cap when the ink is close to the surface", () => {
        expect(chatTileOpacity("#222222", "#202020")).toBe(0.08);
    });

    it("gives no tile for a colour it can't read", () => {
        expect(chatTileOpacity("color-mix(in srgb, red, blue)", "#000000")).toBe(0);
        expect(chatTileOpacity("#ffffff", "var(--card)")).toBe(0);
    });
});
