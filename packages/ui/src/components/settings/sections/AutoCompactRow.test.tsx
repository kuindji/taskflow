import { afterEach, beforeEach, expect, test } from "bun:test";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { AccountAgentType } from "@taskflow/shared";
import { AutoCompactRow } from "./AutoCompactRow";

let root: Root;
let container: HTMLDivElement;
let changes: Array<number | null>;

beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    changes = [];
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
});

afterEach(() => {
    act(() => root.unmount());
    container.remove();
});

function render(value: number | undefined, agent: AccountAgentType = "claude") {
    act(() =>
        root.render(
            <AutoCompactRow agent={agent} value={value} onChange={(next) => changes.push(next)} />,
        ),
    );
}

function input(): HTMLInputElement {
    const found = container.querySelector("input");
    if (!found) throw new Error("no input");
    return found;
}

function type(text: string) {
    act(() => {
        // React 19 installs its own value setter; go through the native one.
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
        setter?.call(input(), text);
        input().dispatchEvent(new Event("input", { bubbles: true }));
    });
}

function leave() {
    act(() => {
        input().dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
    });
}

test("saves once, when the field is left", () => {
    render(undefined);
    expect(input().value).toBe("");
    type("2");
    type("200k");
    expect(changes).toEqual([]);
    leave();
    expect(changes).toEqual([200_000]);
});

test("Enter saves, and leaving afterwards doesn't save again", () => {
    render(undefined);
    type("150");
    act(() => {
        input().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    leave();
    expect(changes).toEqual([150_000]);
});

test("raises a limit below the agent's lowest", () => {
    render(undefined, "codex");
    type("10k");
    leave();
    expect(changes).toEqual([50_000]);
});

test("empty goes back to the default; what isn't a number changes nothing", () => {
    render(200_000);
    expect(input().value).toBe("200k");
    type("soon");
    leave();
    expect(input().value).toBe("200k");
    expect(changes).toEqual([]);
    type("");
    leave();
    expect(changes).toEqual([null]);
});
