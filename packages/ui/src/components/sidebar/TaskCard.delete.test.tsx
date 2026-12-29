import { afterEach, beforeAll, beforeEach, expect, test } from "bun:test";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MSG } from "@taskflow/shared";
import type { Task, TaskWorktree } from "@taskflow/shared";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { Scoped } from "@/lib/backend-scope";
import { closeConnection, openConnection, sendRequest } from "@/lib/connection-registry";
import { chooseOption } from "@/lib/test-select";
import { startTestServer, type TestServer } from "@/lib/test-ws-server";
import { resetBackend } from "@/stores/store-reset";
import { TaskCard } from "./TaskCard";

const BACKEND = "delete-task";
const FIELD = "delete-worktree-task-1";

const ready: TaskWorktree = {
    enabled: true,
    path: "/repo/.worktrees/fix-login",
    branch: "task/fix-login",
    pr: null,
};

function task(worktree: TaskWorktree): Scoped<Task> {
    return {
        id: "task-1",
        projectId: "p1",
        title: "Fix login",
        description: "",
        notes: "",
        archivedAt: null,
        pinned: false,
        status: "active",
        sessions: [],
        attributes: [],
        worktree,
        createdAt: "2026-12-29T00:00:00.000Z",
        backendId: BACKEND,
    };
}

/** The card's menu asks for what it can run. */
const ANSWERS: Record<string, unknown> = {
    [MSG.TASK_DELETE]: { success: true },
    [MSG.AGENTS_LIST]: { agents: [] },
    [MSG.FLOW_DEFINITIONS_LIST]: { flows: [] },
    [MSG.FLOW_ACTIONS_LIST]: { actions: [] },
    [MSG.SCRIPTS_LIST]: { scripts: {}, defaultRuntime: "bun" },
    [MSG.AGENT_COMMANDS_LIST]: { commands: [] },
};

let server: TestServer;
let container: HTMLDivElement;
let root: Root;

beforeAll(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
});

beforeEach(async () => {
    server = startTestServer(BACKEND, (type) => ANSWERS[type] ?? {});
    await openConnection(BACKEND, server.origin);
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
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

async function render(worktree: TaskWorktree, isSubtask = false): Promise<void> {
    await act(async () =>
        root.render(
            <TooltipProvider>
                <TaskCard
                    task={task(worktree)}
                    projectId="p1"
                    projectPath="/repo"
                    isActive={false}
                    isSubtask={isSubtask}
                    onClick={() => {}}
                />
            </TooltipProvider>,
        ),
    );
}

function button(text: string): HTMLButtonElement {
    const found = [...document.querySelectorAll<HTMLButtonElement>("button")].find(
        (b) => b.textContent?.trim() === text,
    );
    if (!found) throw new Error(`no button ${text}`);
    return found;
}

async function openDelete(): Promise<void> {
    const card = container.querySelector("[data-session-drop]");
    if (!card) throw new Error("no card");
    await act(async () =>
        card.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true })),
    );
    const item = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
        (i) => i.textContent?.trim() === "Delete task",
    );
    if (!item) throw new Error("no Delete task item");
    await act(async () => item.click());
}

function field(): HTMLElement {
    const element = document.getElementById(FIELD);
    if (!element) throw new Error("no Worktree field");
    return element;
}

/** Confirms, and returns what the machine was asked, as it arrived. */
async function confirm(): Promise<unknown> {
    await act(async () => button("Delete").click());
    const sent = () => server.received.filter((r) => r.type === MSG.TASK_DELETE);
    const deadline = Date.now() + 3000;
    while (sent().length === 0) {
        if (Date.now() > deadline) throw new Error("no delete was sent");
        await act(async () => {
            await Bun.sleep(5);
        });
    }
    return sent()[0].payload;
}

test("keeps the worktree and the branch unless told otherwise", async () => {
    await render(ready);
    await openDelete();
    expect(field().textContent).toBe("Keep worktree and branch");
    expect(document.querySelector('[role="alertdialog"]')?.textContent).toContain("task/fix-login");
    expect(await confirm()).toEqual({ id: "task-1" });
});

test("deletes only the worktree in words that an older machine doesn't take for more", async () => {
    await render(ready);
    await openDelete();
    await chooseOption(field(), "Delete worktree only");
    expect(await confirm()).toEqual({ id: "task-1", deleteWorktreeOnly: true });
});

test("deletes the worktree and the branch", async () => {
    await render(ready);
    await openDelete();
    await chooseOption(field(), "Delete worktree and branch");
    expect(await confirm()).toEqual({ id: "task-1", deleteWorktree: true });
});

const offered = async (): Promise<(string | undefined)[]> => {
    await act(async () =>
        field().dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true })),
    );
    return [...document.querySelectorAll('[role="option"]')].map((o) => o.textContent?.trim());
};

test("a failed setup on an existing branch doesn't offer to delete the branch", async () => {
    await render({ ...ready, path: null, setupError: "no space", existingBranch: true });
    await openDelete();
    expect(await offered()).toEqual(["Keep worktree and branch", "Delete worktree only"]);
});

test("a task set up on an existing branch offers all three", async () => {
    await render({ ...ready, existingBranch: true });
    await openDelete();
    expect(await offered()).toEqual([
        "Keep worktree and branch",
        "Delete worktree only",
        "Delete worktree and branch",
    ]);
});

test("a task without a worktree of its own has no choice", async () => {
    const without: [TaskWorktree, boolean][] = [
        [{ enabled: false, path: null, branch: null, pr: null }, false],
        // Still being set up.
        [{ ...ready, path: null }, false],
        // A subtask uses its parent's.
        [ready, true],
    ];
    for (const [worktree, isSubtask] of without) {
        await render(worktree, isSubtask);
        await openDelete();
        expect(document.getElementById(FIELD)).toBeNull();
        await act(async () => button("Cancel").click());
    }
});

test("every opening starts with keeping both", async () => {
    await render(ready);
    await openDelete();
    await chooseOption(field(), "Delete worktree and branch");
    await act(async () => button("Cancel").click());
    await openDelete();
    expect(field().textContent).toBe("Keep worktree and branch");
});
