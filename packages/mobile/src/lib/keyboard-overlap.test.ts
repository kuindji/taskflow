import { describe, expect, test } from "bun:test";

import { keyboardOverlap } from "./keyboard-overlap";

const SCREEN = 1366;
const container = { x: 360, width: 664, y: 120, height: 700 };
const docked = { x: 0, width: 1024, top: 1000, height: 366 };

describe("keyboardOverlap", () => {
    test("is how far the docked keyboard reaches into the container", () => {
        expect(keyboardOverlap(container, { ...docked, top: 520, height: 846 }, SCREEN)).toBe(300);
    });
    test("is 0 when the keyboard starts below the container", () => {
        expect(keyboardOverlap({ ...container, height: 380 }, docked, SCREEN)).toBe(0);
    });
    test("is 0 when the keyboard is hidden (its top is the screen height)", () => {
        expect(keyboardOverlap(container, { ...docked, top: SCREEN, height: 0 }, SCREEN)).toBe(0);
    });
    test("is 0 for a docked keyboard beside the container", () => {
        expect(keyboardOverlap(container, { ...docked, x: 20, width: 320, top: 520 }, SCREEN)).toBe(
            0,
        );
    });
    test("is 0 for a floating keyboard, even near the top of the pane", () => {
        expect(
            keyboardOverlap(container, { x: 500, width: 320, top: 160, height: 280 }, SCREEN),
        ).toBe(0);
    });
});
