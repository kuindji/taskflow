import { describe, expect, test } from "bun:test";

import { isRegularWidth, REGULAR_WIDTH_MIN } from "./layout";

describe("layout", () => {
    test("uses 700 pt breakpoint", () => {
        expect(REGULAR_WIDTH_MIN).toBe(700);
        expect(isRegularWidth(699)).toBe(false);
        expect(isRegularWidth(700)).toBe(true);
    });
});
