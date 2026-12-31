import { afterEach, expect, mock, test } from "bun:test";
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Project, SdkPendingApprovalRequest, SessionRef, Task } from "@taskflow/shared";
import type { Scoped } from "@/lib/backend-scope";
import { setPrimary } from "@/lib/connection-registry";
import { useBackendStore, type MachineState } from "@/stores/backend-store";
import { useDiffStore } from "@/stores/diff-store";
import { useProjectStore } from "@/stores/project-store";
import { createSessionTab } from "@/stores/session-helpers";
import { useSessionStore } from "@/stores/session-store";
import { useTaskStore } from "@/stores/task-store";
import { useUIStore } from "@/stores/ui-store";

const sendRequest = mock((_type: string, _payload: unknown): Promise<unknown> =>
    Promise.resolve({}),
);
await mock.module("@/lib/sdk-transport", () => ({
    desktopSdkTransport: () => ({ sendRequest }),
}));
const { ChatList } = await import("./ChatList");

// @ts-expect-error react act env flag, no upstream type for this global
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const cleanups: (() => void)[] = [];
const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

const chat = (id: string, label: string, minutes: number): SessionRef => ({
    id,
    type: "claude",
    mode: "sdk",
    label,
    createdAt: minutesAgo(minutes),
    state: "live",
});

const approval = (requestId: string, command?: string): SdkPendingApprovalRequest => ({
    requestId,
    sessionId: "s-ask",
    turnId: "turn-1",
    kind: "approval",
    requestKind: "command",
    title: "Run command",
    ...(command === undefined ? {} : { command }),
    createdAt: minutesAgo(1),
    options: ["allow_once", "deny"],
});

const ask = (request: SdkPendingApprovalRequest) =>
    useSessionStore.getState().setPendingRequests("s-ask", {
        backendId: "local",
        count: 1,
        kind: "approval",
        since: request.createdAt,
        approval: request,
    });

afterEach(() => {
    sendRequest.mockClear();
    for (const cleanup of cleanups.splice(0)) cleanup();
    act(() => {
        useBackendStore.setState({ machines: [], primaryId: null });
        useProjectStore.setState({ projects: [] });
        useTaskStore.setState({ tasks: [], activeTaskId: null });
        useDiffStore.setState({ branchByProject: {} });
        useUIStore.setState({
            activeProjectId: null,
            masterWorkspaceActive: false,
            focusedPanel: "workspace",
            cmdHeld: false,
            navigationMode: false,
        });
        useSessionStore.setState({
            tabsByWorkspace: {},
            activeTabByWorkspace: {},
            sessionStatus: {},
            pendingRequestsBySession: {},
            sdkOutcomes: {},
        });
    });
});

/** A task in a worktree with a chat that asks and an idle one; a project with a newer idle one. */
function seed(): void {
    const inTask = [chat("s-ask", "Fix login redirect", 30), chat("s-old", "Old chat", 20)];
    const inProject = [chat("s-new", "New chat", 10)];
    const project: Scoped<Project> = {
        id: "p1",
        name: "Taskflow",
        path: "/repo/p1",
        sessions: inProject,
        attributes: [],
        createdAt: minutesAgo(60),
        backendId: "local",
    };
    const task: Scoped<Task> = {
        id: "t1",
        projectId: "p1",
        title: "Auth cleanup",
        description: "",
        notes: "",
        worktree: { enabled: true, path: "/wt/t1", branch: "fix/login", pr: null },
        sessions: inTask,
        attributes: [],
        createdAt: minutesAgo(60),
        status: "active",
        archivedAt: null,
        pinned: false,
        backendId: "local",
    };
    act(() => {
        setPrimary("local");
        useBackendStore.setState({ machines: [], primaryId: "local" });
        useProjectStore.setState({ projects: [project] });
        useTaskStore.setState({ tasks: [task], activeTaskId: null });
        useDiffStore.setState({ branchByProject: { p1: "main" } });
        useSessionStore.setState({
            tabsByWorkspace: {
                "task:t1": inTask.map(createSessionTab),
                "project:p1": inProject.map(createSessionTab),
            },
            activeTabByWorkspace: {},
        });
        ask(approval("r1", "bun test"));
    });
}

async function render(): Promise<void> {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    await act(async () => root.render(<ChatList />));
    cleanups.push(() => {
        act(() => root.unmount());
        container.remove();
    });
}

const rows = () => [...document.querySelectorAll<HTMLButtonElement>("button[data-chat-row]")];
const headings = () => [...document.querySelectorAll("h2")].map((h) => h.textContent);
const buttonNamed = (name: string) =>
    [...document.querySelectorAll("button")].find((b) => b.textContent === name);
const openRows = () =>
    rows()
        .filter((row) => row.getAttribute("aria-current") === "true")
        .map((row) => row.querySelector(".line-clamp-2")?.textContent);

async function click(target: HTMLButtonElement | undefined): Promise<void> {
    if (!target) throw new Error("nothing to click");
    await act(async () => target.click());
}
const press = (key: string) => {
    act(() => {
        window.dispatchEvent(new KeyboardEvent("keydown", { key, metaKey: true }));
    });
};

test("the chats that wait come first, then the others, the newest on top", async () => {
    seed();
    await render();
    expect(headings()).toHaveLength(2);
    expect(headings()[0]).toEndWith("1");
    expect(headings()[1]).toEndWith("2");
    const texts = rows().map((row) => row.textContent);
    expect(texts[0]).toContain("Fix login redirect");
    expect(texts[1]).toContain("New chat");
    expect(texts[2]).toContain("Old chat");
});

test("a row shows its project, task and branch", async () => {
    seed();
    await render();
    const [asking, inProject] = rows().map((row) => row.textContent);
    expect(asking).toContain("Taskflow / Auth cleanup");
    expect(asking).toContain("fix/login");
    expect(inProject).toContain("Taskflow");
    expect(inProject).not.toContain("/ ");
    expect(inProject).toContain("main");
});

test("a click opens that chat and marks its row", async () => {
    seed();
    await render();
    expect(openRows()).toEqual([]);
    await click(rows()[2]);
    expect(useTaskStore.getState().activeTaskId).toBe("t1");
    expect(useSessionStore.getState().activeTabByWorkspace["task:t1"]).toBe("s-old");
    expect(openRows()).toEqual(["Old chat"]);
});

test("an approval is answered for its own chat, without opening it", async () => {
    seed();
    await render();
    // The buttons work once the list has been still for a moment.
    await act(async () => Bun.sleep(700));
    await click(buttonNamed("Allow once"));
    expect(sendRequest).toHaveBeenCalledTimes(1);
    expect(sendRequest.mock.calls[0]?.[1]).toMatchObject({ sessionId: "s-ask", requestId: "r1" });
    expect(useTaskStore.getState().activeTaskId).toBeNull();
});

test("a request with nothing but a title shows it", async () => {
    seed();
    act(() => ask(approval("r2")));
    await render();
    expect(rows()[0]?.textContent).toContain("Run command");
});

test("rows and their buttons don't drag the window", async () => {
    seed();
    await render();
    for (const target of [...rows(), buttonNamed("Deny")]) {
        expect(target?.closest('[class*="[-webkit-app-region:no-drag]"]')).not.toBeNull();
    }
});

test("Cmd+Down and Cmd+Up move by one row, Cmd+3 opens the third, all from the sidebar", async () => {
    seed();
    await render();
    act(() => useUIStore.setState({ focusedPanel: "sidebar" }));
    press("ArrowDown");
    expect(openRows()).toEqual(["Fix login redirect"]);
    press("ArrowDown");
    expect(openRows()).toEqual(["New chat"]);
    press("ArrowUp");
    expect(openRows()).toEqual(["Fix login redirect"]);
    press("3");
    expect(openRows()).toEqual(["Old chat"]);
    press("ArrowDown");
    expect(openRows()).toEqual(["Old chat"]);
    expect(useUIStore.getState().focusedPanel).toBe("sidebar");
});

test("the keys do nothing while another panel has the focus", async () => {
    seed();
    await render();
    act(() => useUIStore.setState({ focusedPanel: "workspace" }));
    press("ArrowDown");
    expect(openRows()).toEqual([]);
});

const elementWithText = (row: HTMLElement | undefined, text: string) =>
    [...(row?.querySelectorAll("*") ?? [])].find(
        (el) => el.children.length === 0 && el.textContent === text,
    );

test("the project leads the row, larger and bolder than the chat's name", async () => {
    seed();
    await render();
    const row = rows()[0];
    expect(row?.textContent).toStartWith("Taskflow / Auth cleanup");
    const project = elementWithText(row, "Taskflow");
    expect(project?.classList).toContain("text-[15px]");
    expect(project?.classList).toContain("font-semibold");
    const name = elementWithText(row, "Fix login redirect");
    expect(name?.classList).toContain("text-[13px]");
    expect(name?.classList).not.toContain("font-semibold");
});

const machine = (id: string, displayName: string): MachineState => ({
    id,
    displayName,
    host: `${id}.lan`,
    instanceId: "main",
    state: "attached",
    isLocal: id === "local",
    keepAttached: true,
});

test("with several machines the project still leads, and the machine is by the branch", async () => {
    seed();
    act(() => {
        useBackendStore.setState({
            machines: [machine("local", "Mac Studio"), machine("laptop", "Laptop")],
        });
        useDiffStore.setState({ branchByProject: { p1: "main", p2: "main" } });
        useProjectStore.setState((s) => ({
            projects: s.projects.flatMap((project) => [
                project,
                {
                    ...project,
                    id: "p2",
                    name: "TaskTray",
                    backendId: "laptop",
                    sessions: [chat("s-far", "Far chat", 5)],
                },
            ]),
        }));
    });
    await render();
    const row = rows().find((r) => r.textContent?.includes("Far chat"));
    expect(row?.textContent).toStartWith("TaskTray");
    expect(elementWithText(row, "Laptop")?.parentElement?.textContent).toBe("Laptopmainidle");
});

test("a long name takes a second line before it is cut", async () => {
    seed();
    await render();
    const name = elementWithText(rows()[0], "Fix login redirect");
    expect(name?.classList).toContain("line-clamp-2");
    expect(name?.classList).not.toContain("truncate");
});

test("the time, the branch and the state are in the smallest text", async () => {
    seed();
    await render();
    for (const text of ["10m", "main", "idle"]) {
        const small = elementWithText(rows()[1], text)?.closest('[class*="text-["]');
        expect(small?.classList).toContain("text-[11px]");
    }
    const request = elementWithText(rows()[0], "needs approval · Run command");
    expect(request?.classList).toContain("text-[11px]");
});

test("every chat is on a card, and only the open one is outlined", async () => {
    seed();
    await render();
    await click(rows()[2]);
    expect(rows().map((row) => row.closest(".bg-card") !== null)).toEqual([true, true, true]);
    expect(rows().map((row) => row.closest(".ring-1") !== null)).toEqual([false, false, true]);
});

test("a key badge takes the place of the time", async () => {
    seed();
    await render();
    expect(elementWithText(rows()[1], "10m")?.classList).not.toContain("invisible");
    act(() => useUIStore.setState({ focusedPanel: "sidebar", cmdHeld: true }));
    expect(elementWithText(rows()[1], "10m")?.classList).toContain("invisible");
});

test("without chats it says so", async () => {
    await render();
    expect(document.body.textContent).toContain("No open chats.");
});
