import { expect, test } from "bun:test";
import type { Project, SessionRef, SessionStatus, Task } from "@taskflow/shared";
import type { Scoped } from "@/lib/backend-scope";
import { createSessionTab } from "@/stores/session-helpers";
import { buildAttentionRows } from "./attention-rows";

type Input = Parameters<typeof buildAttentionRows>[0];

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

/** Every id in `finished` has an unseen finished turn, recorded at the time given. */
function finished(times: Record<string, string | null>): Pick<Input, "sessionStatus" | "outcomes"> {
    const ids = Object.keys(times);
    return {
        sessionStatus: Object.fromEntries(
            ids.map((id): [string, SessionStatus] => [id, "attention"]),
        ),
        outcomes: Object.fromEntries(ids.map((id) => [id, { id: `o-${id}`, at: times[id] }])),
    };
}

function build(changes: Partial<Input>) {
    return buildAttentionRows({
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
        ...changes,
    });
}

test("a project, task, subtask and Master chat each say where they are", () => {
    const rows = build({
        projects: [project("p1", [chat("a")])],
        tasks: [
            task("t1", [chat("b", { type: "codex" })]),
            task("t2", [chat("c")], { parentId: "t1" }),
        ],
        masterTabs: [createSessionTab(chat("d"))],
        ...finished({
            a: "2026-12-23T10:04:00.000Z",
            b: "2026-12-23T10:03:00.000Z",
            c: "2026-12-23T10:02:00.000Z",
            d: "2026-12-23T10:01:00.000Z",
        }),
    });

    expect(rows).toEqual([
        {
            backendId: "local",
            owner: { projectId: "p1" },
            sessionId: "a",
            type: "claude",
            label: "chat a",
            place: "Project p1",
            attention: { reason: "finished", since: "2026-12-23T10:04:00.000Z" },
        },
        {
            backendId: "local",
            owner: { taskId: "t1" },
            sessionId: "b",
            type: "codex",
            label: "chat b",
            place: "Project p1 / Task t1",
            attention: { reason: "finished", since: "2026-12-23T10:03:00.000Z" },
        },
        {
            backendId: "local",
            owner: { taskId: "t2" },
            sessionId: "c",
            type: "claude",
            label: "chat c",
            place: "Project p1 / Task t2",
            attention: { reason: "finished", since: "2026-12-23T10:02:00.000Z" },
        },
        {
            backendId: "local",
            owner: { master: true },
            sessionId: "d",
            type: "claude",
            label: "chat d",
            place: "Master Workspace",
            attention: { reason: "finished", since: "2026-12-23T10:01:00.000Z" },
        },
    ]);
});

test("a task without a title goes by its description, then Untitled", () => {
    const rows = build({
        projects: [project("p1", [])],
        tasks: [
            task("t1", [chat("a")], { title: "", description: "Fix the login" }),
            task("t2", [chat("b")], { title: "" }),
        ],
        ...finished({ a: null, b: null }),
    });
    expect(rows.map((row) => row.place)).toEqual([
        "Project p1 / Fix the login",
        "Project p1 / Untitled",
    ]);
});

test("CLI, working and idle chats aren't listed", () => {
    const cli = chat("cli", { mode: "cli" });
    const { sessionStatus, outcomes } = finished({ cli: null, "master-cli": null });
    const rows = build({
        projects: [project("p1", [cli, chat("working"), chat("idle")])],
        masterTabs: [
            createSessionTab(chat("master-cli", { mode: undefined })),
            { id: "web", type: "browser", label: "Browser" },
        ],
        sessionStatus: { ...sessionStatus, working: "working" },
        outcomes,
        pending: { cli: { backendId: "local", count: 1, kind: "approval", since: null } },
    });
    expect(rows).toEqual([]);
});

test("open requests come before finished chats, newest first, across machines", () => {
    const wait = (backendId: string, since: string | null) =>
        ({ backendId, count: 1, kind: "approval", since }) as const;
    const rows = build({
        projects: [
            project("p1", [chat("done-old"), chat("ask-old"), chat("ask-untimed")]),
            project("p2", [chat("done-new"), chat("ask-new")], { backendId: "laptop" }),
        ],
        ...finished({
            "done-old": "2026-12-23T11:00:00.000Z",
            "done-new": "2026-12-23T12:00:00.000Z",
            // Also finished a turn: its open request decides.
            "ask-old": "2026-12-23T13:00:00.000Z",
        }),
        pending: {
            "ask-old": wait("local", "2026-12-23T09:00:00.000Z"),
            "ask-new": wait("laptop", "2026-12-23T10:00:00.000Z"),
            "ask-untimed": wait("local", null),
        },
    });
    expect(rows.map((row) => [row.sessionId, row.attention.reason, row.place])).toEqual([
        ["ask-new", "approval", "Laptop · Project p2"],
        ["ask-old", "approval", "Mac Studio · Project p1"],
        ["ask-untimed", "approval", "Mac Studio · Project p1"],
        ["done-new", "finished", "Laptop · Project p2"],
        ["done-old", "finished", "Mac Studio · Project p1"],
    ]);
});

test("rows from one machine don't name it, whichever it is", () => {
    const rows = build({
        projects: [
            project("p1", [chat("idle")]),
            project("p2", [chat("a")], { backendId: "laptop" }),
        ],
        ...finished({ a: null }),
    });
    expect(rows.map((row) => row.place)).toEqual(["Project p2"]);
});

test("a machine that isn't live gives no rows, its Master chats neither", () => {
    const rows = build({
        liveIds: ["laptop"],
        projects: [project("p1", [chat("a")]), project("p2", [chat("b")], { backendId: "laptop" })],
        tasks: [task("t1", [chat("c")])],
        masterTabs: [createSessionTab(chat("d"))],
        ...finished({ a: null, b: null, c: null, d: null }),
    });
    expect(rows.map((row) => row.sessionId)).toEqual(["b"]);
    expect(rows[0]?.place).toBe("Project p2");
});

test("archived tasks and tasks without a loaded project give no rows", () => {
    const rows = build({
        // The same project id on another machine is another project.
        projects: [project("p1", []), project("p2", [], { backendId: "laptop" })],
        tasks: [
            task("t1", [chat("a")], { status: "archived", archivedAt: "2026-12-23T09:00:00.000Z" }),
            task("t2", [chat("b")], { projectId: "p2" }),
        ],
        ...finished({ a: null, b: null }),
    });
    expect(rows).toEqual([]);
});

test("unsent answers come last, newest first, also in interrupted chats", () => {
    const rows = build({
        projects: [
            project("p1", [
                chat("idle"),
                chat("stopped", { state: "interrupted" }),
                chat("stopped-empty", { state: "interrupted" }),
                chat("done"),
                chat("cli", { mode: "cli" }),
            ]),
        ],
        tasks: [task("t1", [chat("in-task")])],
        masterTabs: [createSessionTab(chat("in-master", { state: "interrupted" }))],
        ...finished({ done: "2026-12-23T08:00:00.000Z" }),
        unsentSince: {
            "local:idle": "2026-12-23T10:00:00.000Z",
            "local:stopped": "2026-12-23T11:00:00.000Z",
            // Also finished a turn: that decides.
            "local:done": "2026-12-23T12:00:00.000Z",
            "local:cli": "2026-12-23T12:00:00.000Z",
            "local:in-task": "2026-12-23T09:00:00.000Z",
            "local:in-master": "2026-12-23T08:30:00.000Z",
        },
    });
    expect(rows.map((row) => [row.sessionId, row.attention.reason, row.attention.since])).toEqual([
        ["done", "finished", "2026-12-23T08:00:00.000Z"],
        ["stopped", "unsent", "2026-12-23T11:00:00.000Z"],
        ["idle", "unsent", "2026-12-23T10:00:00.000Z"],
        ["in-task", "unsent", "2026-12-23T09:00:00.000Z"],
        ["in-master", "unsent", "2026-12-23T08:30:00.000Z"],
    ]);
});

test("an unsent answer counts only for the machine it is on, and only while that is live", () => {
    const sources: Partial<Input> = {
        projects: [
            project("p1", [chat("same")]),
            project("p2", [chat("same")], { backendId: "laptop" }),
        ],
        unsentSince: { "laptop:same": "2026-12-23T10:00:00.000Z" },
    };
    expect(build(sources).map((row) => row.backendId)).toEqual(["laptop"]);
    expect(build({ ...sources, liveIds: ["local"] })).toEqual([]);
});
