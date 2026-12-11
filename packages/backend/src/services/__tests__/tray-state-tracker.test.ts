import { describe, expect, test } from "bun:test";
import { TrayStateTracker } from "../tray-state-tracker";

describe("TrayStateTracker", () => {
    test("marks activity-tracked sessions as working and then attention", async () => {
        const tracker = new TrayStateTracker({ activityTimeoutMs: 10 });
        tracker.registerSession("session-1", "codex");

        tracker.markSessionActivity("session-1");
        expect(tracker.getAggregateState()).toBe("working");

        await Bun.sleep(20);
        expect(tracker.getAggregateState()).toBe("attention");
    });

    test("ignores terminal output for shell sessions", async () => {
        const tracker = new TrayStateTracker({ activityTimeoutMs: 10 });
        tracker.registerSession("session-1", "shell");

        tracker.markSessionActivity("session-1");
        await Bun.sleep(20);

        expect(tracker.getAggregateState()).toBeNull();
    });

    test("clears sessions on exit", () => {
        const tracker = new TrayStateTracker();
        tracker.registerSession("session-1", "codex");
        tracker.setSessionStatus("session-1", "attention");

        tracker.clearSession("session-1");

        expect(tracker.getAggregateState()).toBeNull();
    });

    test("tracks activity for pi, kimi, and antigravity sessions", () => {
        const tracker = new TrayStateTracker();
        tracker.registerSession("pi-1", "pi");
        tracker.registerSession("kimi-1", "kimi");
        tracker.registerSession("agy-1", "antigravity");
        tracker.markSessionActivity("pi-1");
        tracker.markSessionActivity("kimi-1");
        tracker.markSessionActivity("agy-1");
        expect(tracker.getSessionStatus("pi-1")).toBe("working");
        expect(tracker.getSessionStatus("kimi-1")).toBe("working");
        expect(tracker.getSessionStatus("agy-1")).toBe("working");
    });

    test("setExactSessionStatus bypasses the PTY inactivity timer", async () => {
        const tracker = new TrayStateTracker({ activityTimeoutMs: 10 });
        tracker.registerSession("sdk-1", "claude");

        tracker.setExactSessionStatus("sdk-1", "working");
        expect(tracker.getSessionStatus("sdk-1")).toBe("working");

        // Must stay "working" past activityTimeoutMs rather than flipping to "attention"
        await Bun.sleep(25);
        expect(tracker.getSessionStatus("sdk-1")).toBe("working");

        tracker.setExactSessionStatus("sdk-1", "attention");
        expect(tracker.getSessionStatus("sdk-1")).toBe("attention");

        tracker.setExactSessionStatus("sdk-1", null);
        expect(tracker.getSessionStatus("sdk-1")).toBe("idle");
        expect(tracker.getAggregateState()).toBeNull();
    });
});
