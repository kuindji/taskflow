import { describe, expect, test } from "bun:test";

import { createShownAlerts } from "./shown-alerts";

const MINUTE = 60_000;
const REQUEST = { device: "a", sessionId: "s1", requestId: "r1" };

function setup() {
    let now = 0;
    const shown = createShownAlerts(() => now);
    return { shown, pass: (ms: number) => (now += ms) };
}

describe("an alert that comes as a banner and as a push", () => {
    test("the push stays hidden after its banner, also when it is retried 15 minutes later", () => {
        const { shown, pass } = setup();
        expect(shown.showBanner(REQUEST)).toBe(true);
        pass(2_000);
        expect(shown.showPush(REQUEST)).toBe(false);
        pass(15 * MINUTE);
        expect(shown.showPush(REQUEST)).toBe(false);
    });

    test("a late banner stays hidden after its push", () => {
        const { shown, pass } = setup();
        expect(shown.showPush(REQUEST)).toBe(true);
        pass(8_000);
        expect(shown.showBanner(REQUEST)).toBe(false);
    });

    test("a push shows when its banner was missed", () => {
        const { shown } = setup();
        shown.showBanner({ ...REQUEST, requestId: "r0" });
        expect(shown.showPush(REQUEST)).toBe(true);
    });

    test("the second of two turns shows when its event was missed", () => {
        const { shown, pass } = setup();
        const turn = { device: "a", sessionId: "s1", outcome: "o1" };
        shown.showBanner(turn);
        pass(40_000);
        expect(shown.showPush({ ...turn, outcome: "o2" })).toBe(true);
        expect(shown.showPush(turn)).toBe(false);
    });

    test("another machine's alert shows", () => {
        const { shown } = setup();
        shown.showBanner(REQUEST);
        expect(shown.showPush({ ...REQUEST, device: "b" })).toBe(true);
    });

    test("what can't be told apart always shows", () => {
        const { shown } = setup();
        for (const alert of [null, { device: "a" }, { device: "a", sessionId: "s1" }]) {
            shown.showBanner(alert);
            expect(shown.showPush(alert)).toBe(true);
            expect(shown.showBanner(alert)).toBe(true);
        }
    });

    test("forgets after an hour, when no push can arrive any more", () => {
        const { shown, pass } = setup();
        shown.showBanner(REQUEST);
        pass(60 * MINUTE + 1);
        expect(shown.showPush(REQUEST)).toBe(true);
    });
});
