import { describe, expect, test } from "bun:test";

import { beginSubmit } from "./request-submit";
import {
    beginSecret,
    EMPTY_SESSION_UI,
    endSecret,
    setComposerError,
    pruneRequestState,
    pruneSecrets,
    setDenyReason,
    setQuestionDrafts,
    setSending,
    setStop,
    setSynced,
    setSubmit,
    setWorkOpen,
    typeSecret,
} from "./session-ui-state";

describe("session ui state", () => {
    test("keeps drafts per request and question", () => {
        const state = setQuestionDrafts(EMPTY_SESSION_UI, "r1", {
            q1: { selected: ["a"], freeText: "" },
        });
        expect(state.drafts.r1?.q1?.selected).toEqual(["a"]);
        expect(EMPTY_SESSION_UI.drafts).toEqual({});
    });
    test("remembers a work group's manual open state, including closed", () => {
        const state = setWorkOpen(setWorkOpen(EMPTY_SESSION_UI, "g1", true), "g2", false);
        expect(state.workOpen).toEqual({ g1: true, g2: false });
    });
    test("pruning drops resolved requests' drafts and reasons but keeps work state", () => {
        let state = setQuestionDrafts(EMPTY_SESSION_UI, "r1", {});
        state = setQuestionDrafts(state, "r2", {});
        state = setDenyReason(state, "r1", "no");
        state = setDenyReason(state, "r2", "later");
        state = setWorkOpen(state, "g1", true);
        const pruned = pruneRequestState(state, ["r2"]);
        expect(Object.keys(pruned.drafts)).toEqual(["r2"]);
        expect(pruned.denyReasons).toEqual({ r2: "later" });
        expect(pruned.workOpen).toEqual({ g1: true });
    });
    test("pruning returns the same object when nothing is stale", () => {
        const state = setDenyReason(EMPTY_SESSION_UI, "r1", "x");
        expect(pruneRequestState(state, ["r1", "r2"])).toBe(state);
    });
    test("tracks an in-flight send and keeps identity when unchanged", () => {
        const sending = setSending(EMPTY_SESSION_UI, true);
        expect(sending.sending).toBe(true);
        expect(setSending(sending, true)).toBe(sending);
        expect(pruneRequestState(sending, []).sending).toBe(true);
    });
    test("keeps the composer error and clears it", () => {
        const failed = setComposerError(EMPTY_SESSION_UI, "offline");
        expect(failed.composerError).toBe("offline");
        expect(setComposerError(failed, null).composerError).toBeNull();
    });
    test("keeps request replies in flight and the stop progress", () => {
        const submit = beginSubmit(EMPTY_SESSION_UI.submit, "r1");
        const state = setSubmit(EMPTY_SESSION_UI, submit);
        expect(state.submit.submitting).toEqual(["r1"]);
        expect(setSubmit(state, submit)).toBe(state);
        const stop = { interruptedTurnKey: "t1", interruptedAt: 5, forceSentTurnKey: null };
        expect(setStop(state, stop).stop).toBe(stop);
        expect(pruneRequestState(setStop(state, stop), []).stop).toBe(stop);
    });
    test("tracks whether the live subscribe has synced", () => {
        expect(EMPTY_SESSION_UI.synced).toBe(false);
        const synced = setSynced(EMPTY_SESSION_UI, true);
        expect(synced.synced).toBe(true);
        expect(setSynced(synced, true)).toBe(synced);
        expect(pruneRequestState(synced, []).synced).toBe(true);
    });
});

describe("typed keys", () => {
    const typed = typeSecret(EMPTY_SESSION_UI, "k:pending", "value", "made-up");

    test("are kept per card and field", () => {
        const both = typeSecret(typed, "k:pending", "other", "x");
        expect(both.secrets["k:pending"]).toEqual({
            draft: { value: "made-up", other: "x" },
            sending: false,
            error: null,
        });
        expect(EMPTY_SESSION_UI.secrets).toEqual({});
    });

    test("don't change while they are sent, and come back with the error", () => {
        const sending = beginSecret(typed, "k:pending");
        expect(sending.secrets["k:pending"]?.sending).toBe(true);
        expect(beginSecret(sending, "k:pending")).toBe(sending);
        expect(typeSecret(sending, "k:pending", "value", "late")).toBe(sending);
        expect(endSecret(sending, "k:pending", "offline").secrets["k:pending"]).toEqual({
            draft: { value: "made-up" },
            sending: false,
            error: "offline",
        });
    });

    test("are gone once the answer was taken", () => {
        expect(endSecret(beginSecret(typed, "k:pending"), "k:pending", null).secrets).toEqual({});
    });

    test("don't come back when the chat was forgotten while they were sent", () => {
        expect(endSecret(EMPTY_SESSION_UI, "k:pending", "offline")).toBe(EMPTY_SESSION_UI);
    });

    test("go with their card and stay while it is open", () => {
        expect(pruneSecrets(typed, ["k:pending", "other"])).toBe(typed);
        expect(pruneSecrets(typed, ["k:saved"]).secrets).toEqual({});
        expect(pruneRequestState(typed, []).secrets).toEqual(typed.secrets);
    });
});
