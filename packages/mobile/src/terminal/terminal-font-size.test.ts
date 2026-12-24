import { describe, expect, test } from "bun:test";

import { createTerminalFontSize } from "./terminal-font-size";

function setup(stored: Promise<number>) {
    const saved: number[] = [];
    const sizes = createTerminalFontSize({
        load: () => stored,
        save: (size) => {
            saved.push(size);
            return Promise.resolve();
        },
    });
    return { sizes, saved };
}

describe("terminal font size", () => {
    test("is unknown until it is loaded, so no terminal is measured at the wrong one", async () => {
        const { sizes } = setup(Promise.resolve(15));
        let told = 0;
        sizes.subscribe(() => (told += 1));
        expect(sizes.get()).toBeNull();
        await sizes.load();
        expect(sizes.get()).toBe(15);
        expect(told).toBe(1);
        await sizes.load();
        expect(told).toBe(1);
    });

    test("falls back to 12 when it can't be read", async () => {
        const { sizes } = setup(Promise.reject(new Error("locked")));
        await sizes.load();
        expect(sizes.get()).toBe(12);
    });

    test("steps by one, saves, and stops at 8 and 20", async () => {
        const { sizes, saved } = setup(Promise.resolve(19));
        await sizes.load();
        expect(sizes.canStep(1)).toBe(true);
        sizes.step(1);
        expect(sizes.get()).toBe(20);
        expect(sizes.canStep(1)).toBe(false);
        sizes.step(1);
        expect(saved).toEqual([20]);
        for (let i = 0; i < 20; i += 1) sizes.step(-1);
        expect(sizes.get()).toBe(8);
        expect(sizes.canStep(-1)).toBe(false);
        expect(sizes.canStep(1)).toBe(true);
    });
});
