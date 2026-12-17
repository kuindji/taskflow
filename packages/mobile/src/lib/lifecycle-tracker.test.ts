import { describe, expect, test } from "bun:test";
import type { LifecycleSignal } from "@taskflow/mobile-core";
import { createLifecycleTracker, type AppStateName } from "./lifecycle-tracker";

function run(steps: Array<[AppStateName, number]>): LifecycleSignal[] {
    let clock = 0;
    const tracker = createLifecycleTracker(() => clock);
    const out: LifecycleSignal[] = [];
    for (const [state, at] of steps) {
        clock = at;
        const signal = tracker.onAppState(state);
        if (signal) out.push(signal);
    }
    return out;
}

describe("createLifecycleTracker", () => {
    test("a background longer than 10 s ends with foreground-long", () => {
        expect(
            run([
                ["inactive", 0],
                ["background", 100],
                ["inactive", 12_000],
                ["active", 12_100],
            ]),
        ).toEqual(["background", "foreground-long"]);
    });

    test("a short background ends with foreground-probe", () => {
        expect(
            run([
                ["inactive", 0],
                ["background", 100],
                ["inactive", 3_000],
                ["active", 3_100],
            ]),
        ).toEqual(["background", "foreground-probe"]);
    });

    test("inactive and back (Control Center) emits nothing", () => {
        expect(
            run([
                ["inactive", 0],
                ["active", 20_000],
            ]),
        ).toEqual([]);
    });

    test("a repeated background is reported once and timed from the first", () => {
        expect(
            run([
                ["background", 0],
                ["background", 9_000],
                ["active", 11_000],
            ]),
        ).toEqual(["background", "foreground-long"]);
    });
});
