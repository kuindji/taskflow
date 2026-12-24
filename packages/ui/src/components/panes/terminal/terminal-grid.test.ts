import { describe, expect, it } from "bun:test";
import { createTerminalSizing } from "./terminal-grid";

const big = { cols: 180, rows: 50 };
const narrow = { cols: 54, rows: 40 };

describe("terminal sizing", () => {
    it("draws the shared grid and remembers the pane's own size", () => {
        const sizing = createTerminalSizing();
        expect(sizing.draw()).toBeNull();
        sizing.setOwn(big);
        sizing.setShared(narrow);
        expect(sizing.draw()).toEqual(narrow);
        expect(sizing.own()).toEqual(big);
        expect(sizing.limited()).toBe(true);
    });
    it("a pane that shrinks waits for the shared grid", () => {
        const sizing = createTerminalSizing();
        sizing.setOwn(big);
        sizing.setShared(narrow);
        sizing.setOwn({ cols: 40, rows: 50 });
        expect(sizing.draw()).toEqual(narrow);
        expect(sizing.own()).toEqual({ cols: 40, rows: 50 });
        sizing.setShared({ cols: 40, rows: 40 });
        expect(sizing.draw()).toEqual({ cols: 40, rows: 40 });
    });
    it("without a shared grid the pane's size is drawn", () => {
        const sizing = createTerminalSizing();
        sizing.setOwn(big);
        sizing.setShared(narrow);
        sizing.setShared(null);
        expect(sizing.draw()).toEqual(big);
        expect(sizing.limited()).toBe(false);
    });
    it("is limited when either axis is smaller, not when the grid is larger", () => {
        const sizing = createTerminalSizing();
        sizing.setOwn(big);
        for (const [shared, limited] of [
            [{ cols: 180, rows: 40 }, true],
            [{ cols: 54, rows: 50 }, true],
            [{ cols: 180, rows: 50 }, false],
            [{ cols: 200, rows: 60 }, false],
        ] as const) {
            sizing.setShared(shared);
            expect(sizing.limited()).toBe(limited);
        }
    });
    it("tells its listeners about changes until they leave", () => {
        const sizing = createTerminalSizing();
        let calls = 0;
        const leave = sizing.subscribe(() => void calls++);
        sizing.setOwn(big);
        sizing.setOwn({ ...big });
        sizing.setShared(narrow);
        expect(calls).toBe(2);
        leave();
        sizing.setShared(null);
        expect(calls).toBe(2);
    });
});
