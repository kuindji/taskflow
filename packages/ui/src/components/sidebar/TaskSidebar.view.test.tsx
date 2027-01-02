import { afterEach, beforeEach, expect, mock, test } from "bun:test";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { MSG, type Project } from "@taskflow/shared";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { Scoped } from "@/lib/backend-scope";
import {
    closeConnection,
    openConnection,
    sendRequest,
    setPrimary,
} from "@/lib/connection-registry";
import { startTestServer, type TestServer } from "@/lib/test-ws-server";
import { useBackendStore } from "@/stores/backend-store";
import { useProjectStore } from "@/stores/project-store";
import { useTaskCreationStore } from "@/stores/task-creation-store";
import { useUIStore } from "@/stores/ui-store";

// See NewTaskDialog.prefill.test.tsx: monaco breaks later component tests.
await mock.module("@/components/ui/monaco-editor-dialog", () => ({
    MonacoEditorDialog: () => null,
}));
const { TaskSidebar } = await import("./TaskSidebar");

// @ts-expect-error react act env flag, no upstream type for this global
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const project = (id: string, changes: Partial<Project> = {}): Scoped<Project> => ({
    id,
    name: `Project ${id}`,
    path: `/repo/${id}`,
    sessions: [],
    attributes: [],
    createdAt: "2026-12-30T08:00:00.000Z",
    backendId: "local",
    ...changes,
});

/** The sidebar's menus ask for what they can run. */
const ANSWERS: Record<string, unknown> = {
    [MSG.AGENTS_LIST]: { agents: [] },
    [MSG.FLOW_DEFINITIONS_LIST]: { flows: [] },
    [MSG.FLOW_ACTIONS_LIST]: { actions: [] },
    [MSG.SCRIPTS_LIST]: { scripts: {}, defaultRuntime: "bun" },
    [MSG.AGENT_COMMANDS_LIST]: { commands: [] },
};

let server: TestServer;
let cleanup = () => {};
beforeEach(async () => {
    server = startTestServer("local", (type) => ANSWERS[type] ?? {});
    await openConnection("local", server.origin);
});
afterEach(async () => {
    // Requests still under way would fail when the machine goes.
    await act(async () => {
        await sendRequest("local", "marker", {});
    });
    cleanup();
    closeConnection("local", "detach");
    server.stop();
    act(() => {
        useBackendStore.setState({ machines: [], primaryId: null });
        useProjectStore.setState({ projects: [], showArchivedProjects: false });
        useUIStore.getState().setSidebarView("projects");
        useTaskCreationStore.getState().setNewTaskOpen(false);
    });
    localStorage.removeItem("taskflow.sidebarView");
});

async function render(): Promise<void> {
    act(() => {
        setPrimary("local");
        useBackendStore.setState({ machines: [], primaryId: "local" });
        useProjectStore.setState({ projects: [project("one"), project("two", { hidden: true })] });
    });
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    await act(async () =>
        root.render(
            <TooltipProvider>
                <TaskSidebar />
            </TooltipProvider>,
        ),
    );
    cleanup = () => {
        act(() => root.unmount());
        container.remove();
    };
}

const button = (label: string) =>
    document.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
const click = (label: string) =>
    act(async () => {
        const target = button(label);
        if (!target) throw new Error(`no button ${label}`);
        target.click();
    });
const text = () => document.body.textContent;

test("the switch shows the chats and the projects again", async () => {
    await render();
    expect(text()).toContain("Project one");

    await click("Show chats");
    expect(text()).toContain("No open chats.");
    expect(text()).not.toContain("Project one");
    expect(button("Show chats")?.getAttribute("aria-pressed")).toBe("true");

    await click("Show projects");
    expect(text()).toContain("Project one");
});

test("archived projects are listed as projects, and choosing the chats hides them", async () => {
    await render();
    await click("Show chats");
    act(() => useProjectStore.setState({ showArchivedProjects: true }));
    expect(text()).toContain("Project two");
    expect(text()).not.toContain("No open chats.");

    await click("Show chats");
    expect(useProjectStore.getState().showArchivedProjects).toBe(false);
    expect(text()).toContain("No open chats.");
});

test("the buttons of the top bar don't drag the window", async () => {
    await render();
    await click("Show chats");
    for (const label of ["Show projects", "Show chats", "New"]) {
        expect(button(label)?.className).toContain("[-webkit-app-region:no-drag]");
    }
});

test("the top bar keeps the workspace header's icon size and bottom border space", async () => {
    await render();
    for (const label of ["Show projects", "Show chats", "New"]) {
        const svg = button(label)?.querySelector("svg");
        expect(svg).not.toBeNull();
        expect(svg?.getAttribute("class") ?? "").not.toMatch(/\bsize-/);
    }
    const topToolbar = button("New")?.closest(".h-9");
    expect(topToolbar?.className).toContain("border-b");
    expect(topToolbar?.className).toContain("border-transparent");
    expect(topToolbar?.className).not.toContain("border-none");
});

const menuItem = (label: string) =>
    [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((item) =>
        item.textContent.startsWith(label),
    );
/** Picks one line of the "+" menu. */
async function choose(label: string): Promise<void> {
    await act(async () => {
        button("New")?.dispatchEvent(
            new PointerEvent("pointerdown", { bubbles: true, button: 0, pointerType: "mouse" }),
        );
    });
    await act(async () => {
        const target = menuItem(label);
        if (!target) throw new Error(`no menu item ${label}`);
        target.click();
    });
}
const dialog = () => document.querySelector('[role="dialog"]')?.textContent ?? null;

for (const view of ["Show projects", "Show chats"]) {
    test(`${view}: the + menu starts a chat`, async () => {
        await render();
        await click(view);
        await choose("New chat");
        expect(dialog()).toContain("New Chat");
    });

    test(`${view}: the + menu adds a project`, async () => {
        await render();
        await click(view);
        await choose("New project");
        expect(dialog()).toContain("Add Project");
    });

    test(`${view}: the + menu asks for a new task`, async () => {
        await render();
        await click(view);
        await choose("New task");
        expect(useTaskCreationStore.getState().newTaskOpen).toBe(true);
    });
}
