import { afterEach, describe, expect, test } from "bun:test";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MSG, type GitRepoRefsResult, type Project, type Task } from "@taskflow/shared";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { Scoped } from "@/lib/backend-scope";
import { closeConnection, openConnection } from "@/lib/connection-registry";
import { startTestServer, type TestServer } from "@/lib/test-ws-server";
import { resetBackend } from "@/stores/store-reset";
import { useTaskStore } from "@/stores/task-store";
import { useUIStore } from "@/stores/ui-store";
import { ProjectGitRefsSection } from "./ProjectGitRefsSection";

// @ts-expect-error react act env flag
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const BACKEND = "project-git-refs-test";
const originalTaskState = useTaskStore.getState();
const originalUIState = useUIStore.getState();

let server: TestServer | null = null;
let container: HTMLDivElement | null = null;
let root: Root | null = null;

const project: Scoped<Project> = {
    backendId: BACKEND,
    id: "p1",
    name: "Taskflow",
    path: "/repo",
    sessions: [],
    attributes: [],
    createdAt: "2026-12-01T00:00:00.000Z",
};

function makeTask(id: string, title: string, overrides: Partial<Task> = {}): Scoped<Task> {
    return {
        backendId: BACKEND,
        id,
        projectId: project.id,
        title,
        description: "",
        notes: "",
        archivedAt: null,
        pinned: false,
        status: "active",
        sessions: [],
        attributes: [],
        worktree: { enabled: true, path: null, branch: null, pr: null },
        createdAt: "2026-12-01T00:00:00.000Z",
        ...overrides,
    };
}

async function settle() {
    for (let i = 0; i < 6; i++) {
        await act(async () => {
            await new Promise((r) => setTimeout(r, 15));
        });
    }
}

async function mountWithHandler(
    handler: (type: string, payload: unknown) => unknown,
    opts?: { tasks?: Scoped<Task>[]; archivedTasks?: Scoped<Task>[]; serverArchivedTasks?: Task[] },
) {
    server = startTestServer(BACKEND, (type, payload) => {
        if (type === MSG.TASK_LIST) {
            return { tasks: opts?.tasks ?? [] };
        }
        if (type === MSG.TASK_LIST_ARCHIVED) {
            return { tasks: opts?.serverArchivedTasks ?? opts?.archivedTasks ?? [] };
        }
        return handler(type, payload);
    });
    await openConnection(BACKEND, server.origin);
    await useTaskStore.getState().fetchTasks(BACKEND);
    useTaskStore.setState({ activeTaskId: null });
    useUIStore.setState({ activeProjectId: project.id });

    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => {
        root?.render(
            <TooltipProvider>
                <ProjectGitRefsSection project={project} />
            </TooltipProvider>,
        );
    });
    await settle();
    return container;
}

afterEach(() => {
    if (root) {
        act(() => root?.unmount());
        root = null;
    }
    container?.remove();
    container = null;
    closeConnection(BACKEND, "detach");
    resetBackend(BACKEND);
    server?.stop();
    server = null;
    useTaskStore.setState(originalTaskState, true);
    useUIStore.setState(originalUIState, true);
});

describe("ProjectGitRefsSection", () => {
    test("renders all worktrees and branches, labels task-linked vs unlinked entries, and opens active tasks", async () => {
        const refs: GitRepoRefsResult = {
            isGitRepo: true,
            repoRoot: "/repo",
            worktrees: [
                {
                    path: "/repo",
                    head: "1111111",
                    branch: "main",
                    isMain: true,
                    bare: false,
                    detached: false,
                    locked: false,
                    prunable: false,
                },
                {
                    path: "/repo/.worktrees/feature-a",
                    head: "2222222",
                    branch: "task/feature-a",
                    isMain: false,
                    bare: false,
                    detached: false,
                    locked: false,
                    prunable: false,
                },
                {
                    path: "/repo/.worktrees/orphan",
                    head: "3333333",
                    branch: "experiment/orphan",
                    isMain: false,
                    bare: false,
                    detached: false,
                    locked: true,
                    prunable: false,
                },
            ],
            branches: [
                {
                    name: "main",
                    isCurrent: true,
                    commit: "1111111",
                    upstream: "origin/main",
                    ahead: 0,
                    behind: 0,
                    upstreamGone: false,
                    worktreePath: "/repo",
                },
                {
                    name: "task/feature-a",
                    isCurrent: false,
                    commit: "2222222",
                    upstream: "origin/task/feature-a",
                    ahead: 2,
                    behind: 1,
                    upstreamGone: false,
                    worktreePath: "/repo/.worktrees/feature-a",
                },
                {
                    name: "experiment/orphan",
                    isCurrent: false,
                    commit: "3333333",
                    upstream: null,
                    ahead: 0,
                    behind: 0,
                    upstreamGone: false,
                    worktreePath: "/repo/.worktrees/orphan",
                },
                {
                    name: "old-archived",
                    isCurrent: false,
                    commit: "4444444",
                    upstream: "origin/old-archived",
                    ahead: 0,
                    behind: 0,
                    upstreamGone: true,
                    worktreePath: null,
                },
            ],
        };

        const activeTask = makeTask("t1", "Feature A", {
            worktree: {
                enabled: true,
                path: "/repo/.worktrees/feature-a",
                branch: "task/feature-a",
                pr: null,
            },
        });
        const archivedTask = makeTask("t2", "Archived Work", {
            status: "archived",
            archivedAt: "2026-12-02T00:00:00.000Z",
            worktree: {
                enabled: true,
                path: "/repo/.worktrees/old-archived",
                branch: "old-archived",
                pr: null,
            },
        });

        const el = await mountWithHandler((type) => (type === MSG.GIT_REPO_REFS ? refs : {}), {
            tasks: [activeTask],
            archivedTasks: [archivedTask],
        });

        const wtRows = el.querySelectorAll('[data-testid="project-worktree-row"]');
        expect(wtRows).toHaveLength(3);
        expect(wtRows[0]?.textContent).toContain("main");
        expect(wtRows[1]?.textContent).toContain(".worktrees/feature-a");
        expect(wtRows[1]?.textContent).toContain("Feature A");
        expect(wtRows[2]?.textContent).toContain("experiment/orphan");
        expect(wtRows[2]?.textContent).toContain("No task");
        expect(wtRows[2]?.textContent).toContain("locked");

        const branchRows = el.querySelectorAll('[data-testid="project-branch-row"]');
        expect(branchRows).toHaveLength(4);
        expect(branchRows[0]?.textContent).toContain("current");
        expect(branchRows[1]?.textContent).toContain("↑2 ↓1");
        expect(branchRows[3]?.textContent).toContain("gone");
        expect(branchRows[3]?.textContent).toContain("Archived: Archived Work");

        // Clicking an active task pill switches to that task.
        const taskButton = [...el.querySelectorAll("button")].find(
            (b) => b.textContent?.trim() === "Feature A",
        );
        expect(taskButton).toBeDefined();
        act(() => {
            taskButton?.click();
        });
        expect(useTaskStore.getState().activeTaskId).toBe("t1");
    });

    test("renders nothing when the project path is not a git repository", async () => {
        const el = await mountWithHandler((type) =>
            type === MSG.GIT_REPO_REFS
                ? ({
                      isGitRepo: false,
                      repoRoot: null,
                      worktrees: [],
                      branches: [],
                  } satisfies GitRepoRefsResult)
                : {},
        );
        expect(el.querySelector('[data-testid="project-git-refs-section"]')).toBeNull();
    });

    test("refreshes refs when clicking the refresh button", async () => {
        let calls = 0;
        const el = await mountWithHandler((type) => {
            if (type !== MSG.GIT_REPO_REFS) return {};
            calls += 1;
            return {
                isGitRepo: true,
                repoRoot: "/repo",
                worktrees: [],
                branches:
                    calls === 1
                        ? []
                        : [
                              {
                                  name: "new-branch",
                                  isCurrent: false,
                                  commit: "abc1234",
                                  upstream: null,
                                  ahead: 0,
                                  behind: 0,
                                  upstreamGone: false,
                                  worktreePath: null,
                              },
                          ],
            } satisfies GitRepoRefsResult;
        });

        expect(calls).toBe(1);
        expect(el.textContent).not.toContain("new-branch");

        const refreshButton = el.querySelector<HTMLButtonElement>(
            'button[aria-label="Refresh branches and worktrees"]',
        );
        expect(refreshButton).not.toBeNull();
        act(() => {
            refreshButton?.click();
        });
        await settle();

        expect(calls).toBe(2);
        expect(el.textContent).toContain("new-branch");
    });

    test("loads archived tasks automatically so retained archived worktrees are labeled without opening Archive", async () => {
        const archivedTask = makeTask("t-arch", "Archived Feature", {
            status: "archived",
            archivedAt: "2026-12-02T00:00:00.000Z",
            worktree: {
                enabled: true,
                path: "/repo/.worktrees/archived-feat",
                branch: "task/archived-feat",
                pr: null,
            },
        });
        const refs: GitRepoRefsResult = {
            isGitRepo: true,
            repoRoot: "/repo",
            worktrees: [
                {
                    path: "/repo/.worktrees/archived-feat",
                    head: "5555555",
                    branch: "task/archived-feat",
                    isMain: false,
                    bare: false,
                    detached: false,
                    locked: false,
                    prunable: false,
                },
            ],
            branches: [],
        };

        // Start with archivedTasks empty in store, while the backend holds the archived task.
        const el = await mountWithHandler((type) => (type === MSG.GIT_REPO_REFS ? refs : {}), {
            archivedTasks: [],
            serverArchivedTasks: [archivedTask],
        });

        const wtRow = el.querySelector('[data-testid="project-worktree-row"]');
        expect(wtRow?.textContent).toContain("Archived: Archived Feature");
        expect(wtRow?.textContent).not.toContain("No task");
    });

    test("prefers top-level owning task over newer subtask and matches sibling-project worktree by exact path", async () => {
        const subtask = makeTask("t-sub", "Subtask", {
            parentId: "t-parent",
            worktree: {
                enabled: true,
                path: "/repo/.worktrees/parent-wt",
                branch: "task/parent",
                pr: null,
            },
        });
        const parentTask = makeTask("t-parent", "Parent Task", {
            worktree: {
                enabled: true,
                path: "/repo/.worktrees/parent-wt",
                branch: "task/parent",
                pr: null,
            },
        });
        const siblingProjectTask = makeTask("t-other", "Sibling Project Task", {
            projectId: "p-sibling",
            worktree: {
                enabled: true,
                path: "/repo/.worktrees/sibling-wt",
                branch: "task/sibling",
                pr: null,
            },
        });
        const refs: GitRepoRefsResult = {
            isGitRepo: true,
            repoRoot: "/repo",
            worktrees: [
                {
                    path: "/repo/.worktrees/parent-wt",
                    head: "1111111",
                    branch: "task/parent",
                    isMain: false,
                    bare: false,
                    detached: false,
                    locked: false,
                    prunable: false,
                },
                {
                    path: "/repo/.worktrees/sibling-wt",
                    head: "2222222",
                    branch: "task/sibling",
                    isMain: false,
                    bare: false,
                    detached: false,
                    locked: false,
                    prunable: false,
                },
            ],
            branches: [],
        };

        // Put subtask before parentTask (newer tasks appear first in store).
        const el = await mountWithHandler((type) => (type === MSG.GIT_REPO_REFS ? refs : {}), {
            tasks: [subtask, parentTask, siblingProjectTask],
        });

        const wtRows = el.querySelectorAll('[data-testid="project-worktree-row"]');
        expect(wtRows).toHaveLength(2);
        expect(wtRows[0]?.textContent).toContain("Parent Task");
        expect(wtRows[0]?.textContent).not.toContain("Subtask");
        expect(wtRows[1]?.textContent).toContain("Sibling Project Task");
        expect(wtRows[1]?.textContent).not.toContain("No task");
    });

    test("refreshes when GIT_REPO_REFS_CHANGED is broadcast after worktree cleanup", async () => {
        let calls = 0;
        const el = await mountWithHandler((type) => {
            if (type !== MSG.GIT_REPO_REFS) return {};
            calls += 1;
            return {
                isGitRepo: true,
                repoRoot: "/repo",
                worktrees:
                    calls === 1
                        ? [
                              {
                                  path: "/repo/.worktrees/removed",
                                  head: "9999999",
                                  branch: "task/removed",
                                  isMain: false,
                                  bare: false,
                                  detached: false,
                                  locked: false,
                                  prunable: false,
                              },
                          ]
                        : [],
                branches: [],
            } satisfies GitRepoRefsResult;
        });

        expect(el.textContent).toContain("task/removed");
        server?.broadcast(MSG.GIT_REPO_REFS_CHANGED, { projectId: project.id });
        await settle();

        expect(calls).toBe(2);
        expect(el.textContent).not.toContain("task/removed");
    });
});
