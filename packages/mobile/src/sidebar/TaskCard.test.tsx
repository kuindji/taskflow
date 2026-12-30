import { afterEach, describe, expect, mock, test } from "bun:test";
import type { ReactNode } from "react";
import { bundledThemes } from "@taskflow/shared";

import type { PillModel, ProjectSection, WorkspaceModel } from "../lib/sidebar-model";
import { act, createElement, createRoot } from "../lib/test-react";
import { buildMobileTheme } from "../lib/theme-build";

const Box = (props: { children?: ReactNode; accessibilityLabel?: string }) =>
    createElement("div", { "aria-label": props.accessibilityLabel }, props.children);

await mock.module("react-native", () => ({
    Pressable: Box,
    StyleSheet: { create: <T,>(styles: T): T => styles, hairlineWidth: 1 },
    View: Box,
}));
await mock.module("../ui/AppText", () => ({ AppText: Box }));
await mock.module("../ui/PenIcon", () => ({ PenIcon: () => null }));
await mock.module("../ui/Button", () => ({ Button: () => null }));
await mock.module("./FailedWorktreeRecoveryBox", () => ({ FailedWorktreeRecoveryBox: () => null }));
await mock.module("./StatusDot", () => ({ StatusDot: () => null }));
await mock.module("./SwipeRow", () => ({ SwipeRow: Box }));

const { ThemeProvider } = await import("../theme/ThemeProvider");
const { ProjectRow } = await import("./ProjectRow");
const { TaskCard } = await import("./TaskCard");

const theme = buildMobileTheme(bundledThemes[0].source);
let unmount = () => {};
afterEach(() => unmount());

const pill: PillModel = {
    sessionId: "s1",
    type: "claude",
    label: "Reviewing",
    createdAt: "2026-12-16T10:00:00Z",
    mode: "sdk",
    state: "live",
    status: "working",
    pending: 0,
    pendingKind: null,
    attention: null,
};

function workspace(kind: "task" | "project"): WorkspaceModel {
    return {
        id: kind,
        kind,
        projectId: "p1",
        taskId: kind === "task" ? "task" : null,
        title: "Promenade",
        description: "",
        git: { failed: false, branch: "task/walls", behind: 2, additions: 12, deletions: 4 },
        branch: "task/walls",
        canStart: true,
        recovery: null,
        pills: [pill],
        pinnedSeparatorBefore: false,
    };
}

function count(text: string | null, part: string): number {
    return (text ?? "").split(part).length - 1;
}

function mount(node: ReactNode): string {
    const container = document.createElement("div");
    const root = createRoot(container);
    act(() => root.render(<ThemeProvider theme={theme}>{node}</ThemeProvider>));
    unmount = () => act(() => root.unmount());
    return container.textContent ?? "";
}

const noop = () => {};

function taskText(expanded: boolean): string {
    return mount(
        <TaskCard
            workspace={workspace("task")}
            expanded={expanded}
            selected={false}
            onPress={noop}
            onOpenSession={noop}
            onNewSession={noop}
        />,
    );
}

function projectText(expanded: boolean): string {
    const section: ProjectSection = {
        projectId: "p1",
        name: "Promenade",
        branch: "task/walls",
        taskCount: 0,
        aggregate: "working",
        workspace: workspace("project"),
        tasks: [],
    };
    return mount(
        <ProjectRow
            section={section}
            folded
            expanded={expanded}
            selected={false}
            onToggleFold={noop}
            onPressWorkspace={noop}
            onOpenSession={noop}
            onNewSession={noop}
        />,
    );
}

describe("a task card", () => {
    test("collapsed: agent pills, and changes without the branch", () => {
        const text = taskText(false);
        expect(count(text, "claude")).toBe(1);
        expect(text).toContain("SDK");
        expect(text).toContain("+12");
        expect(text).not.toContain("task/walls");
    });

    test("expanded: the session's row in place of its pill, the branch once, in the badge", () => {
        const text = taskText(true);
        // The agent is its icon there.
        expect(text).not.toContain("claude");
        expect(text).toContain("Reviewing");
        expect(text).not.toContain("SDK");
        expect(count(text, "task/walls")).toBe(1);
        expect(text).toContain("+12");
        expect(text).toContain("↓2");
    });
});

describe("a project row", () => {
    test("collapsed: agent pills", () => {
        expect(projectText(false)).toContain("SDK");
    });

    test("expanded: no pills, and the branch only beside the name", () => {
        const text = projectText(true);
        expect(text).toContain("Reviewing");
        expect(text).not.toContain("SDK");
        expect(count(text, "task/walls")).toBe(1);
    });
});
