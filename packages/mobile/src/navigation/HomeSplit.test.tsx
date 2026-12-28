import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import type { ReactNode } from "react";
import { useMobileStore } from "@taskflow/mobile-core";
import type { SdkTransport } from "@taskflow/session-ui/core";
import { bundledThemes, type Project, type SessionRef, type Task } from "@taskflow/shared";

import type { ConnectionContextValue } from "../connection/useConnection";
import type { PillModel, WorkspaceModel } from "../lib/sidebar-model";
import { act, createElement, createRoot, useState } from "../lib/test-react";
import { buildMobileTheme } from "../lib/theme-build";

const Box = (props: { children?: ReactNode }) => createElement("div", null, props.children);

/** What the parts of the split were last given. */
const shown = {
    session: null as { sessionId: string; mount: number; onGone?: () => void } | null,
    pills: [] as string[],
    selectTab: (_sessionId: string): void => {},
    closeTab: (_sessionId: string): void => {},
    menuClosed: (): void => {},
    dismissKey: undefined as string | number | undefined,
    pressWorkspace: (_id: string): void => {},
    newSession: (): void => {},
    sheetWorkspace: null as WorkspaceModel | null,
    onClosed: undefined as (() => void) | undefined,
};
let mounts = 0;
let focused = true;

await mock.module("react-native", () => ({
    PanResponder: { create: () => ({ panHandlers: {} }) },
    StyleSheet: { create: <T,>(styles: T): T => styles, hairlineWidth: 1 },
    useWindowDimensions: () => ({ width: 1300, height: 900 }),
    View: Box,
}));
await mock.module("@react-navigation/native", () => ({ useIsFocused: () => focused }));
await mock.module("expo-haptics", () => ({ selectionAsync: () => Promise.resolve() }));
await mock.module("react-native-safe-area-context", () => ({
    SafeAreaView: Box,
    useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }),
}));
await mock.module("../native/preferences", () => ({
    getCachedSidebarWidth: () => null,
    loadSidebarWidth: () => Promise.resolve(null),
    saveSidebarWidth: () => Promise.resolve(),
}));
await mock.module("./tab-bar-clearance", () => ({ useTabBarClearance: () => 0 }));
await mock.module("../ui/AppText", () => ({ AppText: Box }));
await mock.module("../ui/Chrome", () => ({ GradientEdgeHeader: Box }));
await mock.module("../ui/PageBackdrop", () => ({ PageTile: () => null }));
await mock.module("../ui/Dropdown", () => ({ DropdownHost: Box, EnsureDropdownHost: Box }));
await mock.module("../ui/GlassSurface", () => ({ GlassIconButton: () => null }));
await mock.module("../chats/ChatsPanel", () => ({ ChatsPanel: () => null }));
await mock.module("../sidebar/FailedWorktreeRecoveryBox", () => ({
    FailedWorktreeRecoveryBox: () => null,
}));
await mock.module("../sidebar/BroadcastSheet", () => ({ BroadcastSheet: () => null }));
await mock.module("../sidebar/NewTaskSheet", () => ({ NewTaskSheet: () => null }));
await mock.module("../session/NewSessionSheet", () => ({
    NewSessionSheet: (props: { workspace: WorkspaceModel | null }) => {
        shown.sheetWorkspace = props.workspace;
        return null;
    },
}));
await mock.module("../session/close-session", () => ({
    confirmAndCloseSession: (options: { onClosed?: () => void }) => {
        shown.onClosed = options.onClosed;
    },
}));
await mock.module("../sidebar/SidebarScreen", () => ({
    SidebarScreen: (props: { onPressWorkspace: (workspace: WorkspaceModel) => void }) => {
        shown.pressWorkspace = (id) => props.onPressWorkspace({ id } as WorkspaceModel);
        return null;
    },
}));
await mock.module("../session/SessionScreen", () => ({
    SessionScreen: (props: { sessionId: string; onGone?: () => void }) => {
        const [mount] = useState(() => (mounts += 1));
        shown.session = { sessionId: props.sessionId, mount, onGone: props.onGone };
        return null;
    },
}));
await mock.module("../session/SessionMenuButton", () => ({
    SessionMenuButton: (props: { onClosed?: () => void; dismissKey?: string | number }) => {
        shown.dismissKey = props.dismissKey;
        shown.menuClosed = () => props.onClosed?.();
        return null;
    },
}));
await mock.module("../workspace/WorkspaceHeader", () => ({
    WorkspaceHeader: (props: { right?: ReactNode }) => props.right,
}));
await mock.module("../workspace/TabBar", () => ({
    TabBar: (props: {
        pills: PillModel[];
        onSelectTab: (id: string) => void;
        onCloseTab?: (pill: PillModel) => void;
        onNewSession: () => void;
    }) => {
        shown.pills = props.pills.map((pill) => pill.sessionId);
        shown.selectTab = props.onSelectTab;
        shown.closeTab = (id) => {
            const pill = props.pills.find((candidate) => candidate.sessionId === id);
            if (pill) props.onCloseTab?.(pill);
        };
        shown.newSession = props.onNewSession;
        return null;
    },
}));

const { ConnectionContext } = await import("../connection/useConnection");
const { ThemeProvider } = await import("../theme/ThemeProvider");
const { HomeSplit } = await import("./HomeSplit");

const theme = buildMobileTheme(bundledThemes[0].source);
let sent: string[] = [];
const transport: SdkTransport = {
    sendRequest: async <TRes,>(type: string) => {
        sent.push(type);
        return {} as TRes;
    },
    subscribeEvents: () => () => {},
};
const connection = {
    backendId: "b1",
    transport,
    terminalsSupported: true,
    refreshArchived: () => Promise.resolve(true),
    setTaskWorkspaceOpen: () => {},
} as unknown as ConnectionContextValue;

const terminal = (id: string): SessionRef => ({
    id,
    type: "shell",
    label: id,
    createdAt: "2026-12-23T00:00:00Z",
    mode: "cli",
});
function project(id: string, sessions: SessionRef[]): Project {
    return {
        id,
        name: id,
        path: `/tmp/${id}`,
        sessions,
        attributes: [],
        createdAt: "2026-12-23T00:00:00Z",
    };
}
const subtask = (...sessions: SessionRef[]): Task => ({
    id: "sub1",
    parentId: "t1",
    projectId: "p1",
    title: "sub1",
    description: "",
    notes: "",
    status: "active",
    worktree: { enabled: false, path: null, branch: null, pr: null },
    sessions,
    attributes: [],
    createdAt: "2026-12-23T00:00:00Z",
    archivedAt: null,
    pinned: false,
});
const list = (...sessions: SessionRef[]) =>
    act(async () =>
        useMobileStore.setState({
            initialLoaded: true,
            projects: [project("p1", sessions), project("p2", [])],
        }),
    );

let root: ReturnType<typeof createRoot>;
beforeEach(async () => {
    focused = true;
    shown.dismissKey = undefined;
    sent = [];
    shown.session = null;
    shown.sheetWorkspace = null;
    shown.onClosed = undefined;
    root = createRoot(document.createElement("div"));
    await list(terminal("a"), terminal("b"));
    await act(async () =>
        root.render(
            <ConnectionContext.Provider value={connection}>
                <ThemeProvider theme={theme}>
                    <HomeSplit
                        machine={{ id: "m1" } as never}
                        problem={null}
                        renderSide={(projects) => projects}
                        onSettings={() => {}}
                        onArchived={() => {}}
                        onOpenSession={() => {}}
                        onChats={() => {}}
                        projectsShown
                    />
                </ThemeProvider>
            </ConnectionContext.Provider>,
        ),
    );
    await act(async () => shown.pressWorkspace("project:p1"));
    await act(async () => shown.selectTab("b"));
});
afterEach(() => {
    act(() => root.unmount());
    useMobileStore.getState().reset();
});

describe("HomeSplit", () => {
    test("covering the iPad workspace dismisses the gallery without replacing its chat", async () => {
        const chat: SessionRef = { ...terminal("b"), type: "claude", mode: "sdk" };
        await list(chat);
        const key = shown.dismissKey;
        const mount = shown.session?.mount;
        expect(key).toBeDefined();
        focused = false;
        await list(chat);
        expect(shown.session?.mount).toBe(mount);
        expect(shown.dismissKey).not.toBe(key);
    });

    test("a terminal that ends stays in the pane, the same screen, until another tab is picked", async () => {
        const before = shown.session;
        expect(before?.sessionId).toBe("b");
        await list(terminal("a"));
        expect(shown.pills).toEqual(["a"]);
        expect(shown.session?.sessionId).toBe("b");
        expect(shown.session?.mount).toBe(before?.mount);
        await list(terminal("a"), terminal("c"));
        expect(shown.session?.mount).toBe(before?.mount);
        await act(async () => shown.selectTab("a"));
        expect(shown.session?.sessionId).toBe("a");
    });

    test("it goes when another task is picked", async () => {
        await list(terminal("a"));
        await act(async () => shown.pressWorkspace("project:p2"));
        await act(async () => shown.pressWorkspace("project:p1"));
        expect(shown.session?.sessionId).toBe("a");
    });

    test("one the owner closes makes room for the next tab", async () => {
        await act(async () => shown.closeTab("b"));
        await list(terminal("a"));
        await act(async () => shown.onClosed?.());
        expect(shown.session?.sessionId).toBe("a");
    });

    test("so does one closed from the menu, or that turns out to be gone", async () => {
        const { menuClosed } = shown;
        await list(terminal("a"));
        await act(async () => menuClosed());
        expect(shown.session?.sessionId).toBe("a");

        await list(terminal("a"), terminal("b"));
        await act(async () => shown.selectTab("b"));
        await list(terminal("a"));
        await act(async () => shown.session?.onGone?.());
        expect(shown.session?.sessionId).toBe("a");
    });

    test("one moved to a subtask, which has no pane, makes room for the next tab", async () => {
        await list(terminal("a"));
        expect(shown.session?.sessionId).toBe("b");
        await act(async () => useMobileStore.setState({ tasks: [subtask(terminal("b"))] }));
        expect(shown.session?.sessionId).toBe("a");
    });

    test("New session opens the sheet also with one agent installed", async () => {
        await act(async () => {
            useMobileStore.setState({
                agents: [{ type: "claude", available: true }] as never,
            });
        });
        await act(async () => shown.newSession());
        expect(shown.sheetWorkspace?.id).toBe("project:p1");
        expect(sent).toEqual([]);
    });
});
