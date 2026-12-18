import { describe, expect, test } from "bun:test";
import type { SdkPendingRequest, SdkTurnItem } from "@taskflow/shared";

import { buildFeedRows, rowIndexForRequest } from "./feed-rows";
import { sdkState } from "./session-test-fixtures";

const base = { turnId: "t1", createdAt: "2026-01-01T00:00:00Z" };
const assistant = (
    id: string,
    over: Partial<Extract<SdkTurnItem, { kind: "assistant_message" }>> = {},
): SdkTurnItem => ({
    ...base,
    id,
    kind: "assistant_message",
    text: id,
    streaming: false,
    ...over,
});
const command = (id: string, status: "running" | "completed" = "completed"): SdkTurnItem => ({
    ...base,
    id,
    kind: "command_execution",
    command: "ls",
    status,
    output: "",
});
const fileChange = (id: string): SdkTurnItem => ({
    ...base,
    id,
    kind: "file_change",
    path: "a.ts",
    operation: "edit",
    status: "completed",
});
const plan = (id: string): SdkTurnItem => ({
    ...base,
    id,
    kind: "proposed_plan",
    markdown: "# plan",
    streaming: false,
    status: "proposed",
});
const planApproval = (planItemId: string): SdkPendingRequest => ({
    requestId: "ra",
    sessionId: "s1",
    turnId: "t1",
    kind: "approval",
    requestKind: "plan",
    title: "Plan",
    planItemId,
    createdAt: "2026-01-01T00:00:01Z",
    options: ["allow_once", "deny"],
});
const question: SdkPendingRequest = {
    requestId: "rq",
    sessionId: "s1",
    turnId: "t1",
    kind: "user_input",
    createdAt: "2026-01-01T00:00:02Z",
    questions: [{ id: "q", question: "?" }],
};

describe("buildFeedRows", () => {
    test("maps assistant, work group, assistant", () => {
        const state = sdkState([assistant("a1"), command("c1"), fileChange("f1"), assistant("a2")]);
        const rows = buildFeedRows(state, false);
        expect(rows.map((r) => r.kind)).toEqual(["assistant", "work", "assistant"]);
        const work = rows[1];
        expect(work?.kind === "work" && work.count).toBe(2);
        expect(work?.kind === "work" && work.preview).toBe("edit: a.ts");
    });
    test("work groups list no reasoning; a running one reads as its live step", () => {
        const thinking: SdkTurnItem = {
            ...base,
            id: "r1",
            kind: "reasoning",
            text: "secret",
            streaming: true,
        };
        const rows = buildFeedRows(sdkState([command("c1"), thinking]), true);
        expect(rows).toHaveLength(1);
        const work = rows[0];
        expect(work?.kind === "work" && work.itemIds).toEqual(["c1"]);
        expect(work?.kind === "work" && work.count).toBe(1);
        expect(work?.kind === "work" && work.preview).toBe("Thinking…");
    });
    test("a group of finished reasoning only is left out", () => {
        const thought: SdkTurnItem = {
            ...base,
            id: "r1",
            kind: "reasoning",
            text: "secret",
            streaming: false,
        };
        const rows = buildFeedRows(sdkState([thought, assistant("a1")]), false);
        expect(rows.map((r) => r.kind)).toEqual(["assistant"]);
    });
    test("a plan approval with its plan item lands on the plan row", () => {
        const rows = buildFeedRows(sdkState([plan("p1")], [planApproval("p1")]), false);
        expect(rows).toHaveLength(1);
        const row = rows[0];
        expect(row?.kind === "plan" && row.approval?.requestId).toBe("ra");
    });
    test("a plan approval whose item isn't loaded becomes an approval row", () => {
        const rows = buildFeedRows(sdkState([assistant("a1")], [planApproval("missing")]), false);
        expect(rows.map((r) => r.kind)).toEqual(["assistant", "approval"]);
    });
    test("a user_input request becomes a question row after the timeline", () => {
        const rows = buildFeedRows(sdkState([assistant("a1")], [question]), false);
        expect(rows.map((r) => r.kind)).toEqual(["assistant", "question"]);
    });
    test("pending rows follow createdAt order", () => {
        const rows = buildFeedRows(sdkState([], [question, planApproval("missing")]), false);
        expect(rows.map((r) => r.id)).toEqual(["ra", "rq"]);
    });
    test("ids are stable across two calls on equal input", () => {
        const items = [assistant("a1"), command("c1"), plan("p1")];
        const ids = (s: ReturnType<typeof sdkState>) => buildFeedRows(s, true).map((r) => r.id);
        expect(ids(sdkState(items, [question]))).toEqual(ids(sdkState(items, [question])));
        expect(ids(sdkState(items, [question]))).toEqual(["a1", "work:c1", "p1", "rq"]);
    });
    test("textTruncated gives truncated rows, for assistant and user messages", () => {
        const rows = buildFeedRows(
            sdkState([
                assistant("a1", { textTruncated: true }),
                { ...base, id: "u1", kind: "user_message", text: "hi", textTruncated: true },
            ]),
            false,
        );
        expect(rows[0]?.kind === "assistant" && rows[0].truncated).toBe(true);
        expect(rows[1]?.kind === "user" && rows[1].truncated).toBe(true);
    });
    test("error items become error rows", () => {
        const rows = buildFeedRows(
            sdkState([{ ...base, id: "e1", kind: "error", message: "bad" }]),
            false,
        );
        expect(rows).toEqual([{ kind: "error", id: "e1", message: "bad" }]);
    });
});

describe("rowIndexForRequest", () => {
    test("finds a standalone request row by its request id", () => {
        const rows = buildFeedRows(sdkState([assistant("a1")], [planApproval("missing")]), false);
        expect(rowIndexForRequest(rows, "ra")).toBe(1);
    });
    test("finds the plan row that carries a linked approval", () => {
        const rows = buildFeedRows(sdkState([plan("p1")], [planApproval("p1")]), false);
        expect(rows[0]?.id).toBe("p1");
        expect(rowIndexForRequest(rows, "ra")).toBe(0);
    });
    test("is -1 when no row holds the request", () => {
        expect(rowIndexForRequest(buildFeedRows(sdkState([assistant("a1")]), false), "x")).toBe(-1);
    });
});
