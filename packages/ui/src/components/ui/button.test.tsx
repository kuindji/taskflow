import { afterEach, beforeEach, expect, test } from "bun:test";
import { act, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { Button } from "./button";

// @ts-expect-error react act env flag, no upstream type for this global
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
});

afterEach(() => {
    act(() => root.unmount());
    container.remove();
});

function classesOf(props: ComponentProps<typeof Button>): string[] {
    act(() => root.render(<Button {...props}>Save</Button>));
    return [...container.querySelector("button")!.classList];
}

function expectAll(classes: string[], expected: string[]) {
    for (const name of expected) expect(classes).toContain(name);
}

test("the main button is accent-coloured, 28px high, and only fades its colours", () => {
    const classes = classesOf({});
    expectAll(classes, [
        "bg-accent",
        "text-accent-button-foreground",
        "h-(--control-height,1.75rem)",
        "text-xs",
    ]);
    expect(classes).toContain("transition-colors");
    expect(classes).not.toContain("transition-all");
});

test("a height given by the caller replaces the one dialogs set", () => {
    const classes = classesOf({ className: "h-5" });
    expect(classes).toContain("h-5");
    expect(classes).not.toContain("h-(--control-height,1.75rem)");
});

test("small sizes", () => {
    expect(classesOf({ size: "sm" })).toContain("h-(--control-height,1.625rem)");
    const xs = classesOf({ size: "xs" });
    // Without its own line height the text inherits 16.5px and sits a pixel too high.
    expectAll(xs, ["h-5.5", "text-[11px]", "leading-4"]);
    expect(xs).not.toContain("text-xs");
});

test("the delete button is a light tint with readable text", () => {
    expectAll(classesOf({ variant: "destructive" }), [
        "bg-destructive/10",
        "text-destructive-text",
        "hover:bg-destructive/14",
    ]);
});
