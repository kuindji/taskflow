import { describe, expect, test } from "bun:test";
import type { SdkHtmlRender, SdkPendingRequest, SdkTurnItem } from "@taskflow/shared";

import {
    buildFeedRows,
    buildPanelRequests,
    parseWorkGroupMedia,
    planRowIndexForRequest,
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
    test("maps assistant, finished work group with its counts, assistant", () => {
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
            assistant("a1", { phase: "final_answer" }),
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
        const work = rows[1];
        expect(work?.kind === "work" && work.itemIds).toHaveLength(6);
        expect(work?.kind === "work" && work.label).toBe(
            "1 read · 1 search · 1 edit · 1 command · 1 tool · 1 checklist",
        );
        if (work?.kind !== "work") throw new Error("expected a work row");
        expect(sameWorkRow(work, { ...work, itemIds: [...work.itemIds] })).toBe(true);
        expect(sameWorkRow(work, { ...work, label: "2 reads" })).toBe(false);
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
        expect(work?.kind === "work" && work.label).toBe("Thinking…");
    });
    test("notes between steps join them, with their ids in order", () => {
        const rows = buildFeedRows(
            sdkState([
                assistant("n1"),
                command("c1"),
                assistant("n2"),
                command("c2"),
                assistant("a1"),
            ]),
            false,
            SUPPORTED,
        );
        expect(rows).toHaveLength(2);
        expect(rows[0]).toEqual({
            kind: "work",
            id: "work:c1",
            itemIds: ["n1", "c1", "n2", "c2"],
            label: "2 commands",
        });
        expect(rows[1]?.id).toBe("a1");
    });
    test("a note with no step next to it says so", () => {
        const rows = buildFeedRows(
            sdkState([assistant("n1", { phase: "commentary" }), assistant("a1")]),
            false,
            SUPPORTED,
        );
        expect(rows.map((r) => r.kind)).toEqual(["work", "assistant"]);
        expect(rows[0]?.kind === "work" && rows[0].label).toBe("Notes");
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
    test("ids are stable across two calls on equal input", () => {
        const items = [assistant("a1"), command("c1"), plan("p1")];
        const ids = (s: ReturnType<typeof sdkState>) =>
            buildFeedRows(s, true, SUPPORTED).map((r) => r.id);
        expect(ids(sdkState(items, [question]))).toEqual(ids(sdkState(items, [question])));
        expect(ids(sdkState(items, [question]))).toEqual(["work:c1", "p1"]);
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
    test("a user row carries the agent that wrote it, and compares it by its fields", () => {
        const sender = { sessionId: "s2", label: "Astra: iPad", canReply: true };
        const row = userRow(user({ sender }));
        expect(row.sender).toEqual(sender);
        expect(userRow(user()).sender).toBeUndefined();
        // The store makes new objects.
        expect(sameUserRow(row, userRow(user({ sender: { ...sender } })))).toBe(true);
        expect(sameUserRow(row, userRow(user()))).toBe(false);
        for (const change of [{ sessionId: "s3" }, { label: "Kimi" }]) {
            const other = userRow(user({ sender: { ...sender, ...change } }));
            expect(sameUserRow(row, other)).toBe(false);
        }
    });
    test("a user row carries how far a steer got, and a change to it makes the row unequal", () => {
        const waiting = userRow(user({ steer: "waiting" }));
        expect(waiting.steer).toBe("waiting");
        expect(userRow(user()).steer).toBeUndefined();
        expect(sameUserRow(waiting, userRow(user({ steer: "sent" })))).toBe(false);
        expect(sameUserRow(waiting, userRow(user({ steer: "waiting" })))).toBe(true);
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

describe("planRowIndexForRequest", () => {
    test("finds the plan row that carries a linked approval", () => {
        const rows = buildFeedRows(
            sdkState([assistant("a1"), plan("p1")], [planApproval("p1")]),
            false,
            SUPPORTED,
        );
        expect(planRowIndexForRequest(rows, "ra")).toBe(1);
        expect(planRowIndexForRequest(rows, "p1")).toBe(-1);
    });
});

describe("buildPanelRequests", () => {
    const ids = (state: ReturnType<typeof sdkState>) =>
        buildPanelRequests(state).map((request) =>
            request.kind === "secret_request" ? request.id : request.requestId,
        );

    test("questions, approvals and keys in the order they were asked", () => {
        const early = secretRequest({ id: "early", createdAt: "2026-01-01T00:00:01Z" });
        const late = secretRequest({ id: "late", createdAt: "2026-01-01T00:00:03Z" });
        const state = sdkState([], [question], { openSecretRequests: [early, late] });
        expect(ids(state)).toEqual(["early", "rq", "late"]);
    });

    test("a plan's approval is on its card, unless the plan isn't loaded", () => {
        expect(ids(sdkState([plan("p1")], [planApproval("p1"), question]))).toEqual(["rq"]);
        expect(ids(sdkState([assistant("a1")], [planApproval("missing")]))).toEqual(["ra"]);
    });
});

describe("buildFeedRows key requests", () => {
    const rowsOf = (items: SdkTurnItem[], readOnly = false) =>
        buildFeedRows(sdkState(items), false, { ...SUPPORTED, readOnly });

    test("an open request, or an answer that may not have arrived, adds no row", () => {
        const unconfirmed = secretRequest({
            id: "s2",
            status: "saved",
            delivery: "unconfirmed",
        });
        const rows = rowsOf([secretRequest(), unconfirmed, assistant("a1")]);
        expect(rows.map((row) => row.kind)).toEqual(["assistant"]);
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

    test("a transcript says how each request ended", () => {
        const open = secretRequest();
        expect(rowsOf([open], true)).toEqual([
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
            sdkState([
                assistant("n1"),
                command("c1"),
                assistant("a1", { text: "Answer", streaming: true }),
            ]),
            true,
            { ...SUPPORTED, hideWorkDetails: true },
        );
        expect(streaming.map((r) => r.id)).toEqual(["a1"]);

        const asking = buildFeedRows(sdkState([command("c1")], [question]), true, {
            ...SUPPORTED,
            hideWorkDetails: true,
        });
        expect(asking).toEqual([]);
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

    test("an agent's queued message names it, and a leading slash doesn't make it a command", () => {
        const sender = { sessionId: "s2", label: "Astra: iPad", canReply: true };
        const state = sdkState([assistant("a1", { text: "Working" })]);
        state.snapshotMeta.activeSteering = true;
        const prompt = { revision: 1, text: "/compact", createdAt: "2026-12-21T00:00:00.000Z" };
        state.queuedPrompts = [
            { ...prompt, id: "q1", sender },
            { ...prompt, id: "q2" },
        ];
        const rows = buildFeedRows(state, true, SUPPORTED).filter((r) => r.kind === "queued");
        expect(rows.map((r) => r.sender)).toEqual([sender, undefined]);
        expect(rows.map((r) => r.canSendNow)).toEqual([true, false]);
    });
});
