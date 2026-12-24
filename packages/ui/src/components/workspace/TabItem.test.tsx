import { afterEach, beforeAll, expect, test } from "bun:test";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { DndContext } from "@dnd-kit/core";
import { SortableContext } from "@dnd-kit/sortable";
import { useSessionStore, type Tab } from "@/stores/session-store";
import { TabItem, TabItemOverlay } from "./TabItem";

let root: Root | null = null;
let container: HTMLElement | null = null;

beforeAll(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
});

afterEach(() => {
    act(() => root?.unmount());
    container?.remove();
    root = null;
    container = null;
});

test("Enter and Space on the close button are left to the button, not taken by the tab", async () => {
    const selected: string[] = [];
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => {
        root?.render(
            <DndContext>
                <SortableContext items={["t1"]}>
                    <TabItem
                        tab={{ id: "t1", type: "shell", label: "Shell" }}
                        isActive={false}
                        index={0}
                        cmdHeld={false}
                        onTabClick={(id) => selected.push(id)}
                        onTabClose={() => {}}
                        onTabRename={() => {}}
                    />
                </SortableContext>
            </DndContext>,
        );
    });
    const closeButton = container.querySelector<HTMLButtonElement>(
        'button[aria-label="Close tab"]',
    );
    expect(closeButton).toBeTruthy();

    for (const key of ["Enter", " "]) {
        const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
        await act(async () => {
            closeButton?.dispatchEvent(event);
        });
        // A cancelled keydown stops the browser from activating (clicking) the button.
        expect(event.defaultPrevented).toBe(false);
    }
    expect(selected).toEqual([]);

    const tab = container.querySelector<HTMLElement>('[role="button"]');
    const onTab = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
    await act(async () => {
        tab?.dispatchEvent(onTab);
    });
    expect(onTab.defaultPrevented).toBe(true);
    expect(selected).toEqual(["t1"]);
});

test("an SDK tab with open requests shows the input dot, a CLI tab does not", async () => {
    useSessionStore.setState({
        sessionStatus: { s1: "attention", s2: "attention" },
        pendingRequestsBySession: {
            s1: { backendId: "a", count: 1, kind: null, since: null },
            s2: { backendId: "a", count: 1, kind: null, since: null },
        },
    });
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    try {
        await act(async () => {
            root?.render(
                <DndContext>
                    <SortableContext items={["t1", "t2"]}>
                        {(["sdk", "cli"] as const).map((sessionMode, index) => (
                            <TabItem
                                key={sessionMode}
                                tab={{
                                    id: `t${index + 1}`,
                                    type: "claude",
                                    label: sessionMode,
                                    sessionId: `s${index + 1}`,
                                    sessionMode,
                                }}
                                isActive={false}
                                index={index}
                                cmdHeld={false}
                                onTabClick={() => {}}
                                onTabClose={() => {}}
                                onTabRename={() => {}}
                            />
                        ))}
                    </SortableContext>
                </DndContext>,
            );
        });
        const dots = [...container.querySelectorAll<HTMLElement>("span.rounded-full.h-2")];
        expect(dots.map((dot) => dot.classList.contains("bg-info"))).toEqual([true, false]);
        expect(dots[1]?.classList.contains("bg-warning")).toBe(true);
    } finally {
        useSessionStore.setState({ sessionStatus: {}, pendingRequestsBySession: {} });
    }
});

const LONG = "Fix the flaky login test on CI";
const SHORT = "Fix the flaky login tes…";

async function mountTab(tab: Tab, renamed: string[] = []): Promise<HTMLElement> {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    await renderTab(tab, renamed);
    return container;
}

async function renderTab(tab: Tab, renamed: string[]): Promise<void> {
    await act(async () => {
        root?.render(
            <DndContext>
                <SortableContext items={[tab.id]}>
                    <TabItem
                        tab={tab}
                        isActive={false}
                        index={0}
                        cmdHeld={false}
                        projectPath="/repo"
                        onTabClick={() => {}}
                        onTabClose={() => {}}
                        onTabRename={(_id, label) => renamed.push(label)}
                    />
                </SortableContext>
            </DndContext>,
        );
    });
}

async function tooltipText(mounted: HTMLElement): Promise<string | null> {
    await act(async () => {
        mounted
            .querySelector('[role="button"]')
            ?.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
    });
    return document.querySelector(".bg-foreground.text-balance")?.textContent ?? null;
}

async function startRename(mounted: HTMLElement, label: string): Promise<HTMLInputElement> {
    const span = [...mounted.querySelectorAll("span")].findLast((el) => el.textContent === label);
    await act(async () => {
        span?.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    });
    const input = mounted.querySelector("input");
    if (!input) throw new Error("no rename input");
    return input;
}

test("a long name is cut on the tab, whole in the tooltip and in the rename input", async () => {
    const mounted = await mountTab({ id: "t1", type: "claude", label: LONG });
    expect(mounted.querySelector('[role="button"]')?.textContent).toBe(SHORT);
    expect(await tooltipText(mounted)).toBe(LONG);
    expect((await startRename(mounted, SHORT)).value).toBe(LONG);
});

test("a name that arrives while the tab is renamed leaves the input alone", async () => {
    const renamed: string[] = [];
    const mounted = await mountTab({ id: "t1", type: "claude", label: "Claude" }, renamed);
    const input = await startRename(mounted, "Claude");
    input.focus();
    await renderTab({ id: "t1", type: "claude", label: LONG }, renamed);
    expect(input.isConnected).toBe(true);
    expect(document.activeElement).toBe(input);
    expect(input.value).toBe("Claude");
    expect(document.querySelector(".bg-foreground.text-balance")).toBeNull();
});

test("a dragged tab shows the cut name", async () => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => {
        root?.render(
            <TabItemOverlay tab={{ id: "t1", type: "claude", label: LONG }} isActive={false} />,
        );
    });
    expect(container.textContent).toBe(SHORT);
});

test("a short name has no tooltip", async () => {
    const mounted = await mountTab({ id: "t1", type: "claude", label: "Claude" });
    expect(await tooltipText(mounted)).toBeNull();
});

test("a file tab's tooltip has the cut name and the path, or just the path", async () => {
    const name = "a-very-long-component-name.tsx";
    const long = await mountTab({
        id: "t1",
        type: "editor",
        label: name,
        filePath: `/repo/src/${name}`,
    });
    expect(await tooltipText(long)).toBe(`${name}src/${name}`);
    act(() => root?.unmount());
    container?.remove();

    const short = await mountTab({
        id: "t1",
        type: "editor",
        label: "a.ts",
        filePath: "/repo/src/a.ts",
    });
    expect(await tooltipText(short)).toBe("src/a.ts");
});

test("Enter confirms an unchanged name; leaving the input untouched does not", async () => {
    const renamed: string[] = [];
    const mounted = await mountTab({ id: "t1", type: "claude", label: "Claude" }, renamed);
    const left = await startRename(mounted, "Claude");
    await act(async () => {
        left.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
    });
    expect(mounted.querySelector("input")).toBeNull();
    expect(renamed).toEqual([]);

    const confirmed = await startRename(mounted, "Claude");
    await act(async () => {
        confirmed.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    expect(renamed).toEqual(["Claude"]);
});
