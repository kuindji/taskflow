import { afterEach, beforeEach, expect, test } from "bun:test";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MSG } from "@taskflow/shared";
import type { ClosedChat, Project, SessionRef, Task } from "@taskflow/shared";
import type { Scoped } from "@/lib/backend-scope";
import { closeConnection, openConnection, setPrimary } from "@/lib/connection-registry";
import { startTestServer, type TestServer } from "@/lib/test-ws-server";
import { useBackendStore, type MachineState } from "@/stores/backend-store";
import { useDialogStore } from "@/stores/dialog-store";
import { useProjectStore } from "@/stores/project-store";
import { useSessionStore } from "@/stores/session-store";
import { resetBackend } from "@/stores/store-reset";
import { useTaskStore } from "@/stores/task-store";
import { useUIStore } from "@/stores/ui-store";
import { ChatsPanel } from "./ChatsPanel";

// @ts-expect-error react act env flag, no upstream type for this global
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const BACKEND = "chats-panel";
const now = new Date();
/** Today at 00:00 plus minutes, or earlier days: local, like the panel. */
const closedAt = (daysAgo: number, hour: number, minute: number): string =>
    new Date(
        now.getFullYear(),
        now.getMonth(),
        now.getDate() - daysAgo,
        hour,
        minute,
    ).toISOString();

function chat(id: string, label: string, over: Partial<ClosedChat> = {}): ClosedChat {
    return {
        id,
        type: "claude",
        mode: "sdk",
        label,
        createdAt: closedAt(3, 9, 0),
        closedAt: closedAt(0, 0, 0),
        restorable: true,
        ...over,
    };
}

const project: Scoped<Project> = {
    id: "p1",
    name: "p1",
    path: "/repo",
    sessions: [],
    attributes: [],
    createdAt: closedAt(3, 9, 0),
    backendId: BACKEND,
};

function task(id: string, sessions: SessionRef[] = []): Scoped<Task> {
    return {
        id,
        projectId: "p1",
        title: id,
        description: "",
        notes: "",
        worktree: { enabled: false, path: null, branch: null, pr: null },
        sessions,
        attributes: [],
        createdAt: closedAt(3, 9, 0),
        status: "active",
        archivedAt: null,
        pinned: false,
        backendId: BACKEND,
    };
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

let chats: Record<string, ClosedChat[]>;
let answers: Partial<Record<string, (payload: unknown) => unknown>>;
let server: TestServer;
let container: HTMLDivElement;
let root: Root;
let stopSync: () => void;

beforeEach(async () => {
    chats = {
        t1: [
            chat("a", "Fix flaky login test"),
            chat("b", "Compare queue options", { type: "codex", closedAt: closedAt(1, 17, 5) }),
        ],
    };
    answers = {};
    server = startTestServer(BACKEND, (type, payload) => {
        const custom = answers[type];
        if (custom) return custom(payload);
        const { taskId } = payload as { taskId?: string };
        if (type === MSG.CLOSED_CHAT_LIST) return { chats: chats[taskId ?? ""] ?? [] };
        if (type === MSG.CLOSED_CHAT_RESTORE) {
            const { sessionId } = payload as { sessionId: string };
            const ref: SessionRef = {
                id: sessionId,
                type: "claude",
                mode: "sdk",
                label: "Restored",
                createdAt: closedAt(3, 9, 0),
                state: "live",
            };
            chats["t1"] = (chats["t1"] ?? []).filter((c) => c.id !== sessionId);
            answers[MSG.TASK_LIST] = () => ({ tasks: [task("t1", [ref]), task("t2")] });
            return { sessionId, outcome: "resumed" };
        }
        return {};
    });
    await openConnection(BACKEND, server.origin);
    setPrimary(BACKEND);
    useBackendStore.setState({ machines: [machine("attached")] });
    useProjectStore.setState({ projects: [project] });
    useTaskStore.setState({ tasks: [task("t1"), task("t2")], activeTaskId: "t1" });
    useUIStore.setState({ chatsPanelOpen: true });
    stopSync = useTaskStore.subscribe((state, previous) => {
        if (state.tasks !== previous.tasks) {
            useSessionStore.getState().syncWithTasks(BACKEND, state.tasks);
        }
    });
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
});

afterEach(() => {
    act(() => root.unmount());
    container.remove();
    stopSync();
    closeConnection(BACKEND, "detach");
    resetBackend(BACKEND);
    server.stop();
    useDialogStore.getState().dismiss();
    useBackendStore.setState({ machines: [] });
    useProjectStore.setState({ projects: [] });
    useTaskStore.setState({ tasks: [], activeTaskId: null });
    useSessionStore.setState({ tabsByWorkspace: {}, activeTabByWorkspace: {} });
    useUIStore.setState({
        chatsPanelOpen: false,
        masterWorkspaceActive: false,
        activeProjectId: null,
    });
});

async function settle(ms = 40): Promise<void> {
    await act(async () => {
        await Bun.sleep(ms);
    });
}

async function show(): Promise<void> {
    await act(async () => {
        root.render(<ChatsPanel />);
    });
    await settle();
}

const rows = () => [...container.querySelectorAll<HTMLButtonElement>("[data-chat-row]")];
const row = (label: string) => {
    const found = rows().find((el) => el.textContent?.includes(label));
    if (!found) throw new Error(`no row ${label}`);
    return found;
};
const requests = (type: string) => server.received.filter((r) => r.type === type);

async function type(input: HTMLInputElement, value: string): Promise<void> {
    await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(
            input,
            value,
        );
        input.dispatchEvent(new Event("input", { bubbles: true }));
    });
}

async function press(key: string): Promise<void> {
    await act(async () => {
        document.activeElement?.dispatchEvent(
            new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }),
        );
    });
}

test("lists the chats by day with their agent's icon and closing time", async () => {
    await show();
    expect([...container.querySelectorAll("h3")].map((el) => el.textContent)).toEqual([
        "Today",
        "Yesterday",
    ]);
    expect(row("Fix flaky login test").textContent).toContain("closed 00:00");
    expect(row("Compare queue options").textContent).toContain("closed 17:05");
    expect(row("Compare queue options").querySelector("svg")).not.toBeNull();
});

test("the filter matches names", async () => {
    await show();
    const input = container.querySelector<HTMLInputElement>('input[placeholder="Filter…"]');
    if (!input) throw new Error("no filter");
    await type(input, "QUEUE");
    expect(rows().map((el) => el.dataset.chatRow)).toEqual(["b"]);
    await type(input, "nothing like it");
    expect(rows()).toEqual([]);
    expect(container.textContent).toContain("No matching chats.");
});

test("says what to expect while there are none", async () => {
    chats = {};
    await show();
    expect(container.textContent).toContain(
        "Chats appear here, and stay for 30 days after you close them.",
    );
});

test("says when the machine's Taskflow is too old", async () => {
    answers[MSG.CLOSED_CHAT_LIST] = () =>
        new Error("No handler for message type: closed-chat:list");
    await show();
    expect(container.textContent).toContain("Update Taskflow on this machine to see closed chats.");
});

const openRef: SessionRef = {
    id: "open-1",
    type: "claude",
    label: "Running",
    createdAt: closedAt(0, 0, 0),
};

test("open chats don't wait for the closed ones", async () => {
    const { promise, resolve } = Promise.withResolvers<undefined>();
    answers[MSG.CLOSED_CHAT_LIST] = async () => {
        await promise;
        return { chats: chats["t1"] };
    };
    useTaskStore.setState({ tasks: [task("t1", [openRef]), task("t2")] });
    await show();
    expect(rows().map((el) => el.dataset.chatRow)).toEqual(["open-1"]);
    resolve(undefined);
    await settle();
    expect(rows().map((el) => el.dataset.chatRow)).toEqual(["open-1", "a", "b"]);
});

test("a machine whose Taskflow is too old still has its open chats", async () => {
    answers[MSG.CLOSED_CHAT_LIST] = () =>
        new Error("No handler for message type: closed-chat:list");
    useTaskStore.setState({ tasks: [task("t1", [openRef]), task("t2")] });
    await show();
    expect(rows().map((el) => el.dataset.chatRow)).toEqual(["open-1"]);
    expect(container.textContent).toContain("Update Taskflow on this machine to see closed chats.");
});

test("another failure is shown and can be tried again", async () => {
    answers[MSG.CLOSED_CHAT_LIST] = () => new Error("Disk on fire");
    await show();
    expect(container.querySelector('[role="alert"]')?.textContent).toContain("Disk on fire");
    answers[MSG.CLOSED_CHAT_LIST] = undefined;
    const retry = [...container.querySelectorAll("button")].find(
        (el) => el.textContent === "Try again",
    );
    await act(async () => retry?.click());
    await settle();
    expect(rows()).toHaveLength(2);
});

test("an offline machine's chats can't be used", async () => {
    await show();
    await act(async () => useBackendStore.setState({ machines: [machine("reconnecting")] }));
    expect(container.textContent).toContain("This machine is offline.");
    expect(rows()).toEqual([]);
});

test("the master workspace has none", async () => {
    useTaskStore.setState({ activeTaskId: null });
    useUIStore.setState({ masterWorkspaceActive: true });
    await show();
    expect(requests(MSG.CLOSED_CHAT_LIST)).toEqual([]);
    expect(container.textContent).toContain("Chats closed in the master workspace are not kept.");
});

test("moving to another task loads that task's chats", async () => {
    chats["t2"] = [chat("c", "Other task's chat")];
    await show();
    await act(async () => useTaskStore.setState({ activeTaskId: "t2" }));
    await settle();
    expect(rows().map((el) => el.dataset.chatRow)).toEqual(["c"]);
});

test("a click restores the chat and activates its tab", async () => {
    await show();
    await act(async () => row("Fix flaky login test").click());
    await settle();
    expect(requests(MSG.CLOSED_CHAT_RESTORE).map((r) => r.payload)).toEqual([{ sessionId: "a" }]);
    expect(useSessionStore.getState().activeTabByWorkspace["task:t1"]).toBe("a");
    // It stays in the list, as an open chat.
    expect(rows().map((el) => el.dataset.chatRow)).toEqual(["a", "b"]);
    expect(row("Restored").textContent).toContain("open");
});

test("open chats come first; a click goes to the tab and restores nothing", async () => {
    const ref = (id: string, label: string, over: Partial<SessionRef> = {}): SessionRef => ({
        id,
        type: "claude",
        label,
        createdAt: closedAt(3, 9, 0),
        ...over,
    });
    await show();
    await act(async () =>
        useTaskStore.setState({
            tasks: [
                task("t1", [
                    ref("open-1", "Started first"),
                    ref("open-2", "Started second", { createdAt: closedAt(2, 9, 0) }),
                    ref("sh", "zsh", { type: "shell" }),
                ]),
                task("t2"),
            ],
        }),
    );
    expect(rows().map((el) => el.dataset.chatRow)).toEqual(["open-2", "open-1", "a", "b"]);
    expect(container.querySelector("h3")?.textContent).toBe("Open");
    expect(container.querySelector('[aria-label="Actions for Started first"]')).toBeNull();
    for (const [label, id] of [
        ["Started first", "open-1"],
        ["Started second", "open-2"],
    ]) {
        await act(async () => row(label).click());
        expect(useSessionStore.getState().activeTabByWorkspace["task:t1"]).toBe(id);
    }
    expect(requests(MSG.CLOSED_CHAT_RESTORE)).toEqual([]);
});

test("a row that is being restored ignores clicks; a failure shows in it", async () => {
    const { promise, resolve } = Promise.withResolvers<undefined>();
    answers[MSG.CLOSED_CHAT_RESTORE] = async () => {
        await promise;
        return new Error("This task is archived.");
    };
    await show();
    await act(async () => row("Fix flaky login test").click());
    await settle(10);
    expect(row("Fix flaky login test").getAttribute("aria-busy")).toBe("true");
    expect(row("Fix flaky login test").querySelector(".animate-spin")).not.toBeNull();
    await act(async () => row("Fix flaky login test").click());
    resolve(undefined);
    await settle();
    expect(requests(MSG.CLOSED_CHAT_RESTORE)).toHaveLength(1);
    expect(container.querySelector('[role="alert"]')?.textContent).toBe("This task is archived.");
    expect(row("Fix flaky login test").getAttribute("aria-busy")).toBe("false");
});

test("a chat that can't be restored is dimmed, says why, and can be tried again", async () => {
    chats["t1"] = [chat("a", "Lost chat", { restorable: false, reason: "The folder is gone." })];
    await show();
    const lost = row("Lost chat");
    expect(lost.textContent).toContain("Can't be restored");
    expect(lost.className).toContain("opacity-");
    await act(async () => {
        lost.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
    });
    expect(document.querySelector(".bg-foreground.text-balance")?.textContent).toBe(
        "The folder is gone.",
    );
    await act(async () => lost.click());
    await settle();
    expect(requests(MSG.CLOSED_CHAT_RESTORE)).toHaveLength(1);
});

test("arrow keys move from the filter through the rows and back", async () => {
    await show();
    const input = container.querySelector("input");
    input?.focus();
    await press("ArrowDown");
    expect(document.activeElement).toBe(row("Fix flaky login test"));
    await press("ArrowDown");
    expect(document.activeElement).toBe(row("Compare queue options"));
    await press("ArrowDown");
    expect(document.activeElement).toBe(row("Compare queue options"));
    await press("Home");
    expect(document.activeElement).toBe(row("Fix flaky login test"));
    await press("End");
    expect(document.activeElement).toBe(row("Compare queue options"));
    await press("ArrowUp");
    await press("ArrowUp");
    expect(document.activeElement).toBe(input);
});

test("Delete in the row's menu asks first", async () => {
    await show();
    const more = container.querySelector<HTMLElement>(
        'button[aria-label="Actions for Fix flaky login test"]',
    );
    await act(async () => {
        more?.dispatchEvent(
            new PointerEvent("pointerdown", { bubbles: true, button: 0, cancelable: true }),
        );
    });
    const item = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((el) =>
        el.textContent?.includes("Delete"),
    );
    await act(async () => item?.click());
    const dialog = useDialogStore.getState();
    expect(dialog).toMatchObject({
        open: true,
        title: 'Delete "Fix flaky login test"?',
        description: "The conversation is removed from Taskflow and can't be restored.",
        confirmLabel: "Delete",
        variant: "destructive",
    });
    expect(requests(MSG.CLOSED_CHAT_DELETE)).toEqual([]);
    await act(async () => {
        await dialog.onConfirm?.();
    });
    expect(requests(MSG.CLOSED_CHAT_DELETE).map((r) => r.payload)).toEqual([{ sessionId: "a" }]);
    expect(rows().map((el) => el.dataset.chatRow)).toEqual(["b"]);
});
