import { afterEach, beforeEach, expect, test } from "bun:test";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { useSearchStore } from "@/stores/search-store";
import { SearchResults } from "./SearchResults";

let container: HTMLDivElement;
let root: Root;

const file = {
    path: "/repo/src/a.ts",
    matches: [
        { line: 7, column: 1, matchLength: 2, lineContent: "const id = 1;" },
        { line: 9, column: 7, matchLength: 2, lineContent: "const id2 = 2;" },
    ],
};

function render(truncated: boolean) {
    act(() =>
        root.render(
            <SearchResults
                rootPath="/repo"
                results={[file]}
                totalMatches={2}
                truncated={truncated}
                onFileClick={() => {}}
            />,
        ),
    );
}

beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    useSearchStore.setState({ expandedFiles: new Set([file.path]) });
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    render(false);
});

afterEach(() => {
    act(() => root.unmount());
    container.remove();
});

function buttons(label: string): HTMLButtonElement[] {
    return [...container.querySelectorAll<HTMLButtonElement>(`button[aria-label="${label}"]`)];
}

function drawn(button: HTMLButtonElement | undefined): boolean {
    return button?.querySelector("svg") != null;
}

function hover(el: Element) {
    // React derives onMouseEnter from mouseover with no related target inside the row.
    act(() => {
        el.dispatchEvent(new MouseEvent("mouseover", { bubbles: true, relatedTarget: null }));
    });
}

test("says when the search found more than it lists", () => {
    expect(container.textContent).not.toContain("There are more");
    render(true);
    expect(container.textContent).toContain("There are more");
});

test("hidden row actions keep their buttons but draw no artwork until revealed", () => {
    // Every result file starts expanded, so each match row would otherwise mount its Pen icons.
    const replace = buttons("Replace this match");
    expect(replace).toHaveLength(2);
    expect(buttons("Dismiss this match")).toHaveLength(2);
    expect(buttons("Replace all in file")).toHaveLength(1);
    expect(container.querySelectorAll("button svg").length).toBe(0);
});

test("hovering a match row draws only that row's action icons", () => {
    const [first, second] = buttons("Replace this match");
    const row = first?.closest(".group");
    if (!row) throw new Error("match row not found");
    hover(row);

    expect(drawn(first)).toBe(true);
    expect(drawn(buttons("Dismiss this match")[0])).toBe(true);
    expect(drawn(second)).toBe(false);
});

test("keyboard focus reveals the action icons", () => {
    const [replaceAll] = buttons("Replace all in file");
    act(() => replaceAll?.focus());

    expect(drawn(replaceAll)).toBe(true);
    expect(drawn(buttons("Dismiss file")[0])).toBe(true);
});
