import { afterEach, describe, expect, mock, test } from "bun:test";
import type { ComponentProps, ReactNode } from "react";
import { useMobileStore } from "@taskflow/mobile-core";
import { bundledThemes, type SessionRef, type Task } from "@taskflow/shared";

import type { ConnectionContextValue } from "../connection/useConnection";
import type { PillModel, WorkspaceModel } from "../lib/sidebar-model";
import { act, createElement, createRoot } from "../lib/test-react";
import { buildMobileTheme } from "../lib/theme-build";

let obscured: boolean | undefined;
const menusFor: string[] = [];
let shown: string[] = [];
let closing: { restorable: boolean } | null = null;
let closeTab: (() => void) | undefined;

const Box = (props: { children?: ReactNode }) => createElement("div", null, props.children);
const Nothing = () => null;

await mock.module("react-native", () => ({
    StyleSheet: { create: <T,>(styles: T): T => styles, hairlineWidth: 1 },
    View: Box,
}));
await mock.module("../session/SessionScreen", () => ({
    SessionScreen: (props: { obscured?: boolean }) => {
        obscured = props.obscured;
        return null;
    },
}));
await mock.module("../chats/ChatsPanel", () => ({
    ChatsPanel: () => {
        shown.push("panel");
        return null;
    },
}));
await mock.module("../session/close-session", () => ({
    confirmAndCloseSession: (options: { restorable: boolean }) => {
        closing = options;
    },
}));
await mock.module("../session/SessionMenuButton", () => ({
    SessionMenuButton: (props: { sessionId: string }) => {
        menusFor.push(props.sessionId);
        return null;
    },
}));
await mock.module("../sidebar/FailedWorktreeRecoveryBox", () => ({
    FailedWorktreeRecoveryBox: Nothing,
}));
await mock.module("../ui/AppText", () => ({ AppText: Box }));
await mock.module("../ui/Chrome", () => ({ GradientEdgeHeader: Box }));
await mock.module("../ui/PageBackdrop", () => ({ PageTile: () => null }));
await mock.module("../ui/Dropdown", () => ({ EnsureDropdownHost: Box }));
await mock.module("../ui/GlassSurface", () => ({
    GlassIconButton: (props: { accessibilityLabel: string }) => {
        shown.push(props.accessibilityLabel);
        return null;
    },
}));
await mock.module("./TabBar", () => ({
    TabBar: (props: { pills: PillModel[]; onCloseTab?: (pill: PillModel) => void }) => {
        closeTab = () => props.onCloseTab?.(props.pills[0]);
        return null;
    },
}));
await mock.module("./WorkspaceHeader", () => ({
    WorkspaceHeader: (props: { right: ReactNode }) => createElement("div", null, props.right),
}));

const { ConnectionContext } = await import("../connection/useConnection");
const { ThemeProvider } = await import("../theme/ThemeProvider");
const { WorkspacePane } = await import("./WorkspacePane");

type Chats = ComponentProps<typeof WorkspacePane>["chats"];

const theme = buildMobileTheme(bundledThemes[0].source);
const connection = { backendId: "b1", transport: {} } as unknown as ConnectionContextValue;
const workspace: WorkspaceModel = {
    kind: "task",
    id: "t1",
    projectId: "p1",
    title: "Task",
    pills: [
        {
            sessionId: "s1",
            type: "claude",
            label: "Claude",
            mode: "sdk",
            state: "live",
            status: "working",
            pending: 0,
            pendingKind: null,
            attention: null,
        },
    ],
} as unknown as WorkspaceModel;

let unmount = () => {};
afterEach(() => {
    unmount();
    useMobileStore.getState().reset();
});

function chatIsObscured(chats: Chats, shownWorkspace = workspace): boolean | undefined {
    shown = [];
    const root = createRoot(document.createElement("div"));
    act(() =>
        root.render(
            <ConnectionContext.Provider value={connection}>
                <ThemeProvider theme={theme}>
                    <WorkspacePane
                        workspace={shownWorkspace}
                        projectName="Project"
                        activeSessionId="s1"
                        focusRequestId={null}
                        onSelectTab={() => {}}
                        onLeaveTab={() => {}}
                        onNewSession={() => {}}
                        chats={chats}
                        obscured={false}
                    />
                </ThemeProvider>
            </ConnectionContext.Provider>,
        ),
    );
    unmount = () => act(() => root.unmount());
    return obscured;
}

const panel = { onOpenChange: () => {}, onOpenChat: () => {} };

describe("WorkspacePane", () => {
    test("counts the chat as covered only while the Chats panel lies over it", () => {
        expect(chatIsObscured({ ...panel, open: true, mode: "over" })).toBe(true);
        unmount();
        expect(chatIsObscured({ ...panel, open: true, mode: "beside" })).toBe(false);
        unmount();
        expect(chatIsObscured({ ...panel, open: false, mode: "over" })).toBe(false);
    });

    test("shows the session menu for a terminal too", () => {
        const [pill] = workspace.pills;
        if (!pill) throw new Error("no pill");
        const original = pill.mode;
        pill.mode = "cli";
        menusFor.length = 0;
        chatIsObscured(null);
        pill.mode = original;
        expect(menusFor).toContain("s1");
    });

    test("offers no Chats in the master workspace, and closes its chats for good", () => {
        const session: SessionRef = {
            id: "s1",
            type: "claude",
            label: "Claude",
            mode: "sdk",
            state: "live",
            createdAt: "2026-12-23T00:00:00Z",
        };
        const task = { id: "t1", title: "Task", sessions: [session] } as unknown as Task;
        useMobileStore.setState({ tasks: [task] });
        chatIsObscured({ ...panel, open: true, mode: "over" });
        expect(new Set(shown)).toEqual(new Set(["Chats", "panel"]));
        closeTab?.();
        expect(closing?.restorable).toBe(true);
        unmount();

        useMobileStore.setState({ tasks: [], masterSessions: [session] });
        const master: WorkspaceModel = {
            ...workspace,
            kind: "master",
            id: "master",
            projectId: null,
            taskId: null,
        };
        expect(chatIsObscured({ ...panel, open: true, mode: "over" }, master)).toBe(false);
        expect(shown).toEqual([]);
        closeTab?.();
        expect(closing?.restorable).toBe(false);
    });
});
