import { afterEach, expect, mock, test } from "bun:test";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { createTerminalSizing } from "./terminal/terminal-grid";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const focused: string[] = [];

function fakeTerminal(sessionId: string) {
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
        writer: { visible: false },
        sizing: createTerminalSizing(),
        show: () => {},
        attachment: { forwardInput: () => {} },
        ensureHistoryLoaded: async () => {},
    };
}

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
