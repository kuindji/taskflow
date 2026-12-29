import { afterEach, beforeAll, beforeEach, expect, test } from "bun:test";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MSG } from "@taskflow/shared";
import type {
    ChangeStats,
    GitBranch,
    GitBranchesPayload,
    GitBranchesResult,
    GitBranchState,
    GitBranchStatesResult,
    Project,
    Task,
    TaskWorktree,
} from "@taskflow/shared";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { Scoped } from "@/lib/backend-scope";
import { closeConnection, openConnection, sendRequest } from "@/lib/connection-registry";
import { startTestServer, type TestServer } from "@/lib/test-ws-server";
import { useBackendStore, type MachineState } from "@/stores/backend-store";
import { useProjectStore } from "@/stores/project-store";
import { resetBackend } from "@/stores/store-reset";
import { useTaskCreationStore } from "@/stores/task-creation-store";
import { useTaskStore } from "@/stores/task-store";
import { useUIStore } from "@/stores/ui-store";
import { BranchesPanel } from "./BranchesPanel";

const BACKEND = "branches-panel";
const CREATED_AT = "2026-12-01T00:00:00.000Z";

const project: Scoped<Project> = {
    id: "p1",
    name: "p1",
    path: "/repo",
    sessions: [],
    attributes: [],
    createdAt: CREATED_AT,
    backendId: BACKEND,
};

function task(id: string, over: Partial<Task> = {}, worktree: Partial<TaskWorktree> = {}) {
    return {
        id,
        projectId: "p1",
        title: id,
        description: "",
        notes: "",
        worktree: { enabled: true, path: null, branch: null, pr: null, ...worktree },
        sessions: [],
        attributes: [],
        createdAt: CREATED_AT,
        status: "active",
        archivedAt: null,
        pinned: false,
        backendId: BACKEND,
        ...over,
    } satisfies Scoped<Task>;
}

function machine(state: MachineState["state"]): MachineState {
    return {
        id: BACKEND,
        displayName: "Laptop",
        host: "laptop",
        instanceId: "main",
        state,
        isLocal: false,
        keepAttached: true,
    };
}

const hash = (digit: string) => digit.repeat(40);

function branch(name: string, over: Partial<GitBranch> = {}): GitBranch {
    return {
        name,
        local: hash("a"),
        origin: hash("a"),
        committedAt: new Date(Date.now() - 3 * 86_400_000).toISOString(),
        toPush: 0,
        toPull: 0,
        hold: null,
        ...over,
    };
}

function list(branches: GitBranch[], over: Partial<GitBranchesResult> = {}): GitBranchesResult {
    return {
        isGitRepo: true,
        base: "main",
        originReached: null,
        branches,
        detachedWorktrees: [],
        ...over,
    };
}

function stats(over: Partial<ChangeStats> = {}): ChangeStats {
    return {
        additions: 0,
        deletions: 0,
        fileCount: 0,
        branch: "main",
        ahead: 0,
        behind: 0,
        hasChanges: false,
        diffDisabled: true,
        commitDisabled: true,
        ...over,
    };
}

/** What the machine has now. */
let branches: GitBranch[];
let detached: GitBranchesResult["detachedWorktrees"];
let isGitRepo: boolean;
let originReached: boolean;
let states: Record<string, GitBranchState>;
let archived: Task[];
let answers: Partial<Record<string, (payload: unknown) => unknown>>;
let server: TestServer;
let container: HTMLDivElement;
let root: Root;

const now = () => list(branches, { detachedWorktrees: detached, isGitRepo });
const nowWithStates = (): GitBranchStatesResult => ({ ...now(), states });

beforeAll(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
});

beforeEach(async () => {
    branches = [branch("topic")];
    detached = [];
    isGitRepo = true;
    originReached = true;
    states = {};
    archived = [];
    answers = {};
    server = startTestServer(BACKEND, (type, payload) => {
        const custom = answers[type];
        if (custom) return custom(payload);
        if (type === MSG.GIT_BRANCHES) {
            const { fetch } = payload as GitBranchesPayload;
            return { ...now(), originReached: fetch ? originReached : null };
        }
        if (type === MSG.GIT_BRANCH_STATES) return nowWithStates();
        if (type === MSG.TASK_LIST_ARCHIVED) return { tasks: archived };
        if (type === MSG.TASK_LIST) return { tasks: [] };
        return {};
    });
    await openConnection(BACKEND, server.origin);
    useBackendStore.setState({ machines: [machine("attached")] });
    useProjectStore.setState({ projects: [project] });
    useTaskStore.setState({
        tasks: [],
        archivedTasks: [],
        activeTaskId: null,
        showArchive: false,
    });
    useUIStore.setState({
        activeProjectId: "p1",
        masterWorkspaceActive: false,
        branchesPanelOpen: true,
        focusedPanel: "taskinfo",
    });
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
});

afterEach(async () => {
    await settle();
    act(() => root.unmount());
    document.body.replaceChildren();
    closeConnection(BACKEND, "detach");
    resetBackend(BACKEND);
    server.stop();
});

async function waitUntil(check: () => boolean, what = "the condition"): Promise<void> {
    const deadline = Date.now() + 5000;
    while (!check()) {
        if (Date.now() > deadline) {
            throw new Error(`Timed out waiting for ${what}: ${container.textContent}`);
        }
        await act(async () => {
            await Bun.sleep(5);
        });
    }
}

/** Answers arrive in order, so after this every one sent so far was handled. */
async function settle(): Promise<void> {
    if (useBackendStore.getState().machines[0]?.state !== "attached") return;
    // A list is followed by its states and by origin's list, and those by states again.
    for (let i = 0; i < 4; i++) {
        await act(async () => {
            await sendRequest(BACKEND, "marker", {});
        });
    }
}

async function render(): Promise<void> {
    await act(async () =>
        root.render(
            <TooltipProvider>
                <BranchesPanel />
            </TooltipProvider>,
        ),
    );
}

/** Shows the panel, with origin's list and the states. */
async function show(): Promise<void> {
    await render();
    await settle();
}

const text = () => container.textContent ?? "";
const asked = (type: string) => server.received.filter((request) => request.type === type).length;

function row(name: string): HTMLElement {
    const found = container.querySelector<HTMLElement>(`[data-branch="${name}"]`);
    if (!found) throw new Error(`no row ${name}: ${text()}`);
    return found;
}

const names = () =>
    [...container.querySelectorAll<HTMLElement>("[data-branch]")].map((el) => el.dataset.branch);

/** Labels of a row's buttons. */
const buttons = (el: HTMLElement) =>
    [...el.querySelectorAll("button")].map(
        (button) => button.getAttribute("aria-label") ?? button.textContent,
    );

async function click(el: HTMLElement, label: string): Promise<void> {
    const button = [...el.querySelectorAll("button")].find(
        (candidate) =>
            candidate.getAttribute("aria-label") === label || candidate.textContent === label,
    );
    if (!button) throw new Error(`no button ${label}: ${buttons(el).join(", ")}`);
    await act(async () => button.click());
}

test("without a project there is nothing to show", async () => {
    useUIStore.setState({ activeProjectId: null });
    await show();
    expect(text()).toContain("Select a task or project to see its branches.");
    expect(asked(MSG.GIT_BRANCHES)).toBe(0);
});

test("an offline machine isn't asked", async () => {
    useBackendStore.setState({ machines: [machine("offline")] });
    await render();
    expect(text()).toContain("This machine is offline.");
    expect(asked(MSG.GIT_BRANCHES)).toBe(0);
});

test("says so when the project isn't a git repository", async () => {
    isGitRepo = false;
    branches = [];
    await show();
    expect(text()).toContain("Not a git repository.");
});

test("an older machine needs an update", async () => {
    answers[MSG.GIT_BRANCHES] = () => new Error("No handler for message type: git:branches");
    await show();
    expect(text()).toContain("Update Taskflow on this machine to see its branches.");
});

test("a list that can't be loaded can be asked for again", async () => {
    answers[MSG.GIT_BRANCHES] = () => new Error("git is missing");
    await show();
    expect(text()).toContain("git is missing");
    delete answers[MSG.GIT_BRANCHES];
    await click(container, "Try again");
    await settle();
    expect(names()).toEqual(["topic"]);
});

test("in a task's workspace it shows the branches of the task's project", async () => {
    useTaskStore.setState({ tasks: [task("t1")], activeTaskId: "t1" });
    await show();
    expect(names()).toEqual(["topic"]);
    expect(server.received.find(({ type }) => type === MSG.GIT_BRANCHES)?.payload).toEqual({
        projectId: "p1",
        fetch: false,
    });
});
