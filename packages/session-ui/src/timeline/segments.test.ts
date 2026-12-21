import { describe, expect, test } from "bun:test";
import type { SdkTurnItem } from "@taskflow/shared";
import { buildTimelineSegments, describeWorkItemPreview, summarizeWorkGroup } from "./segments";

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
    const byId = (items: SdkTurnItem[]) => Object.fromEntries(items.map((item) => [item.id, item]));

    test("reasoning is never a step", () => {
        const items = [reasoning("r1", false), read("f1"), reasoning("r2", false)];
        expect(summarizeWorkGroup(["r1", "f1", "r2"], byId(items))).toEqual({
            stepIds: ["f1"],
            active: false,
            preview: "Read a.ts",
            counts: { reads: 1, edits: 0, commands: 0, searches: 0, tools: 0, todos: 0 },
        });
    });

    test("streaming reasoning makes the group active and read as thinking", () => {
        const items = [command("c1", "completed"), reasoning("r1", true)];
        expect(summarizeWorkGroup(["c1", "r1"], byId(items))).toEqual({
            stepIds: ["c1"],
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
            active: false,
            preview: "",
            counts: { reads: 0, edits: 0, commands: 0, searches: 0, tools: 0, todos: 0 },
        });
    });
});
