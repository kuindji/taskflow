import { afterEach, expect, mock, test } from "bun:test";
import { act } from "react";
import { createRoot } from "react-dom/client";
import {
    MSG,
    type Project,
    type SdkPendingApprovalRequest,
    type SessionRef,
    type Task,
} from "@taskflow/shared";
import { useSdkSessionStore } from "@taskflow/session-ui/core";
import type { Scoped } from "@/lib/backend-scope";
import { setPrimary } from "@/lib/connection-registry";
import { overlayRects } from "@/lib/overlay-registry";
import { useBackendStore } from "@/stores/backend-store";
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
const { AttentionButton } = await import("./AttentionPopover");

// @ts-expect-error react act env flag, no upstream type for this global
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const cleanups: (() => void)[] = [];
const at = "2026-12-23T08:00:00.000Z";
const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

const chat = (id: string, label: string): SessionRef => ({
    id,
    type: "claude",
    mode: "sdk",
    label,
    createdAt: at,
    state: "live",
});

afterEach(() => {
    sendRequest.mockReset();
    sendRequest.mockImplementation(() => Promise.resolve({}));
    for (const cleanup of cleanups.splice(0)) cleanup();
    act(() => {
        useBackendStore.setState({ machines: [], primaryId: null });
        useProjectStore.setState({ projects: [] });
        useTaskStore.setState({ tasks: [], activeTaskId: null });
        useUIStore.setState({ activeProjectId: null, masterWorkspaceActive: false });
        useSessionStore.setState({
            tabsByWorkspace: {},
            activeTabByWorkspace: {},
            sessionStatus: {},
            pendingRequestsBySession: {},
            sdkOutcomes: {},
        });
        useSdkSessionStore.setState({ unsentSinceBySession: {} });
    });
});

/** One task with an idle chat and one that asks for approval since 12 minutes ago. */
function seed(): void {
    const sessions = [chat("s-idle", "Idle chat"), chat("s-ask", "Fix login redirect")];
    const project: Scoped<Project> = {
        id: "p1",
        name: "Taskflow",
        path: "/repo/p1",
        sessions: [],
        attributes: [],
        createdAt: at,
        backendId: "local",
    };
    const task: Scoped<Task> = {
        id: "t1",
        projectId: "p1",
        title: "Auth cleanup",
        description: "",
        notes: "",
        worktree: { enabled: false, path: null, branch: null, pr: null },
        sessions,
        attributes: [],
        createdAt: at,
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
        useSessionStore.setState({
            tabsByWorkspace: { "task:t1": sessions.map(createSessionTab) },
            activeTabByWorkspace: { "task:t1": "s-idle" },
        });
        useSessionStore.getState().setPendingRequests("s-ask", {
            backendId: "local",
            count: 1,
            kind: "approval",
            since: minutesAgo(12),
        });
    });
}

async function render(): Promise<void> {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    await act(async () => root.render(<AttentionButton />));
    cleanups.push(() => {
        act(() => root.unmount());
        container.remove();
    });
}

const button = () => document.querySelector<HTMLButtonElement>('button[aria-label="Attention"]');
const popup = () => document.querySelector<HTMLElement>('[data-slot="popover-content"]');
const rows = () => [...document.querySelectorAll<HTMLButtonElement>("button[data-attention-row]")];

async function click(target: HTMLButtonElement | null | undefined): Promise<void> {
    if (!target) throw new Error("nothing to click");
    await act(async () => target.click());
}

test("no button while nothing waits", async () => {
    seed();
    act(() => useSessionStore.setState({ pendingRequestsBySession: {} }));
    await render();
    expect(button()).toBeNull();
});

test("a waiting chat shows the button with the count, and its row in the popup", async () => {
    seed();
    await render();
    expect(button()?.textContent).toBe("1");

    await click(button());
    expect(popup()?.textContent).toContain("Attention");
    expect(rows()).toHaveLength(1);
    const text = rows()[0]?.textContent;
    expect(text).toContain("Fix login redirect");
    expect(text).toContain("Taskflow / Auth cleanup");
    expect(text).toContain("needs approval");
    expect(text).toContain("12m");
});

test("a chat finished at an unknown time says your turn, without a time", async () => {
    seed();
    act(() => {
        useSessionStore.setState({ pendingRequestsBySession: {} });
        useSessionStore.getState().setSessionStatus("s-idle", "attention", { id: "o1", at: null });
    });
    await render();
    await click(button());
    expect(rows().map((row) => row.textContent)).toEqual([
        "Idle chatTaskflow / Auth cleanupyour turn",
    ]);
});

test("a click on a row shows that chat and closes the popup", async () => {
    seed();
    await render();
    await click(button());
    await click(rows()[0]);

    expect(useTaskStore.getState().activeTaskId).toBe("t1");
    expect(useUIStore.getState().activeProjectId).toBe("p1");
    expect(useSessionStore.getState().activeTabByWorkspace["task:t1"]).toBe("s-ask");
    expect(popup()).toBeNull();
    // Opening a chat answers nothing.
    expect(button()?.textContent).toBe("1");
});

test("the button's tooltip doesn't cover the chat that was opened", async () => {
    seed();
    await render();
    await click(button());
    await click(rows()[0]);
    // Radix gives the focus back in a timer; an open tooltip is an overlay and holds the visit.
    await act(async () => Bun.sleep(50));
    expect(document.activeElement).not.toBe(button());
    expect(overlayRects()).toEqual([]);
});

test("closing the popup without opening a chat gives the focus back to the button", async () => {
    seed();
    await render();
    await click(button());
    await click(rows()[0]);
    await act(async () => Bun.sleep(50));

    await click(button());
    await click(button());
    await act(async () => Bun.sleep(50));
    expect(popup()).toBeNull();
    expect(document.activeElement).toBe(button());
});

test("the last chat dealt with while the popup is open leaves it open and empty", async () => {
    seed();
    await render();
    await click(button());
    act(() =>
        useSessionStore.getState().setPendingRequests("s-ask", {
            backendId: "local",
            count: 0,
            kind: null,
            since: null,
        }),
    );
    expect(popup()?.textContent).toContain("Nothing needs you right now.");
    expect(rows()).toHaveLength(0);
    expect(button()?.textContent).toBe("");

    await click(button());
    expect(popup()).toBeNull();
    expect(button()).toBeNull();
});

test("Master chats of both panes are listed", async () => {
    seed();
    act(() => {
        useSessionStore.setState({
            pendingRequestsBySession: {},
            tabsByWorkspace: {
                master: [createSessionTab(chat("m-1", "Left chat"))],
                "master:right": [createSessionTab(chat("m-2", "Right chat"))],
            },
        });
        for (const id of ["m-1", "m-2"]) {
            useSessionStore.getState().setSessionStatus(id, "attention", { id: "o", at: null });
        }
    });
    await render();
    await click(button());
    expect(rows().map((row) => row.textContent)).toEqual([
        "Left chatMaster Workspaceyour turn",
        "Right chatMaster Workspaceyour turn",
    ]);

    await click(rows()[1]);
    expect(useUIStore.getState().masterWorkspaceActive).toBe(true);
    expect(useSessionStore.getState().activeTabByWorkspace["master:right"]).toBe("m-2");
});

test("a chat with an unsent answer has a pencil in place of the dot, and goes once it is sent", async () => {
    seed();
    const { setUnsentSince } = useSdkSessionStore.getState();
    act(() => setUnsentSince("local:s-idle", minutesAgo(3)));
    await render();
    expect(button()?.textContent).toBe("2");
    await click(button());
    const [ask, unsent] = rows();
    expect(unsent.textContent).toBe("Idle chat3mTaskflow / Auth cleanupunsent answer");
    expect(unsent.firstElementChild?.tagName.toLowerCase()).toBe("svg");
    expect(unsent.querySelector(".rounded-full")).toBeNull();
    const reasonOf = (row: HTMLElement) =>
        [...row.querySelectorAll("span")].find(({ textContent }) =>
            ["unsent answer", "needs approval"].includes(textContent),
        );
    expect(reasonOf(unsent)?.className).not.toContain("text-warning");
    expect(reasonOf(ask)?.className).toContain("text-warning");
    expect(ask.firstElementChild?.tagName.toLowerCase()).toBe("span");
    expect(ask.querySelector(".rounded-full")).not.toBeNull();

    act(() => setUnsentSince("local:s-idle", null));
    expect(rows()).toHaveLength(1);
    expect(button()?.textContent).toBe("1");
});

const approval = (
    requestId: string,
    command: string,
    options: SdkPendingApprovalRequest["options"] = ["allow_once", "allow_session", "deny"],
): SdkPendingApprovalRequest => ({
    requestId,
    sessionId: "s-ask",
    turnId: "turn-1",
    kind: "approval",
    requestKind: "command",
    title: "Run command",
    command,
    createdAt: at,
    options,
});
const ask = (request: SdkPendingApprovalRequest) =>
    act(() =>
        useSessionStore.getState().setPendingRequests("s-ask", {
            backendId: "local",
            count: 1,
            kind: "approval",
            since: at,
            approval: request,
        }),
    );
const answerButtons = () => [
    ...document.querySelectorAll<HTMLButtonElement>("[data-attention-approval] button"),
];
const labelled = (label: string) => answerButtons().find((b) => b.textContent === label);

test("an approval says what it is for, and is answered without opening the chat", async () => {
    seed();
    ask(approval("r1", "bun run build"));
    await render();
    await click(button());
    expect(rows()[0]?.textContent).toContain("needs approval · Run command");
    expect(document.querySelector("[data-attention-approval] pre")?.textContent).toBe(
        "bun run build",
    );
    expect(answerButtons().map((b) => b.textContent)).toEqual(["Deny", "Allow once"]);

    await click(labelled("Allow once"));
    expect(sendRequest.mock.calls).toEqual([
        [
            MSG.SDK_SESSION_RESPOND_REQUEST,
            { sessionId: "s-ask", requestId: "r1", decision: "allow_once" },
        ],
    ]);
    expect(popup()).not.toBeNull();
    expect(useTaskStore.getState().activeTaskId).toBeNull();
});

test("a second press while the first is on its way sends nothing", async () => {
    seed();
    ask(approval("r1", "ls"));
    sendRequest.mockImplementation(() => new Promise(() => {}));
    await render();
    await click(button());
    const deny = labelled("Deny");
    await act(async () => {
        deny?.click();
        deny?.click();
    });
    expect(sendRequest).toHaveBeenCalledTimes(1);
    expect(answerButtons().every((b) => b.disabled)).toBe(true);
});

test("a failed answer says why and can be sent again", async () => {
    seed();
    ask(approval("r1", "ls"));
    sendRequest.mockImplementation(() => Promise.reject(new Error("Not connected")));
    await render();
    await click(button());
    await click(labelled("Deny"));
    expect(document.querySelector('[role="alert"]')?.textContent).toBe("Not connected");
    await click(labelled("Deny"));
    expect(sendRequest).toHaveBeenCalledTimes(2);
});

test("a press right after another request took the place is ignored", async () => {
    seed();
    ask(approval("r1", "ls"));
    await render();
    await click(button());
    ask(approval("r2", "rm -rf build"));
    await click(labelled("Allow once"));
    expect(sendRequest).not.toHaveBeenCalled();

    await act(async () => Bun.sleep(550));
    await click(labelled("Allow once"));
    expect(sendRequest.mock.calls[0]?.[1]).toMatchObject({ requestId: "r2" });
});

test("a long command is cut to three lines until Show all; a short one isn't", async () => {
    seed();
    ask(approval("r1", "a\nb\nc\nd", ["deny"]));
    await render();
    await click(button());
    const text = () => document.querySelector("[data-attention-approval] pre");
    expect(answerButtons().map((b) => b.textContent)).toEqual(["Show all", "Deny"]);
    expect(text()?.className).toContain("line-clamp-3");
    await click(labelled("Show all"));
    expect(text()?.className).not.toContain("line-clamp-3");

    ask(approval("r2", "a\nb\nc"));
    expect(text()?.className).not.toContain("line-clamp-3");
    expect(labelled("Show all")).toBeUndefined();
});

test("an approval the backend can't show in full keeps only its row", async () => {
    seed();
    await render();
    await click(button());
    expect(rows()).toHaveLength(1);
    expect(answerButtons()).toHaveLength(0);
});
