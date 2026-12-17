import { describe, expect, test } from "bun:test";

import { keyboardOverlap } from "./keyboard-overlap";

const container = { x: 360, width: 664, y: 120, height: 700 };

describe("keyboardOverlap", () => {
    test("is how far the keyboard reaches into the container", () => {
        expect(keyboardOverlap(container, { x: 0, width: 1024, top: 520 })).toBe(300);
    });
    test("is 0 when the keyboard starts below the container", () => {
        expect(
            keyboardOverlap({ ...container, height: 380 }, { x: 0, width: 1024, top: 700 }),
        ).toBe(0);
    });
    test("is 0 when the keyboard is hidden (its top is the screen height)", () => {
        expect(keyboardOverlap(container, { x: 0, width: 1024, top: 1366 })).toBe(0);
    });
    test("is 0 for a floating keyboard over the sidebar, beside the container", () => {
        expect(keyboardOverlap(container, { x: 20, width: 320, top: 200 })).toBe(0);
    });
    test("counts a floating keyboard that overlaps the container's columns", () => {
        expect(keyboardOverlap(container, { x: 500, width: 320, top: 600 })).toBe(220);
    });
});
