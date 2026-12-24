import { afterAll, beforeAll, expect, test } from "bun:test";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { useSessionStore } from "@/stores/session-store";
import { useUIStore } from "@/stores/ui-store";
import { SplitContainer } from "./SplitContainer";
import { tabVariants } from "./tab-constants";

const WORKSPACE = "project:split-container";
const noop = () => {};

beforeAll(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
});

afterAll(() => {
    if (useUIStore.getState().splitByWorkspace[WORKSPACE])
        useUIStore.getState().toggleSplit(WORKSPACE);
});

function splitContainer() {
    return (
        <SplitContainer
            workspaceKey={WORKSPACE}
            onNewTab={noop}
            onRunScript={noop}
            onRunAction={noop}
            onRunAgentCommand={noop}
            onStartFlow={noop}
            onManageFlows={noop}
            scripts={{}}
            defaultRuntime="bun"
            flows={[]}
            standaloneActions={[]}
            agentCommands={[]}
            activeFlowRun={null}
            showRunButton={false}
            allowSessionTabs
        />
    );
}

test("opening and closing the split keeps the left pane mounted", async () => {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    await act(async () => {
        root.render(splitContainer());
    });
    // A remount would replace this node, and with it every open pane's state
    // (an embedded browser's page and history among them).
    const leftPane = container.firstElementChild?.firstElementChild;
    expect(leftPane).toBeTruthy();

    await act(async () => {
        useUIStore.getState().toggleSplit(WORKSPACE);
    });
    expect(leftPane?.isConnected).toBe(true);

    await act(async () => {
        useUIStore.getState().toggleSplit(WORKSPACE);
    });
    expect(leftPane?.isConnected).toBe(true);

    await act(async () => {
        root.unmount();
    });
    container.remove();
});

test("a closing tab that a sync put in front is not the one shown", async () => {
    useSessionStore.setState({
        tabsByWorkspace: {
            [WORKSPACE]: [
                { id: "closing", type: "shell", label: "Closing" },
                { id: "added", type: "shell", label: "Added" },
            ],
        },
        activeTabByWorkspace: { [WORKSPACE]: "closing" },
        closingTabs: { closing: true },
    });
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    await act(async () => root.render(splitContainer()));
    expect(container.textContent).not.toContain("Closing");
    const front = tabVariants({ type: "shell", active: true }).split(" ");
    const back = new Set(tabVariants({ type: "shell", active: false }).split(" "));
    const onlyFront = front.filter((name) => !back.has(name));
    expect(onlyFront.length).toBeGreaterThan(0);
    const shown = [...container.querySelectorAll("*")].filter((element) =>
        onlyFront.every((name) => element.classList.contains(name)),
    );
    expect(shown.map((element) => element.textContent)).toEqual(["Added"]);
    // The shortcuts act on it, too.
    expect(useSessionStore.getState().getActiveTab(WORKSPACE)?.id).toBe("added");
    await act(async () => root.unmount());
    container.remove();
    useSessionStore.setState({ tabsByWorkspace: {}, activeTabByWorkspace: {}, closingTabs: {} });
});
