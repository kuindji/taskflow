import { describe, expect, test } from "bun:test";
import type { SdkPendingAttentionKind, SessionRef, UnseenOutcome } from "@taskflow/shared";

import { attentionPlaceholder, attentionRowLabel, buildAttentionList } from "./attention-list";
import { buildMasterWorkspace, buildSidebar } from "./sidebar-model";
import { makeProject, makeSession, makeTask } from "./sidebar-test-fixtures";

const T1 = "2026-12-23T10:00:00.000Z";
const T2 = "2026-12-23T11:00:00.000Z";

const chat = (id: string, label = id) => makeSession({ id, type: "claude", mode: "sdk", label });

/** The list for these workspaces; `asked` have an open request, `done` an unseen finished turn. */
function list(
    from: Partial<Pick<Parameters<typeof buildSidebar>[0], "projects" | "tasks">> & {
        masterSessions?: SessionRef[];
    },
    waiting: {
        asked?: Record<string, { kind?: SdkPendingAttentionKind; since?: string }>;
        done?: Record<string, UnseenOutcome>;
        statuses?: Record<string, "attention">;
        unsent?: Record<string, string>;
    },
) {
    const { asked = {}, done = {}, statuses = {}, unsent = {} } = waiting;
    const { masterSessions = null, ...workspaces } = from;
    const input: Parameters<typeof buildSidebar>[0] = {
        projects: [makeProject({ id: "p1", name: "Taskflow" })],
        tasks: [],
        archivedTasks: [],
        changeStats: {},
        sessionStatuses: { ...statuses },
        sessionOutcomes: done,
        pendingCountsBySession: {},
        pendingKindBySession: {},
        pendingSinceBySession: {},
        pendingApprovalBySession: {},
        unsentSince: unsent,
        ...workspaces,
    };
    for (const id of [...Object.keys(asked), ...Object.keys(done)]) {
        input.sessionStatuses[id] = "attention";
    }
    for (const [id, { kind, since }] of Object.entries(asked)) {
        input.pendingCountsBySession[id] = 1;
        if (kind) input.pendingKindBySession[id] = kind;
        if (since) input.pendingSinceBySession[id] = since;
    }
    return buildAttentionList(
        buildSidebar(input),
        buildMasterWorkspace({ ...input, masterSessions }),
    );
}

describe("buildAttentionList", () => {
    test("a project's chat and a task's chat say where they are", () => {
        const rows = list(
            {
                projects: [
                    makeProject({ id: "p1", name: "Taskflow", sessions: [chat("in-project")] }),
                ],
                tasks: [
                    makeTask({
                        id: "t1",
                        projectId: "p1",
                        title: "Auth cleanup",
                        sessions: [chat("in-task")],
                    }),
                ],
            },
            {
                asked: { "in-task": { kind: "approval", since: T1 } },
                done: { "in-project": { id: "o1", at: T2 } },
            },
        );
        expect(
            rows.map(({ sessionId, workspaceId, place, attention, pill }) => [
                sessionId,
                workspaceId,
                place,
                attention,
                pill.sessionId,
            ]),
        ).toEqual([
            [
                "in-task",
                "t1",
                "Taskflow / Auth cleanup",
                { reason: "approval", since: T1 },
                "in-task",
            ],
            [
                "in-project",
                "project:p1",
                "Taskflow",
                { reason: "finished", since: T2 },
                "in-project",
            ],
        ]);
    });

    test("the master workspace's chats are listed under its name", () => {
        const rows = list(
            {
                projects: [makeProject({ id: "p1", name: "Taskflow", sessions: [chat("a")] })],
                masterSessions: [chat("in-master"), chat("quiet")],
            },
            {
                asked: { "in-master": { kind: "question", since: T1 } },
                done: { a: { id: "o1", at: T2 } },
            },
        );
        expect(rows.map((row) => [row.sessionId, row.workspaceId, row.place])).toEqual([
            ["in-master", "master", "Master Workspace"],
            ["a", "project:p1", "Taskflow"],
        ]);
    });

    test("unsent answers come last, also of an interrupted chat, and say so to VoiceOver", () => {
        const rows = list(
            {
                projects: [
                    makeProject({
                        id: "p1",
                        name: "Taskflow",
                        sessions: [
                            { ...chat("interrupted"), state: "interrupted" },
                            chat("unsent"),
                            chat("done"),
                            chat("asked"),
                            makeSession({ id: "cli", type: "claude", label: "cli" }),
                        ],
                    }),
                ],
            },
            {
                asked: { asked: { kind: "plan", since: T1 } },
                done: { done: { id: "o1", at: T1 } },
                unsent: { interrupted: T1, unsent: T2, done: T2, asked: T2, cli: T2 },
            },
        );
        expect(rows.map(({ sessionId, attention }) => [sessionId, attention.reason])).toEqual([
            ["asked", "plan"],
            ["done", "finished"],
            ["unsent", "unsent"],
            ["interrupted", "unsent"],
        ]);
        const row = rows[2];
        if (!row) throw new Error("no row");
        expect(attentionRowLabel(row, new Date("2026-12-23T11:03:00.000Z"))).toBe(
            "unsent, unsent answer, Taskflow, 3m",
        );
        // The chat's own status doesn't change.
        expect(row.pill.status).toBe("idle");
    });

    test("CLI sessions, subtasks' chats and interrupted chats aren't listed", () => {
        const rows = list(
            {
                tasks: [
                    makeTask({
                        id: "t1",
                        projectId: "p1",
                        title: "Parent",
                        sessions: [
                            makeSession({ id: "cli", type: "claude", label: "cli" }),
                            { ...chat("interrupted"), state: "interrupted" },
                        ],
                    }),
                    makeTask({
                        id: "t2",
                        projectId: "p1",
                        parentId: "t1",
                        title: "Sub",
                        sessions: [chat("in-subtask")],
                    }),
                ],
            },
            {
                asked: { interrupted: { kind: "plan", since: T1 } },
                done: { "in-subtask": { id: "o1", at: T1 } },
                statuses: { cli: "attention" },
            },
        );
        expect(rows).toEqual([]);
    });

    test("a waiting chat in a hidden project is listed", () => {
        const rows = list(
            {
                projects: [
                    makeProject({ id: "p1", name: "Old", hidden: true, sessions: [chat("a")] }),
                ],
            },
            { done: { a: { id: "o1", at: T1 } } },
        );
        expect(rows.map((row) => row.place)).toEqual(["Old"]);
    });

    test("open requests first, newest first, without a time last", () => {
        const ids = ["done-old", "done-new", "asked-untimed", "asked-old", "asked-new"];
        const rows = list(
            {
                projects: [
                    makeProject({
                        id: "p1",
                        name: "Taskflow",
                        sessions: ids.map((id) => chat(id)),
                    }),
                ],
            },
            {
                asked: {
                    "asked-untimed": {},
                    "asked-old": { kind: "plan", since: T1 },
                    "asked-new": { kind: "question", since: T2 },
                },
                done: { "done-old": { id: "o1", at: T1 }, "done-new": { id: "o2", at: T2 } },
            },
        );
        expect(rows.map((row) => row.sessionId)).toEqual([
            "asked-new",
            "asked-old",
            "asked-untimed",
            "done-new",
            "done-old",
        ]);
    });
});

test("attentionPlaceholder", () => {
    const EMPTY = "Nothing needs you right now.";
    const unreachable = "Can't reach this machine.";
    // kind, ready, loaded, failed
    expect(attentionPlaceholder("unreachable", false, true, false, EMPTY)).toBe(unreachable);
    expect(attentionPlaceholder("revoked", false, true, false, EMPTY)).toBe(unreachable);
    expect(attentionPlaceholder("connected", false, true, false, EMPTY)).toBe("Reconnecting…");
    expect(attentionPlaceholder("connected", false, true, true, EMPTY)).toBe("Reconnecting…");
    expect(attentionPlaceholder("connected", true, true, true, EMPTY)).toBeNull();
    expect(attentionPlaceholder("connected", true, false, true, EMPTY)).toBeNull();
    expect(attentionPlaceholder("connecting", false, false, false, EMPTY)).toBe("Connecting…");
    expect(attentionPlaceholder("connected", true, false, false, EMPTY)).toBe("Connecting…");
    expect(attentionPlaceholder("connected", true, true, false, EMPTY)).toBe(EMPTY);
});

test("attentionRowLabel", () => {
    const label = (since?: string) => {
        const [row] = list(
            {
                tasks: [
                    makeTask({
                        id: "t1",
                        projectId: "p1",
                        title: "Auth cleanup",
                        sessions: [chat("a", "Fix login redirect")],
                    }),
                ],
            },
            { asked: { a: { kind: "approval", since } } },
        );
        if (!row) throw new Error("no row");
        return attentionRowLabel(row, new Date("2026-12-23T10:12:30.000Z"));
    };
    expect(label(T1)).toBe("Fix login redirect, needs approval, Taskflow / Auth cleanup, 12m");
    expect(label()).toBe("Fix login redirect, needs approval, Taskflow / Auth cleanup");
});
