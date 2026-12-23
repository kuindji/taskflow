import { afterEach, beforeEach, expect, test } from "bun:test";
import { fileURLToPath } from "node:url";
import { drawIcon, drawRequestFor } from "pen-icons";
import { loadConfig, openPack } from "pen-icons/node";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { PenIcon } from "./PenIcon";
import { PLUGIN_COMPONENTS } from "./plugin-components";
import { PLUGIN_ICONS } from "./plugin-icons";
import { PEN_ICON_NAMES, PEN_ICON_SOURCES } from "./sources.generated";
import type { PenTurn } from "./types";

const uiRoot = fileURLToPath(new URL("../../..", import.meta.url));

/** The markup pen-icons draws for an icon with the UI's pen-icons.config.ts. */
async function penDrawing(packId: "lucide" | "custom", icon: string): Promise<string> {
    const { config, baseDir } = await loadConfig(uiRoot);
    const pack = await openPack(
        packId,
        config.customDir === undefined ? { baseDir } : { baseDir, customDir: config.customDir },
    );
    const [drawing] = drawIcon(
        drawRequestFor(config, packId, icon, await pack.read(icon)),
    ).drawings;
    if (!drawing) throw new Error(`pen-icons drew nothing for ${packId}/${icon}`);
    return drawing.body;
}

/** An svg's inner markup with its ids renamed in document order, so differently prefixed drawings compare equal. */
function normalizedIds(svg: Element): string {
    let markup = svg.innerHTML;
    Array.from(svg.querySelectorAll("[id]"), (node) => node.id).forEach((id, index) => {
        markup = markup
            .replaceAll(`id="${id}"`, `id="id${index}"`)
            .replaceAll(`url(#${id})`, `url(#id${index})`);
    });
    return markup;
}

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
    act(() => root.render(<PenIcon name="journal" className="size-4" />));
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

test("clipped icons have instance-local ids and references with no unreplaced tokens", () => {
    const masked = PEN_ICON_NAMES.find((name) => PEN_ICON_SOURCES[name].includes("<clipPath"));
    expect(masked).toBeDefined();
    if (!masked) throw new Error("No icon with clips");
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
    act(() => root.render(<PenIcon name="journal" className="size-4" />));
    const first = container.querySelector("svg")?.firstElementChild;
    expect(first).toBeDefined();
    act(() => root.render(<PenIcon name="journal" className="size-4" />));
    expect(container.querySelector("svg")?.firstElementChild).toBe(first);
});

test("an approved icon renders pen-icons' drawing of its Lucide source", async () => {
    act(() => root.render(<PenIcon name="bell" className="size-4" />));
    const svg = container.querySelector("svg");
    if (!svg) throw new Error("No svg rendered");
    const expected = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    expected.innerHTML = await penDrawing("lucide", "bell");
    expect(normalizedIds(svg)).toBe(normalizedIds(expected));
    expect(svg.getAttribute("viewBox")).toBe("0 0 24 24");
    expect(svg.getAttribute("class")).toBe("size-4");
    expect(svg.getAttribute("aria-hidden")).toBe("true");
    expect(svg.hasAttribute("role")).toBe(false);
});

test("an approved icon turns and takes a label", () => {
    act(() => root.render(<PenIcon name="bell" turn="down" aria-label="Notifications" />));
    const svg = container.querySelector("svg");
    expect(svg?.style.transform).toBe("rotate(90deg)");
    expect(svg?.getAttribute("role")).toBe("img");
    expect(svg?.getAttribute("aria-label")).toBe("Notifications");
    expect(svg?.hasAttribute("aria-hidden")).toBe(false);
});

test.each([
    "agent-claude",
    "arrow",
    "check",
    "chevron",
    "delete",
    "external-link",
    "eye",
    "info",
    "palette",
    "settings",
] as const)("%s renders its synced BearingKind markup", (name) => {
    act(() => root.render(<PenIcon name={name} />));
    const svg = container.querySelector("svg");
    if (!svg) throw new Error("No svg rendered");
    const expected = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    expected.innerHTML = PEN_ICON_SOURCES[name].replaceAll("__PEN__", "pen");
    expect(normalizedIds(svg)).toBe(normalizedIds(expected));
});

test("two instances of an approved icon have disjoint ids", () => {
    act(() =>
        root.render(
            <>
                <PenIcon name="bell" />
                <PenIcon name="bell" />
            </>,
        ),
    );
    const idSets = Array.from(container.querySelectorAll("svg"), (svg) => {
        const ids = new Set(Array.from(svg.querySelectorAll("[id]"), (node) => node.id));
        expect(ids.size).toBeGreaterThan(0);
        for (const [, id] of svg.innerHTML.matchAll(/url\(#([^)]*)\)/g))
            expect(ids.has(id)).toBe(true);
        return ids;
    });
    expect(idSets).toHaveLength(2);
    expect([...idSets[0]].filter((id) => idSets[1].has(id))).toEqual([]);
});

test("each approved icon is the component pen-icons serves for its pack and icon", async () => {
    for (const name of Object.keys(PLUGIN_ICONS) as (keyof typeof PLUGIN_ICONS)[]) {
        const [pack, icon] = PLUGIN_ICONS[name];
        const served: unknown = await import(`pen-icons/react/${pack}/${icon}`);
        expect(served).toHaveProperty("default", PLUGIN_COMPONENTS[name]);
    }
});

test("the pin states are Lucide's pin, hatched when pinned and plain when not", async () => {
    act(() =>
        root.render(
            <>
                <PenIcon name="pin-on" />
                <PenIcon name="pin-off" />
            </>,
        ),
    );
    const [pinned, unpinned] = Array.from(container.querySelectorAll("svg"));
    if (!pinned || !unpinned) throw new Error("No pin svgs rendered");
    const drawn = async (pack: "lucide" | "custom", icon: string) => {
        const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
        svg.innerHTML = await penDrawing(pack, icon);
        return normalizedIds(svg);
    };
    expect(normalizedIds(pinned)).toBe(await drawn("lucide", "pin"));
    expect(normalizedIds(unpinned)).toBe(await drawn("custom", "pin-off"));
    // hatching is drawn inside clip paths: the pinned pin has them, the unpinned one none
    expect(pinned.querySelector("clipPath")).not.toBeNull();
    expect(unpinned.querySelector("clipPath")).toBeNull();
});
