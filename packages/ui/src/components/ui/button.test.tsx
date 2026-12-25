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
    expectAll(classes, ["bg-accent", "text-accent-button-foreground", "h-7", "text-xs"]);
    expect(classes).toContain("transition-colors");
    expect(classes).not.toContain("transition-all");
});

test("small sizes", () => {
    expect(classesOf({ size: "sm" })).toContain("h-6.5");
    const xs = classesOf({ size: "xs" });
    // Without its own line height the text inherits 16.5px and sits a pixel too high.
    expectAll(xs, ["h-5.5", "text-[11px]", "leading-4"]);
    expect(xs).not.toContain("text-xs");
});

test("the large size, for alerts, has 14px text", () => {
    const classes = classesOf({ size: "lg" });
    expectAll(classes, ["h-9", "px-4", "text-sm"]);
    expect(classes).not.toContain("text-xs");
});

test("the delete button is a light tint with readable text", () => {
    expectAll(classesOf({ variant: "destructive" }), [
        "bg-destructive/10",
        "text-destructive-text",
        "hover:bg-destructive/14",
    ]);
});
