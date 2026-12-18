import { describe, expect, test } from "bun:test";
import { fitImageBox, loneImageFrameSize } from "./lone-image-frame";

describe("loneImageFrameSize", () => {
    test("a tall image is capped at 192 high and keeps its shape", () => {
        expect(loneImageFrameSize({ width: 600, height: 1200 })).toEqual({
            width: 96,
            height: 192,
        });
    });

    test("a wide image is capped at 192 high", () => {
        expect(loneImageFrameSize({ width: 1920, height: 960 })).toEqual({
            width: 384,
            height: 192,
        });
    });

    test("a tiny image is never upscaled", () => {
        expect(loneImageFrameSize({ width: 16, height: 10 })).toEqual({ width: 16, height: 10 });
    });

    test("a very thin image keeps a 24 wide sliver", () => {
        expect(loneImageFrameSize({ width: 40, height: 4000 })).toEqual({
            width: 24,
            height: 192,
        });
    });

    test("an unknown size is a 192 square", () => {
        expect(loneImageFrameSize(null)).toEqual({ width: 192, height: 192 });
        expect(loneImageFrameSize({ width: 0, height: 0 })).toEqual({ width: 192, height: 192 });
    });

    test("honors a custom max height", () => {
        expect(loneImageFrameSize({ width: 400, height: 400 }, 100)).toEqual({
            width: 100,
            height: 100,
        });
        expect(loneImageFrameSize(null, 100)).toEqual({ width: 100, height: 100 });
    });
});

describe("fitImageBox", () => {
    test("never upscales", () => {
        expect(fitImageBox({ width: 100, height: 50 }, 1000)).toEqual({ width: 100, height: 50 });
    });

    test("fits the available width", () => {
        expect(fitImageBox({ width: 400, height: 200 }, 200)).toEqual({ width: 200, height: 100 });
    });

    test("caps both sides at max", () => {
        expect(fitImageBox({ width: 2000, height: 1000 }, 1000)).toEqual({
            width: 480,
            height: 240,
        });
        expect(fitImageBox({ width: 1000, height: 2000 }, 1000)).toEqual({
            width: 240,
            height: 480,
        });
        expect(fitImageBox({ width: 1000, height: 1000 }, 1000, 300)).toEqual({
            width: 300,
            height: 300,
        });
    });

    test("an unknown size is a square that fits", () => {
        expect(fitImageBox(null, 200)).toEqual({ width: 200, height: 200 });
        expect(fitImageBox(null, 1000)).toEqual({ width: 480, height: 480 });
    });
});
