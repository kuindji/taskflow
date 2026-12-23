import { useIsFocused } from "@react-navigation/native";
import {
    getInstalledSdkAgents,
    launchSdkSession,
    newLaunchId,
    useMobileStore,
} from "@taskflow/mobile-core";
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
import { PanResponder, StyleSheet, useWindowDimensions, View } from "react-native";
import { SafeAreaView, useSafeAreaInsets } from "react-native-safe-area-context";

import { useConnection } from "../connection/useConnection";
import {
    chatsEntry,
    chatsPanelMode,
    clampSidebarWidth,
    DEFAULT_SIDEBAR_WIDTH,
    isRegularWidth,
    sidebarWidthBounds,
} from "../lib/layout";
import type { LaunchRequest } from "../lib/launch-retry";
import type { SavedMachine } from "../lib/machines";
import { partitionNewSessionAgents } from "../lib/new-session-agents";
import {
    buildSidebar,
    archivedProjectIds,
    buildMasterWorkspace,
    findWorkspace,
    getSelectableProjects,
    workspaceOwner,
    type WorkspaceModel,
} from "../lib/sidebar-model";
import { mayHaveActions, workspaceActions } from "../lib/workspace-actions";
import {
    activeTabFor,
    defaultProjectIdForSelection,
    INITIAL_WORKSPACE_SELECTION,
    reduceSelection,
} from "../lib/workspace-selection";
import { getCachedSidebarWidth, loadSidebarWidth, saveSidebarWidth } from "../native/preferences";
import { NewSessionSheet, type InitialFailedLaunch } from "../session/NewSessionSheet";
import { NewTaskSheet } from "../sidebar/NewTaskSheet";
import { SidebarScreen } from "../sidebar/SidebarScreen";
import { useTheme } from "../theme/useTheme";
import { DropdownHost } from "../ui/Dropdown";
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
    /** Shown instead of the projects when this machine can't be used; the pane is then empty. */
    problem: ReactElement | null;
    /** Puts the projects (or the problem) into the main tabs. */
    renderSide: (projects: ReactElement) => ReactElement;
    onSettings: () => void;
    onArchived: () => void;
    onOpenSession: (sessionId: string) => void;
    /** Opens a workspace's closed chats as a screen, on one pane. */
    onChats: (workspace: WorkspaceModel) => void;
    /** The projects are the main tab in front. */
    projectsShown: boolean;
}): ReactElement {
    const theme = useTheme();
    const isFocused = useIsFocused();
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
    const archivedTasks = useMobileStore((s) => s.archivedTasks);
    const masterSessions = useMobileStore((s) => s.masterSessions);
    const agents = useMobileStore((s) => s.agents);
    const settings = useMobileStore((s) => s.settings);
    const changeStats = useMobileStore((s) => s.changeStats);
    const sessionStatuses = useMobileStore((s) => s.sessionStatuses);
    const pendingCountsBySession = useMobileStore((s) => s.pendingCountsBySession);
    const pendingKindBySession = useMobileStore((s) => s.pendingKindBySession);

    const [showArchivedProjects, setShowArchivedProjects] = useState(false);

    const archivedIds = useMemo(() => archivedProjectIds(projects, tasks), [projects, tasks]);
    const canCreateTask = useMemo(
        () => getSelectableProjects(projects, tasks).length > 0,
        [projects, tasks],
    );

    const sections = useMemo(
        () =>
            buildSidebar({
                projects,
                tasks,
                archivedTasks,
                changeStats,
                sessionStatuses,
                pendingCountsBySession,
                pendingKindBySession,
                showArchivedProjects,
            }),
        [
            projects,
            tasks,
            archivedTasks,
            changeStats,
            sessionStatuses,
            pendingCountsBySession,
            pendingKindBySession,
            showArchivedProjects,
        ],
    );

    const master = useMemo(
        () =>
            buildMasterWorkspace({
                masterSessions,
                sessionStatuses,
                pendingCountsBySession,
                pendingKindBySession,
            }),
        [masterSessions, sessionStatuses, pendingCountsBySession, pendingKindBySession],
    );

    /** The sidebar lists either kind; everything else finds its workspace in `sections`. */
    const listedSections = useMemo(
        () =>
            showArchivedProjects
                ? sections.filter((section) => archivedIds.has(section.projectId))
                : sections,
        [sections, archivedIds, showArchivedProjects],
    );

    const [selection, dispatch] = useReducer(reduceSelection, INITIAL_WORKSPACE_SELECTION);
    /** The chats panel stays open when another task is selected, and shows that task's chats. */
    const [chatsOpen, setChatsOpen] = useState(false);
    const chatsMode = chatsPanelMode(splitAvailableWidth - sidebarWidth);
    const [newTaskOpen, setNewTaskOpen] = useState(false);
    const [newTaskPresented, setNewTaskPresented] = useState(false);
    const [newSessionWorkspace, setNewSessionWorkspace] = useState<WorkspaceModel | null>(null);
    const [newSessionInitialFailure, setNewSessionInitialFailure] =
        useState<InitialFailedLaunch | null>(null);
    const [pendingQuickFailure, setPendingQuickFailure] = useState<{
        workspace: WorkspaceModel;
        failure: InitialFailedLaunch;
    } | null>(null);
    const [revealRequest, setRevealRequest] = useState<{ workspaceId: string; seq: number } | null>(
        null,
    );
    /** The request card an alert tap asked the two-pane session to scroll to. */
    const [paneFocus, setPaneFocus] = useState<{ sessionId: string; requestId: string } | null>(
        null,
    );
    const revealSeqRef = useRef(0);
    const prevRegularRef = useRef(regular);
    const regularRef = useRef(regular);
    const sectionsRef = useRef(sections);
    const masterRef = useRef(master);
    const archivedIdsRef = useRef(archivedIds);
    const selectedIdRef = useRef(selection.selectedId);
    const onOpenSessionRef = useRef(props.onOpenSession);
    const transportRef = useRef(transport);
    const newTaskOpenRef = useRef(newTaskOpen);
    const newTaskPresentedRef = useRef(newTaskPresented);
    const isFocusedRef = useRef(isFocused);
    const quickLaunchingRef = useRef(false);
    const mountedRef = useRef(true);

    useEffect(() => {
        mountedRef.current = true;
        return () => {
            mountedRef.current = false;
            if (quickLaunchingRef.current) {
                quickLaunchingRef.current = false;
                workspaceTarget.setSheetBusy("new-session", false);
            }
        };
    }, []);

    useEffect(() => {
        regularRef.current = regular;
        onOpenSessionRef.current = props.onOpenSession;
        transportRef.current = transport;
        newTaskOpenRef.current = newTaskOpen;
        newTaskPresentedRef.current = newTaskPresented;
        isFocusedRef.current = isFocused;
    }, [regular, props.onOpenSession, transport, newTaskOpen, newTaskPresented, isFocused]);

    // Present a deferred quick-launch retry sheet once competing modal dismissal and navigation clear.
    useEffect(() => {
        if (!pendingQuickFailure || newTaskOpen || newTaskPresented || !isFocused) return;
        setNewSessionInitialFailure(pendingQuickFailure.failure);
        setNewSessionWorkspace(pendingQuickFailure.workspace);
        setPendingQuickFailure(null);
    }, [pendingQuickFailure, newTaskOpen, newTaskPresented, isFocused]);

    const requestReveal = useCallback((workspaceId: string) => {
        revealSeqRef.current += 1;
        setRevealRequest({ workspaceId, seq: revealSeqRef.current });
    }, []);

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
        dispatch({ type: "prune", sections, master });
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
            requestReveal(selectedIdRef.current);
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

    // An alert tap, or a screen this width shows as part of the pane: show its workspace (expanded
    // on the iPhone, selected with its tab on two panes). The iPhone opens a session itself through
    // `openSession`.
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
        setNewSessionWorkspace(null);
        setNewSessionInitialFailure(null);
        if (!target.reveal) return;
        const entry = findWorkspace(sectionsRef.current, masterRef.current, target.workspaceId);
        if (!entry) return;
        const { workspace } = entry;
        // Master is listed with the active projects.
        if (workspace.projectId === null) setShowArchivedProjects(false);
        else unfoldProject(workspace.projectId);
        requestReveal(workspace.id);
        if (!regular) {
            dispatch({ type: "expand", workspaceId: workspace.id });
            return;
        }
        dispatch({ type: "select", workspaceId: workspace.id });
        if (target.chats) setChatsOpen(true);
        if (target.sessionId === null) return;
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

    const handlePressWorkspace = useCallback(
        (workspace: WorkspaceModel) => {
            if (regular) {
                setPaneFocus(null);
                dispatch({ type: "select", workspaceId: workspace.id });
                return;
            }
            dispatch({ type: "toggle-expand", workspaceId: workspace.id });
        },
        [regular],
    );

    const openCreatedSession = useCallback((workspace: WorkspaceModel, sessionId: string) => {
        if (regularRef.current) {
            dispatch({ type: "select", workspaceId: workspace.id });
            dispatch({ type: "select-tab", workspaceId: workspace.id, sessionId });
            return;
        }
        onOpenSessionRef.current(sessionId);
    }, []);

    const handleNewSession = useCallback(
        async (workspace: WorkspaceModel) => {
            if (quickLaunchingRef.current) return;
            const installed = getInstalledSdkAgents(agents);
            let { autoLaunchAgent } = partitionNewSessionAgents(installed, settings);
            if (autoLaunchAgent !== null && transport) {
                // Only the sheet shows the workspace's actions, so make sure it has none.
                quickLaunchingRef.current = true;
                const store = useMobileStore.getState;
                const hasActions = await mayHaveActions(
                    () => store().refreshActions(transport),
                    () => workspaceActions(store().actions, workspace.projectId, installed).length,
                );
                quickLaunchingRef.current = false;
                if (
                    !mountedRef.current ||
                    transportRef.current !== transport ||
                    newTaskOpenRef.current ||
                    newTaskPresentedRef.current ||
                    !isFocusedRef.current
                ) {
                    return;
                }
                ({ autoLaunchAgent } = partitionNewSessionAgents(installed, settings, hasActions));
            }
            if (autoLaunchAgent !== null && transport) {
                const originTransport = transport;
                const request: LaunchRequest = {
                    owner: workspaceOwner(workspace),
                    agentType: autoLaunchAgent,
                };
                const launchId = newLaunchId();
                quickLaunchingRef.current = true;
                workspaceTarget.setSheetBusy("new-session", true);
                void launchSdkSession(originTransport, { ...request, launchId }).then(
                    (sessionId) => {
                        quickLaunchingRef.current = false;
                        workspaceTarget.setSheetBusy("new-session", false);
                        if (
                            !mountedRef.current ||
                            transportRef.current !== originTransport ||
                            newTaskOpenRef.current ||
                            !isFocusedRef.current
                        ) {
                            return;
                        }
                        openCreatedSession(workspace, sessionId);
                    },
                    (failure: unknown) => {
                        quickLaunchingRef.current = false;
                        if (!mountedRef.current || transportRef.current !== originTransport) {
                            workspaceTarget.setSheetBusy("new-session", false);
                            return;
                        }
                        const initialFailure: InitialFailedLaunch = {
                            request,
                            launchId,
                            error: failure instanceof Error ? failure.message : String(failure),
                        };
                        // If another modal is open/dismissing or another screen is active, defer
                        // presenting the retry sheet so iOS does not drop overlapping modals.
                        if (
                            newTaskOpenRef.current ||
                            newTaskPresentedRef.current ||
                            !isFocusedRef.current
                        ) {
                            workspaceTarget.setSheetBusy("new-session", false);
                            setPendingQuickFailure({ workspace, failure: initialFailure });
                            return;
                        }
                        // Hand off to NewSessionSheet with the same launchId so retry is idempotent;
                        // NewSessionSheet's busy effect takes over the sheet-busy flag on mount.
                        setNewSessionInitialFailure(initialFailure);
                        setNewSessionWorkspace(workspace);
                    },
                );
                return;
            }
            setNewSessionInitialFailure(null);
            setNewSessionWorkspace(workspace);
        },
        [agents, settings, transport, openCreatedSession],
    );

    const handleSessionCreated = useCallback(
        (sessionId: string) => {
            const workspace = newSessionWorkspace;
            if (!workspace) return;
            openCreatedSession(workspace, sessionId);
        },
        [newSessionWorkspace, openCreatedSession],
    );

    const handleTaskOpened = useCallback(
        (taskId: string, sessionId?: string) => {
            const task = useMobileStore.getState().tasks.find((t) => t.id === taskId);
            if (task?.projectId) unfoldProject(task.projectId);
            requestReveal(taskId);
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

    const sidebar = (
        <SidebarScreen
            machine={props.machine}
            sections={listedSections}
            master={showArchivedProjects ? null : master}
            selection={selection}
            mode={regular ? "split" : "compact"}
            revealRequest={revealRequest}
            onRevealHandled={handleRevealHandled}
            showArchivedProjects={showArchivedProjects}
            archivedProjectCount={archivedIds.size}
            canCreateTask={canCreateTask}
            onToggleArchivedProjects={() => setShowArchivedProjects((prev) => !prev)}
            onSettings={props.onSettings}
            onNewTask={() => {
                setNewTaskPresented(true);
                setNewTaskOpen(true);
            }}
            onArchived={props.onArchived}
            onToggleFold={handleToggleFold}
            onPressWorkspace={handlePressWorkspace}
            onOpenSession={(_workspace, pill) => props.onOpenSession(pill.sessionId)}
            onNewSession={(workspace) => void handleNewSession(workspace)}
            onChats={chatsWayIn === "rows-and-menu" ? props.onChats : undefined}
            shown={isFocused && props.projectsShown}
        />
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
                        {props.renderSide(props.problem ?? sidebar)}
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
                                        obscured={newTaskOpen || newSessionWorkspace !== null}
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
                                        onNewSession={() => {
                                            if (selectedEntry)
                                                void handleNewSession(selectedEntry.workspace);
                                        }}
                                        chats={
                                            chatsWayIn === "panel"
                                                ? {
                                                      open: chatsOpen,
                                                      mode: chatsMode,
                                                      onOpenChange: setChatsOpen,
                                                      onRestored: handleChatRestored,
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
                initialFailure={newSessionInitialFailure}
                onClose={() => {
                    setNewSessionWorkspace(null);
                    setNewSessionInitialFailure(null);
                }}
                onCreated={handleSessionCreated}
            />
            <NewTaskSheet
                open={newTaskOpen}
                defaultProjectId={defaultProjectId}
                onClose={() => setNewTaskOpen(false)}
                onDismiss={() => setNewTaskPresented(false)}
                onOpened={handleTaskOpened}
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
