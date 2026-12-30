import { afterEach, expect, mock, test } from "bun:test";
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { AgentAvailability, AgentType, Project, Task } from "@taskflow/shared";
import type { Scoped } from "@/lib/backend-scope";
import { setPrimary } from "@/lib/connection-registry";
import { chooseOption } from "@/lib/test-select";
import { useBackendStore } from "@/stores/backend-store";
import { useProjectStore } from "@/stores/project-store";
import { useSessionStore } from "@/stores/session-store";
import { useTaskStore } from "@/stores/task-store";
import { useUIStore } from "@/stores/ui-store";

const agent = (type: AgentType): AgentAvailability => ({
    type,
    available: true,
    path: `/bin/${type}`,
    version: "1",
});
const agentsByBackend: Record<string, AgentAvailability[]> = {
    a: [agent("claude"), agent("codex")],
    b: [agent("codex")],
};
await mock.module("@/hooks/useAgentAvailability", () => ({
    useAgentAvailability: (backendId: string | null) =>
        (backendId ? agentsByBackend[backendId] : undefined) ?? [],
    isAgentAvailable: () => true,
}));
const { NewChatDialog } = await import("./NewChatDialog");

// @ts-expect-error react act env flag, no upstream type for this global
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const at = "2026-12-30T08:00:00.000Z";
const project = (id: string, name: string, backendId = "a"): Scoped<Project> => ({
    id,
    name,
    path: `/repo/${id}`,
    sessions: [],
    attributes: [],
    createdAt: at,
    backendId,
});
const noWorktree: Task["worktree"] = { enabled: false, path: null, branch: null, pr: null };
const task = (id: string, worktree: Task["worktree"] = noWorktree): Scoped<Task> => ({
    id,
    projectId: "p1",
    title: `Task ${id}`,
    description: "",
    notes: "",
    worktree,
    sessions: [],
    attributes: [],
    createdAt: at,
    status: "active",
    archivedAt: null,
    pinned: false,
    backendId: "a",
});
/** Turned on, but the folder isn't there (yet). */
const pending: Task["worktree"] = { enabled: true, path: null, branch: "x", pr: null };

const initialCreate = useSessionStore.getState().createSession;
const createSession = mock((..._args: Parameters<typeof initialCreate>) =>
    Promise.resolve("s-created"),
);
const onOpenChange = mock((_open: boolean) => {});
const cleanups: (() => void)[] = [];

afterEach(() => {
    for (const cleanup of cleanups.splice(0)) cleanup();
    createSession.mockReset();
    createSession.mockImplementation(() => Promise.resolve("s-created"));
    onOpenChange.mockClear();
    act(() => {
        useBackendStore.setState({ machines: [], primaryId: null });
        useProjectStore.setState({ projects: [] });
        useTaskStore.setState({ tasks: [], activeTaskId: null });
        useUIStore.setState({ activeProjectId: null, masterWorkspaceActive: false });
        useSessionStore.setState({
            createSession: initialCreate,
            tabsByWorkspace: {},
            activeTabByWorkspace: {},
        });
    });
});

function seed({
    projects = [project("p1", "Taskflow"), project("p2", "Website")],
    tasks = [task("t1"), task("t2", pending)],
}: { projects?: Scoped<Project>[]; tasks?: Scoped<Task>[] } = {}): void {
    act(() => {
        setPrimary("a");
        useBackendStore.setState({ machines: [], primaryId: "a" });
        useProjectStore.setState({ projects });
        useTaskStore.setState({ tasks, activeTaskId: null });
        useSessionStore.setState({ createSession });
    });
}

const machine = (id: string, displayName: string, isLocal: boolean) => ({
    id,
    displayName,
    host: `${id}.lan`,
    instanceId: "main",
    state: "attached" as const,
    isLocal,
    keepAttached: true,
});

async function render(): Promise<void> {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    await act(async () => root.render(<NewChatDialog open onOpenChange={onOpenChange} />));
    cleanups.push(() => {
        act(() => root.unmount());
        container.remove();
    });
}

function field(label: string): HTMLElement {
    const id = [...document.querySelectorAll("label")].find(
        (l) => l.textContent === label,
    )?.htmlFor;
    const found = id ? document.getElementById(id) : null;
    if (!found) throw new Error(`no field ${label}`);
    return found;
}

async function options(label: string): Promise<HTMLElement[]> {
    await act(async () =>
        field(label).dispatchEvent(
            new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }),
        ),
    );
    return [...document.querySelectorAll<HTMLElement>('[role="option"]')];
}

const choose = (label: string, text: string) => chooseOption(field(label), text);

const agents = () =>
    [...document.querySelectorAll<HTMLInputElement>('input[type="radio"]')].map((radio) =>
        radio.checked ? `${radio.value}*` : radio.value,
    );
const startButton = () => {
    const button = [...document.querySelectorAll("button")].find((b) =>
        b.textContent.startsWith("Start"),
    );
    if (!button) throw new Error("no Start button");
    return button;
};
const start = () => act(async () => startButton().click());

test("a chat in a task starts there and opens", async () => {
    seed();
    await render();
    await choose("Task", "Task t1");
    await start();
    expect(createSession).toHaveBeenCalledTimes(1);
    const args = createSession.mock.calls[0];
    expect(args?.[0]).toEqual({ taskId: "t1", backendId: "a" });
    expect(args?.[1]).toBe("claude");
    expect(args?.[8]).toBe("task:t1");
    // Without a mode the machine's default decides.
    expect(args?.[9]).toBeUndefined();
    expect(useTaskStore.getState().activeTaskId).toBe("t1");
    expect(onOpenChange).toHaveBeenCalledWith(false);
});

test("without a task it starts in the project", async () => {
    seed();
    await render();
    await choose("Project", "Website");
    await start();
    expect(createSession.mock.calls[0]?.[0]).toEqual({ projectId: "p2", backendId: "a" });
    expect(useUIStore.getState().activeProjectId).toBe("p2");
});

test("Master Workspace has no task to choose", async () => {
    seed();
    await render();
    await choose("Project", "Master Workspace");
    expect([...document.querySelectorAll("label")].map((l) => l.textContent)).not.toContain("Task");
    await start();
    expect(createSession.mock.calls[0]?.[0]).toEqual({ master: true, backendId: "a" });
    expect(useUIStore.getState().masterWorkspaceActive).toBe(true);
});

test("Master Workspace isn't offered while its machine is offline", async () => {
    seed({ projects: [project("p9", "Remote", "b")], tasks: [] });
    act(() =>
        useBackendStore.setState({
            machines: [
                { ...machine("a", "Desk", true), state: "offline" },
                machine("b", "Laptop", false),
            ],
        }),
    );
    await render();
    expect((await options("Project")).map((o) => o.textContent)).toEqual(["Remote"]);
});

test("an error stays in the open dialog, and it can be tried again", async () => {
    seed();
    createSession.mockImplementationOnce(() => Promise.reject(new Error("no such agent")));
    await render();
    await start();
    expect(document.querySelector('[role="alert"]')?.textContent).toBe("no such agent");
    expect(onOpenChange).not.toHaveBeenCalled();
    expect(startButton().disabled).toBe(false);
    await start();
    expect(onOpenChange).toHaveBeenCalledWith(false);
});

test("while it starts, a second click or closing does nothing", async () => {
    seed();
    const { promise, resolve } = Promise.withResolvers<string>();
    createSession.mockImplementationOnce(() => promise);
    await render();
    await start();
    expect(startButton().disabled).toBe(true);
    await start();
    await act(async () =>
        document.activeElement?.dispatchEvent(
            new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
        ),
    );
    expect(createSession).toHaveBeenCalledTimes(1);
    expect(onOpenChange).not.toHaveBeenCalled();
    await act(async () => resolve("s-created"));
    expect(onOpenChange).toHaveBeenCalledWith(false);
});

test("a task whose worktree isn't there can't be chosen", async () => {
    const failed = { ...pending, setupError: "boom" };
    seed({ tasks: [task("t1"), task("t2", pending), task("t3", failed)] });
    await render();
    const disabled = (await options("Task")).map((o) => o.getAttribute("aria-disabled") === "true");
    expect(disabled).toEqual([false, false, true, true]);
});

test("an open task without its worktree isn't the default", async () => {
    seed();
    act(() => {
        useUIStore.setState({ activeProjectId: "p1" });
        useTaskStore.setState({ activeTaskId: "t2" });
    });
    await render();
    expect(field("Project").textContent).toBe("Taskflow");
    expect(field("Task").textContent).toBe("No task");
});

test("the open task is the default", async () => {
    seed();
    act(() => {
        useUIStore.setState({ activeProjectId: "p1" });
        useTaskStore.setState({ activeTaskId: "t1" });
    });
    await render();
    expect(field("Task").textContent).toBe("Task t1");
});

test("the chat opens in the focused pane of a split", async () => {
    seed();
    act(() => {
        useUIStore.setState({ activeProjectId: "p1" });
        const ui = useUIStore.getState();
        useUIStore.setState({
            splitByWorkspace: {
                ...ui.splitByWorkspace,
                "project:p1": { open: true, activePane: "right", ratio: 0.5 },
            },
        });
    });
    await render();
    await start();
    expect(createSession.mock.calls[0]?.[8]).toBe("project:p1:right");
    act(() => useUIStore.setState({ splitByWorkspace: {} }));
});

test("projects of the same name are told apart by their machine, each with its agents", async () => {
    seed({ projects: [project("p1", "Taskflow"), project("p9", "Taskflow", "b")] });
    act(() =>
        useBackendStore.setState({
            machines: [machine("a", "Desk", true), machine("b", "Laptop", false)],
        }),
    );
    await render();
    expect(agents()).toEqual(["claude*", "codex"]);
    await choose("Project", "Laptop · Taskflow");
    // Claude isn't installed there.
    expect(agents()).toEqual(["codex*"]);
    await start();
    expect(createSession.mock.calls[0]?.slice(0, 2)).toEqual([
        { projectId: "p9", backendId: "b" },
        "codex",
    ]);
});

test("the chosen agent is started", async () => {
    seed();
    await render();
    await act(async () =>
        document.querySelector<HTMLInputElement>('input[value="codex"]')?.click(),
    );
    expect(agents()).toEqual(["claude", "codex*"]);
    await start();
    expect(createSession.mock.calls[0]?.[1]).toBe("codex");
});
