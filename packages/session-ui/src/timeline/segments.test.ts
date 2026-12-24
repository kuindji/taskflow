import { describe, expect, test } from "bun:test";
import type { SdkTurnItem } from "@taskflow/shared";
import {
    buildTimelineSegments,
    describeWorkItemPreview,
    findIntermediateAssistantIds,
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

describe("findIntermediateAssistantIds", () => {
    const byId = (items: SdkTurnItem[]) => Object.fromEntries(items.map((item) => [item.id, item]));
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

    test("marks assistant narration before tool calls as intermediate and keeps final answer prominent", () => {
        const items = [
            assistant("a1"),
            command("c1", "completed"),
            assistant("a2"),
            read("r1"),
            assistant("a3"),
        ];
        expect([
            ...findIntermediateAssistantIds(
                items.map((i) => i.id),
                byId(items),
            ),
        ]).toEqual(["a2", "a1"]);
    });

    test("keeps narration intermediate across finished reasoning without flickering before answer arrives", () => {
        const items = [assistant("a1"), reasoning("r1", false)];
        expect([
            ...findIntermediateAssistantIds(
                items.map((i) => i.id),
                byId(items),
            ),
        ]).toEqual(["a1"]);
    });

    test("respects explicit Codex phase for commentary and final_answer", () => {
        const items = [
            assistant("c1", "t1", "commentary"),
            assistant("f1", "t1", "final_answer"),
            command("cmd1", "completed"),
        ];
        expect([
            ...findIntermediateAssistantIds(
                items.map((i) => i.id),
                byId(items),
            ),
        ]).toEqual(["c1"]);
    });

    test("does not cross user_message, turnId, or empty turnId boundaries", () => {
        const items = [
            user("u1", "t1"),
            assistant("a1", "t1"),
            user("u2", "t2"),
            command("c2", "completed"),
            assistant("a2", "t2"),
            assistant("a3", ""),
            { ...command("c3", "completed"), turnId: "t3" },
        ];
        // Command c2 has turnId t1? Fix c2 to t2 so u2/t2 tests user boundary, and c3 has t3 vs empty turnId.
        const fixed = items.map((item) => (item.id === "c2" ? { ...item, turnId: "t2" } : item));
        expect([
            ...findIntermediateAssistantIds(
                fixed.map((i) => i.id),
                byId(fixed),
            ),
        ]).toEqual([]);
    });

    test("a sent answer to a key request starts a new part, like the owner's message", () => {
        const items: SdkTurnItem[] = [
            assistant("a1"),
            {
                ...base,
                id: "s1",
                kind: "secret_answer",
                requestId: "r1",
                label: "KEY",
                answer: "saved",
            },
            command("cmd1", "completed"),
        ];
        expect([
            ...findIntermediateAssistantIds(
                items.map((i) => i.id),
                byId(items),
            ),
        ]).toEqual([]);
    });

    test("a key request between narration and work changes nothing, whatever turn it is from", () => {
        for (const turnId of ["t1", "t0", ""]) {
            const items: SdkTurnItem[] = [
                assistant("a1"),
                {
                    ...base,
                    turnId,
                    id: "s1",
                    kind: "secret_request",
                    label: "KEY",
                    reason: "Needed.",
                    status: "saved",
                },
                command("cmd1", "completed"),
            ];
            expect([
                ...findIntermediateAssistantIds(
                    items.map((i) => i.id),
                    byId(items),
                ),
            ]).toEqual(["a1"]);
        }
    });

    test("provisionally mutes unclassified live turn text before and after tool calls, then promotes on settle", () => {
        const streamingNarration: SdkTurnItem = {
            ...base,
            turnId: "t1",
            id: "a1",
            kind: "assistant_message",
            text: "Checking the file…",
            streaming: true,
        };
        // Before the first tool event arrives, live unclassified text is already muted.
        expect([...findIntermediateAssistantIds(["a1"], byId([streamingNarration]), "t1")]).toEqual(
            ["a1"],
        );

        // When the tool arrives, it stays muted (no flicker).
        const withTool = [streamingNarration, command("c1", "running")];
        expect([
            ...findIntermediateAssistantIds(
                withTool.map((i) => i.id),
                byId(withTool),
                "t1",
            ),
        ]).toEqual(["a1"]);

        // Explicit final_answer stays prominent even while the turn is active.
        const explicitFinal = assistant("f1", "t1", "final_answer");
        expect([...findIntermediateAssistantIds(["f1"], byId([explicitFinal]), "t1")]).toEqual([]);

        // Once the turn settles without later work, the trailing answer promotes.
        const settledAnswer = { ...streamingNarration, streaming: false };
        expect([...findIntermediateAssistantIds(["a1"], byId([settledAnswer]), null)]).toEqual([]);
    });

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
