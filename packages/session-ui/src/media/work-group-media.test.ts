import { describe, expect, test } from "bun:test";
import type { SdkTurnItem } from "@taskflow/shared";
import { collectWorkGroupRenders } from "./work-group-media";

const BASE = { turnId: "t1", createdAt: "2026-12-20T00:00:00.000Z" };

describe("collectWorkGroupRenders", () => {
    test("returns only completed tool calls with htmlRender in item order", () => {
        const items: SdkTurnItem[] = [
            {
                ...BASE,
                id: "call-1",
                kind: "tool_call",
                toolName: "taskflow/html_render",
                status: "completed",
                htmlRender: { renderId: "r1", title: "First", height: 240 },
            },
            {
                ...BASE,
                id: "call-2",
                kind: "tool_call",
                toolName: "taskflow/html_render",
                status: "running",
                htmlRender: { renderId: "r2", title: "Running", height: 240 },
            },
            {
                ...BASE,
                id: "call-3",
                kind: "tool_call",
                toolName: "read_file",
                status: "completed",
            },
            {
                ...BASE,
                id: "call-4",
                kind: "tool_call",
                toolName: "taskflow/html_render",
                status: "failed",
                htmlRender: { renderId: "r4", title: "Failed", height: 240 },
            },
            {
                ...BASE,
                id: "call-5",
                kind: "tool_call",
                toolName: "taskflow/html_render",
                status: "completed",
                htmlRender: { renderId: "r5", title: "Second", height: 400 },
            },
        ];

        const byId = Object.fromEntries(items.map((item) => [item.id, item]));
        const result = collectWorkGroupRenders(
            items.map((item) => item.id),
            byId,
        );

        expect(result).toEqual([
            { itemId: "call-1", render: { renderId: "r1", title: "First", height: 240 } },
            { itemId: "call-5", render: { renderId: "r5", title: "Second", height: 400 } },
        ]);
    });
});
