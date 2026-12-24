import { describe, expect, test } from "bun:test";
import type { SessionRef } from "@taskflow/shared";

import { resolveSessionView, sessionErrorText, shouldReloadTranscript } from "./session-view";
import { sdkState } from "./session-test-fixtures";

function ref(overrides: Partial<SessionRef> = {}): SessionRef {
    return {
        id: "s1",
        type: "claude",
        label: "claude",
        createdAt: "2026-01-01T00:00:00Z",
        mode: "sdk",
        ...overrides,
    };
}

describe("resolveSessionView", () => {
    test("no ref is gone", () => {
        expect(resolveSessionView(undefined, "idle", undefined)).toBe("gone");
    });
    test("a CLI ref (explicit or default mode) is a terminal", () => {
        expect(resolveSessionView(ref({ mode: "cli" }), "working", undefined)).toBe("terminal");
        expect(resolveSessionView(ref({ mode: undefined }), "idle", undefined)).toBe("terminal");
    });
    test("an interrupted CLI session is a saved terminal, a resuming one is starting", () => {
        const at = (state: SessionRef["state"]) =>
            resolveSessionView(ref({ mode: "cli", state }), "idle", undefined);
        expect(at("interrupted")).toBe("saved-terminal");
        expect(at("resuming")).toBe("starting");
        expect(at("live")).toBe("terminal");
    });
    test("an interrupted SDK session is a transcript", () => {
        expect(resolveSessionView(ref({ state: "interrupted" }), "idle", undefined)).toBe(
            "transcript",
        );
    });
    test("a resuming SDK session is starting", () => {
        expect(resolveSessionView(ref({ state: "resuming" }), "idle", undefined)).toBe("starting");
    });
    test("a session that is still coming up is starting; with items it is chat", () => {
        const loading = sdkState([], [], { connectionState: "loading" });
        expect(resolveSessionView(ref(), "initializing", loading)).toBe("starting");
        expect(resolveSessionView(ref(), "initializing", undefined)).toBe("starting");
        const booting = sdkState([], [], {
            snapshotMeta: { state: "initializing", turnStatus: null, activeTurnId: null },
        });
        expect(resolveSessionView(ref(), "initializing", booting)).toBe("starting");
        const withItem = sdkState([
            { id: "i1", turnId: "t", createdAt: "x", kind: "user_message", text: "hi" },
        ]);
        expect(resolveSessionView(ref(), "initializing", withItem)).toBe("chat");
    });
    test("a ready session with no turn yet is chat, though its global status is initializing", () => {
        expect(resolveSessionView(ref(), "initializing", sdkState())).toBe("chat");
    });
    test("a live SDK session with items is chat", () => {
        const live = sdkState([
            { id: "i1", turnId: "t", createdAt: "x", kind: "user_message", text: "hi" },
        ]);
        expect(resolveSessionView(ref({ state: "live" }), "working", live)).toBe("chat");
        expect(resolveSessionView(ref(), "idle", undefined)).toBe("chat");
    });
});

describe("sessionErrorText", () => {
    test("uses the store error, then the failed turn's snapshot error", () => {
        expect(sessionErrorText(undefined)).toBeNull();
        expect(sessionErrorText(sdkState([], [], { error: "boom" }))).toBe("boom");
        const failedTurn = sdkState([], [], {
            snapshotMeta: {
                state: "idle",
                turnStatus: "failed",
                activeTurnId: null,
                error: "turn failed",
            },
        });
        expect(sessionErrorText(failedTurn)).toBe("turn failed");
        expect(sessionErrorText(sdkState())).toBeNull();
    });
});

describe("shouldReloadTranscript", () => {
    test("is true for a transcript whose load failed", () => {
        const failed = sdkState([], [], { connectionState: "error" });
        expect(shouldReloadTranscript("transcript", failed)).toBe(true);
        expect(shouldReloadTranscript("transcript", sdkState())).toBe(false);
        expect(shouldReloadTranscript("chat", failed)).toBe(false);
    });
    test("a failed first subscription is chat (with its error), not starting", () => {
        const failed = sdkState([], [], {
            connectionState: "error",
            error: "timed out",
            snapshotMeta: { state: "initializing", turnStatus: null, activeTurnId: null },
        });
        expect(resolveSessionView(ref(), "initializing", failed)).toBe("chat");
    });
});
