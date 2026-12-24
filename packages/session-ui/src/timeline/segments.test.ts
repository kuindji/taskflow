import { describe, expect, test } from "bun:test";
import type { SdkAssistantMessageItem, SdkTurnItem } from "@taskflow/shared";
import {
    buildTimelineSegments,
    describeWorkItemPreview,
    findFoldedNoteIds,
    shouldShowMinimalWorkingIndicator,
    summarizeWorkGroup,
} from "./segments";

const base = { turnId: "t1", createdAt: "2026-01-01T00:00:00Z" };
const reasoning = (id: string, streaming: boolean): SdkTurnItem => ({
    ...base,
    id,
    kind: "reasoning",
    text: "secret thoughts",
    streaming,
});
const command = (id: string, status: "running" | "completed"): SdkTurnItem => ({
    ...base,
    id,
    kind: "command_execution",
    command: "git -C /some/long/path log --oneline",
    status,
    output: "",
});
const read = (id: string): SdkTurnItem => ({
    ...base,
    id,
    kind: "file_read",
    path: "a.ts",
    status: "completed",
});

const assistant = (
    id: string,
    turnId = "t1",
    phase?: "commentary" | "final_answer",
): SdkTurnItem => ({
    ...base,
    turnId,
    id,
    kind: "assistant_message",
    text: id,
    streaming: false,
    ...(phase ? { phase } : {}),
});
const user = (id: string, turnId: string): SdkTurnItem => ({
    ...base,
    turnId,
    id,
    kind: "user_message",
    text: id,
});
const byId = (items: SdkTurnItem[]) => Object.fromEntries(items.map((item) => [item.id, item]));

describe("buildTimelineSegments", () => {
    test("groups consecutive work-log items between messages", () => {
        expect(
            buildTimelineSegments(
                ["a", "b", "c", "d"],
                ["assistant_message", "command_execution", "file_change", "assistant_message"],
            ),
        ).toEqual([
            { type: "item", itemId: "a" },
            {
                type: "work_group",
                groupKey: "work:b",
                itemIds: ["b", "c"],
                hasFollowingAssistant: true,
                isTrailing: false,
            },
            { type: "item", itemId: "d" },
        ]);
    });

    test("marks a trailing work group", () => {
        expect(buildTimelineSegments(["a", "b"], ["user_message", "reasoning"])).toEqual([
            { type: "item", itemId: "a" },
            {
                type: "work_group",
                groupKey: "work:b",
                itemIds: ["b"],
                hasFollowingAssistant: false,
                isTrailing: true,
            },
        ]);
    });

    test("skips empty ids", () => {
        expect(
            buildTimelineSegments(["", "a", ""], ["tool_call", "assistant_message", "file_read"]),
        ).toEqual([{ type: "item", itemId: "a" }]);
    });

    const kinds = [
        "command_execution",
        "assistant_message",
        "command_execution",
        "assistant_message",
    ] as const;

    test("a folded note joins the steps on both its sides", () => {
        expect(buildTimelineSegments(["c1", "a1", "c2", "a2"], kinds, new Set(["a1"]))).toEqual([
            {
                type: "work_group",
                groupKey: "work:c1",
                itemIds: ["c1", "a1", "c2"],
                hasFollowingAssistant: true,
                isTrailing: false,
            },
            { type: "item", itemId: "a2" },
        ]);
        expect(
            buildTimelineSegments(["c1", "a1", "c2", "a2"], kinds).map((segment) => segment.type),
        ).toEqual(["work_group", "item", "work_group", "item"]);
    });

    test("a group is named after its first step, not a note before it", () => {
        const keys = (ids: string[], groupKinds: SdkTurnItem["kind"][], notes: string[]) =>
            buildTimelineSegments(ids, groupKinds, new Set(notes)).map((segment) =>
                segment.type === "work_group" ? segment.groupKey : segment.itemId,
            );
        expect(keys(["a0", "c1"], ["assistant_message", "command_execution"], ["a0"])).toEqual([
            "work:c1",
        ]);
        expect(keys(["a0", "a1"], ["assistant_message", "assistant_message"], ["a0"])).toEqual([
            "work:a0",
            "a1",
        ]);
    });
});

describe("describeWorkItemPreview", () => {
    test("a command reads as running or ran, without the command itself", () => {
        expect(describeWorkItemPreview(command("c", "running"))).toBe("Running command");
        expect(describeWorkItemPreview(command("c", "completed"))).toBe("Ran command");
    });

    test("reasoning reads as thinking, never its text", () => {
        expect(describeWorkItemPreview(reasoning("r", true))).toBe("Thinking…");
    });
});

describe("summarizeWorkGroup", () => {
    test("reasoning is never a step", () => {
        const items = [reasoning("r1", false), read("f1"), reasoning("r2", false)];
        expect(summarizeWorkGroup(["r1", "f1", "r2"], byId(items))).toEqual({
            stepIds: ["f1"],
            noteCount: 0,
            active: false,
            preview: "Read a.ts",
            counts: { reads: 1, edits: 0, commands: 0, searches: 0, tools: 0, todos: 0 },
        });
    });

    test("streaming reasoning makes the group active and read as thinking", () => {
        const items = [command("c1", "completed"), reasoning("r1", true)];
        expect(summarizeWorkGroup(["c1", "r1"], byId(items))).toEqual({
            stepIds: ["c1"],
            noteCount: 0,
            active: true,
            preview: "Thinking…",
            counts: { reads: 0, edits: 0, commands: 1, searches: 0, tools: 0, todos: 0 },
        });
    });

    test("a running command shows as the live preview", () => {
        const items = [read("f1"), command("c1", "running")];
        expect(summarizeWorkGroup(["f1", "c1"], byId(items))).toMatchObject({
            active: true,
            preview: "Running command",
            counts: { reads: 1, edits: 0, commands: 1, searches: 0, tools: 0, todos: 0 },
        });
    });

    test("a group of finished reasoning only has no steps and no preview", () => {
        expect(summarizeWorkGroup(["r1"], byId([reasoning("r1", false)]))).toEqual({
            stepIds: [],
            noteCount: 0,
            active: false,
            preview: "",
            counts: { reads: 0, edits: 0, commands: 0, searches: 0, tools: 0, todos: 0 },
        });
    });
});

describe("summarizeWorkGroup with notes", () => {
    test("a note isn't a step", () => {
        const items = [assistant("a1"), command("c1", "completed"), assistant("a2")];
        expect(summarizeWorkGroup(["a1", "c1", "a2"], byId(items))).toEqual({
            stepIds: ["c1"],
            noteCount: 2,
            active: false,
            preview: "Ran command",
            counts: { reads: 0, edits: 0, commands: 1, searches: 0, tools: 0, todos: 0 },
        });
    });
});

describe("findFoldedNoteIds", () => {
    const cmd = command("c1", "completed");
    const note = (extra: Partial<SdkAssistantMessageItem> = {}): SdkTurnItem => ({
        ...base,
        id: "a1",
        kind: "assistant_message",
        text: "Checking.",
        streaming: false,
        phase: "commentary",
        ...extra,
    });
    const cases: { name: string; items: SdkTurnItem[]; folded: string[] }[] = [
        { name: "a note before a step", items: [note(), cmd], folded: ["a1"] },
        { name: "a note on its own", items: [note()], folded: [] },
        { name: "a note being written", items: [note({ streaming: true })], folded: [] },
        {
            name: "a note before the answer",
            items: [note(), assistant("a2", "t1", "final_answer")],
            folded: ["a1"],
        },
        {
            name: "a note before a plan",
            items: [
                note(),
                {
                    ...base,
                    id: "p1",
                    kind: "proposed_plan",
                    markdown: "Plan",
                    streaming: false,
                    status: "proposed",
                },
            ],
            folded: ["a1"],
        },
        {
            name: "a reply before a step",
            items: [assistant("a1", "t1", "final_answer"), cmd],
            folded: [],
        },
        { name: "unmarked before a step", items: [assistant("a1"), cmd], folded: ["a1"] },
        {
            name: "unmarked before reasoning",
            items: [assistant("a1"), reasoning("r1", false)],
            folded: ["a1"],
        },
        { name: "unmarked before unmarked", items: [assistant("a1"), assistant("a2")], folded: [] },
        {
            name: "unmarked before the next turn's step",
            items: [assistant("a1"), { ...cmd, turnId: "t2" }],
            folded: [],
        },
        {
            name: "a note before the owner's message",
            items: [note(), user("u1", "t1"), cmd],
            folded: [],
        },
        {
            name: "a note with a generated image",
            items: [note({ generatedImages: [{ path: "/tmp/a.png" }] }), cmd],
            folded: [],
        },
        {
            name: "a note with an image",
            items: [note({ text: "![shot](/tmp/a.png)" }), cmd],
            folded: [],
        },
        {
            name: "a note with a reference-style image",
            items: [note({ text: "![shot][s]\n\n[s]: /tmp/a.png" }), cmd],
            folded: [],
        },
        {
            name: "a note with an image in code",
            items: [note({ text: "Use `![shot](/tmp/a.png)`." }), cmd],
            folded: ["a1"],
        },
        { name: "a truncated note", items: [note({ textTruncated: true }), cmd], folded: [] },
        ...["t1", "t0", ""].map((turnId) => ({
            name: `a note before a key request of turn "${turnId}" and a step`,
            items: [
                note(),
                {
                    ...base,
                    turnId,
                    id: "s1",
                    kind: "secret_request" as const,
                    label: "KEY",
                    reason: "Needed.",
                    status: "saved" as const,
                },
                cmd,
            ],
            folded: ["a1"],
        })),
        {
            name: "a note before the owner's answer to a key request",
            items: [
                note(),
                {
                    ...base,
                    id: "s1",
                    kind: "secret_answer",
                    requestId: "r1",
                    label: "KEY",
                    answer: "saved",
                },
                cmd,
            ],
            folded: [],
        },
        {
            name: "a message of an unknown turn before a step",
            items: [assistant("a1", ""), cmd],
            folded: [],
        },
    ];
    for (const { name, items, folded } of cases) {
        test(`${name}: ${folded.length ? "folds" : "stays"}`, () => {
            const ids = items.map((item) => item.id);
            expect([...findFoldedNoteIds(ids, byId(items))]).toEqual(folded);
        });
    }
});

describe("shouldShowMinimalWorkingIndicator", () => {
    test("keeps minimal working indicator visible while streaming commentary", () => {
        const streamingCommentary: SdkTurnItem = {
            ...base,
            id: "a1",
            kind: "assistant_message",
            text: "Checking files…",
            streaming: true,
            phase: "commentary",
        };
        expect(
            shouldShowMinimalWorkingIndicator(["a1"], byId([streamingCommentary]), true, 0),
        ).toBe(true);

        const streamingAnswer: SdkTurnItem = {
            ...streamingCommentary,
            phase: "final_answer",
        };
        expect(shouldShowMinimalWorkingIndicator(["a1"], byId([streamingAnswer]), true, 0)).toBe(
            false,
        );
    });
});
