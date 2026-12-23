import { afterEach, expect, mock, spyOn, test } from "bun:test";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { createTerminalSizing } from "./terminal/terminal-grid";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const focused: string[] = [];
/** Whether each terminal was visible when it told the backend how it is shown. */
const shown: [string, boolean][] = [];

function fakeTerminal(sessionId: string) {
    const writer = { visible: false };
    return {
        term: {
            focus: () => focused.push(sessionId),
            attachCustomKeyEventHandler: () => {},
            options: {},
            cols: 80,
            rows: 24,
        },
        fit: {},
        element: document.createElement("div"),
        writer,
        sizing: createTerminalSizing(),
        show: () => shown.push([sessionId, writer.visible]),
        attachment: { forwardInput: () => {} },
        ensureHistoryLoaded: async () => {},
    };
}

/** Tells the panes that their size changed. */
let resize = () => {};
class FakeResizeObserver implements ResizeObserver {
    constructor(callback: ResizeObserverCallback) {
        resize = () => callback([], this);
    }
    observe() {}
    unobserve() {}
    disconnect() {}
}
globalThis.ResizeObserver = FakeResizeObserver;

const cache = new Map<string, ReturnType<typeof fakeTerminal>>();

void mock.module("@/components/panes/terminal/terminal-lifecycle", () => ({
    terminalCache: cache,
    getOrCreateTerminal: (sessionId: string) => {
        const cached = cache.get(sessionId) ?? fakeTerminal(sessionId);
        cache.set(sessionId, cached);
        return cached;
    },
    destroyTerminal: () => {},
    cancelDetach: () => false,
    scheduleDetach: () => {},
}));
void mock.module("@/components/panes/terminal/terminal-utils", () => ({
    fitTerminal: () => true,
    onTerminalInput: () => () => {},
    refreshTerminal: () => {},
}));
void mock.module("@/components/panes/terminal/MarkdownInputHelper", () => ({
    MarkdownInputHelper: () => null,
}));

const { TerminalPane } = await import("./TerminalPane");
const { DndContext } = await import("@dnd-kit/core");
const { TabContent } = await import("@/components/workspace/TabContent");
const { useSessionStore } = await import("@/stores/session-store");
const { useUIStore } = await import("@/stores/ui-store");

const container = document.createElement("div");
document.body.appendChild(container);
let root = createRoot(container);

afterEach(() => {
    act(() => root.unmount());
    container.replaceChildren();
    root = createRoot(container);
});

function frames() {
    return new Promise((resolve) => setTimeout(resolve, 50));
}

/** Longer than a resize takes to settle. */
function settle() {
    return new Promise((resolve) => setTimeout(resolve, 400));
}

/** Holds back animation frames; the returned function runs those that weren't cancelled. */
function holdFrames(): () => void {
    const held = new Map<number, FrameRequestCallback>();
    let last = 0;
    const request = spyOn(globalThis, "requestAnimationFrame").mockImplementation((run) => {
        held.set(++last, run);
        return last;
    });
    const cancel = spyOn(globalThis, "cancelAnimationFrame").mockImplementation((id) => {
        held.delete(id);
    });
    return () => {
        request.mockRestore();
        cancel.mockRestore();
        for (const run of held.values()) run(performance.now());
    };
}

test("returning to a split workspace focuses only the active pane's terminal", async () => {
    useUIStore.setState({ focusedPanel: "sidebar", navigationMode: false });
    act(() =>
        root.render(
            <>
                <TerminalPane
                    sessionId="left"
                    sessionType="shell"
                    visible
                    paneFocused
                    onClose={() => {}}
                />
                <TerminalPane
                    sessionId="right"
                    sessionType="shell"
                    visible
                    paneFocused={false}
                    onClose={() => {}}
                />
            </>,
        ),
    );
    await act(frames);
    focused.length = 0;

    // Mouse or sidebar click back into the workspace.
    act(() => useUIStore.setState({ focusedPanel: "workspace" }));
    await act(frames);
    expect(focused.length).toBeGreaterThan(0);
    expect(focused.every((id) => id === "left")).toBe(true);

    // Keyboard navigation: Cmd+Shift+Arrow back to the workspace, then release Shift.
    act(() => useUIStore.setState({ focusedPanel: "sidebar", navigationMode: true }));
    act(() => useUIStore.setState({ focusedPanel: "workspace" }));
    await act(frames);
    focused.length = 0;
    act(() => useUIStore.setState({ navigationMode: false }));
    await act(frames);
    expect(focused).toEqual(["left"]);
});

test("a terminal that moves to another pane as a hidden tab says that it is hidden", async () => {
    const pane = (key: string, visible: boolean) => (
        <TerminalPane
            key={key}
            sessionId="moved"
            sessionType="shell"
            visible={visible}
            onClose={() => {}}
        />
    );
    act(() => root.render(pane("right", true)));
    await act(frames);
    cache.get("moved")?.sizing.setOwn({ cols: 80, rows: 50 });
    shown.length = 0;
    act(() => root.render(pane("left", false)));
    await act(frames);
    expect(shown).toEqual([["moved", false]]);
});

test("a terminal shown again says its size, also when a late resize takes over the fit", async () => {
    const pane = (visible: boolean) => (
        <TerminalPane sessionId="back" sessionType="shell" visible={visible} onClose={() => {}} />
    );
    act(() => root.render(pane(true)));
    await act(frames);
    cache.get("back")?.sizing.setOwn({ cols: 80, rows: 50 });
    act(() => resize());
    await act(settle);
    expect(shown.at(-1)).toEqual(["back", true]);
    act(() => resize());
    act(() => root.render(pane(false)));
    shown.length = 0;
    const release = holdFrames();
    act(() => root.render(pane(true)));
    await act(settle);
    await act(async () => release());
    expect(shown).toEqual([["back", true]]);
});

test("a hidden terminal says so when the focused panel changes with it", async () => {
    const pane = (visible: boolean) => (
        <TerminalPane
            sessionId="switched"
            sessionType="shell"
            visible={visible}
            onClose={() => {}}
        />
    );
    useUIStore.setState({ focusedPanel: "sidebar" });
    act(() => root.render(pane(true)));
    await act(frames);
    cache.get("switched")?.sizing.setOwn({ cols: 80, rows: 50 });
    shown.length = 0;
    act(() => {
        useUIStore.setState({ focusedPanel: "workspace" });
        root.render(pane(false));
    });
    await act(frames);
    expect(shown).toEqual([["switched", false]]);
});

test("Close on an interrupted terminal closes the tab like its close button", async () => {
    const { closeTab, closeSession } = useSessionStore.getState();
    const closed: string[][] = [];
    useSessionStore.setState({
        closeTab: async (workspaceKey, tabId) => {
            closed.push([workspaceKey, tabId]);
        },
        closeSession: async (sessionId) => {
            closed.push([sessionId]);
        },
    });
    const tab = { id: "c1", type: "claude", label: "c1", sessionId: "c1" } as const;
    try {
        act(() =>
            root.render(
                <DndContext>
                    <TabContent
                        tabs={[{ ...tab, sessionState: "interrupted" }]}
                        activeTabId="c1"
                        workspaceKey="task:t1"
                        paneFocused
                    />
                </DndContext>,
            ),
        );
        const buttons = [...container.querySelectorAll("button")];
        const close = buttons.find((button) => button.textContent === "Close");
        await act(async () => close?.click());
        expect(closed).toEqual([["task:t1", "c1"]]);
    } finally {
        useSessionStore.setState({ closeTab, closeSession });
    }
});
