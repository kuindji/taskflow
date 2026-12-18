import { describe, expect, test } from "bun:test";
import type { SdkPendingRequest, SdkTurnItem } from "@taskflow/shared";

import {
    buildFeedRows,
    parseWorkGroupMedia,
    rowIndexForRequest,
    sameAssistantRow,
    sameUserRow,
    workGroupMediaKey,
    type FeedRow,
} from "./feed-rows";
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

describe("media on rows", () => {
    const attachment = { id: "att1", name: "a.png", mimeType: "image/png", sizeBytes: 10 };
    const user = (
        over: Partial<Extract<SdkTurnItem, { kind: "user_message" }>> = {},
    ): SdkTurnItem => ({ ...base, id: "u1", kind: "user_message", text: "look", ...over });
    const userRow = (item: SdkTurnItem): Extract<FeedRow, { kind: "user" }> => {
        const row = buildFeedRows(sdkState([item]), false)[0];
        if (row?.kind !== "user") throw new Error("expected a user row");
        return row;
    };
    const assistantRow = (item: SdkTurnItem): Extract<FeedRow, { kind: "assistant" }> => {
        const row = buildFeedRows(sdkState([item]), false)[0];
        if (row?.kind !== "assistant") throw new Error("expected an assistant row");
        return row;
    };

    test("a user row carries the item's attachments array", () => {
        const attachments = [attachment];
        expect(userRow(user({ attachments })).attachments).toBe(attachments);
    });
    test("a change to only attachments makes the user row unequal", () => {
        const before = userRow(user());
        const after = userRow(user({ attachments: [attachment] }));
        expect(sameUserRow(before, after)).toBe(false);
        expect(sameUserRow(before, userRow(user()))).toBe(true);
    });
    test("an image-only user message still produces a row", () => {
        expect(userRow(user({ text: "", attachments: [attachment] })).text).toBe("");
    });
    test("a generatedImages-only upsert of a rendered answer re-renders it", () => {
        const before = assistantRow(assistant("a1", { text: "done" }));
        const generatedImages = [{ path: "/tmp/out.png" }];
        const after = assistantRow(assistant("a1", { text: "done", generatedImages }));
        expect(after.generatedImages).toBe(generatedImages);
        expect(sameAssistantRow(before, after)).toBe(false);
        expect(
            sameAssistantRow(
                after,
                assistantRow(assistant("a1", { text: "done", generatedImages })),
            ),
        ).toBe(true);
    });
    test("an image-only answer (empty text) produces a row with its images", () => {
        const row = assistantRow(
            assistant("a1", { text: "", generatedImages: [{ path: "/o.png" }] }),
        );
        expect(row.text).toBe("");
        expect(row.generatedImages).toEqual([{ path: "/o.png" }]);
    });
    test("a tool call's outputImages reach its work group's gallery", () => {
        const tool: SdkTurnItem = {
            ...base,
            id: "t1",
            kind: "tool_call",
            toolName: "screenshot",
            status: "completed",
            outputImages: [{ index: 0, mimeType: "image/png", sizeBytes: 5 }],
        };
        const read: SdkTurnItem = {
            ...base,
            id: "r1",
            kind: "file_read",
            path: "/w/shot.png",
            status: "completed",
        };
        const pending: SdkTurnItem = { ...read, id: "r2", path: "/w/next.png", status: "running" };
        const state = sdkState([tool, read, pending]);
        const row = buildFeedRows(state, false)[0];
        if (row?.kind !== "work") throw new Error("expected a work row");
        const key = workGroupMediaKey(row.itemIds, state.itemsById);
        expect(workGroupMediaKey(row.itemIds, { ...state.itemsById })).toBe(key);
        const media = parseWorkGroupMedia(key);
        expect(media.viewed).toEqual([
            { path: "/w/shot.png", pending: false },
            { path: "/w/next.png", pending: true },
        ]);
        expect(media.outputImages).toEqual([
            { itemId: "t1", images: [{ index: 0, mimeType: "image/png", sizeBytes: 5 }] },
        ]);
        // Viewed images first, then tool output; a pending read has no gallery entry yet.
        expect(media.gallery.map((item) => item.source)).toEqual([
            { kind: "resource", resource: { kind: "file", path: "/w/shot.png" } },
            { kind: "resource", resource: { kind: "tool-output", itemId: "t1", index: 0 } },
        ]);
    });
});

describe("viewed image rows", () => {
    test("viewed images pair into rows of two", () => {
        const viewed = (path: string) => ({ path, pending: false });
        const key = JSON.stringify({
            viewed: [viewed("/a.png"), viewed("/b.png"), viewed("/c.png")],
            outputImages: [],
        });
        expect(parseWorkGroupMedia(key).viewedRows.map((row) => row.map((e) => e.path))).toEqual([
            ["/a.png", "/b.png"],
            ["/c.png"],
        ]);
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
