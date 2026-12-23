import { afterEach, beforeEach, expect, test } from "bun:test";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type {
    ForceRestartOptions,
    RestartBlocker,
    RestartView,
    RestartWaitStatus,
} from "@taskflow/shared";
import { isDialogOpen } from "@/lib/global-shortcuts";
import { RestartCover } from "@/components/RestartCover";
import { setPrimary } from "@/lib/connection-registry";
import { useBackendStore } from "@/stores/backend-store";
import { startRestartSync } from "@/stores/restart-store";
import { useSessionStore } from "@/stores/session-store";
import { useUIStore } from "@/stores/ui-store";
import { RestartDialog } from "./RestartDialog";
import { UpdateDialog } from "./UpdateDialog";

// @ts-expect-error React act environment flag
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const IDLE: RestartView = {
    phase: "idle",
    reason: null,
    status: null,
    unsaved: { revision: 0, items: [] },
    confirmUnsaved: false,
    backendUnreachable: false,
    error: null,
};

const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

const chat = (
    sessionId: string,
    state: "needs-you" | "working" | "background" | "starting",
    since: string | null = null,
): RestartBlocker => ({
    kind: "chat",
    sessionId,
    label: `Chat ${sessionId}`,
    owner: { master: true },
    state,
    since,
});

const status = (patch: Partial<RestartWaitStatus> = {}): RestartWaitStatus => ({
    waiting: true,
    totalChats: 15,
    blockers: [],
    terminals: 0,
    devServers: 0,
    ...patch,
});

const waiting = (patch: Partial<RestartView> = {}): RestartView => ({
    ...IDLE,
    phase: "waiting",
    reason: "update",
    status: status(),
    ...patch,
});

let calls: string[] = [];
let forced: ForceRestartOptions[] = [];
let sendView: (view: RestartView) => void = () => {};
let openDialog: () => void = () => {};
let initial: RestartView = IDLE;
let root: Root;
let container: HTMLElement;
let stop: () => void = () => {};
const previousBridge = window.taskflow;

beforeEach(() => {
    calls = [];
    forced = [];
    initial = IDLE;
    const bridge: Partial<NonNullable<Window["taskflow"]>> = {
        getRestartView: () => Promise.resolve(initial),
        onRestartView: (callback) => {
            sendView = callback;
            return () => {};
        },
        onOpenRestartDialog: (callback) => {
            openDialog = callback;
            return () => {};
        },
        cancelRestart: () => calls.push("cancel"),
        forceRestart: (options) => {
            calls.push("force");
            forced.push(options);
        },
    };
    window.taskflow = bridge as NonNullable<Window["taskflow"]>;
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
});

afterEach(() => {
    show(IDLE);
    act(() => root.unmount());
    stop();
    container.remove();
    window.taskflow = previousBridge;
    useSessionStore.setState({ tabsByWorkspace: {}, activeTabByWorkspace: {} });
    useUIStore.setState({ masterWorkspaceActive: false, scheduleManagementOpen: false });
    useBackendStore.setState({ primaryId: null });
});

async function mount(): Promise<void> {
    stop = startRestartSync();
    await act(async () => {
        root.render(
            <>
                <textarea data-page="" />
                <UpdateDialog
                    updateStatus={{
                        status: "ready",
                        availableVersion: "1.1.0",
                        downloadedVersion: "1.1.0",
                        downloadPercent: 100,
                        checkedAt: null,
                        message: null,
                        errorContext: null,
                        canRetry: true,
                    }}
                    dialogOpen={false}
                    onDialogOpenChange={() => {}}
                    onInstall={() => {}}
                    onRetry={() => {}}
                />
                <RestartDialog />
                <RestartCover />
            </>,
        );
        await Promise.resolve();
    });
}

function show(view: RestartView): void {
    act(() => sendView(view));
}

const dialog = () => document.querySelector<HTMLElement>("[data-slot='dialog-content']");
const cover = () => document.querySelector<HTMLElement>("[data-restart-cover]");
const title = () => dialog()?.querySelector("[data-slot='dialog-title']")?.textContent;
const rows = () =>
    [...(dialog()?.querySelectorAll("[data-restart-row]") ?? [])].map((row) =>
        [...row.querySelectorAll("span")].map((cell) => cell.textContent).join(" | "),
    );
function button(scope: HTMLElement | null, label: string): HTMLButtonElement | undefined {
    return [...(scope?.querySelectorAll("button") ?? [])].find((b) => b.textContent === label);
}
function click(scope: HTMLElement | null, label: string): void {
    const target = button(scope, label);
    if (!target) throw new Error(`Missing ${label} button`);
    act(() => target.click());
}
const progress = () =>
    container.querySelector<HTMLButtonElement>("button[aria-label^='Waiting to ']");

test("the title counts the chats that are ready", async () => {
    await mount();
    expect(dialog()).toBeNull();
    show(
        waiting({
            status: status({
                blockers: [
                    chat("a", "needs-you"),
                    chat("b", "working"),
                    chat("c", "background"),
                    { kind: "schedule", scheduleId: "s", name: "Nightly", since: null },
                ],
            }),
        }),
    );
    expect(title()).toBe("Updating when agents finish: 12 of 15 ready");
    expect(button(dialog(), "Update now")).toBeDefined();
    show(waiting({ reason: "restart" }));
    expect(title()).toBe("Restarting when agents finish: 15 of 15 ready");
    expect(button(dialog(), "Restart now")).toBeDefined();
    show(waiting({ status: null }));
    expect(title()).toBe("Updating when agents finish");
});

test("opens without a button a stray key could press", async () => {
    await mount();
    show(waiting({ status: status({ blockers: [chat("a", "working")] }) }));
    expect(document.activeElement).toBe(dialog());
});

test("rows say what each thing is doing, with unsaved work last", async () => {
    await mount();
    show(
        waiting({
            unsaved: { revision: 3, items: [{ id: "file:x", label: "notes.md" }] },
            status: status({
                blockers: [
                    chat("1", "needs-you", minutesAgo(9)),
                    chat("2", "working", minutesAgo(4.5)),
                    chat("3", "working", minutesAgo(0.2)),
                    chat("4", "working", minutesAgo(125)),
                    chat("5", "background", minutesAgo(3)),
                    chat("6", "starting"),
                    { kind: "schedule", scheduleId: "s", name: "Nightly", since: minutesAgo(3) },
                    { kind: "request", label: "Pushing", since: minutesAgo(1.5) },
                ],
            }),
        }),
    );
    expect(rows()).toEqual([
        "Chat 1 | needs you",
        "Chat 2 | working · 4 min",
        "Chat 3 | working",
        "Chat 4 | working · 2 h 5 min",
        "Chat 5 | background command",
        "Chat 6 | starting",
        "Nightly | scheduled run",
        "Pushing | finishing · 1 min",
        "notes.md | unsaved changes",
    ]);
});

test("a request shows only once it takes longer than a moment", async () => {
    await mount();
    const request = (seconds: number): RestartView =>
        waiting({
            status: status({
                blockers: [{ kind: "request", label: "Pushing", since: minutesAgo(seconds / 60) }],
            }),
        });
    show(request(1));
    expect(rows()).toEqual([]);
    show(request(3));
    expect(rows()).toEqual(["Pushing | finishing"]);
});

test("says how many terminals and dev servers stop", async () => {
    await mount();
    show(waiting({ status: status({ terminals: 2, devServers: 1 }) }));
    expect(dialog()?.textContent).toContain(
        "2 terminals will be interrupted. 1 dev server will stop.",
    );
    show(waiting({ status: status({ terminals: 1, devServers: 2 }) }));
    expect(dialog()?.textContent).toContain(
        "1 terminal will be interrupted. 2 dev servers will stop.",
    );
    show(waiting());
    expect(dialog()?.textContent).not.toContain("terminal");
    expect(dialog()?.textContent).not.toContain("dev server");
});

test("a row closes the dialog and opens its chat or the schedules", async () => {
    setPrimary("local");
    useSessionStore.setState({
        tabsByWorkspace: {
            master: ["a", "b"].map((id) => ({ id, type: "claude", label: id, sessionId: id })),
        },
        activeTabByWorkspace: { master: "a" },
    });
    await mount();
    const view = waiting({
        status: status({
            blockers: [
                chat("b", "working"),
                { kind: "schedule", scheduleId: "s", name: "Nightly", since: null },
            ],
        }),
    });
    show(view);
    click(dialog(), "Chat bworking");
    expect(dialog()).toBeNull();
    expect(useSessionStore.getState().activeTabByWorkspace.master).toBe("b");
    act(() => openDialog());
    click(dialog(), "Nightlyscheduled run");
    expect(dialog()).toBeNull();
    expect(useUIStore.getState().scheduleManagementOpen).toBe(true);
    expect(calls).toEqual([]);
});

test("the schedules aren't opened while they would be another machine's", async () => {
    await mount();
    act(() => useBackendStore.setState({ primaryId: "remote" }));
    const schedule = { kind: "schedule" as const, scheduleId: "s", name: "Nightly", since: null };
    show(waiting({ status: status({ blockers: [schedule] }) }));
    act(() => openDialog());
    click(dialog(), "Nightlyscheduled run");
    expect(useUIStore.getState().scheduleManagementOpen).toBe(false);
});

test("Update now goes ahead when nothing is unsaved", async () => {
    await mount();
    show(waiting());
    click(dialog(), "Update now");
    expect(forced).toEqual([{ confirmedRevision: null, withoutList: false }]);
});

test("Update now asks before unsaved work is lost, and again when it changed", async () => {
    await mount();
    const items = [
        { id: "file:a", label: "a.md" },
        { id: "file:b", label: "b.md" },
    ];
    show(waiting({ unsaved: { revision: 4, items } }));
    click(dialog(), "Update now");
    expect(calls).toEqual([]);
    expect(dialog()?.textContent).toContain("Unsaved changes in 2 places will be lost.");
    click(dialog(), "Back");
    expect(dialog()?.textContent).not.toContain("will be lost");

    click(dialog(), "Update now");
    click(dialog(), "Update anyway");
    expect(forced).toEqual([{ confirmedRevision: 4, withoutList: false }]);

    show(waiting({ phase: "committing", unsaved: { revision: 4, items } }));
    show(waiting({ confirmUnsaved: true, unsaved: { revision: 5, items: [items[0]] } }));
    expect(dialog()?.textContent).toContain("Unsaved changes in 1 place will be lost.");
    expect(dialog()?.textContent).toContain("a.md");
    click(dialog(), "Update anyway");
    expect(forced.at(-1)).toEqual({ confirmedRevision: 5, withoutList: false });
});

test("the question goes away with the unsaved work", async () => {
    await mount();
    const unsaved = { revision: 4, items: [{ id: "file:a", label: "a.md" }] };
    show(waiting({ unsaved }));
    click(dialog(), "Update now");
    show(waiting({ unsaved: { revision: 5, items: [] } }));
    expect(button(dialog(), "Update now")).toBeDefined();
    show(waiting({ unsaved: { ...unsaved, revision: 6 } }));
    expect(dialog()?.textContent).not.toContain("will be lost");
});

test("Cancel ends the wait, Hide keeps it", async () => {
    await mount();
    show(waiting());
    click(dialog(), "Hide");
    expect(dialog()).toBeNull();
    expect(calls).toEqual([]);
    show(waiting({ status: status({ blockers: [chat("a", "working")] }) }));
    expect(dialog()).toBeNull();
    act(() => progress()?.click());
    click(dialog(), "Cancel");
    expect(calls).toEqual(["cancel"]);
});

test("the sidebar button shows the progress and opens the dialog", async () => {
    await mount();
    expect(progress()).toBeNull();
    expect(container.querySelector("[aria-label='Update available']")).not.toBeNull();
    show(waiting({ status: status({ blockers: [chat("a", "working")] }) }));
    expect(progress()?.textContent).toBe("14/15");
    expect(container.querySelector("[aria-label='Update available']")).toBeNull();
    show(IDLE);
    expect(dialog()).toBeNull();
    expect(progress()).toBeNull();
});

test("the dialog opens for a wait that is on when the window loads", async () => {
    initial = waiting();
    await mount();
    expect(title()).toBe("Updating when agents finish: 15 of 15 ready");
});

test("the unreachable text comes with Update now", async () => {
    await mount();
    show(waiting({ backendUnreachable: true }));
    expect(dialog()?.textContent).toContain(
        "Taskflow's backend isn't answering. Updating now may stop chats without resuming them.",
    );
    click(dialog(), "Update now");
    expect(calls).toEqual(["force"]);
});

test("a failed save offers another try and going on without the list", async () => {
    await mount();
    show(waiting());
    click(dialog(), "Hide");
    show(waiting({ phase: "committing" }));
    show(waiting({ error: { kind: "save-failed", message: "disk full" } }));
    expect(dialog()?.textContent).toContain(
        "Couldn't save the list of chats to resume: disk full.",
    );
    click(dialog(), "Try again");
    click(dialog(), "Update without resuming");
    expect(forced).toEqual([
        { confirmedRevision: null, withoutList: false },
        { confirmedRevision: null, withoutList: true },
    ]);
});

test("going on without the list still asks about unsaved work, also a second time", async () => {
    await mount();
    const items = [{ id: "file:a", label: "a.md" }];
    show(
        waiting({
            error: { kind: "save-failed", message: "disk full" },
            unsaved: { revision: 1, items },
        }),
    );
    click(dialog(), "Update without resuming");
    expect(calls).toEqual([]);
    click(dialog(), "Update anyway");
    show(waiting({ phase: "committing", unsaved: { revision: 1, items } }));
    show(waiting({ confirmUnsaved: true, unsaved: { revision: 2, items } }));
    click(dialog(), "Update anyway");
    expect(forced).toEqual([
        { confirmedRevision: 1, withoutList: true },
        { confirmedRevision: 2, withoutList: true },
    ]);
});

test("the cover takes all input and gives focus back", async () => {
    await mount();
    const page = container.querySelector<HTMLTextAreaElement>("[data-page]");
    if (!page) throw new Error("no page");
    const seen: string[] = [];
    const listeners = ["keydown", "beforeinput", "paste", "drop", "pointerdown"];
    const onEvent = (event: Event) => seen.push(event.type);
    for (const type of listeners) document.addEventListener(type, onEvent, true);
    try {
        const send = (target: Element) =>
            listeners.map((type) => {
                const event = new Event(type, { bubbles: true, cancelable: true });
                target.dispatchEvent(event);
                return event.defaultPrevented;
            });
        show(waiting());
        click(dialog(), "Hide");
        page.focus();
        expect(send(page)).toEqual([false, false, false, false, false]);
        expect(seen).toEqual(listeners);
        seen.length = 0;

        show(waiting({ phase: "committing" }));
        expect(cover()?.textContent).toContain("Restarting Taskflow…");
        // The native menu's commands, Close Tab among them, ask this.
        expect(isDialogOpen()).toBe(true);
        expect(dialog()).toBeNull();
        expect(document.activeElement).not.toBe(page);
        expect(send(page)).toEqual([true, true, true, true, true]);
        expect(seen).toEqual([]);
        // As a closing dialog does.
        page.focus();
        expect(document.activeElement).toBe(cover());

        show(waiting());
        expect(cover()).toBeNull();
        expect(document.activeElement).toBe(page);
        expect(send(page)).toEqual([false, false, false, false, false]);
    } finally {
        for (const type of listeners) document.removeEventListener(type, onEvent, true);
    }
});

test("the cover can be cancelled only until the restart has won", async () => {
    await mount();
    show(waiting({ phase: "committing" }));
    expect(button(cover(), "Restart now")).toBeUndefined();
    click(cover(), "Cancel");
    expect(calls).toEqual(["cancel"]);
    show(waiting({ phase: "restarting" }));
    expect(cover()?.textContent).toBe("Restarting Taskflow…");
    expect(cover()?.querySelector("button")).toBeNull();
});

test("the cover offers Restart now when the backend doesn't answer", async () => {
    await mount();
    show(waiting({ phase: "committing", backendUnreachable: true }));
    expect(cover()?.textContent).toContain(
        "Taskflow's backend isn't answering. Updating now may stop chats without resuming them.",
    );
    click(cover(), "Restart now");
    expect(calls).toEqual(["force"]);
    expect(button(cover(), "Cancel")).toBeDefined();
});

test("the cover offers another try while the old backend is still running", async () => {
    await mount();
    show(
        waiting({
            phase: "restarting",
            error: { kind: "still-running", message: "The old backend is still running." },
        }),
    );
    expect(cover()?.textContent).toContain("The old backend is still running.");
    click(cover(), "Try again");
    expect(calls).toEqual(["force"]);
});
