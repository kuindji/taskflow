import { expect, test } from "bun:test";
import type { Project, SessionRef, Task, TaskWorktree } from "@taskflow/shared";
import type { Scoped } from "@/lib/backend-scope";
import { createSessionTab } from "@/stores/session-helpers";
import { buildChatRows } from "./chat-rows";

type Input = Parameters<typeof buildChatRows>[0];

function chat(id: string, changes: Partial<SessionRef> = {}): SessionRef {
    return {
        id,
        type: "claude",
        mode: "sdk",
        label: `chat ${id}`,
        createdAt: "2026-12-23T08:00:00.000Z",
        state: "live",
        ...changes,
    };
}

function project(
    id: string,
    sessions: SessionRef[],
    changes: Partial<Scoped<Project>> = {},
): Scoped<Project> {
    return {
        id,
        name: `Project ${id}`,
        path: `/repo/${id}`,
        sessions,
        attributes: [],
        createdAt: "2026-12-23T08:00:00.000Z",
        backendId: "local",
        ...changes,
    };
}

function task(
    id: string,
    sessions: SessionRef[],
    changes: Partial<Scoped<Task>> = {},
): Scoped<Task> {
    return {
        id,
        projectId: "p1",
        title: `Task ${id}`,
        description: "",
        notes: "",
        worktree: { enabled: false, path: null, branch: null, pr: null },
        sessions,
        attributes: [],
        createdAt: "2026-12-23T08:00:00.000Z",
        status: "active",
        archivedAt: null,
        pinned: false,
        backendId: "local",
        ...changes,
    };
}

function build(changes: Partial<Input>) {
    return buildChatRows({
        projects: [],
        tasks: [],
        masterTabs: [],
        primaryId: "local",
        liveIds: ["local", "laptop"],
        machines: [
            { id: "local", displayName: "Mac Studio" },
            { id: "laptop", displayName: "Laptop" },
        ],
        sessionStatus: {},
        pending: {},
        outcomes: {},
        unsentSince: {},
        branchByTarget: {},
        ...changes,
    });
}

const listed = (changes: Partial<Input>) =>
    build(changes).map(({ title, rows }) => [title, rows.map((row) => row.sessionId)]);

const worktree = (changes: Partial<TaskWorktree>): Pick<Scoped<Task>, "worktree"> => ({
    worktree: { enabled: true, path: null, branch: "task/walls", pr: null, ...changes },
});

test("lists agents in chats and terminals by urgency, and no shells or editors", () => {
    expect(
        listed({
            projects: [
                project("p1", [
                    chat("idle"),
                    chat("shell", { type: "shell", mode: "cli" }),
                    chat("editor", { type: "editor", mode: "cli" }),
                    chat("stopped", { state: "interrupted" }),
                ]),
            ],
            tasks: [
                task("t1", [
                    chat("done-in-terminal", { mode: "cli" }),
                    chat("busy", { type: "codex" }),
                ]),
            ],
            masterTabs: [createSessionTab(chat("asks"))],
            sessionStatus: { "done-in-terminal": "attention", busy: "working", asks: "attention" },
            pending: { asks: { backendId: "local", count: 1, kind: "question", since: null } },
        }),
    ).toEqual([
        ["Needs you", ["asks"]],
        ["Your turn", ["done-in-terminal"]],
        ["Working", ["busy"]],
        ["Idle", ["idle"]],
        ["Interrupted", ["stopped"]],
    ]);
});

test("in a group the newest is first, and one of unknown age last", () => {
    const { createdAt: _, ...unknown } = createSessionTab(chat("unknown"));
    expect(
        listed({
            projects: [
                project("p1", [
                    chat("old", { createdAt: "2026-12-23T07:00:00.000Z" }),
                    chat("new", { createdAt: "2026-12-23T09:00:00.000Z" }),
                ]),
            ],
            masterTabs: [unknown],
        }),
    ).toEqual([["Idle", ["new", "old", "unknown"]]]);
});

test("each row has its project, task and branch", () => {
    const [group] = build({
        projects: [project("p1", [chat("in-project")])],
        tasks: [
            task("plain", [chat("plain")]),
            task("ready", [chat("ready")], worktree({ path: "/wt/ready" })),
            task("sub", [chat("sub")], { parentId: "moved", ...worktree({ path: "/wt/moved" }) }),
            task("moved", [chat("moved")], worktree({ path: "/wt/moved" })),
            task("pending", [chat("pending")], worktree({})),
            task("failed", [chat("failed")], worktree({ setupError: "disk full" })),
        ],
        masterTabs: [createSessionTab(chat("master"))],
        branchByTarget: { p1: "main", moved: "other" },
    });
    const places = group?.rows.map((row) => [row.sessionId, [row.project, row.task, row.branch]]);
    expect(Object.fromEntries(places ?? [])).toEqual({
        "in-project": ["Project p1", null, "main"],
        plain: ["Project p1", "Task plain", "main"],
        ready: ["Project p1", "Task ready", "task/walls"],
        moved: ["Project p1", "Task moved", "other"],
        sub: ["Project p1", "Task sub", "other"],
        pending: ["Project p1", "Task pending", null],
        failed: ["Project p1", "Task failed", null],
        master: ["Master Workspace", null, null],
    });
});

test("the machine is named only when the rows span machines", () => {
    const here = project("p1", [chat("a")]);
    const there = project("p2", [chat("b")], { backendId: "laptop", name: "Project p1" });
    const machinesOf = (changes: Partial<Input>) =>
        Object.fromEntries(
            build(changes).flatMap(({ rows }) => rows.map((row) => [row.sessionId, row.machine])),
        );
    expect(machinesOf({ projects: [here] })).toEqual({ a: null });
    expect(machinesOf({ projects: [here, there] })).toEqual({ a: "Mac Studio", b: "Laptop" });
    expect(machinesOf({ projects: [here, there], liveIds: ["local"] })).toEqual({ a: null });
});
