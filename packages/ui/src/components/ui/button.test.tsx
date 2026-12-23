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

test("the main button is accent-coloured, 28px high, and only fades its colours", () => {
    const classes = classesOf({});
    expect(classes).toEqual(
        expect.arrayContaining(["bg-accent", "text-accent-button-foreground", "h-7", "text-xs"]),
    );
    expect(classes).toContain("transition-colors");
    expect(classes).not.toContain("transition-all");
});

test("small sizes", () => {
    expect(classesOf({ size: "sm" })).toContain("h-6.5");
    const xs = classesOf({ size: "xs" });
    expect(xs).toEqual(expect.arrayContaining(["h-5.5", "text-[11px]"]));
    expect(xs).not.toContain("text-xs");
});

test("the delete button is a light tint with readable text", () => {
    expect(classesOf({ variant: "destructive" })).toEqual(
        expect.arrayContaining([
            "bg-destructive/10",
            "text-destructive-text",
            "hover:bg-destructive/14",
        ]),
    );
});
