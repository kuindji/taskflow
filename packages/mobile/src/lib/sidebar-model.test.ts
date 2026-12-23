import { describe, expect, test } from "bun:test";
import type { ChangeStats, Project, SessionRef, Task } from "@taskflow/shared";

import {
    buildArchivedList,
    buildMasterWorkspace,
    buildSidebar,
    archivedProjectIds,
    findWorkspace,
    getSelectableProjects,
    PROJECT_WORKSPACE_PREFIX,
    cliActivityLabel,
    cliCardText,
    projectAccessibilityLabel,
    projectGitBadgeMode,
    sessionRowLabel,
    tabAccessibilityLabel,
    workspaceAccessibilityLabel,
    workspaceOfSession,
    workspaceOwner,
    type GitBadgeModel,
    type PillModel,
} from "./sidebar-model";

function makeProject(overrides: Partial<Project> & { id: string; name: string }): Project {
    return {
        path: `/src/${overrides.id}`,
        sessions: [],
        attributes: [],
        createdAt: "2026-12-16T00:00:00Z",
        ...overrides,
    };
}

function makeTask(
    overrides: Partial<Task> & { id: string; projectId: string; title: string },
): Task {
    return {
        description: "",
        notes: "",
        worktree: { enabled: false, path: null, branch: null, pr: null },
        sessions: [],
        attributes: [],
        createdAt: "2026-12-16T10:00:00Z",
        status: "active",
        archivedAt: null,
        pinned: false,
        ...overrides,
    };
}

function makeSession(
    overrides: Partial<SessionRef> & { id: string; type: SessionRef["type"] },
): SessionRef {
    return {
        label: overrides.type,
        createdAt: "2026-12-16T10:00:00Z",
        ...overrides,
    };
}

function makeStats(overrides: Partial<ChangeStats> = {}): ChangeStats {
    return {
        additions: 0,
        deletions: 0,
        fileCount: 0,
        branch: "main",
        ahead: 0,
        behind: 0,
        hasChanges: false,
        diffDisabled: false,
        commitDisabled: false,
        ...overrides,
    };
}

describe("buildSidebar", () => {
    const project1 = makeProject({
        id: "p1",
        name: "taskflow",
        sessions: [
            makeSession({ id: "s-proj-sdk", type: "claude", mode: "sdk", label: "Deps" }),
            makeSession({ id: "s-proj-shell", type: "shell", label: "zsh" }),
        ],
    });
    const project2 = makeProject({
        id: "p2",
        name: "mailtray",
    });

    const tPinned = makeTask({
        id: "t1",
        projectId: "p1",
        title: "Pinned worktree task",
        description: "Native app",
        pinned: true,
        createdAt: "2026-12-16T09:00:00Z",
        worktree: { enabled: true, path: "/wt/t1", branch: "tsk-11", pr: null },
        sessions: [
            makeSession({ id: "s-sdk-q", type: "codex", mode: "sdk", label: "Review" }),
            makeSession({ id: "s-cli-att", type: "claude", label: "claude" }),
        ],
    });
    const tNormalNewer = makeTask({
        id: "t2",
        projectId: "p1",
        title: "Interrupted session task",
        createdAt: "2026-12-16T12:00:00Z",
        sessions: [
            makeSession({
                id: "s-int",
                type: "kimi",
                mode: "sdk",
                state: "interrupted",
                label: "Icon pass",
            }),
        ],
    });
    const tNormalOlder = makeTask({
        id: "t3",
        projectId: "p1",
        title: "Editor & initializing task",
        createdAt: "2026-12-16T11:00:00Z",
        sessions: [makeSession({ id: "s-ed", type: "editor", label: "vim" })],
    });
    const tFailedRoot = makeTask({
        id: "t4",
        projectId: "p2",
        title: "Failed worktree task",
        createdAt: "2026-12-16T12:00:00Z",
        worktree: {
            enabled: true,
            path: null,
            branch: "task/failed",
            pr: null,
            setupError: "fatal: branch already checked out",
        },
    });
    const tDisabledWithArchivedFailedSubtask = makeTask({
        id: "t5",
        projectId: "p2",
        title: "Disabled root with archived failed subtask",
        createdAt: "2026-12-16T11:00:00Z",
        worktree: { enabled: false, path: null, branch: null, pr: null },
    });
    const tActiveSubtask = makeTask({
        id: "t1-sub",
        projectId: "p1",
        parentId: "t1",
        title: "Hidden subtask",
        createdAt: "2026-12-16T13:00:00Z",
    });
    const tArchivedTop = makeTask({
        id: "t-arch",
        projectId: "p1",
        title: "Archived task",
        status: "archived",
        archivedAt: "2026-12-16T14:00:00Z",
        createdAt: "2026-12-16T08:00:00Z",
    });
    const tArchivedFailedSubtask = makeTask({
        id: "t5-sub",
        projectId: "p2",
        parentId: "t5",
        title: "Archived failed subtask",
        status: "archived",
        archivedAt: "2026-12-16T14:00:00Z",
        worktree: {
            enabled: true,
            path: null,
            branch: "task/sub-failed",
            pr: null,
            setupError: "subtask worktree broken",
        },
    });

    const baseInput = {
        projects: [project1, project2],
        // Intentionally out of backend order to verify sortTasksByCreatedAtDesc is applied.
        tasks: [
            tNormalOlder,
            tActiveSubtask,
            tPinned,
            tNormalNewer,
            tFailedRoot,
            tDisabledWithArchivedFailedSubtask,
        ],
        archivedTasks: [tArchivedTop, tArchivedFailedSubtask],
        changeStats: {
            p1: makeStats({ branch: "main", additions: 4, deletions: 1, behind: 0 }),
            t1: makeStats({ branch: "tsk-11", behind: 3, additions: 12, deletions: 4 }),
        } as Record<string, ChangeStats | null>,
        sessionStatuses: {
            "s-proj-sdk": "working" as const,
            "s-sdk-q": "attention" as const,
            "s-cli-att": "attention" as const,
            "s-int": "working" as const,
            "s-ed": "initializing" as const,
        },
        pendingCountsBySession: {
            "s-sdk-q": 2,
            "s-cli-att": 1,
            "s-int": 1,
        },
        pendingKindBySession: {
            "s-sdk-q": "question" as const,
            "s-cli-att": "approval" as const,
            "s-int": "plan" as const,
        },
    };

    test("excludes subtasks and archived tasks, keeps backend order, places pinned separator once", () => {
        const sections = buildSidebar(baseInput);
        expect(sections).toHaveLength(2);

        const p1 = sections[0];
        expect(p1.projectId).toBe("p1");
        expect(p1.taskCount).toBe(3);
        expect(p1.tasks.map((t) => t.id)).toEqual(["t1", "t2", "t3"]);
        expect(p1.tasks.map((t) => t.pinnedSeparatorBefore)).toEqual([false, true, false]);

        const p2 = sections[1];
        expect(p2.tasks.map((t) => t.id)).toEqual(["t4", "t5"]);
        expect(p2.tasks.map((t) => t.pinnedSeparatorBefore)).toEqual([false, false]);
    });

    test("builds project workspace with project: prefix, project pills, and project changeStats", () => {
        const sections = buildSidebar(baseInput);
        const p1 = sections[0];
        expect(p1.branch).toBe("main");
        expect(p1.workspace.id).toBe(`${PROJECT_WORKSPACE_PREFIX}p1`);
        expect(p1.workspace.kind).toBe("project");
        expect(p1.workspace.taskId).toBeNull();
        expect(p1.workspace.git).toEqual({
            failed: false,
            branch: "main",
            behind: 0,
            additions: 4,
            deletions: 1,
        });
        expect(p1.workspace.pills.map((pill) => [pill.sessionId, pill.type, pill.mode])).toEqual([
            ["s-proj-sdk", "claude", "sdk"],
            ["s-proj-shell", "shell", "cli"],
        ]);

        const p2 = sections[1];
        expect(p2.branch).toBeNull();
        expect(p2.workspace.git).toBeNull();
    });

    test("handles CLI pills, SDK pending counts/kinds, and interrupted sessions", () => {
        const sections = buildSidebar(baseInput);
        const t1Pills = sections[0].tasks[0].pills;

        expect(t1Pills[0]).toEqual({
            sessionId: "s-sdk-q",
            type: "codex",
            label: "Review",
            mode: "sdk",
            state: "live",
            status: "input",
            pending: 2,
            pendingKind: "question",
        });

        expect(t1Pills[1]).toEqual({
            sessionId: "s-cli-att",
            type: "claude",
            label: "claude",
            mode: "cli",
            state: "live",
            status: "attention",
            pending: 0,
            pendingKind: null,
        });

        const t2Pill = sections[0].tasks[1].pills[0];
        expect(t2Pill.state).toBe("interrupted");
        expect(t2Pill.status).toBe("idle");
        expect(t2Pill.pending).toBe(0);
        expect(t2Pill.pendingKind).toBeNull();
    });

    test("populates git badge numbers and handles failed worktree and archived-subtask recovery", () => {
        const sections = buildSidebar(baseInput);
        expect(sections[0].tasks[0].git).toEqual({
            failed: false,
            branch: "tsk-11",
            behind: 3,
            additions: 12,
            deletions: 4,
        });
        expect(sections[0].tasks[1].git).toBeNull();

        const failedRoot = sections[1].tasks[0];
        expect(failedRoot.git).toEqual({
            failed: true,
            branch: "task/failed",
            behind: 0,
            additions: 0,
            deletions: 0,
        });
        expect(failedRoot.recovery).toEqual({
            rootTaskId: "t4",
            kind: "root-failed",
            error: "fatal: branch already checked out",
        });

        // Stale cached changeStats on a failed worktree must not leak counts into the failed badge.
        const withStaleFailedStats = buildSidebar({
            ...baseInput,
            changeStats: {
                ...baseInput.changeStats,
                t4: makeStats({ branch: "task/failed", behind: 4, additions: 9, deletions: 2 }),
            },
        });
        expect(withStaleFailedStats[1].tasks[0].git).toEqual({
            failed: true,
            branch: "task/failed",
            behind: 0,
            additions: 0,
            deletions: 0,
        });

        const disabledRoot = sections[1].tasks[1];
        expect(disabledRoot.git).toBeNull();
        expect(disabledRoot.recovery).toEqual({
            rootTaskId: "t5",
            kind: "subtask-cleanup",
            error: "subtask worktree broken",
        });

        // After recovery reloads archived tasks with the subtask's worktree disabled, recovery clears.
        const reloaded = buildSidebar({
            ...baseInput,
            archivedTasks: [
                tArchivedTop,
                {
                    ...tArchivedFailedSubtask,
                    worktree: { enabled: false, path: null, branch: null, pr: null },
                },
            ],
        });
        expect(reloaded[1].tasks[1].recovery).toBeNull();
    });

    test("re-sorts live TASK_CREATED and newly pinned tasks into backend order", () => {
        const newlyCreated = makeTask({
            id: "t-live",
            projectId: "p1",
            title: "Just created",
            createdAt: "2026-12-16T15:00:00Z",
        });
        const newlyPinned = { ...tNormalOlder, pinned: true };
        const sections = buildSidebar({
            ...baseInput,
            tasks: [newlyPinned, tPinned, tNormalNewer, newlyCreated],
        });
        expect(sections[0].tasks.map((t) => t.id)).toEqual(["t3", "t1", "t-live", "t2"]);
        expect(sections[0].tasks.map((t) => t.pinnedSeparatorBefore)).toEqual([
            false,
            false,
            true,
            false,
        ]);
    });

    test("computes aggregate priority: attention > working > initializing > idle", () => {
        const p = makeProject({
            id: "p",
            name: "proj",
            sessions: [makeSession({ id: "s1", type: "claude", mode: "sdk" })],
        });
        const t = makeTask({
            id: "t",
            projectId: "p",
            title: "Task",
            sessions: [makeSession({ id: "s2", type: "codex", mode: "sdk" })],
        });
        const run = (sessionStatuses: Record<string, "attention" | "working" | "initializing">) =>
            buildSidebar({
                projects: [p],
                tasks: [t],
                archivedTasks: [],
                changeStats: {},
                sessionStatuses,
                pendingCountsBySession: {},
                pendingKindBySession: {},
            })[0].aggregate;

        expect(run({})).toBe("idle");
        expect(run({ s2: "initializing" })).toBe("initializing");
        expect(run({ s1: "working", s2: "initializing" })).toBe("working");
        expect(run({ s1: "working", s2: "attention" })).toBe("attention");
    });
});

describe("the master workspace", () => {
    const statuses = {
        sessionStatuses: { s1: "attention" as const },
        pendingCountsBySession: { s1: 1 },
        pendingKindBySession: { s1: "approval" as const },
    };
    const master = buildMasterWorkspace({
        ...statuses,
        masterSessions: [makeSession({ id: "s1", type: "claude", mode: "sdk" })],
    });
    const sections = buildSidebar({
        projects: [
            makeProject({
                id: "p1",
                name: "Demo",
                sessions: [makeSession({ id: "s2", type: "codex", mode: "sdk" })],
            }),
        ],
        tasks: [makeTask({ id: "t1", projectId: "p1", title: "Fix" })],
        archivedTasks: [],
        changeStats: {},
        sessionStatuses: {},
        pendingCountsBySession: {},
        pendingKindBySession: {},
    });

    test("is absent on a machine that doesn't offer it, and present without sessions", () => {
        expect(buildMasterWorkspace({ ...statuses, masterSessions: null })).toBeNull();
        expect(buildMasterWorkspace({ ...statuses, masterSessions: [] })?.pills).toEqual([]);
    });

    test("has its sessions' pills and pending requests", () => {
        expect(master).toMatchObject({
            id: "master",
            kind: "master",
            title: "Master Workspace",
            projectId: null,
            taskId: null,
            pills: [{ sessionId: "s1", pending: 1, pendingKind: "approval" }],
        });
    });

    test("is found by its id and by its sessions", () => {
        expect(findWorkspace(sections, master, "master")?.workspace ?? null).toBe(master);
        expect(findWorkspace(sections, null, "master")).toBeNull();
        expect(findWorkspace(sections, master, "t1")?.projectName).toBe("Demo");
        expect(workspaceOfSession(sections, master, "s1")).toBe("master");
        expect(workspaceOfSession(sections, master, "s2")).toBe(`${PROJECT_WORKSPACE_PREFIX}p1`);
        expect(workspaceOfSession(sections, null, "s1")).toBeNull();
    });

    test("owns its sessions as master", () => {
        const owners = [master, sections[0]?.workspace, sections[0]?.tasks[0]].map(
            (workspace) => workspace && workspaceOwner(workspace),
        );
        expect(owners).toEqual([{ master: true }, { projectId: "p1" }, { taskId: "t1" }]);
    });
});

describe("buildArchivedList", () => {
    test("drops archived subtasks and sorts top-level archived tasks like the sidebar", () => {
        const projects = [makeProject({ id: "p1", name: "taskflow" })];
        const archived = [
            makeTask({
                id: "a1",
                projectId: "p1",
                title: "Older",
                status: "archived",
                createdAt: "2026-12-16T08:00:00Z",
            }),
            makeTask({
                id: "a-sub",
                projectId: "p1",
                parentId: "a1",
                title: "Subtask",
                status: "archived",
                createdAt: "2026-12-16T12:00:00Z",
            }),
            makeTask({
                id: "a2",
                projectId: "p1",
                title: "Newer",
                status: "archived",
                createdAt: "2026-12-16T10:00:00Z",
            }),
            makeTask({
                id: "a3",
                projectId: "missing",
                title: "Pinned old",
                status: "archived",
                pinned: true,
                createdAt: "2026-12-16T07:00:00Z",
            }),
        ];

        const list = buildArchivedList(archived, projects);
        expect(list.map((item) => [item.task.id, item.projectName])).toEqual([
            ["a3", "Unknown project"],
            ["a2", "taskflow"],
            ["a1", "taskflow"],
        ]);
    });
});

describe("sessionRowLabel", () => {
    const pill = (overrides: Partial<PillModel>): PillModel => ({
        sessionId: "s1",
        type: "claude",
        label: "Session",
        mode: "sdk",
        state: "live",
        status: "idle",
        pending: 0,
        pendingKind: null,
        ...overrides,
    });

    test("covers every rule", () => {
        expect(sessionRowLabel(pill({ mode: "cli", status: "attention" }))).toEqual({
            text: "terminal",
            tone: "muted",
        });
        expect(sessionRowLabel(pill({ status: "working" }))).toEqual({
            text: "working",
            tone: "muted",
        });
        expect(sessionRowLabel(pill({ status: "initializing" }))).toEqual({
            text: "starting",
            tone: "muted",
        });
        expect(sessionRowLabel(pill({ state: "interrupted", status: "idle" }))).toEqual({
            text: "interrupted",
            tone: "muted",
        });
        expect(
            sessionRowLabel(pill({ status: "attention", pending: 1, pendingKind: "approval" })),
        ).toEqual({ text: "needs approval", tone: "warning" });
        expect(
            sessionRowLabel(pill({ status: "attention", pending: 1, pendingKind: "question" })),
        ).toEqual({ text: "has a question", tone: "warning" });
        expect(
            sessionRowLabel(pill({ status: "attention", pending: 1, pendingKind: "plan" })),
        ).toEqual({ text: "plan ready", tone: "warning" });
        expect(sessionRowLabel(pill({ status: "attention" }))).toEqual({
            text: "your turn",
            tone: "muted",
        });
        expect(sessionRowLabel(pill({ status: "idle" }))).toEqual({
            text: "idle",
            tone: "muted",
        });
    });

    test("input reads from the pending kind, or needs input with no kind", () => {
        expect(
            sessionRowLabel(pill({ status: "input", pending: 1, pendingKind: "approval" })),
        ).toEqual({ text: "needs approval", tone: "warning" });
        expect(
            sessionRowLabel(pill({ status: "input", pending: 1, pendingKind: "question" })),
        ).toEqual({ text: "has a question", tone: "warning" });
        expect(sessionRowLabel(pill({ status: "input", pending: 1, pendingKind: "plan" }))).toEqual(
            { text: "plan ready", tone: "warning" },
        );
        expect(sessionRowLabel(pill({ status: "input", pending: 1 }))).toEqual({
            text: "needs input",
            tone: "warning",
        });
    });
});

describe("SDK input status", () => {
    const input = (
        statuses: Record<string, "working" | "attention" | "initializing">,
        counts: Record<string, number>,
        kinds: Record<string, "approval" | "question" | "plan"> = {},
    ) =>
        buildSidebar({
            projects: [makeProject({ id: "p1", name: "taskflow" })],
            tasks: [
                makeTask({
                    id: "t1",
                    projectId: "p1",
                    title: "Fix auth",
                    sessions: [
                        makeSession({ id: "s1", type: "claude", mode: "sdk", label: "a" }),
                        makeSession({ id: "s2", type: "claude", label: "b" }),
                    ],
                }),
            ],
            archivedTasks: [],
            changeStats: {},
            sessionStatuses: statuses,
            pendingCountsBySession: counts,
            pendingKindBySession: kinds,
        })[0];

    test("an SDK pill with attention and pending 1 is input, labelled by its kind", () => {
        const pill = input({ s1: "attention" }, { s1: 1 }, { s1: "question" }).tasks[0].pills[0];
        expect(pill.status).toBe("input");
        expect(sessionRowLabel(pill)).toEqual({ text: "has a question", tone: "warning" });
    });

    test("an SDK pill with attention and nothing pending reads your turn", () => {
        const pill = input({ s1: "attention" }, {}).tasks[0].pills[0];
        expect(pill.status).toBe("attention");
        expect(sessionRowLabel(pill)).toEqual({ text: "your turn", tone: "muted" });
    });

    test("a CLI pill with attention is unchanged, and so is its activity label", () => {
        const pill = input({ s2: "attention" }, { s2: 1 }).tasks[0].pills[1];
        expect(pill.status).toBe("attention");
        expect(pill.pending).toBe(0);
        expect(cliActivityLabel(pill)).toEqual({ text: "your turn", tone: "muted" });
    });

    test("older backend: a store fed without outcomes still derives input from the count", () => {
        const pill = input({ s1: "attention" }, { s1: 2 }).tasks[0].pills[0];
        expect(pill.status).toBe("input");
        expect(sessionRowLabel(pill)).toEqual({ text: "needs input", tone: "warning" });
    });

    test("the aggregate of working and input is input", () => {
        const section = input({ s1: "attention", s2: "working" }, { s1: 1 });
        expect(section.tasks[0].pills.map((p) => p.status)).toEqual(["input", "working"]);
        expect(section.aggregate).toBe("input");
    });
});

describe("getSelectableProjects", () => {
    test("includes visible projects and hidden projects that have active tasks or project sessions", () => {
        const visible = makeProject({ id: "p1", name: "visible" });
        const hiddenWithTask = makeProject({ id: "p2", name: "hidden-task", hidden: true });
        const hiddenWithSession = makeProject({
            id: "p3",
            name: "hidden-session",
            hidden: true,
            sessions: [makeSession({ id: "s1", type: "shell" })],
        });
        const hiddenEmpty = makeProject({ id: "p4", name: "hidden-empty", hidden: true });
        const tasks = [
            makeTask({ id: "t1", projectId: "p2", title: "Active" }),
            makeTask({ id: "t2", projectId: "p4", title: "Archived", status: "archived" }),
        ];

        const selectable = getSelectableProjects(
            [visible, hiddenWithTask, hiddenWithSession, hiddenEmpty],
            tasks,
        );
        expect(selectable.map((p) => p.id)).toEqual(["p1", "p2", "p3"]);
        expect([
            ...archivedProjectIds([visible, hiddenWithTask, hiddenWithSession, hiddenEmpty], tasks),
        ]).toEqual(["p4"]);

        const withArchived = buildSidebar({
            projects: [visible, hiddenWithTask, hiddenWithSession, hiddenEmpty],
            tasks,
            archivedTasks: [],
            changeStats: {},
            sessionStatuses: {},
            pendingCountsBySession: {},
            pendingKindBySession: {},
            showArchivedProjects: true,
        });
        expect(withArchived.map((s) => s.projectId)).toEqual(["p1", "p2", "p3", "p4"]);
    });
});

describe("workspaceAccessibilityLabel", () => {
    test("includes workspace title, failed worktree state, and every pill status for VoiceOver", () => {
        const sections = buildSidebar({
            projects: [makeProject({ id: "p1", name: "taskflow" })],
            tasks: [
                makeTask({
                    id: "t1",
                    projectId: "p1",
                    title: "Fix auth",
                    worktree: {
                        enabled: true,
                        path: null,
                        branch: "task/auth",
                        pr: null,
                        setupError: "boom",
                    },
                    sessions: [
                        makeSession({ id: "s1", type: "codex", mode: "sdk", label: "review" }),
                        makeSession({ id: "s2", type: "shell", label: "zsh" }),
                    ],
                }),
            ],
            archivedTasks: [],
            changeStats: {},
            sessionStatuses: { s1: "attention", s2: "working" },
            pendingCountsBySession: { s1: 1 },
            pendingKindBySession: { s1: "approval" },
        });
        expect(workspaceAccessibilityLabel(sections[0].tasks[0])).toBe(
            "Fix auth, worktree setup failed, codex, needs approval, shell, terminal",
        );
        expect(workspaceAccessibilityLabel(sections[0].workspace, "1 task")).toBe(
            "taskflow, 1 task",
        );
        expect(projectAccessibilityLabel(sections[0], false)).toBe("taskflow, 1 task");
        expect(projectAccessibilityLabel(sections[0], true)).toBe("taskflow, 1 task, needs input");
    });
});

describe("tabAccessibilityLabel", () => {
    test("includes status label and pending count when present", () => {
        expect(
            tabAccessibilityLabel({
                sessionId: "s1",
                type: "codex",
                label: "Review",
                mode: "sdk",
                state: "live",
                status: "attention",
                pending: 2,
                pendingKind: "approval",
            }),
        ).toBe("codex Review, needs approval, 2 pending");
        expect(
            tabAccessibilityLabel({
                sessionId: "s2",
                type: "shell",
                label: "zsh",
                mode: "cli",
                state: "live",
                status: "working",
                pending: 0,
                pendingKind: null,
            }),
        ).toBe("shell zsh, terminal");
    });
});

describe("cliActivityLabel", () => {
    const cli = (status: PillModel["status"], pendingKind: PillModel["pendingKind"] = null) =>
        cliActivityLabel({
            sessionId: "s1",
            type: "shell",
            label: "build",
            mode: "cli",
            state: "live",
            status,
            pending: 0,
            pendingKind,
        });

    test("shows the live activity the row tag hides", () => {
        expect(cli("working").text).toBe("working");
        expect(cli("idle").text).toBe("idle");
        expect(cli("attention").text).toBe("your turn");
    });
    test("a CLI session waiting on a request keeps the warning tone", () => {
        expect(cli("attention", "approval")).toEqual({ text: "needs approval", tone: "warning" });
    });
});

describe("cliCardText", () => {
    const card = (state: PillModel["state"]) =>
        cliCardText(
            {
                sessionId: "s1",
                type: "codex",
                label: "codex",
                mode: "cli",
                state,
                status: "idle",
                pending: 0,
                pendingKind: null,
            },
            "Studio",
            "Fix login",
        );

    test("a live session runs in a terminal and shows its activity", () => {
        expect(card("live")).toEqual({
            heading: "Running in a terminal on Studio",
            body: "codex runs in a terminal tab on Studio, so this app can only show its status. Open Fix login on the Mac to type into it.",
            status: { text: "idle", tone: "muted" },
        });
    });
    test("an interrupted session is stopped, not running, and points to resuming on the Mac", () => {
        expect(card("interrupted")).toEqual({
            heading: "Stopped",
            body: "codex's terminal closed when Taskflow on Studio restarted. Open Fix login on the Mac to resume it.",
            status: null,
        });
    });
    test("a resuming session says so", () => {
        expect(card("resuming")).toEqual({
            heading: "Resuming on Studio",
            body: "codex is starting again in a terminal tab on Studio.",
            status: null,
        });
    });
});

describe("projectGitBadgeMode", () => {
    const git = (overrides: Partial<GitBadgeModel> = {}): GitBadgeModel => ({
        failed: false,
        branch: "main",
        behind: 0,
        additions: 0,
        deletions: 0,
        ...overrides,
    });

    test("clean checkout (and null) returns hidden", () => {
        expect(projectGitBadgeMode(null)).toBe("hidden");
        expect(projectGitBadgeMode(git())).toBe("hidden");
    });

    test("behind-only checkout returns behind", () => {
        expect(projectGitBadgeMode(git({ behind: 3 }))).toBe("behind");
    });

    test("diff-only checkout returns diff", () => {
        expect(projectGitBadgeMode(git({ additions: 12, deletions: 0 }))).toBe("diff");
        expect(projectGitBadgeMode(git({ additions: 0, deletions: 4 }))).toBe("diff");
        expect(projectGitBadgeMode(git({ additions: 5, deletions: 2 }))).toBe("diff");
    });

    test("behind plus diff returns combined", () => {
        expect(projectGitBadgeMode(git({ behind: 2, additions: 7, deletions: 1 }))).toBe(
            "combined",
        );
        expect(projectGitBadgeMode(git({ behind: 1, additions: 0, deletions: 3 }))).toBe(
            "combined",
        );
    });
});
