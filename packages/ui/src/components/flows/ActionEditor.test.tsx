import { afterEach, beforeEach, expect, mock, test } from "bun:test";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { ActionDefinition, FlowDefinition } from "@taskflow/shared";
import { chooseOption, sessionModePicker } from "@/lib/test-select";

// Monaco listens on the body once loaded, and made-up events make it throw there.
void mock.module("@/components/ui/monaco-editor-dialog", () => ({
    MonacoEditorDialog: () => null,
}));

const { ActionEditor } = await import("./ActionEditor");
const { FlowEditor } = await import("./FlowEditor");

// @ts-expect-error React test environment flag
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const old: ActionDefinition = {
    id: "a1",
    name: "Review",
    prompt: "Review it",
    sessionType: "claude",
    createdAt: "",
    updatedAt: "",
};

let root: Root;
let container: HTMLDivElement;
let saved: ActionDefinition[];
let savedFlows: FlowDefinition[];

beforeEach(() => {
    saved = [];
    savedFlows = [];
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
});

afterEach(() => {
    act(() => root.unmount());
    container.remove();
});

async function open(action: ActionDefinition | null) {
    await act(async () =>
        root.render(
            <ActionEditor
                action={action}
                backendId="primary"
                onSave={(item) => saved.push(item)}
                onCancel={() => {}}
            />,
        ),
    );
}

function button(label: string): HTMLButtonElement {
    const found = [...container.querySelectorAll("button")].find((b) => b.textContent === label);
    if (!found) throw new Error(`no button ${label}`);
    return found;
}

function picker(): HTMLElement {
    const found = sessionModePicker();
    if (!found) throw new Error("no mode picker");
    return found;
}

async function type(selector: string, value: string) {
    const field = container.querySelector<HTMLInputElement | HTMLTextAreaElement>(selector);
    if (!field) throw new Error(`no field ${selector}`);
    const prototype =
        field instanceof HTMLTextAreaElement
            ? HTMLTextAreaElement.prototype
            : HTMLInputElement.prototype;
    await act(async () => {
        Object.getOwnPropertyDescriptor(prototype, "value")?.set?.call(field, value);
        field.dispatchEvent(new Event("input", { bubbles: true }));
    });
}

test("an action from before the setting opens unchanged, as CLI", async () => {
    await open(old);
    expect(picker().textContent?.trim()).toBe("CLI (Terminal)");
    expect(button("Save Action").disabled).toBe(true);
});

test("changing only the mode can be saved", async () => {
    await open(old);
    await chooseOption(picker(), "SDK (Chat)");
    act(() => button("Save Action").click());
    expect(saved).toMatchObject([{ id: "a1", sessionMode: "sdk" }]);
});

test("a new action follows the machine's default", async () => {
    await open(null);
    expect(picker().textContent?.trim()).toBe("Default (CLI)");
    await type("#action-name", "New");
    await type("#action-prompt", "Do it");
    act(() => button("Save Action").click());
    expect(saved).toMatchObject([{ name: "New", sessionMode: "default" }]);
});

test.each(["shell", "pi"] as const)("a %s action is saved without a mode", async (sessionType) => {
    await open({ ...old, sessionType, sessionMode: "sdk" });
    expect(sessionModePicker()).toBeNull();
    await type("#action-name", "Renamed");
    act(() => button("Save Action").click());
    expect(saved).toHaveLength(1);
    expect(saved[0].sessionMode).toBeUndefined();
});

test("an inline flow step saves its mode, and one from before the setting is CLI", async () => {
    const { name, prompt } = old;
    const flow: FlowDefinition = {
        id: "f1",
        name: "Flow",
        description: "",
        actions: [
            {
                id: "e1",
                inline: {
                    name,
                    prompt,
                    sessionType: "claude",
                    agentOptions: { type: "claude" },
                },
            },
        ],
        createdAt: "",
        updatedAt: "",
    };
    await act(async () =>
        root.render(
            <FlowEditor
                flow={flow}
                backendId="primary"
                globalActions={[]}
                onSave={(item) => savedFlows.push(item)}
                onCancel={() => {}}
            />,
        ),
    );
    expect(picker().textContent?.trim()).toBe("CLI (Terminal)");
    expect(button("Save Flow").disabled).toBe(true);
    await chooseOption(picker(), "SDK (Chat)");
    act(() => button("Save Flow").click());
    expect(savedFlows[0]?.actions).toMatchObject([{ inline: { sessionMode: "sdk" } }]);
});

test("confirming a delete closes the question, so that a refusal can be seen", async () => {
    let deletes = 0;
    await act(async () =>
        root.render(
            <ActionEditor
                action={old}
                backendId="primary"
                onSave={() => {}}
                onCancel={() => {}}
                onDelete={() => (deletes += 1)}
            />,
        ),
    );
    await act(async () => button("Delete Action").click());
    const question = () => document.body.querySelector("[role=alertdialog]");
    const confirm = [...(question()?.querySelectorAll("button") ?? [])].find(
        (b) => b.textContent === "Delete",
    );
    if (!confirm) throw new Error("no question");
    await act(async () => confirm.click());
    expect(deletes).toBe(1);
    expect(question()).toBeNull();
});
