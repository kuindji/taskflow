import { expect, test, beforeEach, afterEach, mock } from "bun:test";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { finishGhosts, stubGhostAnimation } from "@/lib/test-exit-ghost";

/**
 * The expanded editor of a task field stays open while an agent or another
 * client updates that field. Closing it untouched must not write the text it
 * opened with back over the newer value; closing it edited still reports the
 * edit.
 */

let editorText = "";
let changeContent: () => void = () => {};
let disposed = 0;
await mock.module("monaco-editor", () => ({
    editor: {
        defineTheme: () => {},
        create: (node: HTMLElement, options: { value: string }) => {
            editorText = options.value;
            node.textContent = options.value;
            return {
                getValue: () => editorText,
                focus: () => {},
                dispose: () => {
                    disposed += 1;
                    node.textContent = "";
                },
                onDidChangeModelContent: (listener: () => void) => {
                    changeContent = listener;
                },
            };
        },
    },
}));

const { MonacoEditorDialog } = await import("./monaco-editor-dialog");

let container: HTMLDivElement;
let root: Root;
let closed: string[];
let edits: string[];

function render(value: string, open: boolean) {
    act(() => {
        root.render(
            <MonacoEditorDialog
                open={open}
                onOpenChange={() => {}}
                value={value}
                onClose={(next) => closed.push(next)}
                onEdit={(next) => edits.push(next)}
            />,
        );
    });
}

function clickClose() {
    const button = Array.from(document.querySelectorAll("button")).find(
        (b) => b.textContent === "Close",
    );
    if (!button) throw new Error("close button not rendered");
    act(() => {
        button.click();
    });
}

beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    closed = [];
    edits = [];
    editorText = "";
    disposed = 0;
});

afterEach(() => {
    act(() => root.unmount());
    container.remove();
});

test("closing untouched after the value changed reports nothing", () => {
    render("Original description", true);
    expect(editorText).toBe("Original description");
    render("Agent updated description", true);
    clickClose();
    expect(closed).toEqual([]);
});

test("closing after an edit reports the edited text", () => {
    render("Original description", true);
    editorText = "User edit";
    changeContent();
    expect(edits).toEqual(["User edit"]);
    expect(closed).toEqual([]);
    clickClose();
    expect(closed).toEqual(["User edit"]);
});

test("the text stays while the dialog fades, and the editor is disposed of", async () => {
    const restore = stubGhostAnimation();
    try {
        render("Original description", true);
        await act(async () => {
            clickClose();
            root.render(
                <MonacoEditorDialog
                    open={false}
                    onOpenChange={() => {}}
                    value=""
                    onClose={() => {}}
                />,
            );
        });
        const ghost = document.querySelector("[data-exit-ghost][role=dialog]");
        expect(ghost?.textContent).toContain("Original description");
        expect(disposed).toBe(1);
    } finally {
        finishGhosts();
        restore();
    }
});
