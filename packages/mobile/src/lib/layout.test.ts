import { describe, expect, test } from "bun:test";

import {
    clampSidebarWidth,
    DEFAULT_SIDEBAR_WIDTH,
    isRegularWidth,
    MAX_SIDEBAR_WIDTH,
    MIN_SIDEBAR_WIDTH,
    MIN_WORKSPACE_PANE_WIDTH,
    REGULAR_WIDTH_MIN,
    sidebarWidthBounds,
} from "./layout";

describe("layout", () => {
    test("uses 700 pt breakpoint", () => {
        expect(REGULAR_WIDTH_MIN).toBe(700);
        expect(isRegularWidth(699)).toBe(false);
        expect(isRegularWidth(700)).toBe(true);
    });

    test("clamps sidebar width between min, max, and remaining workspace room", () => {
        expect(sidebarWidthBounds(1366)).toEqual({
            min: MIN_SIDEBAR_WIDTH,
            max: MAX_SIDEBAR_WIDTH,
        });
        expect(sidebarWidthBounds(700)).toEqual({
            min: MIN_SIDEBAR_WIDTH,
            max: 700 - MIN_WORKSPACE_PANE_WIDTH,
        });
        expect(clampSidebarWidth(100, 1024)).toBe(MIN_SIDEBAR_WIDTH);
        expect(clampSidebarWidth(900, 1024)).toBe(MAX_SIDEBAR_WIDTH);
        expect(clampSidebarWidth(440, 768)).toBe(768 - MIN_WORKSPACE_PANE_WIDTH);
        expect(clampSidebarWidth(410.4, 1024)).toBe(410);
        expect(clampSidebarWidth(Number.NaN, 1024)).toBe(DEFAULT_SIDEBAR_WIDTH);
    });
});
