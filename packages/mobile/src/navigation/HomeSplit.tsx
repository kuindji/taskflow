import { useIsFocused } from "@react-navigation/native";
import { useMobileStore } from "@taskflow/mobile-core";
import { isUnsupportedRequest, MSG } from "@taskflow/shared";
import * as Haptics from "expo-haptics";
import {
    useCallback,
    useEffect,
    useMemo,
    useReducer,
    useRef,
    useState,
    useSyncExternalStore,
    type ReactElement,
} from "react";
import { Alert, PanResponder, StyleSheet, useWindowDimensions, View } from "react-native";
import { SafeAreaView, useSafeAreaInsets } from "react-native-safe-area-context";

import { useConnection } from "../connection/useConnection";
import { buildAttentionList, type AttentionRow } from "../lib/attention-list";
import { buildChatList, newChatWorkspace, type ChatRow } from "../lib/chat-list";
import { errorMessage } from "../lib/composer-state";
import type { HomeView } from "../lib/home-view";
import {
    chatsEntry,
    chatsPanelMode,
    clampSidebarWidth,
    DEFAULT_SIDEBAR_WIDTH,
    isRegularWidth,
    sidebarWidthBounds,
} from "../lib/layout";
import type { SavedMachine } from "../lib/machines";
import { findSessionContext } from "../lib/session-lookup";
import {
    archivedProjectIds,
    findWorkspace,
    getSelectableProjects,
    type WorkspaceModel,
} from "../lib/sidebar-model";
import {
    activeTabFor,
    defaultProjectIdForSelection,
    INITIAL_WORKSPACE_SELECTION,
    reduceSelection,
} from "../lib/workspace-selection";
import { getCachedSidebarWidth, loadSidebarWidth, saveSidebarWidth } from "../native/preferences";
import { NewSessionSheet } from "../session/NewSessionSheet";
import { BroadcastSheet } from "../sidebar/BroadcastSheet";
import { ChatListScreen } from "../sidebar/ChatListScreen";
import { HomeHeader, type HomeHeaderProps } from "../sidebar/HomeHeader";
import { NewTaskSheet } from "../sidebar/NewTaskSheet";
import { SidebarScreen } from "../sidebar/SidebarScreen";
import { useMasterWorkspace, useSidebarSections } from "../sidebar/useSidebarSections";
import { useTheme } from "../theme/useTheme";
import { DropdownHost } from "../ui/Dropdown";
import { PageBackdrop } from "../ui/PageBackdrop";
import { WorkspacePane } from "../workspace/WorkspacePane";
import { useTabBarClearance } from "./tab-bar-clearance";
import { workspaceTarget } from "./workspace-target";

const RESIZE_HANDLE_WIDTH = 20;
const SIDEBAR_RESIZE_STEP = 24;

function createSidebarResizeController(callbacks: {
    onResizingChange: (resizing: boolean) => void;
    onWidthChange: (width: number) => void;
    onCommit: (width: number) => void;
}) {
    let availableWidth = 0;
    let currentWidth = DEFAULT_SIDEBAR_WIDTH;
    let dragStartWidth = DEFAULT_SIDEBAR_WIDTH;
    let latestWidth = DEFAULT_SIDEBAR_WIDTH;
    let edited = false;

    const panResponder = PanResponder.create({
        onMoveShouldSetPanResponder: (_event, gesture) =>
            Math.abs(gesture.dx) > 3 && Math.abs(gesture.dx) >= Math.abs(gesture.dy),
        onPanResponderTerminationRequest: () => false,
        onPanResponderGrant: () => {
            edited = true;
            dragStartWidth = currentWidth;
            latestWidth = currentWidth;
            callbacks.onResizingChange(true);
            void Haptics.selectionAsync().catch(() => {});
        },
        onPanResponderMove: (_event, gesture) => {
            const next = clampSidebarWidth(dragStartWidth + gesture.dx, availableWidth);
            if (next !== latestWidth) {
                latestWidth = next;
                callbacks.onWidthChange(next);
            }
        },
        onPanResponderRelease: () => {
            callbacks.onResizingChange(false);
            callbacks.onCommit(latestWidth);
        },
        onPanResponderTerminate: () => {
            callbacks.onResizingChange(false);
            callbacks.onCommit(latestWidth);
        },
    });

    return {
        panHandlers: panResponder.panHandlers,
        sync(nextAvailableWidth: number, nextCurrentWidth: number) {
            availableWidth = nextAvailableWidth;
            currentWidth = nextCurrentWidth;
        },
        markEdited() {
            edited = true;
        },
        isEdited() {
            return edited;
        },
    };
}

/**
 * Owns workspace selection and renders either the compact iPhone side column or the resizeable
 * two-pane split layout on regular widths (≥ 700 pt). Keeping selection here preserves it
 * across iPad rotation and Split View transitions. The pane is outside the main tabs, so a tab
 * change never touches the chat in it.
 */
export function HomeSplit(props: {
    machine: SavedMachine;
    /** What the side lists; null until this device's choice is known. */
    view: HomeView | null;
    onViewChange: (view: HomeView) => void;
    /** Shown instead of the list when this machine can't be used; the pane is then empty. */
    problem: ReactElement | null;
    /** Puts the list (or the problem) into the main tabs. */
    renderSide: (list: ReactElement, attention: AttentionRow[]) => ReactElement;
    onSettings: () => void;
    onArchived: () => void;
    onOpenSession: (sessionId: string) => void;
    /** Opens a workspace's chats as a screen, on one pane. */
    onChats: (workspace: WorkspaceModel) => void;
    /** The list is the main tab in front. */
    projectsShown: boolean;
}): ReactElement {
    const theme = useTheme();
    const isFocused = useIsFocused();
    const { view, onViewChange } = props;
    const { width } = useWindowDimensions();
    const insets = useSafeAreaInsets();
    const tabBarClearance = useTabBarClearance();
    const regular = isRegularWidth(width);
    const chatsWayIn = chatsEntry(width);
    const { transport, refreshArchived, setTaskWorkspaceOpen } = useConnection();

    const [preferredSidebarWidth, setPreferredSidebarWidth] = useState<number>(
        () => getCachedSidebarWidth() ?? DEFAULT_SIDEBAR_WIDTH,
    );
    const [resizing, setResizing] = useState(false);

    const [resizeController] = useState(() =>
        createSidebarResizeController({
            onResizingChange: setResizing,
            onWidthChange: setPreferredSidebarWidth,
            onCommit: (next) => {
                void saveSidebarWidth(next);
            },
        }),
    );

    useEffect(() => {
        let active = true;
        void loadSidebarWidth().then((saved) => {
            if (!active || saved === null || resizeController.isEdited()) return;
            setPreferredSidebarWidth(saved);
        });
        return () => {
            active = false;
        };
    }, [resizeController]);

    const splitAvailableWidth = Math.max(0, width - insets.left - insets.right);
    const sidebarBounds = sidebarWidthBounds(splitAvailableWidth);
    const sidebarWidth = clampSidebarWidth(preferredSidebarWidth, splitAvailableWidth);

    useEffect(() => {
        resizeController.sync(splitAvailableWidth, sidebarWidth);
    }, [resizeController, splitAvailableWidth, sidebarWidth]);

    const projects = useMobileStore((s) => s.projects);
    const tasks = useMobileStore((s) => s.tasks);
    const masterSessions = useMobileStore((s) => s.masterSessions);

    const [showArchivedProjects, setShowArchivedProjects] = useState(false);

    const archivedIds = useMemo(() => archivedProjectIds(projects, tasks), [projects, tasks]);
    const canCreateTask = useMemo(
        () => getSelectableProjects(projects, tasks).length > 0,
        [projects, tasks],
    );

    const sections = useSidebarSections(showArchivedProjects);
    const master = useMasterWorkspace();
    const waiting = useMemo(() => buildAttentionList(sections, master), [sections, master]);

    /** The sidebar lists either kind; everything else finds its workspace in `sections`. */
    const listedSections = useMemo(
        () =>
            showArchivedProjects
                ? sections.filter((section) => archivedIds.has(section.projectId))
                : sections,
        [sections, archivedIds, showArchivedProjects],
    );

    const [selection, dispatch] = useReducer(reduceSelection, INITIAL_WORKSPACE_SELECTION);
    // While rendering, so a terminal that has just ended isn't taken off the pane first.
    const [pruned, setPruned] = useState({ sections, master });
    if (pruned.sections !== sections || pruned.master !== master) {
        setPruned({ sections, master });
        dispatch({
            type: "prune",
            sections,
            master,
            previous: pruned,
            // Subtasks have sessions too, but no place in `sections`.
            isOpen: (sessionId) =>
                findSessionContext({ projects, tasks, masterSessions }, sessionId) !== null,
        });
    }
    /** The chats panel stays open when another task is selected, and shows that task's chats. */
    const [chatsOpen, setChatsOpen] = useState(false);
    const chatsMode = chatsPanelMode(splitAvailableWidth - sidebarWidth);
    const [newTaskOpen, setNewTaskOpen] = useState(false);
    const [broadcastOpen, setBroadcastOpen] = useState(false);
    const [newSessionWorkspace, setNewSessionWorkspace] = useState<WorkspaceModel | null>(null);
    /** The chat view's sheet lets the owner choose the workspace. */
    const [newSessionPicks, setNewSessionPicks] = useState(false);
    const [revealRequest, setRevealRequest] = useState<{ workspaceId: string; seq: number } | null>(
        null,
    );
    /** The request card an alert tap asked the two-pane session to scroll to. */
    const [paneFocus, setPaneFocus] = useState<{ sessionId: string; requestId: string } | null>(
        null,
    );
    const revealSeqRef = useRef(0);
    const prevRegularRef = useRef(regular);
    const sectionsRef = useRef(sections);
    const masterRef = useRef(master);
    const archivedIdsRef = useRef(archivedIds);
    const selectedIdRef = useRef(selection.selectedId);

    const openNewSession = (workspace: WorkspaceModel, picks: boolean) => {
        setNewSessionPicks(picks);
        setNewSessionWorkspace(workspace);
    };

    /**
     * Scrolls the projects to a workspace. The chats have nothing to scroll to, and on one pane they
     * can't show a workspace without its chat: that brings the projects up.
     */
    const requestReveal = useCallback(
        (workspaceId: string, hasChat: boolean) => {
            if (view === "chats") {
                if (hasChat || regular) return;
                onViewChange("projects");
            }
            revealSeqRef.current += 1;
            setRevealRequest({ workspaceId, seq: revealSeqRef.current });
        },
        [view, regular, onViewChange],
    );

    const changeView = (next: HomeView) => {
        setRevealRequest(null);
        // Archived projects have no chats, and none is started in them.
        if (next === "chats") setShowArchivedProjects(false);
        onViewChange(next);
    };

    useEffect(() => {
        selectedIdRef.current = selection.selectedId;
    }, [selection.selectedId]);

    useEffect(() => {
        sectionsRef.current = sections;
        masterRef.current = master;
        // A chat or a task took a project out of the archive: it is in the other list now.
        const isOut = sections.some(
            ({ projectId }) => archivedIdsRef.current.has(projectId) && !archivedIds.has(projectId),
        );
        if (isOut) setShowArchivedProjects(false);
        archivedIdsRef.current = archivedIds;
    }, [sections, master, archivedIds]);

    /** Unfolds a project, out of the archived list when it isn't in it. */
    const unfoldProject = useCallback((projectId: string) => {
        if (!archivedIdsRef.current.has(projectId)) setShowArchivedProjects(false);
        dispatch({ type: "unfold", projectId });
    }, []);

    useEffect(() => {
        if (prevRegularRef.current === regular) return;
        prevRegularRef.current = regular;
        dispatch({
            type: "sync-layout",
            to: regular ? "split" : "compact",
            sections: sectionsRef.current,
        });
        if (!regular && selectedIdRef.current) {
            requestReveal(selectedIdRef.current, true);
        }
    }, [regular, requestReveal]);

    const selectedEntry = useMemo(
        () => (regular ? findWorkspace(sections, master, selection.selectedId) : null),
        [regular, sections, master, selection.selectedId],
    );

    const defaultProjectId = useMemo(
        () => defaultProjectIdForSelection(sections, selection, regular),
        [sections, selection, regular],
    );

    const visibleTaskId = useMemo(() => {
        const activeId = regular ? selection.selectedId : selection.expandedId;
        const entry = findWorkspace(sections, master, activeId);
        if (!entry || entry.workspace.kind !== "task") return null;
        const { id, projectId } = entry.workspace;
        if (!regular && projectId !== null && selection.foldedProjects.includes(projectId)) {
            return null;
        }
        return id;
    }, [sections, master, selection, regular]);

    useEffect(() => {
        const open = visibleTaskId !== null;
        setTaskWorkspaceOpen(open);
        if (open) void refreshArchived();
        return () => setTaskWorkspaceOpen(false);
    }, [visibleTaskId, setTaskWorkspaceOpen, refreshArchived]);

    const activeSessionId = useMemo(
        () => (selectedEntry ? activeTabFor(selection, selectedEntry.workspace) : null),
        [selection, selectedEntry],
    );

    // Pin the shown tab: a fallback (first attention pill) must not move when another session
    // later needs attention and unmount the chat being typed into.
    const pinnedWorkspaceId = regular ? (selectedEntry?.workspace.id ?? null) : null;
    useEffect(() => {
        if (pinnedWorkspaceId === null || activeSessionId === null) return;
        dispatch({
            type: "select-tab",
            workspaceId: pinnedWorkspaceId,
            sessionId: activeSessionId,
        });
    }, [pinnedWorkspaceId, activeSessionId]);

    const handleChatRestored = useCallback((workspaceId: string, sessionId: string) => {
        setPaneFocus(null);
        // Its workspace may not be the selected one any more: then the tab waits there.
        dispatch({ type: "select-tab", workspaceId, sessionId });
    }, []);

    // An alert tap, a tap in the Attention tab on two panes, or a screen this width shows as part of
    // the pane: show its workspace (expanded on the iPhone, selected with its tab on two panes). The
    // iPhone opens a session itself through `openSession`.
    const targetVersion = useSyncExternalStore(workspaceTarget.subscribe, workspaceTarget.version);
    useEffect(() => {
        const target = workspaceTarget.take();
        if (!target) return;
        if (target.restored) {
            if (target.sessionId === null) return;
            handleChatRestored(target.workspaceId, target.sessionId);
            if (chatsMode === "over" && selectedIdRef.current === target.workspaceId) {
                setChatsOpen(false);
            }
            return;
        }
        // A sheet would cover what the tap opens.
        setNewTaskOpen(false);
        setBroadcastOpen(false);
        setNewSessionWorkspace(null);
        if (!target.reveal) return;
        const entry = findWorkspace(sectionsRef.current, masterRef.current, target.workspaceId);
        if (!entry) return;
        const { workspace } = entry;
        // Master is listed with the active projects.
        if (workspace.projectId === null) setShowArchivedProjects(false);
        else unfoldProject(workspace.projectId);
        requestReveal(workspace.id, target.sessionId !== null);
        if (!regular) {
            dispatch({ type: "expand", workspaceId: workspace.id });
            return;
        }
        dispatch({ type: "select", workspaceId: workspace.id });
        if (target.chats) setChatsOpen(true);
        if (target.sessionId === null) return;
        // A panel over the chat would hide it, and a hidden chat doesn't count as seen.
        if (!target.chats && chatsMode === "over") setChatsOpen(false);
        dispatch({ type: "select-tab", workspaceId: workspace.id, sessionId: target.sessionId });
        setPaneFocus(
            target.requestId === null
                ? null
                : { sessionId: target.sessionId, requestId: target.requestId },
        );
    }, [targetVersion, regular, requestReveal, unfoldProject, chatsMode, handleChatRestored]);

    const handleToggleFold = useCallback((projectId: string) => {
        dispatch({ type: "toggle-fold", projectId });
    }, []);

    const handleSetCollapsed = useCallback(
        (workspace: WorkspaceModel, collapsed: boolean) => {
            if (!transport) return;
            useMobileStore
                .getState()
                .setTaskCollapsed(transport, workspace.id, collapsed)
                .catch((error: unknown) => {
                    Alert.alert(
                        collapsed ? "Couldn't collapse task" : "Couldn't expand task",
                        isUnsupportedRequest(error, MSG.TASK_UPDATE)
                            ? "Update Taskflow on the computer first."
                            : errorMessage(error),
                    );
                });
        },
        [transport],
    );

    /** From the menu, which opens nothing: one that was open when it was collapsed stays closed. */
    const { expandedId } = selection;
    const handleMenuCollapsed = useCallback(
        (workspace: WorkspaceModel, collapsed: boolean) => {
            if (!collapsed && expandedId === workspace.id) {
                dispatch({ type: "toggle-expand", workspaceId: workspace.id });
            }
            handleSetCollapsed(workspace, collapsed);
        },
        [expandedId, handleSetCollapsed],
    );

    const handlePressWorkspace = useCallback(
        (workspace: WorkspaceModel) => {
            if (workspace.collapsed) {
                handleSetCollapsed(workspace, false);
                if (!regular) {
                    // Not a toggle: it may have been open when it was collapsed.
                    dispatch({ type: "expand", workspaceId: workspace.id });
                    return;
                }
            }
            if (regular) {
                setPaneFocus(null);
                dispatch({ type: "select", workspaceId: workspace.id });
                return;
            }
            dispatch({ type: "toggle-expand", workspaceId: workspace.id });
        },
        [regular, handleSetCollapsed],
    );

    const { onOpenSession } = props;
    const handleSessionCreated = useCallback(
        (sessionId: string) => {
            if (!newSessionWorkspace) return;
            const workspaceId = newSessionWorkspace.id;
            if (!regular) {
                onOpenSession(sessionId);
                return;
            }
            dispatch({ type: "select", workspaceId });
            dispatch({ type: "select-tab", workspaceId, sessionId });
        },
        [newSessionWorkspace, regular, onOpenSession],
    );

    const handleTaskOpened = useCallback(
        (taskId: string, sessionId?: string) => {
            const task = useMobileStore.getState().tasks.find((t) => t.id === taskId);
            if (task?.projectId) unfoldProject(task.projectId);
            requestReveal(taskId, sessionId !== undefined);
            if (regular) {
                dispatch({ type: "select", workspaceId: taskId });
                if (sessionId) {
                    dispatch({ type: "select-tab", workspaceId: taskId, sessionId });
                }
                return;
            }
            dispatch({ type: "expand", workspaceId: taskId });
            if (sessionId) props.onOpenSession(sessionId);
        },
        [regular, requestReveal, unfoldProject, props],
    );

    const handleRevealHandled = useCallback((seq: number) => {
        setRevealRequest((prev) => (prev?.seq === seq ? null : prev));
    }, []);

    const chatGroups = useMemo(
        () => (view === "chats" ? buildChatList(sections, master) : []),
        [view, sections, master],
    );
    const newChatStart =
        view === "chats"
            ? newChatWorkspace(sections, master, chatGroups, regular ? selection.selectedId : null)
            : null;
    const handleOpenChat = ({ workspaceId, sessionId }: ChatRow) => {
        if (!regular) {
            props.onOpenSession(sessionId);
            return;
        }
        setPaneFocus(null);
        dispatch({ type: "select", workspaceId });
        dispatch({ type: "select-tab", workspaceId, sessionId });
        // A panel over the chat would hide it.
        if (chatsMode === "over") setChatsOpen(false);
    };

    const header: HomeHeaderProps = {
        machine: props.machine,
        view,
        onViewChange: changeView,
        canCreateTask,
        canStartChat: newChatStart !== null,
        showArchivedProjects,
        archivedProjectCount: archivedIds.size,
        onToggleArchivedProjects: () => setShowArchivedProjects((prev) => !prev),
        onSettings: props.onSettings,
        onNewChat: () => {
            if (newChatStart) openNewSession(newChatStart, true);
        },
        onNewTask: () => setNewTaskOpen(true),
        onBroadcast: () => setBroadcastOpen(true),
        onArchived: props.onArchived,
    };
    const shown = isFocused && props.projectsShown;

    const projectList = (
        <SidebarScreen
            header={header}
            sections={listedSections}
            master={showArchivedProjects ? null : master}
            selection={selection}
            mode={regular ? "split" : "compact"}
            revealRequest={revealRequest}
            onRevealHandled={handleRevealHandled}
            onToggleFold={handleToggleFold}
            onPressWorkspace={handlePressWorkspace}
            onSetCollapsed={handleMenuCollapsed}
            onOpenSession={(_workspace, pill) => props.onOpenSession(pill.sessionId)}
            onNewSession={(workspace) => openNewSession(workspace, false)}
            onChats={chatsWayIn === "rows-and-menu" ? props.onChats : undefined}
            shown={shown}
        />
    );
    const chatList = (
        <ChatListScreen
            header={header}
            groups={chatGroups}
            selectedSessionId={activeSessionId}
            openWorkspaceId={regular ? selection.selectedId : selection.expandedId}
            shown={shown}
            onOpen={handleOpenChat}
        />
    );
    const list =
        view === null ? (
            <View style={styles.root}>
                <PageBackdrop />
                <HomeHeader {...header} />
            </View>
        ) : view === "chats" ? (
            chatList
        ) : (
            projectList
        );

    return (
        <SafeAreaView
            edges={["left", "right"]}
            style={[styles.root, { backgroundColor: theme.background }]}>
            <DropdownHost style={styles.root}>
                <View style={regular ? styles.split : styles.root}>
                    <View
                        style={
                            regular
                                ? [
                                      styles.side,
                                      {
                                          width: sidebarWidth,
                                          borderRightColor: resizing
                                              ? theme.accent
                                              : theme.hairline,
                                      },
                                  ]
                                : styles.root
                        }>
                        {props.renderSide(props.problem ?? list, waiting)}
                    </View>
                    {regular ? (
                        <>
                            <View
                                accessible
                                accessibilityRole="adjustable"
                                accessibilityLabel="Resize sidebar"
                                accessibilityValue={{
                                    min: sidebarBounds.min,
                                    max: sidebarBounds.max,
                                    now: sidebarWidth,
                                }}
                                accessibilityActions={[
                                    { name: "increment", label: "Widen sidebar" },
                                    { name: "decrement", label: "Narrow sidebar" },
                                ]}
                                onAccessibilityAction={(event) => {
                                    const step =
                                        event.nativeEvent.actionName === "increment"
                                            ? SIDEBAR_RESIZE_STEP
                                            : event.nativeEvent.actionName === "decrement"
                                              ? -SIDEBAR_RESIZE_STEP
                                              : 0;
                                    if (step === 0) return;
                                    resizeController.markEdited();
                                    const next = clampSidebarWidth(
                                        sidebarWidth + step,
                                        splitAvailableWidth,
                                    );
                                    setPreferredSidebarWidth(next);
                                    void saveSidebarWidth(next);
                                }}
                                style={[
                                    styles.resizeHandle,
                                    {
                                        left: sidebarWidth - RESIZE_HANDLE_WIDTH / 2,
                                        // Above the tab bar, so it can't take taps on Settings.
                                        bottom: tabBarClearance,
                                    },
                                ]}
                                {...resizeController.panHandlers}>
                                <View
                                    pointerEvents="none"
                                    style={[
                                        styles.resizeGrip,
                                        {
                                            backgroundColor: resizing
                                                ? theme.accent
                                                : theme.mutedForeground,
                                            opacity: resizing ? 0.9 : 0.3,
                                        },
                                    ]}
                                />
                            </View>
                            <View style={styles.main}>
                                {props.problem === null ? (
                                    <WorkspacePane
                                        workspace={selectedEntry?.workspace ?? null}
                                        projectName={selectedEntry?.projectName ?? ""}
                                        activeSessionId={activeSessionId}
                                        obscured={
                                            !isFocused ||
                                            newTaskOpen ||
                                            broadcastOpen ||
                                            newSessionWorkspace !== null
                                        }
                                        focusRequestId={
                                            paneFocus !== null &&
                                            paneFocus.sessionId === activeSessionId
                                                ? paneFocus.requestId
                                                : null
                                        }
                                        onSelectTab={(sessionId) => {
                                            if (!selectedEntry) return;
                                            setPaneFocus(null);
                                            dispatch({
                                                type: "select-tab",
                                                workspaceId: selectedEntry.workspace.id,
                                                sessionId,
                                            });
                                        }}
                                        onLeaveTab={(workspaceId, sessionId) =>
                                            dispatch({ type: "leave-tab", workspaceId, sessionId })
                                        }
                                        onNewSession={() => {
                                            if (selectedEntry)
                                                openNewSession(selectedEntry.workspace, false);
                                        }}
                                        chats={
                                            chatsWayIn === "panel"
                                                ? {
                                                      open: chatsOpen,
                                                      mode: chatsMode,
                                                      onOpenChange: setChatsOpen,
                                                      onOpenChat: handleChatRestored,
                                                  }
                                                : null
                                        }
                                    />
                                ) : null}
                            </View>
                        </>
                    ) : null}
                </View>
            </DropdownHost>

            <NewSessionSheet
                workspace={newSessionWorkspace}
                picker={
                    newSessionPicks
                        ? { sections, master, onChange: setNewSessionWorkspace }
                        : undefined
                }
                onClose={() => setNewSessionWorkspace(null)}
                onCreated={handleSessionCreated}
            />
            <NewTaskSheet
                open={newTaskOpen}
                defaultProjectId={defaultProjectId}
                onClose={() => setNewTaskOpen(false)}
                onOpened={handleTaskOpened}
            />
            <BroadcastSheet
                open={broadcastOpen}
                machineLabel={props.machine.label}
                onClose={() => setBroadcastOpen(false)}
            />
        </SafeAreaView>
    );
}

const styles = StyleSheet.create({
    root: { flex: 1 },
    split: { flex: 1, flexDirection: "row" },
    side: {
        borderRightWidth: StyleSheet.hairlineWidth,
    },
    resizeHandle: {
        position: "absolute",
        top: 0,
        width: RESIZE_HANDLE_WIDTH,
        zIndex: 20,
        alignItems: "center",
        justifyContent: "center",
    },
    resizeGrip: {
        width: 4,
        height: 36,
        borderRadius: 2,
    },
    main: { flex: 1, minWidth: 0 },
});
