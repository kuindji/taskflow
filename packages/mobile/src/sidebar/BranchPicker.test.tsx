import { afterEach, beforeEach, expect, mock, test } from "bun:test";
import type { ReactElement, ReactNode } from "react";
import { bundledThemes, type GitBranch, type GitBranchesResult } from "@taskflow/shared";

import { act, createElement, createRoot } from "../lib/test-react";
import { buildMobileTheme } from "../lib/theme-build";
import type { ProjectBranches } from "./useProjectBranches";

const Box = (props: { children?: ReactNode }) => createElement("div", null, props.children);

let changeText: ((text: string) => void) | undefined;

await mock.module("react-native", () => ({
    FlatList: <T,>(props: {
        data: T[];
        keyExtractor: (item: T) => string;
        renderItem: (info: { item: T }) => ReactElement;
        ListFooterComponent?: ReactElement | null;
    }) =>
        createElement(
            "div",
            null,
            props.data.map((item) =>
                createElement("div", { key: props.keyExtractor(item) }, props.renderItem({ item })),
            ),
            props.ListFooterComponent,
        ),
    Pressable: (props: {
        accessibilityState?: { selected?: boolean };
        onPress: () => void;
        children?: ReactNode;
    }) =>
        createElement(
            "button",
            {
                type: "button",
                "aria-pressed": props.accessibilityState?.selected,
                onClick: props.onPress,
            },
            props.children,
        ),
    StyleSheet: { create: <T,>(styles: T): T => styles, hairlineWidth: 1 },
    View: Box,
}));
await mock.module("../ui/AppText", () => ({ AppText: Box }));
await mock.module("../ui/PenIcon", () => ({ PenIcon: () => null }));
await mock.module("../ui/Field", () => ({
    Field: (props: { value: string; onChangeText: (text: string) => void }) => {
        changeText = props.onChangeText;
        return null;
    },
}));

const { ThemeProvider } = await import("../theme/ThemeProvider");
const { BranchPicker } = await import("./BranchPicker");

const theme = buildMobileTheme(bundledThemes[0].source);

function branch(name: string, overrides: Partial<GitBranch> = {}): GitBranch {
    return {
        name,
        local: null,
        origin: "a1",
        committedAt: new Date(Date.now() - 185 * 86_400_000).toISOString(),
        toPush: 0,
        toPull: 0,
        hold: null,
        ...overrides,
    };
}

const BRANCHES = [
    branch("Native-app"),
    branch("old-sidebar", { local: "b1" }),
    branch("main", { hold: { kind: "base" } }),
    branch("with-task", { hold: { kind: "task", taskId: "t1", title: "T", archived: false } }),
    branch("left-worktree", { hold: { kind: "worktree", path: "/wt" } }),
];

function loaded(
    branches: GitBranch[],
    overrides: Partial<ProjectBranches> = {},
    originReached: boolean | null = true,
): ProjectBranches {
    const result: GitBranchesResult = {
        isGitRepo: true,
        base: "main",
        originReached,
        branches,
        detachedWorktrees: [],
    };
    return { result, refreshing: false, error: null, ...overrides };
}

let container = document.createElement("div");
let root: ReturnType<typeof createRoot>;
let picked: (string | null)[] = [];

const render = (branches: ProjectBranches, value: string | null = null) =>
    act(async () =>
        root.render(
            <ThemeProvider theme={theme}>
                <BranchPicker
                    branches={branches}
                    value={value}
                    onPick={(name) => picked.push(name)}
                />
            </ThemeProvider>,
        ),
    );
const rows = () => Array.from(container.querySelectorAll("button"));
const type = (text: string) => act(async () => changeText?.(text));

beforeEach(() => {
    container = document.createElement("div");
    root = createRoot(container);
    picked = [];
});
afterEach(() => {
    act(() => root.unmount());
});

test("offers a new branch and the free ones, with their place and age", async () => {
    await render(loaded(BRANCHES), "old-sidebar");
    expect(rows().map((row) => row.textContent)).toEqual([
        "New branch",
        "Native-apporigin, 6 months ago",
        "old-sidebarlocal, 6 months ago",
    ]);
    expect(rows().map((row) => row.getAttribute("aria-pressed"))).toEqual([
        "false",
        "false",
        "true",
    ]);
});

test("a tap picks the branch, or a new one", async () => {
    await render(loaded(BRANCHES), "old-sidebar");
    await act(async () => rows()[1]?.click());
    await act(async () => rows()[0]?.click());
    expect(picked).toEqual(["Native-app", null]);
});

test("the search leaves only branches with the text", async () => {
    await render(loaded(BRANCHES));
    await type(" native");
    expect(rows().map((row) => row.textContent)).toEqual(["Native-apporigin, 6 months ago"]);
    await type("main");
    expect(rows()).toEqual([]);
    expect(container.textContent).toContain("No free branches found");
});

test("says that origin is being asked, or could not be", async () => {
    await render({ result: null, refreshing: false, error: null });
    expect(container.textContent).toContain("Loading branches…");
    expect(container.textContent).not.toContain("No free branches found");
    await render(loaded([], { refreshing: true }, null));
    expect(container.textContent).toContain("Checking origin…");
    expect(container.textContent).not.toContain("No free branches found");
    await render(loaded(BRANCHES, {}, false));
    expect(container.textContent).toContain("Could not reach origin");
    await render(loaded(BRANCHES, { error: "Request timed out" }, null));
    expect(container.textContent).toContain("Request timed out");
});
