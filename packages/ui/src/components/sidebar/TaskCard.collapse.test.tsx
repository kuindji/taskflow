import { afterEach, beforeAll, beforeEach, expect, test } from "bun:test";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MSG } from "@taskflow/shared";
import type { SessionRef, Task } from "@taskflow/shared";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { Scoped } from "@/lib/backend-scope";
import { closeConnection, openConnection, sendRequest } from "@/lib/connection-registry";
import { startTestServer, type TestServer } from "@/lib/test-ws-server";
import { useSessionStore } from "@/stores/session-store";
import { resetBackend } from "@/stores/store-reset";
import { useTaskStore } from "@/stores/task-store";
import { ProjectGroup } from "./ProjectGroup";

const BACKEND = "collapse-task";

const session = (id: string, type: SessionRef["type"]): SessionRef => ({
    id,
    type,
    label: id,
    createdAt: "2027-01-01T00:00:00.000Z",
});

function task(id: string, fields: Partial<Task> = {}): Scoped<Task> {
    return {
        id,
        projectId: "p1",
        title: `Title ${id}`,
        description: `About ${id}`,
        notes: "",
        archivedAt: null,
        pinned: false,
        status: "active",
        sessions: [],
        attributes: [],
        worktree: { enabled: false, path: null, branch: null, pr: null },
        createdAt: "2027-01-01T00:00:00.000Z",
        backendId: BACKEND,
        ...fields,
    };
}

/** The card's menu asks for what it can run. */
const ANSWERS: Record<string, unknown> = {
    [MSG.AGENTS_LIST]: { agents: [] },
    [MSG.FLOW_DEFINITIONS_LIST]: { flows: [] },
    [MSG.FLOW_ACTIONS_LIST]: { actions: [] },
    [MSG.SCRIPTS_LIST]: { scripts: {}, defaultRuntime: "bun" },
    [MSG.AGENT_COMMANDS_LIST]: { commands: [] },
};

let server: TestServer;
let container: HTMLDivElement;
let root: Root;
let opened: string[];

beforeAll(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
});

beforeEach(async () => {
    opened = [];
    server = startTestServer(BACKEND, (type) =>
        type === MSG.TASK_UPDATE ? task("t1") : (ANSWERS[type] ?? {}),
    );
    await openConnection(BACKEND, server.origin);
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
});

afterEach(async () => {
    // Requests still under way would fail when the machine goes.
    await settle();
    act(() => root.unmount());
    document.body.replaceChildren();
    closeConnection(BACKEND, "detach");
    resetBackend(BACKEND);
    useSessionStore.setState({ sessionStatus: {} });
    server.stop();
});

const settle = () =>
    act(async () => {
        await sendRequest(BACKEND, "marker", {});
    });

async function render(
    tasks: Scoped<Task>[],
    { activeTaskId = null, archived }: { activeTaskId?: string | null; archived?: boolean } = {},
): Promise<void> {
    useTaskStore.setState({ tasks });
    await act(async () =>
        root.render(
            <TooltipProvider>
                <ProjectGroup
                    project={{
                        id: "p1",
                        name: "Project",
                        path: "/repo",
                        sessions: [],
                        attributes: [],
                        createdAt: "2027-01-01T00:00:00.000Z",
                        backendId: BACKEND,
                    }}
                    tasks={tasks}
                    activeTaskId={activeTaskId}
                    isActive={false}
                    onProjectClick={() => {}}
                    onTaskClick={(id) => opened.push(id)}
                    archived={archived}
                    open
                    onOpenChange={() => {}}
                />
            </TooltipProvider>,
        ),
    );
}

function card(id: string): HTMLElement {
    const found = container.querySelector<HTMLElement>(`[data-session-drop="task:${id}"]`);
    if (!found) throw new Error(`no card ${id}`);
    return found;
}

async function choose(id: string, label: string): Promise<void> {
    await act(async () =>
        card(id).dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true })),
    );
    const item = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
        (i) => i.textContent?.trim() === label,
    );
    if (!item) throw new Error(`no ${label}`);
    await act(async () => item.click());
}

async function updates(): Promise<unknown[]> {
    await settle();
    return server.received.filter((r) => r.type === MSG.TASK_UPDATE).map((r) => r.payload);
}

const dots = (id: string) =>
    [...card(id).querySelectorAll('[role="img"]')].map((dot) => dot.getAttribute("aria-label"));

test("the menu collapses a task without opening it", async () => {
    await render([task("t1")]);
    expect(card("t1").textContent).toContain("About t1");
    await choose("t1", "Collapse task");
    expect(await updates()).toEqual([{ id: "t1", collapsed: true }]);
    expect(opened).toEqual([]);
});

test("a collapsed task is its title and a dot per agent, and a click expands and opens it", async () => {
    useSessionStore.setState({ sessionStatus: { s1: "working" } });
    await render([
        task("t1", {
            collapsed: true,
            sessions: [session("s1", "claude"), session("s2", "codex")],
        }),
    ]);
    expect(card("t1").textContent).toBe("Title t1");
    expect(dots("t1")).toEqual(["claude, working", "codex, idle"]);
    await act(async () => card("t1").click());
    expect(opened).toEqual(["t1"]);
    expect(await updates()).toEqual([{ id: "t1", collapsed: false }]);
});

test("the menu expands a task without opening it", async () => {
    await render([task("t1", { collapsed: true })]);
    await choose("t1", "Expand task");
    expect(await updates()).toEqual([{ id: "t1", collapsed: false }]);
    expect(opened).toEqual([]);
});

test("a click on a task in full changes nothing in it", async () => {
    await render([task("t1")]);
    await act(async () => card("t1").click());
    expect(opened).toEqual(["t1"]);
    expect(await updates()).toEqual([]);
});

test("a collapsed task hides its open subtask, stands for it and shows its agents", async () => {
    const sub = task("sub", { parentId: "t1", sessions: [session("s3", "claude")] });
    await render([task("t1"), sub], { activeTaskId: "sub" });
    expect(card("sub")).toBeDefined();
    const plain = card("t1").className;

    await render([task("t1", { collapsed: true }), sub], { activeTaskId: "sub" });
    expect(container.querySelector('[data-session-drop="task:sub"]')).toBeNull();
    expect(dots("t1")).toEqual(["claude, idle"]);
    expect(plain).not.toContain("row-selected");
    expect(card("t1").className).toContain("row-selected");
});

test("the archive shows a collapsed task in full", async () => {
    await render([task("t1", { collapsed: true, status: "archived" })], { archived: true });
    expect(card("t1").textContent).toContain("About t1");
});
