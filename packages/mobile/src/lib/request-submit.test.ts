import { describe, expect, test } from "bun:test";
import type { SdkPendingRequest } from "@taskflow/shared";

import {
    beginSubmit,
    EMPTY_SUBMIT_STATE,
    endSubmit,
    isActionable,
    pruneSubmit,
} from "./request-submit";

const request = (requestId: string): SdkPendingRequest => ({
    requestId,
    sessionId: "s",
    turnId: "t",
    kind: "approval",
    requestKind: "command",
    title: "x",
    createdAt: "x",
    options: ["allow_once", "deny"],
});

describe("request submit state", () => {
    test("a submitting request isn't actionable", () => {
        const pending = [request("r1")];
        expect(isActionable(EMPTY_SUBMIT_STATE, "r1", pending)).toBe(true);
        expect(isActionable(beginSubmit(EMPTY_SUBMIT_STATE, "r1"), "r1", pending)).toBe(false);
    });
    test("a rejected submit for a still-pending request is actionable again with the error", () => {
        const pending = [request("r1")];
        const failed = endSubmit(beginSubmit(EMPTY_SUBMIT_STATE, "r1"), "r1", "denied by backend");
        expect(isActionable(failed, "r1", pending)).toBe(true);
        expect(failed.errors).toEqual({ r1: "denied by backend" });
        expect(beginSubmit(failed, "r1").errors).toEqual({});
    });
    test("a request that left pending isn't actionable and is pruned", () => {
        const failed = endSubmit(beginSubmit(EMPTY_SUBMIT_STATE, "r1"), "r1", "reply lost");
        expect(isActionable(failed, "r1", [])).toBe(false);
        expect(pruneSubmit(failed, [])).toEqual({ submitting: [], errors: {} });
        const mid = beginSubmit(EMPTY_SUBMIT_STATE, "r1");
        expect(pruneSubmit(mid, [])).toEqual({ submitting: [], errors: {} });
    });
    test("pruneSubmit keeps state for requests that are still pending", () => {
        const state = endSubmit(beginSubmit(EMPTY_SUBMIT_STATE, "r1"), "r1", "x");
        expect(pruneSubmit(state, [request("r1")])).toBe(state);
    });
    test("a success clears the error", () => {
        const failed = endSubmit(beginSubmit(EMPTY_SUBMIT_STATE, "r1"), "r1", "x");
        expect(endSubmit(failed, "r1", null).errors).toEqual({});
    });
});
