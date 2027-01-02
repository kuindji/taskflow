import { afterEach, beforeEach, expect, mock, test } from "bun:test";
import { act, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { TooltipProvider } from "@/components/ui/tooltip";
import { useUIStore } from "@/stores/ui-store";

// See NewTaskDialog.prefill.test.tsx: monaco breaks later component tests.
await mock.module("@/components/ui/monaco-editor-dialog", () => ({
    MonacoEditorDialog: () => null,
}));
const { TaskHeader } = await import("./TaskHeader");

// @ts-expect-error react act env flag, no upstream type for this global
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const project: NonNullable<ComponentProps<typeof TaskHeader>["project"]> = {
    backendId: "local",
    id: "project-1",
    name: "Vermilion",
    path: "/repo/vermilion",
    sessions: [],
    attributes: [],
    createdAt: "2027-01-02T00:00:00Z",
};

let container: HTMLDivElement;
let root: Root;

beforeEach(async () => {
    useUIStore.setState({ chatsPanelOpen: false });
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => {
        root.render(
            <TooltipProvider>
                <TaskHeader project={project} />
            </TooltipProvider>,
        );
    });
});

afterEach(() => {
    act(() => root.unmount());
    container.remove();
    useUIStore.setState({ chatsPanelOpen: false });
});

test("workspace chats button uses Show/Hide chats history for label and tooltip", async () => {
    const showButton = container.querySelector<HTMLButtonElement>(
        'button[aria-label="Show chats history"]',
    );
    expect(showButton).not.toBeNull();

    await act(async () => {
        showButton?.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    });
    expect(document.body.textContent).toContain("Show chats history");

    await act(async () => {
        showButton?.click();
    });
    expect(useUIStore.getState().chatsPanelOpen).toBe(true);

    const hideButton = container.querySelector<HTMLButtonElement>(
        'button[aria-label="Hide chats history"]',
    );
    expect(hideButton).not.toBeNull();

    await act(async () => {
        hideButton?.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    });
    expect(document.body.textContent).toContain("Hide chats history");
});
