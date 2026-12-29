import { afterEach, beforeEach, expect, test } from "bun:test";
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { GitBranch, GitBranchesResult } from "@taskflow/shared";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import type { BranchesView } from "@/hooks/useBranches";
import { BranchPicker } from "./BranchPicker";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const DAY_MS = 86_400_000;

function branch(name: string, over: Partial<GitBranch> = {}): GitBranch {
    return {
        name,
        local: "a".repeat(40),
        origin: null,
        committedAt: new Date(Date.now() - 3 * DAY_MS).toISOString(),
        toPush: 0,
        toPull: 0,
        hold: null,
        ...over,
    };
}

const branches = [
    branch("fix-login"),
    branch("native-app", {
        local: null,
        origin: "b".repeat(40),
        committedAt: new Date(Date.now() - 185 * DAY_MS).toISOString(),
    }),
    branch("chat-tiles", {
        hold: { kind: "task", taskId: "t1", title: "Chat tiles", archived: false },
    }),
    branch("left-over", { hold: { kind: "worktree", path: "/repo/.worktrees/left-over" } }),
    branch("main", { hold: { kind: "base" } }),
];

function ready(over: Partial<GitBranchesResult> = {}): BranchesView {
    return {
        status: "ready",
        result: {
            isGitRepo: true,
            base: "main",
            originReached: true,
            branches,
            detachedWorktrees: [],
            ...over,
        },
        error: null,
        refreshing: false,
        refresh: () => {},
    };
}

let root: Root;
let picked: (string | null)[] = [];
let dialogClosed = false;

beforeEach(() => {
    picked = [];
    dialogClosed = false;
    const container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
});

afterEach(() => {
    act(() => root.unmount());
    document.body.replaceChildren();
});

function Harness({ view, initial }: { view: BranchesView; initial: string | null }) {
    const [value, setValue] = useState(initial);
    return (
        <Dialog open onOpenChange={() => (dialogClosed = true)}>
            <DialogContent>
                <DialogTitle>New Task</DialogTitle>
                <BranchPicker
                    id="picker"
                    view={view}
                    value={value}
                    onChange={(next) => {
                        picked.push(next);
                        setValue(next);
                    }}
                />
            </DialogContent>
        </Dialog>
    );
}

async function render(view: BranchesView, initial: string | null = null): Promise<void> {
    await act(async () => root.render(<Harness view={view} initial={initial} />));
}

function trigger(): HTMLElement {
    const element = document.getElementById("picker");
    if (!element) throw new Error("no trigger");
    return element;
}

async function open(): Promise<HTMLInputElement> {
    await act(async () => trigger().click());
    return searchField();
}

function searchField(): HTMLInputElement {
    const input = document.querySelector<HTMLInputElement>('[role="combobox"]');
    if (!input) throw new Error("the picker is closed");
    return input;
}

const rows = () =>
    [...document.querySelectorAll<HTMLElement>('[role="option"]')].map((row) => row.textContent);
const highlighted = () => document.querySelector("[data-highlighted]")?.textContent ?? null;

async function press(key: string, init: KeyboardEventInit = {}): Promise<void> {
    await act(async () =>
        searchField().dispatchEvent(
            new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init }),
        ),
    );
}

async function type(value: string): Promise<void> {
    const input = searchField();
    await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(
            input,
            value,
        );
        input.dispatchEvent(new Event("input", { bubbles: true }));
    });
}

test("offers a new branch, then only the free ones, with where they are and their age", async () => {
    await render(ready());
    expect(trigger().textContent).toBe("New branch");
    await open();
    expect(rows()).toEqual([
        "New branch",
        "fix-loginlocal, 3 days ago",
        "native-apporigin, 6 months ago",
    ]);
});

test("the search narrows the list, and Enter picks the first match", async () => {
    await render(ready());
    await open();
    await type("LOG");
    expect(rows()).toEqual(["fix-loginlocal, 3 days ago"]);
    await press("Enter");
    expect(picked).toEqual(["fix-login"]);
    expect(trigger().textContent).toBe("fix-login");
    expect(document.querySelector('[role="combobox"]')).toBeNull();

    // The next opening starts with the whole list again.
    await open();
    expect(rows()).toHaveLength(3);
});

test("the arrows move from the picked one, around both ends", async () => {
    await render(ready(), "fix-login");
    await open();
    expect(highlighted()).toStartWith("fix-login");
    await press("ArrowDown");
    expect(highlighted()).toStartWith("native-app");
    await press("ArrowDown");
    expect(highlighted()).toBe("New branch");
    await press("ArrowUp");
    expect(highlighted()).toStartWith("native-app");
    await press("ArrowDown");
    await press("Enter");
    expect(picked).toEqual([null]);
});

test("the highlight stays on its branch when the list changes under it", async () => {
    await render(ready());
    await open();
    await press("ArrowDown");
    expect(highlighted()).toStartWith("fix-login");
    await render(ready({ branches: [branch("brand-new"), ...branches] }));
    expect(highlighted()).toStartWith("fix-login");
    await press("Enter");
    expect(picked).toEqual(["fix-login"]);
});

test("Enter doesn't turn a picked branch that is gone from the list into a new one", async () => {
    await render(ready(), "fix-login");
    await open();
    expect(highlighted()).toStartWith("fix-login");
    await render(ready({ branches: branches.slice(1) }), "fix-login");
    expect(highlighted()).toBeNull();
    await press("Enter");
    expect(picked).toEqual([]);
    expect(trigger().textContent).toBe("fix-login");

    await press("ArrowDown");
    expect(highlighted()).toBe("New branch");
    await press("Escape");
    await open();
    await press("ArrowUp");
    expect(highlighted()).toStartWith("native-app");
});

test("the first match of a search stays the highlighted one when a newer branch matches too", async () => {
    await render(ready());
    await open();
    await type("login");
    expect(highlighted()).toStartWith("fix-login");
    await render(ready({ branches: [branch("update-login"), ...branches] }));
    expect(rows()).toHaveLength(2);
    expect(highlighted()).toStartWith("fix-login");
    await press("Enter");
    expect(picked).toEqual(["fix-login"]);
});

test("a match that arrives after the search was typed is highlighted, and stays so", async () => {
    await render(ready({ branches: [] }));
    await open();
    await type("login");
    expect(highlighted()).toBeNull();
    await render(ready());
    expect(highlighted()).toStartWith("fix-login");
    await render(ready({ branches: [branch("update-login"), ...branches] }));
    expect(highlighted()).toStartWith("fix-login");
});

test("a click picks a branch", async () => {
    await render(ready());
    await open();
    const row = [...document.querySelectorAll<HTMLElement>('[role="option"]')][2];
    await act(async () => row.click());
    expect(picked).toEqual(["native-app"]);
});

test("Escape closes the list and not the dialog", async () => {
    await render(ready());
    await open();
    await press("Escape");
    expect(document.querySelector('[role="combobox"]')).toBeNull();
    expect(dialogClosed).toBe(false);
    expect(picked).toEqual([]);
});

test("says when origin wasn't reached", async () => {
    await render(ready());
    await open();
    expect(document.body.textContent).not.toContain("Could not reach origin");
    await render(ready({ originReached: false }));
    expect(document.body.textContent).toContain("Could not reach origin");
});

test("says why there are no branches", async () => {
    const waiting: BranchesView = { ...ready(), status: "loading", result: null };
    await render(waiting);
    await open();
    expect(rows()).toEqual(["New branch"]);
    expect(document.body.textContent).toContain("Loading branches...");
    await render({ ...waiting, status: "error", error: "git is missing" });
    expect(document.body.textContent).toContain("git is missing");
    await render(ready());
    await type("nothing like it");
    expect(rows()).toEqual([]);
    expect(document.body.textContent).toContain("No free branches found");
    await press("Enter");
    expect(picked).toEqual([]);
});
