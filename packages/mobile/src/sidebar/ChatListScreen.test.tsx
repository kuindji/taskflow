import { afterEach, beforeEach, expect, mock, test } from "bun:test";
import { bundledThemes } from "@taskflow/shared";
import { memo, type ReactElement, type ReactNode } from "react";

import type { ChatRow as ChatRowModel, ChatRowGroup } from "../lib/chat-list";
import { act, createElement, createRoot } from "../lib/test-react";
import { buildMobileTheme } from "../lib/theme-build";
import type { HomeHeaderProps } from "./HomeHeader";

interface CellProps {
    item: { key: string };
    data: unknown;
    extraData: unknown;
    renderItem: (info: { item: { key: string } }) => ReactElement;
}

const Box = (props: { children?: ReactNode }) => createElement("div", null, props.children);
/** As the real list: a drawn row stays until the data or `extraData` changes. */
const Cell = memo(
    ({ item, renderItem }: CellProps) => renderItem({ item }),
    (before, after) => before.data === after.data && before.extraData === after.extraData,
);
await mock.module("@legendapp/list/react-native", () => ({
    LegendList: (props: Omit<CellProps, "item" | "data"> & { data: { key: string }[] }) =>
        createElement(
            "div",
            null,
            ...props.data.map((item) =>
                createElement(Cell, {
                    key: item.key,
                    item,
                    data: props.data,
                    extraData: props.extraData,
                    renderItem: props.renderItem,
                }),
            ),
        ),
}));
await mock.module("react-native", () => ({
    RefreshControl: () => null,
    StyleSheet: { create: <T,>(styles: T): T => styles },
    View: Box,
}));
await mock.module("../connection/ConnectionNotices", () => ({ ConnectionNotices: () => null }));
const connection = { state: { kind: "ready" }, readyEpoch: 1, transport: null };
await mock.module("../connection/useConnection", () => ({ useConnection: () => connection }));
await mock.module("../connection/useSocketUp", () => ({ useSocketUp: () => true }));
await mock.module("../native/use-foreground", () => ({ useForeground: () => true }));
const now = new Date("2026-12-30T10:00:00.000Z");
await mock.module("../native/use-minute-clock", () => ({ useMinuteClock: () => now }));
await mock.module("../navigation/tab-bar-clearance", () => ({ useTabBarClearance: () => 0 }));
const theme = buildMobileTheme(bundledThemes[0].source);
await mock.module("../theme/useTheme", () => ({ useTheme: () => theme }));
await mock.module("../ui/AppText", () => ({ AppText: Box }));
await mock.module("../ui/Dropdown", () => ({ EnsureDropdownHost: Box }));
await mock.module("../ui/PageBackdrop", () => ({ PageBackdrop: () => null }));
let measured: ((height: number) => void) | undefined;
await mock.module("./HomeHeader", () => ({
    HomeHeader: (props: { onMeasuredHeight?: (height: number) => void }) => {
        measured = props.onMeasuredHeight;
        return null;
    },
}));
await mock.module("./useHomeRefresh", () => ({
    useHomeRefresh: () => ({ refreshing: false, refresh: () => Promise.resolve() }),
}));
await mock.module("./ChatRow", () => ({
    ChatRow: (props: { row: ChatRowModel; onPress: () => void }) =>
        createElement("button", { onClick: props.onPress }, props.row.sessionId),
}));

const { ChatListScreen } = await import("./ChatListScreen");

let container: HTMLElement;
let root: ReturnType<typeof createRoot>;
beforeEach(() => {
    container = document.createElement("div");
    root = createRoot(container);
});
afterEach(() => act(() => root.unmount()));

const header: HomeHeaderProps = {
    machine: {
        id: "m1",
        label: "Mac",
        origin: "http://mac",
        token: null,
        pairedAt: "2026-12-30T08:00:00.000Z",
    },
    view: "chats",
    onViewChange: () => {},
    canCreateTask: true,
    canStartChat: true,
    showArchivedProjects: false,
    archivedProjectCount: 0,
    onToggleArchivedProjects: () => {},
    onSettings: () => {},
    onNewChat: () => {},
    onNewTask: () => {},
    onBroadcast: () => {},
    onArchived: () => {},
};
const groups: ChatRowGroup[] = [
    {
        id: "working",
        title: "Working",
        rows: [
            {
                sessionId: "s1",
                createdAt: "2026-12-30T09:00:00.000Z",
                state: { group: "working", text: "working", status: "working" },
                pill: {
                    sessionId: "s1",
                    type: "claude",
                    label: "Chat",
                    createdAt: "2026-12-30T09:00:00.000Z",
                    mode: "sdk",
                    state: "live",
                    status: "working",
                    pending: 0,
                    pendingKind: null,
                    attention: null,
                },
                workspaceId: "t1",
                project: "Taskflow",
                task: null,
                branch: null,
            },
        ],
    },
];

const render = (onOpen: (row: ChatRowModel) => void) =>
    act(() =>
        root.render(
            <ChatListScreen
                header={header}
                groups={groups}
                selectedSessionId={null}
                openWorkspaceId={null}
                shown
                onOpen={onOpen}
            />,
        ),
    );

test("a row drawn before the window changed opens its chat the new way", () => {
    const before = mock((_row: ChatRowModel) => {});
    const after = mock((_row: ChatRowModel) => {});
    render(before);
    act(() => measured?.(120));
    render(after);
    act(() => container.querySelector("button")?.click());
    expect(before).not.toHaveBeenCalled();
    expect(after.mock.calls.map(([row]) => row.sessionId)).toEqual(["s1"]);
});

test("the list is drawn once the header above it is measured, so it opens at its top", () => {
    render(() => {});
    expect(container.querySelector("button")).toBeNull();
    act(() => measured?.(120));
    expect(container.querySelector("button")).not.toBeNull();
});
