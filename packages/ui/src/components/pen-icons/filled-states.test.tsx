import { afterEach, beforeEach, expect, test } from "bun:test";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuRadioGroup,
    DropdownMenuRadioItem,
    DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { PEN_ICON_SOURCES } from "./sources.generated";

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
});

afterEach(() => {
    act(() => root.unmount());
    container.remove();
});

function expectSource(svg: SVGSVGElement | null, name: keyof typeof PEN_ICON_SOURCES) {
    expect(svg).not.toBeNull();
    if (!svg) throw new Error(`No svg rendered for ${name}`);
    const firstId = svg.querySelector("[id]")?.id;
    const prefix = firstId?.slice(0, firstId.lastIndexOf("-")) ?? "unused";
    const expected = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    expected.innerHTML = PEN_ICON_SOURCES[name].replaceAll("__PEN__", prefix);
    expect(svg.innerHTML).toBe(expected.innerHTML);
    expect(svg.getAttribute("class")).not.toContain("fill-current");
}

test("a selected dropdown radio item renders the solid dot drawing", async () => {
    await act(async () =>
        root.render(
            <DropdownMenu defaultOpen modal={false}>
                <DropdownMenuTrigger>Options</DropdownMenuTrigger>
                <DropdownMenuContent>
                    <DropdownMenuRadioGroup value="selected">
                        <DropdownMenuRadioItem value="selected">Selected</DropdownMenuRadioItem>
                        <DropdownMenuRadioItem value="other">Other</DropdownMenuRadioItem>
                    </DropdownMenuRadioGroup>
                </DropdownMenuContent>
            </DropdownMenu>,
        ),
    );
    const selected = document.querySelector('[role="menuitemradio"][aria-checked="true"]');
    expectSource(selected?.querySelector("svg") ?? null, "dot");
    expect(selected?.querySelector("svg")?.getAttribute("class")).toContain("size-2");
    expect(document.querySelector('[role="menuitemradio"][aria-checked="false"] svg')).toBeNull();
});
