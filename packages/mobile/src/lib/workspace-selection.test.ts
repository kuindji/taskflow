import { describe, expect, test } from "bun:test";

import type { PillModel, ProjectSection, WorkspaceModel } from "./sidebar-model";
import {
    activeTabFor,
    defaultProjectIdForSelection,
    INITIAL_WORKSPACE_SELECTION,
    reduceSelection,
    type SelectionAction,
    type WorkspaceSelection,
} from "./workspace-selection";

function makeWorkspace(id: string, pills: WorkspaceModel["pills"] = []): WorkspaceModel {
    return {
        id,
        kind: id.startsWith("project:") ? "project" : "task",
        projectId: "p1",
        taskId: id.startsWith("project:") ? null : id,
        title: id,
        description: "",
        git: null,
        branch: null,
        canStart: true,
        recovery: null,
        pills,
        pinnedSeparatorBefore: false,
        collapsed: false,
    };
}

describe("reduceSelection", () => {
    test("toggle-expand keeps at most one workspace expanded", () => {
        let state: WorkspaceSelection = INITIAL_WORKSPACE_SELECTION;
        state = reduceSelection(state, { type: "toggle-expand", workspaceId: "t1" });
        expect(state.expandedId).toBe("t1");

        state = reduceSelection(state, { type: "toggle-expand", workspaceId: "t2" });
        expect(state.expandedId).toBe("t2");

        state = reduceSelection(state, { type: "toggle-expand", workspaceId: "t2" });
        expect(state.expandedId).toBeNull();
    });

    test("select does not change expandedId", () => {
        let state = reduceSelection(INITIAL_WORKSPACE_SELECTION, {
            type: "toggle-expand",
            workspaceId: "t1",
        });
        state = reduceSelection(state, { type: "select", workspaceId: "t2" });
        expect(state.selectedId).toBe("t2");
        expect(state.expandedId).toBe("t1");
    });

    test("select-tab is remembered per workspace", () => {
        let state = reduceSelection(INITIAL_WORKSPACE_SELECTION, {
            type: "select-tab",
            workspaceId: "t1",
            sessionId: "s2",
        });
        state = reduceSelection(state, {
            type: "select-tab",
            workspaceId: "t2",
            sessionId: "s9",
        });
        expect(state.activeTabByWorkspace).toEqual({ t1: "s2", t2: "s9" });
    });

    test("toggle-fold folds and unfolds a project", () => {
        let state = reduceSelection(INITIAL_WORKSPACE_SELECTION, {
            type: "toggle-fold",
            projectId: "p1",
        });
        expect(state.foldedProjects).toEqual(["p1"]);
        state = reduceSelection(state, { type: "toggle-fold", projectId: "p1" });
        expect(state.foldedProjects).toEqual([]);
    });

    test("unfold removes a folded project and expand sets expandedId idempotently", () => {
        let state = reduceSelection(INITIAL_WORKSPACE_SELECTION, {
            type: "toggle-fold",
            projectId: "p1",
        });
        state = reduceSelection(state, { type: "unfold", projectId: "p1" });
        expect(state.foldedProjects).toEqual([]);
        // Unfolding an already unfolded project is a no-op.
        expect(reduceSelection(state, { type: "unfold", projectId: "p1" })).toBe(state);

        state = reduceSelection(state, { type: "expand", workspaceId: "t1" });
        expect(state.expandedId).toBe("t1");
        // Expanding the same workspace again keeps it expanded (unlike toggle-expand).
        expect(reduceSelection(state, { type: "expand", workspaceId: "t1" })).toBe(state);
    });

    test("sync-layout carries the active workspace across compact and split transitions and unfolds its project", () => {
        const sections: ProjectSection[] = [
            {
                projectId: "p1",
                name: "proj",
                branch: null,
                taskCount: 3,
                aggregate: "idle",
                workspace: makeWorkspace("project:p1"),
                tasks: [makeWorkspace("t1"), makeWorkspace("t2"), makeWorkspace("t3")],
            },
        ];

        // Split selects t1, user folds p1, then narrows to compact -> expandedId becomes t1 and p1 unfolds.
        let state = reduceSelection(INITIAL_WORKSPACE_SELECTION, {
            type: "select",
            workspaceId: "t1",
        });
        state = reduceSelection(state, { type: "toggle-fold", projectId: "p1" });
        expect(state.foldedProjects).toEqual(["p1"]);
        state = reduceSelection(state, { type: "sync-layout", to: "compact", sections });
        expect(state.expandedId).toBe("t1");
        expect(state.foldedProjects).toEqual([]);

        // In compact, user opens t2 -> widen back to split -> selectedId becomes t2.
        state = reduceSelection(state, { type: "toggle-expand", workspaceId: "t2" });
        state = reduceSelection(state, { type: "sync-layout", to: "split", sections });
        expect(state.selectedId).toBe("t2");

        // In split, user selects t3 -> narrow back to compact -> expandedId becomes t3.
        state = reduceSelection(state, { type: "select", workspaceId: "t3" });
        state = reduceSelection(state, { type: "sync-layout", to: "compact", sections });
        expect(state.expandedId).toBe("t3");

        // In compact, user collapses t3 (expandedId becomes null) -> widen back to split -> selectedId clears too.
        state = reduceSelection(state, { type: "toggle-expand", workspaceId: "t3" });
        expect(state.expandedId).toBeNull();
        state = reduceSelection(state, { type: "sync-layout", to: "split", sections });
        expect(state.selectedId).toBeNull();

        // In compact, user expands t2 then folds p1 (hiding t2) -> widen to split -> stays unselected.
        state = reduceSelection(state, { type: "expand", workspaceId: "t2" });
        state = reduceSelection(state, { type: "toggle-fold", projectId: "p1" });
        state = reduceSelection(state, { type: "sync-layout", to: "split", sections });
        expect(state.selectedId).toBeNull();
        expect(state.expandedId).toBe("t2");
    });

    test("prune clears disappeared expandedId, selectedId, foldedProjects, and stale tabs", () => {
        const ws1 = makeWorkspace("t1", [
            {
                sessionId: "s1",
                type: "claude",
                label: "c",
                createdAt: "2026-12-16T10:00:00Z",
                mode: "sdk",
                state: "live",
                status: "working",
                pending: 0,
                pendingKind: null,
                attention: null,
            },
        ]);
        const sections: ProjectSection[] = [
            {
                projectId: "p1",
                name: "proj",
                branch: null,
                taskCount: 1,
                aggregate: "working",
                workspace: makeWorkspace("project:p1"),
                tasks: [ws1],
            },
        ];

        const initial: WorkspaceSelection = {
            expandedId: "t-gone",
            selectedId: "t-gone",
            activeTabByWorkspace: { t1: "s-gone", "t-gone": "s9" },
            foldedProjects: ["p1", "p-gone"],
            endedTab: null,
        };
        const pruned = reduceSelection(initial, {
            type: "prune",
            sections,
            master: null,
            previous: { sections: [], master: null },
            isOpen: () => false,
        });
        expect(pruned).toEqual({
            expandedId: null,
            selectedId: null,
            activeTabByWorkspace: {},
            foldedProjects: ["p1"],
            endedTab: null,
        });
    });

    test("prune keeps the master workspace and its tab, until the machine stops offering it", () => {
        const master: WorkspaceModel = {
            ...makeWorkspace("master", [
                {
                    sessionId: "s1",
                    type: "claude",
                    label: "c",
                    createdAt: "2026-12-16T10:00:00Z",
                    mode: "sdk",
                    state: "live",
                    status: "working",
                    pending: 0,
                    pendingKind: null,
                    attention: null,
                },
            ]),
            kind: "master",
            projectId: null,
            taskId: null,
        };
        const chosen: WorkspaceSelection = {
            expandedId: "master",
            selectedId: "master",
            activeTabByWorkspace: { master: "s1" },
            foldedProjects: [],
            endedTab: null,
        };
        const prune = {
            type: "prune",
            sections: [],
            previous: { sections: [], master },
            isOpen: () => false,
        } as const;
        expect(reduceSelection(chosen, { ...prune, master })).toEqual(chosen);
        expect(reduceSelection(chosen, { ...prune, master: null })).toEqual({
            expandedId: null,
            selectedId: null,
            activeTabByWorkspace: {},
            foldedProjects: [],
            endedTab: null,
        });
    });
});

describe("activeTabFor", () => {
    const workingPill = {
        sessionId: "s1",
        type: "claude" as const,
        label: "a",
        createdAt: "2026-12-16T10:00:00Z",
        mode: "sdk" as const,
        state: "live" as const,
        status: "working" as const,
        pending: 0,
        pendingKind: null,
        attention: null,
    };
    const attentionPill = {
        sessionId: "s2",
        type: "codex" as const,
        label: "b",
        createdAt: "2026-12-16T10:00:00Z",
        mode: "sdk" as const,
        state: "live" as const,
        status: "attention" as const,
        pending: 1,
        pendingKind: "approval" as const,
        attention: null,
    };

    test("uses stored tab if present, else first attention pill, else first pill, else null", () => {
        const ws = makeWorkspace("t1", [workingPill, attentionPill]);
        expect(
            activeTabFor(
                { ...INITIAL_WORKSPACE_SELECTION, activeTabByWorkspace: { t1: "s1" } },
                ws,
            ),
        ).toBe("s1");
        expect(
            activeTabFor(
                { ...INITIAL_WORKSPACE_SELECTION, activeTabByWorkspace: { t1: "s-missing" } },
                ws,
            ),
        ).toBe("s2");

        const noAttention = makeWorkspace("t2", [workingPill]);
        expect(activeTabFor(INITIAL_WORKSPACE_SELECTION, noAttention)).toBe("s1");

        const empty = makeWorkspace("t3", []);
        expect(activeTabFor(INITIAL_WORKSPACE_SELECTION, empty)).toBeNull();
    });
});

describe("a terminal that ends in the pane", () => {
    const pill = (sessionId: string, overrides: Partial<PillModel> = {}): PillModel => ({
        sessionId,
        type: "shell",
        label: sessionId,
        createdAt: "2026-12-16T10:00:00Z",
        mode: "cli",
        state: "live",
        status: "idle",
        pending: 0,
        pendingKind: null,
        attention: null,
        ...overrides,
    });
    const listed = (sections: ProjectSection[], master: WorkspaceModel | null = null) => ({
        sections,
        master,
    });
    const sectionsWith = (...pills: PillModel[]): ProjectSection[] => [
        {
            projectId: "p1",
            name: "proj",
            branch: null,
            taskCount: 1,
            aggregate: "idle",
            workspace: makeWorkspace("project:p1"),
            tasks: [makeWorkspace("t1", pills), makeWorkspace("t2")],
        },
    ];
    /** The tab on screen once `s1`, which the pane shows, has left the list. */
    function endShown(shown: PillModel, ...actions: SelectionAction[]) {
        const before = sectionsWith(shown, pill("s2"));
        const after = sectionsWith(pill("s2"));
        const all: SelectionAction[] = [
            { type: "select", workspaceId: "t1" },
            { type: "select-tab", workspaceId: "t1", sessionId: "s1" },
            {
                type: "prune",
                ...listed(after),
                previous: listed(before),
                isOpen: () => false,
            },
            // Another change of the list, and the pane pinning the tab it shows.
            {
                type: "prune",
                ...listed(sectionsWith(pill("s2"))),
                previous: listed(after),
                isOpen: () => false,
            },
            { type: "select-tab", workspaceId: "t1", sessionId: "s1" },
            ...actions,
        ];
        const state = all.reduce(reduceSelection, INITIAL_WORKSPACE_SELECTION);
        return activeTabFor(state, makeWorkspace("t1", [pill("s2")]));
    }

    test("stays the tab until the owner picks a tab or a task", () => {
        expect(endShown(pill("s1"))).toBe("s1");
        expect(endShown(pill("s1"), { type: "toggle-fold", projectId: "p1" })).toBe("s1");
        expect(
            endShown(pill("s1"), { type: "select-tab", workspaceId: "t1", sessionId: "s2" }),
        ).toBe("s2");
        expect(
            endShown(
                pill("s1"),
                { type: "select", workspaceId: "t2" },
                { type: "select", workspaceId: "t1" },
            ),
        ).toBe("s2");
    });

    test("goes when it is left, also when the list changes only after that", () => {
        const leave = { type: "leave-tab", workspaceId: "t1", sessionId: "s1" } as const;
        expect(endShown(pill("s1"), leave)).toBe("s2");
        const before = sectionsWith(pill("s1"), pill("s2"));
        const actions: SelectionAction[] = [
            { type: "select", workspaceId: "t1" },
            { type: "select-tab", workspaceId: "t1", sessionId: "s1" },
            leave,
            {
                type: "prune",
                ...listed(sectionsWith(pill("s2"))),
                previous: listed(before),
                isOpen: () => false,
            },
        ];
        const state = actions.reduce(reduceSelection, INITIAL_WORKSPACE_SELECTION);
        expect(activeTabFor(state, makeWorkspace("t1", [pill("s2")]))).toBe("s2");
    });

    test("goes when the pane goes, with the window's width", () => {
        const to = (next: "compact" | "split") =>
            ({ type: "sync-layout", to: next, sections: sectionsWith(pill("s2")) }) as const;
        expect(endShown(pill("s1"), to("compact"), to("split"))).toBe("s2");
    });

    test("goes when the session was moved to another task, in one step or two", () => {
        const before = sectionsWith(pill("s1"), pill("s2"));
        const left = sectionsWith(pill("s2"));
        const moved = left.map((section) => ({
            ...section,
            tasks: [makeWorkspace("t1", [pill("s2")]), makeWorkspace("t2", [pill("s1")])],
        }));
        for (const lists of [[moved], [left, moved]]) {
            let state = [
                { type: "select", workspaceId: "t1" } as const,
                { type: "select-tab", workspaceId: "t1", sessionId: "s1" } as const,
            ].reduce(reduceSelection, INITIAL_WORKSPACE_SELECTION);
            let previous = listed(before);
            for (const sections of lists) {
                const isOpen = () => sections === moved;
                const next = listed(sections);
                state = reduceSelection(state, { type: "prune", ...next, previous, isOpen });
                previous = next;
            }
            expect(activeTabFor(state, makeWorkspace("t1", [pill("s2")]))).toBe("s2");
            expect(state.endedTab).toBeNull();
        }
    });

    test("stays in the master workspace too", () => {
        const masterWith = (...pills: PillModel[]): WorkspaceModel => ({
            ...makeWorkspace("master", pills),
            kind: "master",
            projectId: null,
            taskId: null,
        });
        const after = masterWith(pill("s2"));
        const actions: SelectionAction[] = [
            { type: "select", workspaceId: "master" },
            { type: "select-tab", workspaceId: "master", sessionId: "s1" },
            {
                type: "prune",
                ...listed([], after),
                previous: listed([], masterWith(pill("s1"), pill("s2"))),
                isOpen: () => false,
            },
        ];
        const state = actions.reduce(reduceSelection, INITIAL_WORKSPACE_SELECTION);
        expect(activeTabFor(state, after)).toBe("s1");
    });

    test("a chat and a saved terminal give way to the next tab", () => {
        expect(endShown(pill("s1", { type: "claude", mode: "sdk" }))).toBe("s2");
        expect(endShown(pill("s1", { state: "interrupted" }))).toBe("s2");
    });
});

describe("activeTabFor with input", () => {
    const pill = (sessionId: string, status: "attention" | "input") => ({
        sessionId,
        type: "claude" as const,
        label: sessionId,
        createdAt: "2026-12-16T10:00:00Z",
        mode: "sdk" as const,
        state: "live" as const,
        status,
        pending: status === "input" ? 1 : 0,
        pendingKind: null,
        attention: null,
    });

    test("an input pill wins over an earlier attention pill", () => {
        const ws = makeWorkspace("t1", [pill("s1", "attention"), pill("s2", "input")]);
        expect(activeTabFor(INITIAL_WORKSPACE_SELECTION, ws)).toBe("s2");
    });
});

describe("defaultProjectIdForSelection", () => {
    const sections: ProjectSection[] = [
        {
            projectId: "p1",
            name: "proj1",
            branch: null,
            taskCount: 1,
            aggregate: "idle",
            workspace: makeWorkspace("project:p1"),
            tasks: [makeWorkspace("t1")],
        },
        {
            projectId: "p2",
            name: "proj2",
            branch: null,
            taskCount: 1,
            aggregate: "idle",
            workspace: { ...makeWorkspace("project:p2"), projectId: "p2" },
            tasks: [{ ...makeWorkspace("t2"), projectId: "p2" }],
        },
    ];

    test("ignores a folded-away task in compact mode, keeps project workspace and split selection", () => {
        const expandedAndFolded: WorkspaceSelection = {
            ...INITIAL_WORKSPACE_SELECTION,
            expandedId: "t1",
            selectedId: "t2",
            foldedProjects: ["p1", "p2"],
        };
        // Compact: t1 is inside folded p1, so it is hidden -> undefined.
        expect(defaultProjectIdForSelection(sections, expandedAndFolded, false)).toBeUndefined();
        // Split: t2 is visible in the right pane even when p2 is folded in the sidebar -> p2.
        expect(defaultProjectIdForSelection(sections, expandedAndFolded, true)).toBe("p2");

        // Compact: project workspace itself stays visible when its task list is folded -> p1.
        const projectExpanded: WorkspaceSelection = {
            ...INITIAL_WORKSPACE_SELECTION,
            expandedId: "project:p1",
            foldedProjects: ["p1"],
        };
        expect(defaultProjectIdForSelection(sections, projectExpanded, false)).toBe("p1");
    });
});
