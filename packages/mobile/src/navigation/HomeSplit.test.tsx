import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import type { ReactNode } from "react";
import { useMobileStore } from "@taskflow/mobile-core";
import type { SdkTransport } from "@taskflow/session-ui/core";
import { bundledThemes, MSG, type Project, type SessionRef, type Task } from "@taskflow/shared";

import type { ConnectionContextValue } from "../connection/useConnection";
import type { ChatRow, ChatRowGroup } from "../lib/chat-list";
import type { HomeView } from "../lib/home-view";
import type { PillModel, WorkspaceModel } from "../lib/sidebar-model";
import type { WorkspaceSelection } from "../lib/workspace-selection";
import type { WorkspaceChoices } from "../session/WorkspacePicker";
import type { HomeHeaderProps } from "../sidebar/HomeHeader";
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
    pressTask: (_id: string, _collapsed: boolean): void => {},
    collapse: (_id: string, _collapsed: boolean): void => {},
    /** The open row of the project list on one pane. */
    expandedId: null as string | null,
    newSession: (): void => {},
    sheetWorkspace: null as WorkspaceModel | null,
    sheetPicker: undefined as WorkspaceChoices | undefined,
    header: null as HomeHeaderProps | null,
    /** The project list's scroll target. */
    reveal: null as string | null,
    /** The chat list; null while it isn't there. */
    chats: null as {
        groups: readonly ChatRowGroup[];
        selected: string | null;
        open: (row: ChatRow) => void;
    } | null,
    taskOpened: (_taskId: string, _sessionId?: string): void => {},
    /** The chats panel lies over the chat. */
    obscured: false,
    onClosed: undefined as (() => void) | undefined,
};
let mounts = 0;
let focused = true;
let width = 1300;

let alerts: string[][] = [];
await mock.module("react-native", () => ({
    Alert: { alert: (...texts: string[]) => alerts.push(texts) },
    PanResponder: { create: () => ({ panHandlers: {} }) },
    StyleSheet: { create: <T,>(styles: T): T => styles, hairlineWidth: 1 },
    useWindowDimensions: () => ({ width, height: 900 }),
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
await mock.module("../ui/PageBackdrop", () => ({
    PageBackdrop: () => null,
    PageTile: () => null,
}));
await mock.module("../ui/Dropdown", () => ({ DropdownHost: Box, EnsureDropdownHost: Box }));
await mock.module("../ui/GlassSurface", () => ({ GlassIconButton: () => null }));
await mock.module("../chats/ChatsPanel", () => ({ ChatsPanel: () => null }));
await mock.module("../sidebar/HomeHeader", () => ({
    HomeHeader: (props: HomeHeaderProps) => {
        shown.header = props;
        return null;
    },
}));
await mock.module("../sidebar/FailedWorktreeRecoveryBox", () => ({
    FailedWorktreeRecoveryBox: () => null,
}));
await mock.module("../sidebar/BroadcastSheet", () => ({ BroadcastSheet: () => null }));
await mock.module("../sidebar/NewTaskSheet", () => ({
    NewTaskSheet: (props: { onOpened: (taskId: string, sessionId?: string) => void }) => {
        shown.taskOpened = props.onOpened;
        return null;
    },
}));
await mock.module("../sidebar/ChatListScreen", () => ({
    ChatListScreen: (props: {
        header: HomeHeaderProps;
        groups: readonly ChatRowGroup[];
        selectedSessionId: string | null;
        onOpen: (row: ChatRow) => void;
    }) => {
        shown.header = props.header;
        shown.chats = {
            groups: props.groups,
            selected: props.selectedSessionId,
            open: props.onOpen,
        };
        return null;
    },
}));
await mock.module("../session/NewSessionSheet", () => ({
    NewSessionSheet: (props: { workspace: WorkspaceModel | null; picker?: WorkspaceChoices }) => {
        shown.sheetWorkspace = props.workspace;
        shown.sheetPicker = props.picker;
        return null;
    },
}));
await mock.module("../session/close-session", () => ({
    confirmAndCloseSession: (options: { onClosed?: () => void }) => {
        shown.onClosed = options.onClosed;
    },
}));
await mock.module("../sidebar/SidebarScreen", () => ({
    SidebarScreen: (props: {
        header: HomeHeaderProps;
        revealRequest: { workspaceId: string } | null;
        selection: WorkspaceSelection;
        onPressWorkspace: (workspace: WorkspaceModel) => void;
        onSetCollapsed: (workspace: WorkspaceModel, collapsed: boolean) => void;
    }) => {
        shown.header = props.header;
        shown.chats = null;
        shown.reveal = props.revealRequest?.workspaceId ?? null;
        shown.expandedId = props.selection.expandedId;
        shown.pressTask = (id, collapsed) =>
            props.onPressWorkspace({ id, collapsed } as WorkspaceModel);
        shown.collapse = (id, collapsed) =>
            props.onSetCollapsed({ id } as WorkspaceModel, collapsed);
        shown.pressWorkspace = (id) => props.onPressWorkspace({ id } as WorkspaceModel);
        return null;
    },
}));
await mock.module("../session/SessionScreen", () => ({
    SessionScreen: (props: { sessionId: string; obscured?: boolean; onGone?: () => void }) => {
        shown.obscured = props.obscured ?? false;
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
const { workspaceTarget } = await import("./workspace-target");

const theme = buildMobileTheme(bundledThemes[0].source);
let sent: string[] = [];
let refuseUpdate: string | null = null;
const transport: SdkTransport = {
    sendRequest: async <TRes,>(type: string) => {
        sent.push(type);
        if (type === MSG.TASK_UPDATE && refuseUpdate) throw new Error(refuseUpdate);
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

let openedSessions: string[] = [];
function Home() {
    const [view, setView] = useState<HomeView | null>("projects");
    return (
        <HomeSplit
            machine={{ id: "m1" } as never}
            view={view}
            onViewChange={setView}
            problem={null}
            renderSide={(side) => side}
            onSettings={() => {}}
            onArchived={() => {}}
            onOpenSession={(sessionId) => openedSessions.push(sessionId)}
            onChats={() => {}}
            projectsShown
        />
    );
}

let root: ReturnType<typeof createRoot>;
beforeEach(async () => {
    width = 1300;
    openedSessions = [];
    shown.chats = null;
    focused = true;
    shown.dismissKey = undefined;
    sent = [];
    alerts = [];
    refuseUpdate = null;
    shown.session = null;
    shown.sheetWorkspace = null;
    shown.onClosed = undefined;
    root = createRoot(document.createElement("div"));
    await list(terminal("a"), terminal("b"));
    await act(async () =>
        root.render(
            <ConnectionContext.Provider value={connection}>
                <ThemeProvider theme={theme}>
                    <Home />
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
    test("on the iPhone, a tap on a collapsed task expands it and leaves it open", async () => {
        width = 390;
        await list(terminal("a"));
        const task = { ...subtask(), id: "t1", parentId: undefined };
        const collapsed = () => useMobileStore.getState().tasks[0]?.collapsed;
        await act(async () => useMobileStore.setState({ tasks: [task] }));

        await act(async () => shown.pressTask("t1", false));
        expect(shown.expandedId).toBe("t1");
        await act(async () => shown.collapse("t1", true));
        expect(collapsed()).toBe(true);
        await act(async () => shown.pressTask("t1", true));
        expect(collapsed()).toBe(false);
        expect(shown.expandedId).toBe("t1");

        // The menu's "Expand task" doesn't open it.
        await act(async () => shown.collapse("t1", true));
        await act(async () => shown.collapse("t1", false));
        expect(collapsed()).toBe(false);
        expect(shown.expandedId).toBeNull();
        expect(alerts).toEqual([]);
    });

    test("a computer with an older Taskflow refuses: the task stays as it was, and it says why", async () => {
        width = 390;
        await list(terminal("a"));
        const task = { ...subtask(), id: "t1", parentId: undefined };
        await act(async () => useMobileStore.setState({ tasks: [task] }));
        await act(async () => shown.pressTask("t1", false));
        refuseUpdate = `Message type "${MSG.TASK_UPDATE}" is not permitted for mobile`;
        await act(async () => shown.collapse("t1", true));
        expect(useMobileStore.getState().tasks[0]?.collapsed).toBe(false);
        expect(shown.expandedId).toBe("t1");
        expect(alerts).toEqual([
            ["Couldn't collapse task", "Update Taskflow on the computer first."],
        ]);
    });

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

describe("HomeSplit with the chats listed", () => {
    const agent = (id: string): SessionRef => ({ ...terminal(id), type: "claude", mode: "sdk" });
    const showChats = () => act(async () => shown.header?.onViewChange("chats"));
    const rows = () => shown.chats?.groups.flatMap((group) => group.rows) ?? [];
    async function openChat(sessionId: string) {
        const row = rows().find((candidate) => candidate.sessionId === sessionId);
        if (!row) throw new Error(`No chat ${sessionId}`);
        await act(async () => shown.chats?.open(row));
    }
    const fill = () =>
        act(async () =>
            useMobileStore.setState({
                projects: [
                    project("p1", [agent("a"), terminal("b")]),
                    project("p2", [agent("c")]),
                    { ...project("p3", []), hidden: true },
                ],
            }),
        );

    test("a row opens its chat in the pane", async () => {
        await fill();
        await showChats();
        expect(rows().map((row) => row.sessionId)).toEqual(["a", "c"]);
        await openChat("c");
        expect(shown.session?.sessionId).toBe("c");
        expect(shown.chats?.selected).toBe("c");
        expect(openedSessions).toEqual([]);
    });

    test("a panel that covers the chat closes", async () => {
        width = 800;
        await fill();
        await showChats();
        await act(async () =>
            workspaceTarget.post({
                workspaceId: "project:p2",
                sessionId: null,
                requestId: null,
                reveal: true,
                chats: true,
            }),
        );
        expect(shown.obscured).toBe(true);
        await openChat("c");
        expect(shown.session?.sessionId).toBe("c");
        expect(shown.obscured).toBe(false);
    });

    test("on one pane it opens the chat's screen", async () => {
        await fill();
        await showChats();
        width = 390;
        await fill();
        await openChat("c");
        expect(openedSessions).toEqual(["c"]);
    });

    test("New chat starts at the selected workspace and lets the owner choose", async () => {
        await fill();
        await showChats();
        await openChat("c");
        await act(async () => shown.header?.onNewChat());
        expect(shown.sheetWorkspace?.id).toBe("project:p2");
        const other = shown.sheetPicker?.sections[0]?.workspace;
        if (!other) throw new Error("no choice");
        await act(async () => shown.sheetPicker?.onChange(other));
        expect(shown.sheetWorkspace?.id).toBe("project:p1");
    });

    test("the tab bar's button starts a session where the pane is", async () => {
        await fill();
        await showChats();
        await openChat("c");
        await act(async () => shown.newSession());
        expect(shown.sheetWorkspace?.id).toBe("project:p2");
        expect(shown.sheetPicker).toBeUndefined();
    });

    test("a task without an agent brings the projects up on one pane", async () => {
        await showChats();
        width = 390;
        await fill();
        const task = { ...subtask(), id: "t1", title: "New", parentId: undefined };
        await act(async () => useMobileStore.setState({ tasks: [task] }));
        await act(async () => shown.taskOpened("t1", "s1"));
        expect(shown.chats).not.toBeNull();
        expect(openedSessions).toEqual(["s1"]);
        await act(async () => shown.taskOpened("t1"));
        expect(shown.chats).toBeNull();
        expect(shown.reveal).toBe("t1");
    });

    test("a workspace shown in the pane doesn't move the projects later", async () => {
        await fill();
        await showChats();
        const task = { ...subtask(), id: "t1", title: "New", parentId: undefined };
        await act(async () => useMobileStore.setState({ tasks: [task] }));
        await act(async () => shown.taskOpened("t1"));
        expect(shown.chats).not.toBeNull();
        await act(async () => shown.header?.onViewChange("projects"));
        expect(shown.reveal).toBeNull();
    });

    test("archived projects are put away", async () => {
        await fill();
        await act(async () => shown.header?.onToggleArchivedProjects());
        expect(shown.header?.showArchivedProjects).toBe(true);
        await showChats();
        expect(shown.header?.showArchivedProjects).toBe(false);
        await act(async () => shown.header?.onNewChat());
        expect(shown.sheetPicker?.sections.map(({ projectId }) => projectId)).toEqual(["p1", "p2"]);
    });
});
