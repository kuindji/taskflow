import { afterEach, beforeEach, expect, test } from "bun:test";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { PenIcon } from "./PenIcon";
import { PEN_ICON_NAMES, PEN_ICON_SOURCES } from "./sources.generated";
import type { PenTurn } from "./types";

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

test("renders an svg with its class, viewBox and decorative accessibility", () => {
    act(() => root.render(<PenIcon name="check" className="size-4" />));
    const svg = container.querySelector("svg");
    expect(svg?.getAttribute("viewBox")).toBe("0 0 24 24");
    expect(svg?.getAttribute("class")).toBe("size-4");
    expect(svg?.getAttribute("fill")).toBe("none");
    expect(svg?.getAttribute("aria-hidden")).toBe("true");
    expect(svg?.hasAttribute("role")).toBe(false);
});

test("labelled icons are accessible images", () => {
    act(() => root.render(<PenIcon name="pin-off" aria-label="Pin task" />));
    const svg = container.querySelector("svg");
    expect(svg?.getAttribute("role")).toBe("img");
    expect(svg?.getAttribute("aria-label")).toBe("Pin task");
    expect(svg?.hasAttribute("aria-hidden")).toBe(false);
});

test("masked icons have instance-local ids and references with no unreplaced tokens", () => {
    const masked = PEN_ICON_NAMES.find((name) => {
        const source = PEN_ICON_SOURCES[name];
        return source.includes("<mask") && source.includes("<clipPath");
    });
    expect(masked).toBeDefined();
    if (!masked) throw new Error("No icon with both a mask and clips");
    act(() =>
        root.render(
            <>
                <PenIcon name={masked} />
                <PenIcon name={masked} />
            </>,
        ),
    );
    const svgs = Array.from(container.querySelectorAll("svg"));
    expect(svgs).toHaveLength(2);
    const idSets = svgs.map((svg) => {
        const ids = new Set(Array.from(svg.querySelectorAll("[id]"), (node) => node.id));
        expect(ids.size).toBeGreaterThan(0);
        expect(svg.querySelector("mask[id]")).not.toBeNull();
        expect(svg.querySelector("clipPath[id]")).not.toBeNull();
        for (const [, id] of svg.innerHTML.matchAll(/url\(#([^)]*)\)/g)) {
            expect(ids.has(id)).toBe(true);
        }
        for (const id of ids) expect(id).toMatch(/^pen-[A-Za-z0-9_-]+$/);
        return ids;
    });
    expect([...idSets[0]].filter((id) => idSets[1].has(id))).toEqual([]);
    expect(container.innerHTML).not.toContain("__PEN__");
});

test.each<[PenTurn | undefined, string]>([
    [undefined, ""],
    ["down", "rotate(90deg)"],
    ["up", "rotate(-90deg)"],
    ["left", "rotate(180deg)"],
])("turn %s applies transform %s", (turn, transform) => {
    act(() => root.render(<PenIcon name="chevron" turn={turn} />));
    expect(container.querySelector("svg")?.style.transform).toBe(transform);
});

test("re-rendering with the same props keeps the icon's DOM", () => {
    act(() => root.render(<PenIcon name="date-time" className="size-4" />));
    const first = container.querySelector("svg")?.firstElementChild;
    expect(first).toBeDefined();
    act(() => root.render(<PenIcon name="date-time" className="size-4" />));
    expect(container.querySelector("svg")?.firstElementChild).toBe(first);
});
