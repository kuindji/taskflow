import { afterEach, expect, test } from "bun:test";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { FontFamilySelect } from "./FontFamilySelect";

// @ts-expect-error react act env flag, no upstream type for this global
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let picked: string[] = [];

async function open(value: string, installed: string[] | null) {
    Object.defineProperty(window, "queryLocalFonts", {
        configurable: true,
        value: installed
            ? () => Promise.resolve(installed.map((family) => ({ family })))
            : undefined,
    });
    const container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => {
        root?.render(<FontFamilySelect value={value} onChange={(family) => picked.push(family)} />);
    });
    const trigger = container.querySelector("button");
    await act(async () => trigger?.click());
    return trigger;
}

function rows(group: string): string[] {
    const found = document.querySelector(`[role="group"][aria-label="${group}"]`);
    return [...(found?.querySelectorAll("button") ?? [])].map((row) => row.textContent);
}

afterEach(() => {
    act(() => root?.unmount());
    root = null;
    picked = [];
    document.body.replaceChildren();
});

test("the fonts the app carries can be picked while a local font is set", async () => {
    await open("Menlo", ["Menlo", "Rubik"]);
    expect(rows("Included with Taskflow")).toContain("Rubik");
    expect(rows("On this computer")).toEqual(["Menlo"]);
    const rubik = [...document.querySelectorAll("button")].find((b) => b.textContent === "Rubik");
    act(() => rubik?.click());
    expect(picked).toEqual(["Rubik"]);
});

test("a default font list shows as its first font", async () => {
    const trigger = await open('"JetBrainsMono Nerd Font", Menlo, monospace', []);
    expect(trigger?.textContent).toBe("JetBrainsMono Nerd Font");
});

for (const installed of [null, []]) {
    test(`a name can be typed when local fonts can't be read (${JSON.stringify(installed)})`, async () => {
        await open("Rubik", installed);
        expect(rows("Included with Taskflow")).toContain("JetBrainsMono Nerd Font");
        expect(rows("On this computer")).toEqual([]);
        const input = document.querySelector("input");
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
        act(() => {
            setter?.call(input, "Fira Code");
            input?.dispatchEvent(new Event("input", { bubbles: true }));
        });
        expect(rows("On this computer")).toEqual(["Fira Code"]);
    });
}
