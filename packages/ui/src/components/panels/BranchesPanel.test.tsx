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
let tasks: Task[];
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
    tasks = [];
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
        if (type === MSG.TASK_LIST) return { tasks };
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
    const deadline = Date.now() + 3000;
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

/** Gives the machine these tasks, as an event about them would. */
async function setTasks(...next: Task[]): Promise<void> {
    tasks = next;
    await act(() => useTaskStore.getState().fetchTasks(BACKEND));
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
    answers[MSG.GIT_BRANCHES] = undefined;
    await click(container, "Try again");
    await settle();
    expect(names()).toEqual(["topic"]);
});

test("in a task's workspace it shows the branches of the task's project", async () => {
    await setTasks(task("t1"));
    useTaskStore.setState({ activeTaskId: "t1" });
    await show();
    expect(names()).toEqual(["topic"]);
    expect(server.received.find(({ type }) => type === MSG.GIT_BRANCHES)?.payload).toEqual({
        projectId: "p1",
        fetch: false,
    });
});

test("a free branch says where it is and how old, and offers a task and its deletion", async () => {
    branches = [
        branch("topic"),
        branch("mine", { origin: null }),
        branch("theirs", { local: null }),
    ];
    await show();
    expect(row("topic").textContent).toContain("local + origin");
    expect(row("topic").textContent).toContain("3 days ago");
    expect(row("mine").textContent).toContain("local");
    expect(row("mine").textContent).not.toContain("origin");
    expect(row("theirs").textContent).toContain("origin");
    expect(row("theirs").textContent).not.toContain("local");
    for (const name of names()) expect(buttons(row(name ?? ""))).toEqual(["Create task", "Delete"]);
    expect(text()).toContain("compared with main");
});

test("a held branch says what has it, with what can be done about it", async () => {
    const path = "/repo/.worktrees/left";
    branches = [
        branch("a", { hold: { kind: "task", taskId: "t1", title: "Fix login", archived: false } }),
        branch("b", { hold: { kind: "task", taskId: "t2", title: "Old login", archived: true } }),
        branch("c", { hold: { kind: "worktree", path } }),
        branch("d", { hold: { kind: "elsewhere", path: "/repo", isMain: true } }),
        branch("e", { hold: { kind: "elsewhere", path: "/other/e", isMain: false } }),
        branch("f", { hold: { kind: "base" } }),
    ];
    await show();
    expect(row("a").textContent).toContain("Task: Fix login");
    expect(buttons(row("a"))).toEqual(["Open task"]);
    expect(row("b").textContent).toContain("Archived: Old login");
    expect(buttons(row("b"))).toEqual(["Open task"]);
    expect(row("c").textContent).toContain("worktree, no task");
    expect(buttons(row("c"))).toEqual(["Copy worktree path", "Delete"]);
    expect(row("d").textContent).toContain("main checkout");
    expect(buttons(row("d"))).toEqual([]);
    expect(row("e").textContent).toContain("/other/e");
    expect(buttons(row("e"))).toEqual(["Copy worktree path"]);
    expect(buttons(row("f"))).toEqual([]);
});

test("shows merged or counts, and nothing where a state is missing or zero", async () => {
    branches = [
        branch("done"),
        branch("open", { toPush: 2, toPull: 3 }),
        branch("fresh"),
        branch("failed"),
    ];
    states = {
        done: { merged: true },
        open: { merged: false, ahead: 4, behind: 5 },
        fresh: { merged: false, ahead: 1, behind: 0 },
    };
    await show();
    expect(row("done").textContent).toContain("Merged");
    expect(row("open").textContent).toContain("4 ahead, 5 behind");
    expect(row("open").textContent).toContain("2 not pushed");
    expect(row("open").textContent).toContain("3 to pull");
    expect(row("fresh").textContent).toContain("1 ahead");
    expect(row("fresh").textContent).not.toMatch(/behind|pushed|pull/);
    expect(row("failed").textContent).not.toMatch(/Merged|ahead|behind|pushed|pull/);
});

test("rows don't wait for the states", async () => {
    const waiting: ((answer: GitBranchStatesResult) => void)[] = [];
    answers[MSG.GIT_BRANCH_STATES] = () => new Promise((resolve) => waiting.push(resolve));
    states = { topic: { merged: true } };
    await show();
    expect(row("topic").textContent).not.toContain("Merged");
    for (const answer of waiting) answer(nowWithStates());
    await settle();
    expect(row("topic").textContent).toContain("Merged");
});

test("the states bring their own list, so they never sit beside other commits", async () => {
    originReached = false;
    answers[MSG.GIT_BRANCH_STATES] = () => ({
        ...list([branch("topic", { local: hash("b"), toPush: 7 })]),
        states: { topic: { merged: false, ahead: 7, behind: 0 } },
    });
    await show();
    expect(row("topic").textContent).toContain("7 ahead");
    expect(row("topic").textContent).toContain("7 not pushed");
    // The states didn't ask origin, so what is known about it stays.
    expect(text()).toContain("Could not reach origin");
});

test("a late answer about an earlier list is dropped", async () => {
    const waiting: ((answer: GitBranchStatesResult) => void)[] = [];
    answers[MSG.GIT_BRANCH_STATES] = () => new Promise((resolve) => waiting.push(resolve));
    await show();
    expect(waiting).toHaveLength(2);
    waiting[1]({ ...now(), states: { topic: { merged: false, ahead: 2, behind: 0 } } });
    await settle();
    waiting[0]({ ...now(), states: { topic: { merged: true } } });
    await settle();
    expect(row("topic").textContent).toContain("2 ahead");
    expect(row("topic").textContent).not.toContain("Merged");
});

test("while a reload waits for states, only rows with the same commits keep theirs", async () => {
    branches = [branch("main"), branch("same"), branch("moved")];
    states = { same: { merged: true }, moved: { merged: true } };
    await show();
    answers[MSG.GIT_BRANCH_STATES] = () => new Promise(() => {});
    branches = [branch("main"), branch("same"), branch("moved", { local: hash("b") })];
    server.broadcast(MSG.GIT_REPO_REFS_CHANGED, {});
    await settle();
    expect(row("same").textContent).toContain("Merged");
    expect(row("moved").textContent).not.toContain("Merged");

    // Another base commit makes every state old.
    branches = [branch("main", { origin: hash("c") }), branch("same")];
    server.broadcast(MSG.GIT_REPO_REFS_CHANGED, {});
    await settle();
    expect(row("same").textContent).not.toContain("Merged");
});

test("a push through Taskflow shows without a refresh", async () => {
    branches = [branch("topic", { toPush: 1 })];
    await show();
    expect(row("topic").textContent).toContain("1 not pushed");
    branches = [branch("topic")];
    server.broadcast(MSG.GIT_REPO_REFS_CHANGED, {});
    await settle();
    expect(row("topic").textContent).not.toContain("not pushed");
});

async function report(targetId: string, over: Partial<ChangeStats>): Promise<void> {
    server.broadcast(MSG.GIT_CHANGE_STATS, { targetId, stats: stats(over) });
    await settle();
}

test("commits made in a terminal reload the list, other changes don't", async () => {
    await setTasks(task("t1", { projectId: "p2" }));
    await report("p1", {});
    await report("t1", {});
    await report("stranger", {});
    await show();
    const before = asked(MSG.GIT_BRANCHES);

    await report("p1", { additions: 5, fileCount: 1, hasChanges: true });
    await report("stranger", { ahead: 1 });
    await act(async () => {
        await Bun.sleep(50);
    });
    expect(asked(MSG.GIT_BRANCHES)).toBe(before);

    await report("t1", { ahead: 1 });
    await waitUntil(() => asked(MSG.GIT_BRANCHES) === before + 1, "a reload");

    // At most once a second, and the last change isn't lost, though it is back where it was.
    await report("t1", { ahead: 2 });
    await report("t1", { ahead: 1 });
    expect(asked(MSG.GIT_BRANCHES)).toBe(before + 1);
    await waitUntil(() => asked(MSG.GIT_BRANCHES) === before + 2, "the second reload");
});

test("a task of another project on the machine that gets a branch reloads the list", async () => {
    await show();
    const before = asked(MSG.GIT_BRANCHES);
    await setTasks(task("t9", { projectId: "p2" }, { branch: "topic" }));
    await settle();
    expect(asked(MSG.GIT_BRANCHES)).toBe(before + 1);

    // One that is archived elsewhere is only seen because the archive is read again.
    archived = [task("t7", { status: "archived" }, { branch: "topic" })];
    await setTasks();
    await settle();
    await waitUntil(() => asked(MSG.GIT_BRANCHES) >= before + 2, "a reload");
});

test("search finds a branch by its name or its task's title", async () => {
    branches = [
        branch("Topic-one"),
        branch("two", { hold: { kind: "task", taskId: "t", title: "Fix Login", archived: false } }),
    ];
    detached = [{ path: "/repo/.worktrees/loose", head: hash("d") }];
    await show();
    const search = container.querySelector<HTMLInputElement>('input[aria-label="Search branches"]');
    if (!search) throw new Error("no search");
    const type = async (value: string) => {
        await act(async () => {
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(
                search,
                value,
            );
            search.dispatchEvent(new Event("input", { bubbles: true }));
        });
    };
    await type("topic");
    expect(names()).toEqual(["Topic-one"]);
    await type("login");
    expect(names()).toEqual(["two"]);
    await type("nothing");
    expect(text()).toContain("No matching branches.");
});

test("worktrees without a branch are at the bottom, with path and commit", async () => {
    detached = [{ path: "/repo/.worktrees/loose", head: hash("d") }];
    await show();
    expect(text()).toMatch(/\.worktrees\/loose.*ddddddd/);
    expect(text()).not.toContain("dddddddd");
    expect(text()).not.toContain("/repo/.worktrees");
});

test("refresh asks origin again and says when it can't be reached", async () => {
    await show();
    expect(text()).not.toContain("Could not reach origin");
    originReached = false;
    await click(container, "Refresh branches");
    await settle();
    expect(text()).toContain("Could not reach origin");
    expect(server.received.filter(({ type }) => type === MSG.GIT_BRANCHES).at(-1)?.payload).toEqual(
        { projectId: "p1", fetch: true },
    );
});

test("a failed reload keeps the list and says why", async () => {
    await show();
    answers[MSG.GIT_BRANCHES] = () => new Error("git gave up");
    server.broadcast(MSG.GIT_REPO_REFS_CHANGED, {});
    await settle();
    expect(names()).toEqual(["topic"]);
    expect(text()).toContain("git gave up");
});

test("Create task opens New Task on the branch", async () => {
    const seen: string[][] = [];
    const real = useTaskCreationStore.getState().requestNewTaskOnBranch;
    useTaskCreationStore.setState({
        requestNewTaskOnBranch: (projectId, name) => seen.push([projectId, name]),
    });
    await show();
    await click(row("topic"), "Create task");
    useTaskCreationStore.setState({ requestNewTaskOnBranch: real });
    expect(seen).toEqual([["p1", "topic"]]);
});

test("Open task shows an active task's workspace, also from the archive view", async () => {
    await setTasks(task("t1"));
    useTaskStore.setState({ showArchive: true });
    branches = [
        branch("a", { hold: { kind: "task", taskId: "t1", title: "t1", archived: false } }),
    ];
    await show();
    await click(row("a"), "Open task");
    expect(useTaskStore.getState().activeTaskId).toBe("t1");
    expect(useUIStore.getState()).toMatchObject({
        activeProjectId: "p1",
        focusedPanel: "workspace",
    });
    expect(useTaskStore.getState().showArchive).toBe(false);
});

test("Open task shows an archived one in the archive, also one not loaded yet", async () => {
    answers[MSG.TASK_LIST_ARCHIVED] = () => new Error("busy");
    branches = [branch("a", { hold: { kind: "task", taskId: "t2", title: "t2", archived: true } })];
    await show();
    answers[MSG.TASK_LIST_ARCHIVED] = undefined;
    archived = [task("t2", { status: "archived", projectId: "p2" })];
    await click(row("a"), "Open task");
    await settle();
    expect(useTaskStore.getState()).toMatchObject({ showArchive: true, activeTaskId: "t2" });
    expect(useUIStore.getState()).toMatchObject({
        activeProjectId: "p2",
        focusedPanel: "workspace",
    });
});
