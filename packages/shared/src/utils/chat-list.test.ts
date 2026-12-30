import { describe, expect, test } from "bun:test";

import type { TaskWorktree } from "../types/task";
import { chatAge, chatBranch, chatStateOf, groupOpenChats, type ChatState } from "./chat-list";

const SDK = { mode: "sdk", state: "live" } as const;
const CLI = { mode: "cli", state: "live" } as const;
const T1 = "2026-12-23T10:00:00.000Z";
const T2 = "2026-12-23T11:00:00.000Z";
const T3 = "2026-12-23T12:00:00.000Z";

describe("chatStateOf", () => {
    test("an unsent answer keeps the chat's own status", () => {
        const unsent = { reason: "unsent", since: T1 } as const;
        expect(chatStateOf(SDK, "working", unsent)).toEqual({
            group: "unsent",
            text: "unsent answer",
            status: "working",
        });
        expect(chatStateOf({ mode: "sdk", state: "interrupted" }, undefined, unsent)).toEqual({
            group: "unsent",
            text: "unsent answer",
            status: undefined,
        });
    });

    test("a finished turn", () => {
        expect(chatStateOf(SDK, "attention", { reason: "finished", since: T1 })).toEqual({
            group: "your-turn",
            text: "your turn",
            status: "attention",
        });
    });

    test("every open request needs the owner", () => {
        const text = (reason: "approval" | "question" | "plan" | "input") => {
            const state = chatStateOf(SDK, "input", { reason, since: T1 });
            expect(state).toMatchObject({ group: "needs-you", status: "input" });
            return state.text;
        };
        expect(text("approval")).toBe("needs approval");
        expect(text("question")).toBe("has a question");
        expect(text("plan")).toBe("plan ready");
        expect(text("input")).toBe("needs input");
    });

    test("an interrupted chat, whatever status it had", () => {
        const interrupted = { group: "interrupted", text: "interrupted", status: undefined };
        const state = "interrupted";
        expect(chatStateOf({ mode: "sdk", state }, undefined, null)).toEqual(
            interrupted as ChatState,
        );
        expect(chatStateOf({ mode: "cli", state }, "attention", null)).toEqual(
            interrupted as ChatState,
        );
    });

    test("an agent in a terminal that has finished, also without a mode", () => {
        const turn: ChatState = { group: "your-turn", text: "your turn", status: "attention" };
        expect(chatStateOf(CLI, "attention", null)).toEqual(turn);
        expect(chatStateOf({}, "attention", null)).toEqual(turn);
    });

    test("working and starting", () => {
        const starting: ChatState = { group: "working", text: "starting", status: "initializing" };
        expect(chatStateOf(CLI, "working", null)).toEqual({
            group: "working",
            text: "working",
            status: "working",
        });
        expect(chatStateOf(CLI, "initializing", null)).toEqual(starting);
        const resuming = { mode: "sdk", state: "resuming" } as const;
        expect(chatStateOf(resuming, undefined, null)).toEqual(starting);
        expect(chatStateOf(resuming, "initializing", null)).toEqual(starting);
    });

    test("a chat without a message yet isn't working", () => {
        expect(chatStateOf(SDK, "initializing", null)).toEqual({
            group: "idle",
            text: "not started",
            status: undefined,
        });
    });

    test("idle, also for a finished chat of a backend that sends no outcomes", () => {
        const idle: ChatState = { group: "idle", text: "idle", status: undefined };
        expect(chatStateOf(SDK, undefined, null)).toEqual(idle);
        expect(chatStateOf(SDK, "attention", null)).toEqual(idle);
    });
});

describe("groupOpenChats", () => {
    const row = (sessionId: string, group: ChatState["group"], createdAt = T1) => ({
        sessionId,
        createdAt,
        state: { group, text: "", status: undefined },
    });
    const ids = (rows: ReturnType<typeof row>[]) =>
        groupOpenChats(rows).map((group) => [group.title, ...group.rows.map((r) => r.sessionId)]);

    test("groups come in order of urgency, without the empty ones", () => {
        expect(
            ids([
                row("f", "interrupted"),
                row("e", "idle"),
                row("d", "working"),
                row("c", "unsent"),
                row("b", "your-turn"),
                row("a", "needs-you"),
            ]),
        ).toEqual([
            ["Needs you", "a"],
            ["Your turn", "b"],
            ["Unsent answers", "c"],
            ["Working", "d"],
            ["Idle", "e"],
            ["Interrupted", "f"],
        ]);
        expect(ids([row("e", "idle"), row("a", "needs-you")])).toEqual([
            ["Needs you", "a"],
            ["Idle", "e"],
        ]);
        expect(groupOpenChats([])).toEqual([]);
    });

    test("the newest chat is first, one without a date last, and ties go by id", () => {
        const rows = [
            row("none", "idle", ""),
            row("old", "idle", T1),
            row("b", "idle", T2),
            row("new", "idle", T3),
            row("a", "idle", T2),
        ];
        const before = [...rows];
        const expected = [["Idle", "new", "a", "b", "old", "none"]];
        expect(ids(rows)).toEqual(expected);
        expect(ids([...rows].reverse())).toEqual(expected);
        expect(rows).toEqual(before);
    });
});

describe("chatBranch", () => {
    const worktree = (over: Partial<TaskWorktree>): TaskWorktree => ({
        enabled: true,
        path: "/w",
        branch: "task",
        pr: null,
        ...over,
    });

    test("a project's chat and a task without a worktree are on the project's branch", () => {
        const none = worktree({ enabled: false, path: null, branch: null });
        expect(chatBranch(null, undefined, "main")).toBe("main");
        expect(chatBranch(none, undefined, "main")).toBe("main");
        expect(chatBranch(null, undefined, undefined)).toBeNull();
    });

    test("a ready worktree: what is checked out now, and its own branch until that is known", () => {
        expect(chatBranch(worktree({}), "switched", "main")).toBe("switched");
        expect(chatBranch(worktree({}), undefined, "main")).toBe("task");
        expect(chatBranch(worktree({}), null, "main")).toBeNull();
    });

    test("a pending or failed worktree has none", () => {
        expect(chatBranch(worktree({ path: null }), undefined, "main")).toBeNull();
        expect(
            chatBranch(worktree({ path: null, setupError: "no" }), undefined, "main"),
        ).toBeNull();
    });
});

test("chatAge leaves out what isn't a date", () => {
    const now = new Date(T2);
    expect(chatAge(T1, now)).toBe("1h");
    expect(chatAge("", now)).toBeNull();
});
