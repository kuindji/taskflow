import { afterEach, beforeAll, beforeEach, expect, test } from "bun:test";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { useUIStore } from "@/stores/ui-store";
import { AppShell } from "./AppShell";

let container: HTMLDivElement;
let root: Root;

beforeAll(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
});

beforeEach(async () => {
    useUIStore.setState({ taskInfoOpen: false, branchesPanelOpen: false });
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () =>
        root.render(
            <AppShell
                sidebar={null}
                fileExplorer={null}
                searchPanel={null}
                wikiPanel={null}
                chatsPanel={null}
                workspace={null}
                taskInfo="Info"
                branchesPanel="Branches"
            />,
        ),
    );
});

afterEach(() => {
    act(() => root.unmount());
    container.remove();
});

const slot = () => container.querySelector('[data-panel="taskinfo"]')?.textContent ?? null;
const isRegistered = () => useUIStore.getState().registeredPanels.has("taskinfo");
const toggleTaskInfo = () => useUIStore.getState().toggleTaskInfo();
const toggleBranchesPanel = () => useUIStore.getState().toggleBranchesPanel();

test("Info and Branches share one slot: opening one closes the other", () => {
    act(toggleTaskInfo);
    expect(slot()).toBe("Info");
    act(toggleBranchesPanel);
    expect(slot()).toBe("Branches");
    expect(useUIStore.getState().taskInfoOpen).toBe(false);
    expect(isRegistered()).toBe(true);
    act(toggleTaskInfo);
    expect(slot()).toBe("Info");
    expect(useUIStore.getState().branchesPanelOpen).toBe(false);
});

test("with both closed there is no slot, and the focus skips it", () => {
    expect(slot()).toBeNull();
    act(toggleBranchesPanel);
    expect(isRegistered()).toBe(true);
    act(toggleBranchesPanel);
    expect(slot()).toBeNull();
    expect(isRegistered()).toBe(false);
});
