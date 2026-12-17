import { describe, expect, test } from "bun:test";
import { isSessionRunning, sessionTurnKey } from "./turn-key";

describe("sessionTurnKey", () => {
    test("is null when idle or unknown", () => {
        expect(sessionTurnKey(undefined)).toBeNull();
        expect(sessionTurnKey({ state: "idle", activeTurnId: null })).toBeNull();
    });
    test("uses the active turn id, or running while working without one", () => {
        expect(sessionTurnKey({ state: "working", activeTurnId: "t1" })).toBe("t1");
        expect(sessionTurnKey({ state: "working", activeTurnId: null })).toBe("running");
        expect(sessionTurnKey({ state: "idle", activeTurnId: "t2" })).toBe("t2");
    });
    test("isSessionRunning follows the same rule", () => {
        expect(isSessionRunning({ state: "idle", activeTurnId: null })).toBe(false);
        expect(isSessionRunning({ state: "working", activeTurnId: null })).toBe(true);
    });
});
