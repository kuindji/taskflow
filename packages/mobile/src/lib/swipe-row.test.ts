import { describe, expect, test } from "bun:test";

import { claimsSwipe, createSwipeGroup, settlesOpen } from "./swipe-row";

describe("claimsSwipe", () => {
    test("leaves a vertical drag with some sideways drift to the list", () => {
        expect(claimsSwipe(-15, 60)).toBe(false);
        expect(claimsSwipe(-15, 8)).toBe(false);
    });

    test("claims a leftward drag, once it is clearly one", () => {
        expect(claimsSwipe(-20, 3)).toBe(true);
        expect(claimsSwipe(-12, 0)).toBe(false);
        expect(claimsSwipe(20, 3)).toBe(false);
    });
});

describe("settlesOpen", () => {
    test("opens past half the button's width", () => {
        expect(settlesOpen(-45, 0)).toBe(true);
        expect(settlesOpen(-40, 0)).toBe(false);
    });

    test("a fling decides before the distance does", () => {
        expect(settlesOpen(-20, -0.8)).toBe(true);
        expect(settlesOpen(-60, 0.8)).toBe(false);
    });
});

describe("createSwipeGroup", () => {
    function row() {
        let closed = 0;
        return {
            close: () => {
                closed += 1;
            },
            closed: () => closed,
        };
    }

    test("opening a row closes the one that was open", () => {
        const group = createSwipeGroup();
        const [first, second] = [row(), row()];
        group.opened(first.close);
        group.opened(first.close);
        expect(first.closed()).toBe(0);
        group.opened(second.close);
        expect([first.closed(), second.closed()]).toEqual([1, 0]);
    });

    test("closes the open row once, and none after it closed itself", () => {
        const group = createSwipeGroup();
        const only = row();
        group.close();
        group.opened(only.close);
        group.close();
        group.close();
        expect(only.closed()).toBe(1);
        group.opened(only.close);
        group.closed(only.close);
        group.close();
        expect(only.closed()).toBe(1);
    });

    test("a touch closes the open row unless it is on that row", () => {
        const group = createSwipeGroup();
        const only = row();
        group.opened(only.close);
        group.touchedRow(only.close);
        group.touched();
        expect(only.closed()).toBe(0);
        group.touched();
        expect(only.closed()).toBe(1);
    });
});
