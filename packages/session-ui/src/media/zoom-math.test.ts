import { describe, expect, test } from "bun:test";
import { anchoredScroll, fitScale } from "./zoom-math";

describe("fitScale", () => {
    test("a raster image never scales above its natural size", () => {
        expect(fitScale({ width: 100, height: 50 }, { width: 1000, height: 800 }, false)).toBe(1);
    });

    test("a raster image larger than the viewport shrinks to fit its tighter side", () => {
        expect(fitScale({ width: 2000, height: 1000 }, { width: 1000, height: 800 }, false)).toBe(
            0.5,
        );
        expect(fitScale({ width: 1000, height: 1600 }, { width: 1000, height: 800 }, false)).toBe(
            0.5,
        );
    });

    test("an SVG may scale up to fill the viewport", () => {
        expect(fitScale({ width: 100, height: 50 }, { width: 1000, height: 800 }, true)).toBe(10);
    });

    test("an unknown natural size does not divide by zero", () => {
        expect(fitScale({ width: 0, height: 0 }, { width: 1000, height: 800 }, false)).toBe(1);
    });
});

describe("anchoredScroll", () => {
    test("keeps the anchor point under the cursor for a 1 → 2 zoom", () => {
        const prev = { zoom: 1, left: 0, top: 0, scrollLeft: 0, scrollTop: 0 };
        const next = { zoom: 2, left: 0, top: 0 };
        const anchor = { x: 100, y: 50 };
        const scroll = anchoredScroll(prev, next, anchor);
        expect(scroll).toEqual({ left: 100, top: 50 });
        // The content point under the cursor before and after is the same.
        expect((scroll.left + anchor.x - next.left) / next.zoom).toBe(
            (prev.scrollLeft + anchor.x - prev.left) / prev.zoom,
        );
        expect((scroll.top + anchor.y - next.top) / next.zoom).toBe(
            (prev.scrollTop + anchor.y - prev.top) / prev.zoom,
        );
    });

    test("accounts for the viewport moving while it grows", () => {
        // The centred viewport grows and its left edge moves from 300 to 100.
        const prev = { zoom: 1, left: 300, top: 200, scrollLeft: 0, scrollTop: 0 };
        const next = { zoom: 2, left: 100, top: 50 };
        const scroll = anchoredScroll(prev, next, { x: 400, y: 260 });
        expect(scroll).toEqual({ left: 200 - 300, top: 120 - 210 });
    });

    test("zooming out from a scrolled position keeps the anchor", () => {
        const prev = { zoom: 4, left: 0, top: 0, scrollLeft: 600, scrollTop: 300 };
        const next = { zoom: 2, left: 0, top: 0 };
        expect(anchoredScroll(prev, next, { x: 200, y: 100 })).toEqual({ left: 200, top: 100 });
    });
});
