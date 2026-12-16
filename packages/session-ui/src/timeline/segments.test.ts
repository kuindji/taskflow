import { describe, expect, test } from "bun:test";
import { buildTimelineSegments } from "./segments";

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
