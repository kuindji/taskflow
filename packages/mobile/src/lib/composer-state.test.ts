import { describe, expect, test } from "bun:test";
import { FORCE_STOP_AFTER_MS } from "@taskflow/session-ui/core";

import { composerMode, type ComposerStopState } from "./composer-state";

const IDLE: ComposerStopState = {
    interruptedTurnKey: null,
    interruptedAt: null,
    forceSentTurnKey: null,
};

describe("composerMode", () => {
    test("no turn is none, whatever the stop state", () => {
        expect(composerMode(null, IDLE, 0)).toBe("none");
        expect(composerMode(null, { ...IDLE, interruptedTurnKey: "A", interruptedAt: 0 }, 5)).toBe(
            "none",
        );
    });
    test("a turn that wasn't interrupted is interrupt", () => {
        expect(composerMode("A", IDLE, 0)).toBe("interrupt");
    });
    test("interrupting until FORCE_STOP_AFTER_MS, then force-stop at the exact boundary", () => {
        const stop = { ...IDLE, interruptedTurnKey: "A", interruptedAt: 1000 };
        expect(composerMode("A", stop, 1000)).toBe("interrupting");
        expect(composerMode("A", stop, 1000 + FORCE_STOP_AFTER_MS - 1)).toBe("interrupting");
        expect(composerMode("A", stop, 1000 + FORCE_STOP_AFTER_MS)).toBe("force-stop");
    });
    test("after force stop it is stopping until the turn ends", () => {
        const stop = { interruptedTurnKey: "A", interruptedAt: 0, forceSentTurnKey: "A" };
        expect(composerMode("A", stop, 99_999)).toBe("stopping");
        expect(composerMode(null, stop, 99_999)).toBe("none");
    });
    test("a new turn from the desktop starts at interrupt again", () => {
        const stop = { interruptedTurnKey: "A", interruptedAt: 0, forceSentTurnKey: null };
        expect(composerMode("B", stop, 3000)).toBe("interrupt");
        expect(composerMode("B", stop, 11_000)).toBe("interrupt");
        const forced = { interruptedTurnKey: "A", interruptedAt: 0, forceSentTurnKey: "A" };
        expect(composerMode("B", forced, 3000)).toBe("interrupt");
    });
});
