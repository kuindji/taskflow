import { describe, expect, test } from "bun:test";
import type {
    SdkHtmlRender,
    SdkPendingRequest,
    SdkSecretRequestItem,
    SdkTurnItem,
} from "@taskflow/shared";

import {
    buildFeedRows,
    parseWorkGroupMedia,
    rowIndexForRequest,
    sameAssistantRow,
    sameHtmlRenderRow,
    sameUserRow,
    sameWorkRow,
    workGroupMediaKey,
    type FeedRow,
} from "./feed-rows";
import { sdkState, secretRequest } from "./session-test-fixtures";

const SUPPORTED = { htmlRenderSupported: true };
const UNSUPPORTED = { htmlRenderSupported: false };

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
    test("maps assistant, work group with category counts, assistant", () => {
        const read: SdkTurnItem = {
            ...base,
            id: "r1",
            kind: "file_read",
            path: "b.ts",
            status: "completed",
        };
        const search: SdkTurnItem = {
            ...base,
            id: "s1",
            kind: "file_search",
            query: "foo",
            status: "completed",
        };
        const tool: SdkTurnItem = {
            ...base,
            id: "tl1",
            kind: "tool_call",
            toolName: "fetch",
            status: "completed",
        };
        const todo: SdkTurnItem = {
            ...base,
            id: "td1",
            kind: "todo_list",
            items: [{ id: "1", text: "step", status: "pending" }],
        };
        const state = sdkState([
            assistant("a1"),
            read,
            command("c1"),
            fileChange("f1"),
            search,
            tool,
            todo,
            assistant("a2"),
        ]);
        const rows = buildFeedRows(state, false, SUPPORTED);
        expect(rows.map((r) => r.kind)).toEqual(["assistant", "work", "assistant"]);
        expect(rows[0]?.kind === "assistant" && rows[0].intermediate).toBe(true);
        expect(rows[2]?.kind === "assistant" && rows[2].intermediate).toBe(false);
        const before = buildFeedRows(sdkState([assistant("a1")]), true, SUPPORTED)[0];
        const after = rows[0];
        if (before?.kind !== "assistant" || after?.kind !== "assistant") {
            throw new Error("expected assistant rows");
        }
        expect(sameAssistantRow(before, after)).toBe(false);

        // While turn t1 is active, live unclassified narration is muted both before and after a tool call.
        const liveState = sdkState([assistant("a1", { streaming: true })]);
        liveState.snapshotMeta.activeTurnId = "t1";
        const liveBeforeTool = buildFeedRows(liveState, true, SUPPORTED)[0];
        expect(liveBeforeTool?.kind === "assistant" && liveBeforeTool.intermediate).toBe(true);
        const liveWithTool = sdkState([
            assistant("a1", { streaming: false }),
            command("c1", "running"),
        ]);
        liveWithTool.snapshotMeta.activeTurnId = "t1";
        const liveAfterTool = buildFeedRows(liveWithTool, true, SUPPORTED)[0];
        expect(liveAfterTool?.kind === "assistant" && liveAfterTool.intermediate).toBe(true);
        const work = rows[1];
        expect(work?.kind === "work" && work.count).toBe(6);
        expect(work?.kind === "work" && work.counts).toEqual({
            reads: 1,
            edits: 1,
            commands: 1,
            searches: 1,
            tools: 1,
            todos: 1,
        });
        if (work?.kind !== "work") throw new Error("expected a work row");
        expect(sameWorkRow(work, { ...work, counts: { ...work.counts } })).toBe(true);
        expect(sameWorkRow(work, { ...work, counts: { ...work.counts, reads: 2 } })).toBe(false);
    });
    test("work groups list no reasoning; a running one reads as its live step", () => {
        const thinking: SdkTurnItem = {
            ...base,
            id: "r1",
            kind: "reasoning",
            text: "secret",
            streaming: true,
        };
        const rows = buildFeedRows(sdkState([command("c1"), thinking]), true, SUPPORTED);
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
        const rows = buildFeedRows(sdkState([thought, assistant("a1")]), false, SUPPORTED);
        expect(rows.map((r) => r.kind)).toEqual(["assistant"]);
    });
    test("a plan approval with its plan item lands on the plan row", () => {
        const rows = buildFeedRows(sdkState([plan("p1")], [planApproval("p1")]), false, SUPPORTED);
        expect(rows).toHaveLength(1);
        const row = rows[0];
        expect(row?.kind === "plan" && row.approval?.requestId).toBe("ra");
    });
    test("a plan approval whose item isn't loaded becomes an approval row", () => {
        const rows = buildFeedRows(
            sdkState([assistant("a1")], [planApproval("missing")]),
            false,
            SUPPORTED,
        );
        expect(rows.map((r) => r.kind)).toEqual(["assistant", "approval"]);
    });
    test("a user_input request becomes a question row after the timeline", () => {
        const rows = buildFeedRows(sdkState([assistant("a1")], [question]), false, SUPPORTED);
        expect(rows.map((r) => r.kind)).toEqual(["assistant", "question"]);
    });
    test("pending rows follow createdAt order", () => {
        const rows = buildFeedRows(
            sdkState([], [question, planApproval("missing")]),
            false,
            SUPPORTED,
        );
        expect(rows.map((r) => r.id)).toEqual(["ra", "rq"]);
    });
    test("ids are stable across two calls on equal input", () => {
        const items = [assistant("a1"), command("c1"), plan("p1")];
        const ids = (s: ReturnType<typeof sdkState>) =>
            buildFeedRows(s, true, SUPPORTED).map((r) => r.id);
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
            SUPPORTED,
        );
        expect(rows[0]?.kind === "assistant" && rows[0].truncated).toBe(true);
        expect(rows[1]?.kind === "user" && rows[1].truncated).toBe(true);
    });
    test("error items become error rows", () => {
        const rows = buildFeedRows(
            sdkState([{ ...base, id: "e1", kind: "error", message: "bad" }]),
            false,
            SUPPORTED,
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
        const row = buildFeedRows(sdkState([item]), false, SUPPORTED)[0];
        if (row?.kind !== "user") throw new Error("expected a user row");
        return row;
    };
    const assistantRow = (item: SdkTurnItem): Extract<FeedRow, { kind: "assistant" }> => {
        const row = buildFeedRows(sdkState([item]), false, SUPPORTED)[0];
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
        const row = buildFeedRows(state, false, SUPPORTED)[0];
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
        const rows = buildFeedRows(
            sdkState([assistant("a1")], [planApproval("missing")]),
            false,
            SUPPORTED,
        );
        expect(rowIndexForRequest(rows, "ra")).toBe(1);
    });
    test("finds the plan row that carries a linked approval", () => {
        const rows = buildFeedRows(sdkState([plan("p1")], [planApproval("p1")]), false, SUPPORTED);
        expect(rows[0]?.id).toBe("p1");
        expect(rowIndexForRequest(rows, "ra")).toBe(0);
    });
    test("is -1 when no row holds the request", () => {
        expect(
            rowIndexForRequest(buildFeedRows(sdkState([assistant("a1")]), false, SUPPORTED), "x"),
        ).toBe(-1);
    });
});

describe("buildFeedRows key requests", () => {
    const rowsOf = (
        items: SdkTurnItem[],
        open: SdkSecretRequestItem[] = [],
        options: { readOnly?: boolean; pending?: SdkPendingRequest[] } = {},
    ) =>
        buildFeedRows(sdkState(items, options.pending ?? [], { openSecretRequests: open }), false, {
            ...SUPPORTED,
            readOnly: options.readOnly,
        });

    test("an open request is one card at the end, and its item adds no row", () => {
        const open = secretRequest();
        const rows = rowsOf([open, assistant("a1")], [open]);
        expect(rows.map((row) => row.kind)).toEqual(["assistant", "secret"]);
        expect(rows[1]).toEqual({ kind: "secret", id: open.id, request: open });
        expect(rowIndexForRequest(rows, open.id)).toBe(1);
    });

    test("an open request shows even when its item isn't loaded", () => {
        expect(rowsOf([assistant("a1")], [secretRequest()]).map((row) => row.kind)).toEqual([
            "assistant",
            "secret",
        ]);
    });

    test("cards and questions are in the order they were asked", () => {
        const early = secretRequest({ id: "early", createdAt: "2026-01-01T00:00:01Z" });
        const late = secretRequest({ id: "late", createdAt: "2026-01-01T00:00:03Z" });
        const rows = rowsOf([], [early, late], { pending: [question] });
        expect(rows.map((row) => row.id)).toEqual(["early", "rq", "late"]);
    });

    test("an answer that may not have arrived is a card, not a row", () => {
        const unconfirmed = secretRequest({ status: "saved", delivery: "unconfirmed" });
        expect(rowsOf([unconfirmed], [unconfirmed]).map((row) => row.kind)).toEqual(["secret"]);
    });

    test("a settled request and a late answer are quiet rows in their place", () => {
        const saved = secretRequest({ status: "saved", delivery: "sent" });
        const rows = rowsOf([
            saved,
            {
                ...base,
                id: "m1",
                kind: "secret_answer",
                requestId: saved.id,
                label: saved.label,
                answer: "declined",
            },
            assistant("a1"),
        ]);
        expect(rows.slice(0, 2)).toEqual([
            { kind: "secret-row", id: `secret-row:${saved.id}`, label: saved.label, text: "Saved" },
            {
                kind: "secret-row",
                id: "secret-row:m1",
                label: `Your answer: ${saved.label}`,
                text: "Declined",
            },
        ]);
        expect(rows[2]?.kind).toBe("assistant");
    });

    test("a transcript has no cards and says how each request ended", () => {
        const open = secretRequest();
        expect(rowsOf([open], [open], { readOnly: true })).toEqual([
            {
                kind: "secret-row",
                id: `secret-row:${open.id}`,
                label: open.label,
                text: "Not answered",
            },
        ]);
    });

    test("an item of a kind this app doesn't know is still ignored", () => {
        const unknown = { ...base, id: "x1", kind: "from_the_future" } as unknown as SdkTurnItem;
        expect(rowsOf([unknown, assistant("a1")]).map((row) => row.kind)).toEqual(["assistant"]);
    });
});

describe("html-render rows", () => {
    const htmlTool = (
        id: string,
        status: "running" | "completed" | "failed",
        htmlRender?: SdkHtmlRender,
    ): SdkTurnItem => ({
        ...base,
        id,
        kind: "tool_call",
        toolName: "taskflow/html_render",
        status,
        ...(htmlRender ? { htmlRender } : {}),
    });

    const renderA: SdkHtmlRender = { renderId: "r-a", title: "Chart A", height: 320 };
    const renderB: SdkHtmlRender = {
        renderId: "r-b",
        title: "Chart B",
        height: 480,
        heights: [
            [320, 500],
            [728, 360],
        ],
    };

    test("emits [work, html-render] with id html-render:<itemId> for a completed render", () => {
        const rows = buildFeedRows(
            sdkState([htmlTool("tc1", "completed", renderA)]),
            false,
            SUPPORTED,
        );
        expect(rows.map((r) => r.kind)).toEqual(["work", "html-render"]);
        expect(rows[1]).toEqual({
            kind: "html-render",
            id: "html-render:tc1",
            itemId: "tc1",
            render: renderA,
        });
    });

    test("omits html-render rows while the tool call is still running", () => {
        const rows = buildFeedRows(
            sdkState([htmlTool("tc1", "running", renderA)]),
            true,
            SUPPORTED,
        );
        expect(rows.map((r) => r.kind)).toEqual(["work"]);
    });

    test("emits two html-render rows in item order after their work group", () => {
        const rows = buildFeedRows(
            sdkState([
                command("c1"),
                htmlTool("tc1", "completed", renderA),
                htmlTool("tc2", "completed", renderB),
                assistant("a1"),
            ]),
            false,
            SUPPORTED,
        );
        expect(rows.map((r) => r.id)).toEqual([
            "work:c1",
            "html-render:tc1",
            "html-render:tc2",
            "a1",
        ]);
    });

    test("emits no html-render rows when htmlRenderSupported is false", () => {
        const rows = buildFeedRows(
            sdkState([htmlTool("tc1", "completed", renderA), assistant("a1")]),
            false,
            UNSUPPORTED,
        );
        expect(rows.map((r) => r.kind)).toEqual(["work", "assistant"]);
    });

    test("keeps html-render row ids stable across a rebuild with a new streaming chunk", () => {
        const before = buildFeedRows(
            sdkState([
                htmlTool("tc1", "completed", renderA),
                assistant("a1", { text: "Hel", streaming: true }),
            ]),
            true,
            SUPPORTED,
        );
        const after = buildFeedRows(
            sdkState([
                htmlTool("tc1", "completed", renderA),
                assistant("a1", { text: "Hello world", streaming: true }),
            ]),
            true,
            SUPPORTED,
        );
        expect(after.map((r) => r.id)).toEqual(before.map((r) => r.id));
    });

    test("sameHtmlRenderRow compares identity and render fields including measured heights", () => {
        const first = buildFeedRows(
            sdkState([htmlTool("tc1", "completed", renderB)]),
            false,
            SUPPORTED,
        )[1];
        const copy = buildFeedRows(
            sdkState([
                htmlTool("tc1", "completed", {
                    ...renderB,
                    heights: [
                        [320, 500],
                        [728, 360],
                    ],
                }),
            ]),
            false,
            SUPPORTED,
        )[1];
        const changedHeight = buildFeedRows(
            sdkState([
                htmlTool("tc1", "completed", {
                    ...renderB,
                    heights: [
                        [320, 520],
                        [728, 360],
                    ],
                }),
            ]),
            false,
            SUPPORTED,
        )[1];
        if (
            first?.kind !== "html-render" ||
            copy?.kind !== "html-render" ||
            changedHeight?.kind !== "html-render"
        ) {
            throw new Error("expected html-render rows");
        }
        expect(sameHtmlRenderRow(first, copy)).toBe(true);
        expect(sameHtmlRenderRow(first, changedHeight)).toBe(false);
    });
});

describe("buildFeedRows hideWorkDetails", () => {
    test("omits work rows and shows a single working row while active", () => {
        const rows = buildFeedRows(
            sdkState([
                { ...base, id: "u1", kind: "user_message", text: "hi" },
                command("c1", "running"),
                fileChange("f1"),
            ]),
            true,
            { ...SUPPORTED, hideWorkDetails: true },
        );
        expect(rows.map((r) => r.kind)).toEqual(["user", "working"]);
    });

    test("keeps tool output images and html renders, hides completed work groups, and hides working row when streaming reply or asking", () => {
        const render: SdkHtmlRender = { renderId: "r1", title: "Plot", height: 240 };
        const screenshotTool: SdkTurnItem = {
            ...base,
            id: "tc0",
            kind: "tool_call",
            toolName: "device_screenshot",
            status: "completed",
            outputImages: [{ index: 0, mimeType: "image/png", sizeBytes: 12 }],
        };
        const htmlTool: SdkTurnItem = {
            ...base,
            id: "tc1",
            kind: "tool_call",
            toolName: "taskflow/html_render",
            status: "completed",
            htmlRender: render,
        };
        const finished = buildFeedRows(
            sdkState([screenshotTool, htmlTool, assistant("a1")]),
            false,
            {
                ...SUPPORTED,
                hideWorkDetails: true,
            },
        );
        expect(finished.map((r) => r.kind)).toEqual(["tool-images", "html-render", "assistant"]);

        const streaming = buildFeedRows(
            sdkState([command("c1"), assistant("a1", { text: "Answer", streaming: true })]),
            true,
            { ...SUPPORTED, hideWorkDetails: true },
        );
        expect(streaming.map((r) => r.kind)).toEqual(["assistant"]);

        const asking = buildFeedRows(sdkState([command("c1")], [question]), true, {
            ...SUPPORTED,
            hideWorkDetails: true,
        });
        expect(asking.map((r) => r.kind)).toEqual(["question"]);
    });
});

describe("buildFeedRows queued prompts", () => {
    test("emits queued and optimistic rows, deduplicates by clientMessageId, and gates canSendNow on readOnly/slash/steering", () => {
        const base = sdkState([assistant("a1", { text: "Working" })]);
        base.snapshotMeta.activeSteering = true;
        base.queuedPrompts = [
            {
                id: "q1",
                revision: 1,
                text: "Next step",
                createdAt: "2026-12-21T00:00:00.000Z",
                clientMessageId: "cm_1",
            },
            {
                id: "q2",
                revision: 1,
                text: "/compact",
                createdAt: "2026-12-21T00:00:01.000Z",
            },
        ];
        base.optimisticQueuedPrompts = [
            { clientMessageId: "cm_1", text: "Next step", createdAt: "2026-12-21T00:00:00.000Z" },
            { clientMessageId: "cm_2", text: "Saving item", createdAt: "2026-12-21T00:00:02.000Z" },
        ];

        const liveRows = buildFeedRows(base, true, SUPPORTED);
        const queuedRows = liveRows.filter((r) => r.kind === "queued");
        expect(queuedRows).toHaveLength(3);
        expect(queuedRows[0]?.canSendNow).toBe(true);
        expect(queuedRows[1]?.canSendNow).toBe(false); // slash command cannot steer
        expect(queuedRows[2]?.pending).toBe(true);

        const readOnlyRows = buildFeedRows(base, false, { ...SUPPORTED, readOnly: true });
        const roQueued = readOnlyRows.filter((r) => r.kind === "queued");
        expect(roQueued.every((r) => r.readOnly && !r.canSendNow)).toBe(true);
    });
});
