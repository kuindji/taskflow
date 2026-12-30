import { describe, expect, test } from "bun:test";
import type { SdkPendingApprovalRequest, SessionRef, TaskWorktree } from "@taskflow/shared";

import { buildChatList, chatRowLabel, newChatWorkspace } from "./chat-list";
import { buildMasterWorkspace, buildSidebar } from "./sidebar-model";
import { makeProject, makeSession, makeTask } from "./sidebar-test-fixtures";

type SidebarInput = Parameters<typeof buildSidebar>[0];

const NOON = "2026-12-16T12:00:00.000Z";
const now = new Date("2026-12-16T12:05:00.000Z");

const chat = (id: string, createdAt = NOON) =>
    makeSession({ id, type: "claude", mode: "sdk", label: `Chat ${id}`, createdAt });

const worktree = (patch: Partial<TaskWorktree>): TaskWorktree => ({
    enabled: true,
    path: null,
    branch: "task/walls",
    pr: null,
    ...patch,
});
const READY = worktree({ path: "/src/walls" });
const PENDING = worktree({});
const FAILED = worktree({ setupError: "no space left" });

const stats = (branch: string | null) => ({
    branch,
    additions: 0,
    deletions: 0,
    fileCount: 0,
    ahead: 0,
    behind: 0,
    hasChanges: false,
    diffDisabled: false,
    commitDisabled: false,
});

function build(patch: Partial<SidebarInput> & { masterSessions?: SessionRef[] }) {
    const { masterSessions = [], ...rest } = patch;
    const input: SidebarInput = {
        projects: [makeProject({ id: "p1", name: "Taskflow" })],
        tasks: [],
        archivedTasks: [],
        changeStats: {},
        sessionStatuses: {},
        sessionOutcomes: {},
        pendingCountsBySession: {},
        pendingKindBySession: {},
        pendingSinceBySession: {},
        pendingApprovalBySession: {},
        unsentSince: {},
        ...rest,
    };
    const sections = buildSidebar(input);
    const master = buildMasterWorkspace({ ...input, masterSessions });
    return { sections, master, groups: buildChatList(sections, master) };
}
const task = (id: string, patch: Partial<Parameters<typeof makeTask>[0]> = {}) =>
    makeTask({ id, projectId: "p1", title: `Task ${id}`, ...patch });

describe("buildChatList", () => {
    test("lists agents, as chats and in terminals, by urgency; no shells or editors", () => {
        const { groups } = build({
            projects: [
                makeProject({
                    id: "p1",
                    name: "Taskflow",
                    sessions: [
                        chat("idle"),
                        makeSession({ id: "shell", type: "shell" }),
                        makeSession({ id: "editor", type: "editor" }),
                    ],
                }),
            ],
            tasks: [
                task("t1", {
                    sessions: [
                        makeSession({ id: "cli", type: "claude", mode: "cli" }),
                        chat("busy"),
                    ],
                }),
            ],
            masterSessions: [chat("in-master", "2026-12-16T13:00:00.000Z")],
            sessionStatuses: { cli: "attention", busy: "working" },
        });
        expect(
            groups.map(({ title, rows }) => [
                title,
                rows.map(({ sessionId, workspaceId, project, task: name }) => [
                    sessionId,
                    workspaceId,
                    project,
                    name,
                ]),
            ]),
        ).toEqual([
            ["Your turn", [["cli", "t1", "Taskflow", "Task t1"]]],
            ["Working", [["busy", "t1", "Taskflow", "Task t1"]]],
            [
                "Idle",
                [
                    ["in-master", "master", "Master Workspace", null],
                    ["idle", "project:p1", "Taskflow", null],
                ],
            ],
        ]);
    });

    test("the branch is the one the files are on", () => {
        const { groups } = build({
            projects: [makeProject({ id: "p1", name: "Taskflow", sessions: [chat("project")] })],
            tasks: [
                task("plain", { sessions: [chat("plain")] }),
                task("ready", { worktree: READY, sessions: [chat("ready")] }),
                task("moved", { worktree: READY, sessions: [chat("moved")] }),
                task("pending", { worktree: PENDING, sessions: [chat("pending")] }),
                task("failed", { worktree: FAILED, sessions: [chat("failed")] }),
            ],
            changeStats: { p1: stats("main"), moved: stats("other") },
            masterSessions: [chat("in-master")],
        });
        const rows = groups.flatMap((group) => group.rows);
        expect(Object.fromEntries(rows.map((row) => [row.sessionId, row.branch]))).toEqual({
            project: "main",
            plain: "main",
            ready: "task/walls",
            moved: "other",
            pending: null,
            failed: null,
            "in-master": null,
        });
    });
});

test("a workspace whose worktree isn't there can't start a chat", () => {
    const { sections } = build({
        tasks: [
            task("plain"),
            task("ready", { worktree: READY }),
            task("pending", { worktree: PENDING }),
            task("failed", { worktree: FAILED }),
        ],
    });
    const tasks = sections[0]?.tasks ?? [];
    expect(Object.fromEntries(tasks.map(({ id, canStart }) => [id, canStart]))).toEqual({
        plain: true,
        ready: true,
        pending: false,
        failed: false,
    });
});

describe("chatRowLabel", () => {
    const label = (patch: Partial<SidebarInput>, at = now) => {
        const row = build(patch).groups[0]?.rows[0];
        if (!row) throw new Error("no row");
        return chatRowLabel(row, at);
    };

    test("says what the row shows", () => {
        expect(
            label({
                tasks: [task("t1", { worktree: READY, sessions: [chat("a")] })],
                sessionStatuses: { a: "working" },
            }),
        ).toBe("Chat a, working, Taskflow / Task t1, branch task/walls, 5m");
    });

    test("leaves out what isn't known", () => {
        const projects = [
            makeProject({ id: "p1", name: "Taskflow", sessions: [chat("a", "no date")] }),
        ];
        expect(label({ projects })).toBe("Chat a, idle, Taskflow");
    });

    test("an approval says what is asked", () => {
        const approval = {
            requestId: "r1",
            title: "Run the tests",
        } as SdkPendingApprovalRequest;
        expect(
            label({
                projects: [makeProject({ id: "p1", name: "Taskflow", sessions: [chat("a")] })],
                sessionStatuses: { a: "attention" },
                pendingCountsBySession: { a: 1 },
                pendingKindBySession: { a: "approval" },
                pendingSinceBySession: { a: NOON },
                pendingApprovalBySession: { a: approval },
            }),
        ).toBe("Chat a, needs approval · Run the tests, Taskflow, 5m");
    });
});

describe("newChatWorkspace", () => {
    const pick = (patch: Parameters<typeof build>[0], selectedId: string | null = null) => {
        const { sections, master, groups } = build(patch);
        return newChatWorkspace(sections, master, groups, selectedId)?.id ?? null;
    };
    const tasks = [
        task("old", { sessions: [chat("old", "2026-12-16T09:00:00.000Z")] }),
        task("new", { sessions: [chat("new", "2026-12-16T11:00:00.000Z")] }),
        task("broken", { worktree: FAILED, sessions: [chat("broken")] }),
    ];

    test("the selected workspace", () => {
        expect(pick({ tasks }, "old")).toBe("old");
        expect(pick({ tasks }, "master")).toBe("master");
    });

    test("else the newest chat's, whatever its group", () => {
        expect(pick({ tasks, sessionStatuses: { old: "attention" } })).toBe("new");
        expect(pick({ tasks }, "gone")).toBe("new");
    });

    test("never one that can't start", () => {
        expect(pick({ tasks }, "broken")).toBe("new");
    });

    test("else the first project, else Master, else nothing", () => {
        expect(pick({})).toBe("project:p1");
        expect(pick({ projects: [] })).toBe("master");
        expect(newChatWorkspace([], null, [], null)).toBeNull();
    });
});
