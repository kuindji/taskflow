import { describe, expect, test } from "bun:test";
import { wakeupOnActive } from "./app-state-wakeups";

describe("wakeupOnActive", () => {
    const t = 1_000_000;
    test("a long background asks for a full probe", () => {
        expect(wakeupOnActive(t, t + 12_000)).toBe("foreground-long");
    });
    test("a short background asks for a heartbeat", () => {
        expect(wakeupOnActive(t, t + 3_000)).toBe("foreground-probe");
    });
    test("never backgrounded (Control Center) needs nothing", () => {
        expect(wakeupOnActive(null, t)).toBeNull();
    });
});
