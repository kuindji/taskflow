import { afterEach, beforeAll, beforeEach, expect, mock, test } from "bun:test";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MSG } from "@taskflow/shared";
import type { GitBranch, GitBranchesResult, Project, Task } from "@taskflow/shared";
import type { Scoped } from "@/lib/backend-scope";

// The description field loads monaco through this dialog; NewTaskDialog's
// prefill test stubs it for the same reason.
await mock.module("@/components/ui/monaco-editor-dialog", () => ({
    MonacoEditorDialog: () => null,
}));

const { TaskCreationDialogHost } = await import("./TaskCreationDialogHost");
const { closeConnection, openConnection, sendRequest } = await import("@/lib/connection-registry");
const { startTestServer } = await import("@/lib/test-ws-server");
const { chooseOption } = await import("@/lib/test-select");
const { useProjectStore } = await import("@/stores/project-store");
const { useTaskStore } = await import("@/stores/task-store");
const { useFlowStore } = await import("@/stores/flow-store");
const { useSessionStore } = await import("@/stores/session-store");
const { useTaskCreationStore } = await import("@/stores/task-creation-store");
const { resetBackend } = await import("@/stores/store-reset");

const BACKEND = "branch-tasks";
const UNSUPPORTED = new Error("No handler for message type: git:branches");

function project(id: string): Scoped<Project> {
    return {
        id,
        name: id,
        path: `/repo/${id}`,
        sessions: [],
        attributes: [],
        createdAt: "2026-12-01T00:00:00.000Z",
        backendId: BACKEND,
    };
}

function branch(name: string, over: Partial<GitBranch> = {}): GitBranch {
    return {
        name,
        local: "a".repeat(40),
        origin: null,
        committedAt: "2026-12-01T00:00:00.000Z",
        toPush: 0,
        toPull: 0,
        hold: null,
        ...over,
    };
}

const listed: GitBranchesResult = {
    isGitRepo: true,
    base: "main",
    originReached: true,
    branches: [
        branch("task/fix-login"),
        branch("native-app"),
        branch("taken", { hold: { kind: "task", taskId: "x", title: "Taken", archived: false } }),
        branch("main", { hold: { kind: "base" } }),
    ],
    detachedWorktrees: [],
};

function task(over: Partial<Task> = {}): Task {
    return {
        id: "task-1",
        projectId: "p1",
        title: "fix-login",
        description: "",
        notes: "",
        archivedAt: null,
        pinned: false,
        status: "active",
        sessions: [],
        attributes: [],
        worktree: { enabled: true, path: null, branch: "task/fix-login", pr: null },
        createdAt: "2026-12-29T00:00:00.000Z",
        ...over,
    };
}

let server: ReturnType<typeof startTestServer>;
let answerBranches: () => unknown = () => listed;
let answerCreate: () => unknown = () => task();
let root: Root;

beforeAll(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
});

beforeEach(async () => {
    answerBranches = () => listed;
    answerCreate = () => task();
    server = startTestServer(BACKEND, (type) => {
        if (type === MSG.GIT_BRANCHES) return answerBranches();
        if (type === MSG.TASK_CREATE) return answerCreate();
        if (type === MSG.AGENTS_LIST) return { agents: [] };
        return {};
    });
    await openConnection(BACKEND, server.origin);
    useProjectStore.setState({ projects: [project("p1"), project("p2")] });
    useFlowStore.setState({ flows: [], fetchFlows: async () => {}, fetchActions: async () => {} });
    useTaskCreationStore.getState().setNewTaskOpen(false);
    const container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => root.render(<TaskCreationDialogHost />));
});

afterEach(async () => {
    // Requests still under way would fail when the machine goes.
    await act(async () => {
        await sendRequest(BACKEND, "marker", {});
    });
    act(() => root.unmount());
    document.body.replaceChildren();
    closeConnection(BACKEND, "detach");
    resetBackend(BACKEND);
    server.stop();
});

async function waitUntil(check: () => boolean): Promise<void> {
    const deadline = Date.now() + 3000;
    while (!check()) {
        if (Date.now() > deadline) throw new Error("Timed out");
        await act(async () => {
            await Bun.sleep(5);
        });
    }
}

const find = (id: string) => document.getElementById(id);
const byId = (id: string): HTMLElement => {
    const element = find(id);
    if (!element) throw new Error(`no #${id}`);
    return element;
};
const branchField = () => find("new-task-branch");

const showsText = (text: string) => (document.body.textContent ?? "").includes(text);

const button = (text: string) => {
    const found = [...document.querySelectorAll<HTMLButtonElement>("button")].find(
        (b) => b.textContent?.trim() === text,
    );
    if (!found) throw new Error(`no button ${text}`);
    return found;
};

async function setText(element: HTMLElement, value: string): Promise<void> {
    await act(async () => {
        const proto: unknown = Object.getPrototypeOf(element);
        Object.getOwnPropertyDescriptor(proto, "value")?.set?.call(element, value);
        element.dispatchEvent(new Event("input", { bubbles: true }));
    });
}

async function openPlain(): Promise<void> {
    await act(async () => useTaskCreationStore.getState().requestNewTask("p1"));
}

async function openOnBranch(): Promise<void> {
    await act(async () =>
        useTaskCreationStore.getState().requestNewTaskOnBranch("p1", "task/fix-login"),
    );
}

const options = () =>
    [...document.querySelectorAll<HTMLElement>('[role="option"]')].map(
        (row) => row.firstElementChild?.textContent,
    );

async function pickBranch(name: string): Promise<void> {
    await waitUntil(() => branchField() !== null);
    await act(async () => byId("new-task-branch").click());
    const row = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(
        (option) => option.firstElementChild?.textContent === name,
    );
    if (!row) throw new Error(`no branch ${name}`);
    await act(async () => row.click());
}

/** What the machine was asked to create, as it arrived. */
const creates = () =>
    server.received.filter((r) => r.type === MSG.TASK_CREATE).map((r) => r.payload);

async function submit(label = "Create Task"): Promise<unknown> {
    const before = creates().length;
    await act(async () => button(label).click());
    await waitUntil(() => creates().length > before);
    return creates().at(-1);
}

test("only free branches are offered, and the search finds them", async () => {
    await openPlain();
    await waitUntil(() => branchField() !== null);
    await act(async () => byId("new-task-branch").click());
    expect(options()).toEqual(["New branch", "task/fix-login", "native-app"]);

    const search = document.querySelector<HTMLInputElement>('input[role="combobox"]');
    if (!search) throw new Error("no search");
    await setText(search, "log");
    expect(options()).toEqual(["task/fix-login"]);
});

test("a picked branch is enough to create the task", async () => {
    await openPlain();
    expect(button("Create Task").disabled).toBe(true);
    await pickBranch("task/fix-login");
    expect(byId("new-task-title").getAttribute("placeholder")).toBe("fix-login");

    expect(await submit()).toMatchObject({
        projectId: "p1",
        worktree: true,
        branch: "task/fix-login",
        description: "",
    });
    await waitUntil(() => !useTaskCreationStore.getState().newTaskOpen);
});

test("another project starts on a new branch again", async () => {
    await openPlain();
    await pickBranch("task/fix-login");
    await chooseOption(byId("new-task-project"), "p2");
    await waitUntil(() => branchField() !== null);
    expect(branchField()?.textContent).toBe("New branch");
    expect(button("Create Task").disabled).toBe(true);

    await setText(byId("new-task-description"), "Look into it");
    const request = await submit();
    expect(request).toMatchObject({ projectId: "p2" });
    expect(request).not.toHaveProperty("branch");
});

test("without a worktree no branch is sent, and the description is needed", async () => {
    await openPlain();
    await pickBranch("task/fix-login");
    await act(async () => byId("new-task-worktree").click());
    expect(branchField()).toBeNull();
    expect(button("Create Task").disabled).toBe(true);

    await setText(byId("new-task-description"), "Look into it");
    const request = await submit();
    expect(request).toMatchObject({ worktree: false });
    expect(request).not.toHaveProperty("branch");
});

test("a subtask has no branch, and its machine isn't asked for them", async () => {
    useTaskStore.setState({ tasks: [{ ...task({ id: "parent" }), backendId: BACKEND }] });
    await act(async () =>
        useTaskCreationStore.getState().requestNewSubtask({ id: "parent", projectId: "p1" }),
    );
    await setText(byId("new-task-description"), "Look into it");
    expect(await submit("Create Subtask")).not.toHaveProperty("branch");
    expect(server.received.some((r) => r.type === MSG.GIT_BRANCHES)).toBe(false);
});

test("a machine that can't list branches has no Branch field", async () => {
    answerBranches = () => UNSUPPORTED;
    await openPlain();
    await waitUntil(() => server.received.some((r) => r.type === MSG.GIT_BRANCHES));
    await setText(byId("new-task-description"), "Look into it");
    expect(branchField()).toBeNull();
    expect(await submit()).not.toHaveProperty("branch");
});

test("a folder without git has no Branch field", async () => {
    answerBranches = () => ({ ...listed, isGitRepo: false, branches: [] });
    await openPlain();
    await waitUntil(() => server.received.filter((r) => r.type === MSG.GIT_BRANCHES).length === 2);
    await setText(byId("new-task-description"), "Look into it");
    expect(branchField()).toBeNull();
});

test("opens with the requested branch, and the next plain request with a new one", async () => {
    await openOnBranch();
    // Before the machine has answered.
    expect(branchField()?.textContent).toBe("task/fix-login");
    expect(button("Create Task").disabled).toBe(false);

    await act(async () => button("Cancel").click());
    await openPlain();
    await waitUntil(() => branchField() !== null);
    expect(branchField()?.textContent).toBe("New branch");
});

test("a refusal is shown and the draft stays", async () => {
    answerCreate = () => new Error('Branch "task/fix-login" already has a task: Login');
    await openOnBranch();
    await setText(byId("new-task-title"), "Login again");
    await submit();
    await waitUntil(() => showsText("already has a task"));
    expect(useTaskCreationStore.getState().newTaskOpen).toBe(true);
    expect(byId("new-task-title")).toHaveProperty("value", "Login again");
    expect(branchField()?.textContent).toBe("task/fix-login");
});

test("an older machine gets no create for a branch it would ignore", async () => {
    answerBranches = () => UNSUPPORTED;
    await openOnBranch();
    await act(async () => button("Create Task").click());
    await waitUntil(() => showsText("Update Taskflow on this machine to use an existing branch."));
    expect(creates()).toEqual([]);
});

test("without a description the agent starts without a prompt once the worktree is ready", async () => {
    const started: unknown[][] = [];
    useSessionStore.setState({
        createSession: async (...args) => {
            started.push(args);
            return new Promise(() => {});
        },
    });
    await openOnBranch();
    await chooseOption(byId("new-task-start-with"), "Claude Code");
    await submit();
    await waitUntil(() => useTaskStore.getState().tasks.length === 1);
    expect(started).toEqual([]);

    server.broadcast(
        MSG.TASK_UPDATED,
        task({
            worktree: {
                enabled: true,
                path: "/repo/p1/.worktrees/fix-login",
                branch: "task/fix-login",
                pr: null,
            },
        }),
    );
    await waitUntil(() => started.length === 1);
    const [owner, type, , prompt] = started[0];
    expect([owner, type, prompt]).toEqual([{ taskId: "task-1" }, "claude", undefined]);
});
