import { describe, expect, test } from "bun:test";

import { keyboardOverlap } from "./keyboard-overlap";

describe("keyboardOverlap", () => {
    test("is how far the keyboard reaches into the container", () => {
        expect(keyboardOverlap({ y: 120, height: 700 }, 520)).toBe(300);
    });
    test("is 0 when the keyboard starts below the container", () => {
        expect(keyboardOverlap({ y: 0, height: 500 }, 700)).toBe(0);
    });
    test("is 0 when the keyboard is hidden (its top is the screen height)", () => {
        expect(keyboardOverlap({ y: 100, height: 700 }, 874)).toBe(0);
    });
});
