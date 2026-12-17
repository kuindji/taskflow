import { useMobileStore } from "@taskflow/mobile-core";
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
import { StyleSheet, useWindowDimensions, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

import { useConnection } from "../connection/useConnection";
import { isRegularWidth } from "../lib/layout";
import type { SavedMachine } from "../lib/machines";
import { buildSidebar, findWorkspace, type WorkspaceModel } from "../lib/sidebar-model";
import {
    activeTabFor,
    defaultProjectIdForSelection,
    INITIAL_WORKSPACE_SELECTION,
    reduceSelection,
} from "../lib/workspace-selection";
import { NewSessionSheet } from "../session/NewSessionSheet";
import { NewTaskSheet } from "../sidebar/NewTaskSheet";
import { SidebarScreen } from "../sidebar/SidebarScreen";
import { useTheme } from "../theme/useTheme";
import { WorkspacePane } from "../workspace/WorkspacePane";
import { workspaceTarget } from "./workspace-target";

const SIDEBAR_SPLIT_WIDTH = 360;

/**
 * Owns workspace selection and renders either the compact iPhone sidebar or the 360 pt
 * two-pane split layout on regular widths (≥ 700 pt). Keeping selection here preserves it
 * across iPad rotation and Split View transitions.
 */
export function HomeSplit(props: {
    machine: SavedMachine;
    onMachines: () => void;
    onArchived: () => void;
    onOpenSession: (sessionId: string) => void;
}): ReactElement {
    const theme = useTheme();
    const { width } = useWindowDimensions();
    const regular = isRegularWidth(width);
    const { refreshArchived, setTaskWorkspaceOpen } = useConnection();

    const projects = useMobileStore((s) => s.projects);
    const tasks = useMobileStore((s) => s.tasks);
    const archivedTasks = useMobileStore((s) => s.archivedTasks);
    const changeStats = useMobileStore((s) => s.changeStats);
    const sessionStatuses = useMobileStore((s) => s.sessionStatuses);
    const pendingCountsBySession = useMobileStore((s) => s.pendingCountsBySession);
    const pendingKindBySession = useMobileStore((s) => s.pendingKindBySession);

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
            }),
        [
            projects,
            tasks,
            archivedTasks,
            changeStats,
            sessionStatuses,
            pendingCountsBySession,
            pendingKindBySession,
        ],
    );

    const [selection, dispatch] = useReducer(reduceSelection, INITIAL_WORKSPACE_SELECTION);
    const [newTaskOpen, setNewTaskOpen] = useState(false);
    /** An alert tap closed New Task: a submitted task finishes in the background. */
    const [newTaskKeepRunning, setNewTaskKeepRunning] = useState(false);
    /** New Task's create request is in flight: an alert tap leaves the sheet open for its reply. */
    const newTaskCreatingRef = useRef(false);
    const handleNewTaskCreating = useCallback((creating: boolean) => {
        newTaskCreatingRef.current = creating;
    }, []);
    const [newSessionWorkspace, setNewSessionWorkspace] = useState<WorkspaceModel | null>(null);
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
    const selectedIdRef = useRef(selection.selectedId);

    const requestReveal = useCallback((workspaceId: string) => {
        revealSeqRef.current += 1;
        setRevealRequest({ workspaceId, seq: revealSeqRef.current });
    }, []);

    useEffect(() => {
        selectedIdRef.current = selection.selectedId;
    }, [selection.selectedId]);

    useEffect(() => {
        sectionsRef.current = sections;
        dispatch({ type: "prune", sections });
    }, [sections]);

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
        () => (regular ? findWorkspace(sections, selection.selectedId) : null),
        [regular, sections, selection.selectedId],
    );

    const defaultProjectId = useMemo(
        () => defaultProjectIdForSelection(sections, selection, regular),
        [sections, selection, regular],
    );

    const visibleTaskId = useMemo(() => {
        const activeId = regular ? selection.selectedId : selection.expandedId;
        const entry = findWorkspace(sections, activeId);
        if (!entry || entry.workspace.kind !== "task") return null;
        if (!regular && selection.foldedProjects.includes(entry.workspace.projectId)) return null;
        return entry.workspace.id;
    }, [sections, selection, regular]);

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

    // An alert tap: show its workspace (expanded on the iPhone, selected with its tab on two
    // panes). The iPhone opens a session itself through `openSession`.
    const targetVersion = useSyncExternalStore(workspaceTarget.subscribe, workspaceTarget.version);
    useEffect(() => {
        const target = workspaceTarget.take();
        if (!target) return;
        // A sheet would cover what the tap opens.
        if (!newTaskCreatingRef.current) {
            setNewTaskKeepRunning(true);
            setNewTaskOpen(false);
        }
        setNewSessionWorkspace(null);
        if (!target.reveal) return;
        const entry = findWorkspace(sectionsRef.current, target.workspaceId);
        if (!entry) return;
        const { workspace } = entry;
        dispatch({ type: "unfold", projectId: workspace.projectId });
        requestReveal(workspace.id);
        if (!regular) {
            dispatch({ type: "expand", workspaceId: workspace.id });
            return;
        }
        dispatch({ type: "select", workspaceId: workspace.id });
        if (target.sessionId === null) return;
        dispatch({ type: "select-tab", workspaceId: workspace.id, sessionId: target.sessionId });
        setPaneFocus(
            target.requestId === null
                ? null
                : { sessionId: target.sessionId, requestId: target.requestId },
        );
    }, [targetVersion, regular, requestReveal]);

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

    const handleNewSession = useCallback((workspace: WorkspaceModel) => {
        setNewSessionWorkspace(workspace);
    }, []);

    const handleSessionCreated = useCallback(
        (sessionId: string) => {
            const workspace = newSessionWorkspace;
            if (!workspace) return;
            if (regular) {
                dispatch({ type: "select", workspaceId: workspace.id });
                dispatch({ type: "select-tab", workspaceId: workspace.id, sessionId });
                return;
            }
            props.onOpenSession(sessionId);
        },
        [newSessionWorkspace, regular, props],
    );

    const handleTaskOpened = useCallback(
        (taskId: string, sessionId?: string) => {
            const task = useMobileStore.getState().tasks.find((t) => t.id === taskId);
            if (task?.projectId) {
                dispatch({ type: "unfold", projectId: task.projectId });
            }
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
        [regular, requestReveal, props],
    );

    const handleRevealHandled = useCallback((seq: number) => {
        setRevealRequest((prev) => (prev?.seq === seq ? null : prev));
    }, []);

    const sidebar = (
        <SidebarScreen
            machine={props.machine}
            sections={sections}
            selection={selection}
            mode={regular ? "split" : "compact"}
            revealRequest={revealRequest}
            onRevealHandled={handleRevealHandled}
            onMachines={props.onMachines}
            onNewTask={() => {
                setNewTaskKeepRunning(false);
                setNewTaskOpen(true);
            }}
            onArchived={props.onArchived}
            onToggleFold={handleToggleFold}
            onPressWorkspace={handlePressWorkspace}
            onOpenSession={(_workspace, pill) => props.onOpenSession(pill.sessionId)}
            onNewSession={handleNewSession}
        />
    );

    return (
        <SafeAreaView
            edges={["top", "left", "right"]}
            style={[styles.root, { backgroundColor: theme.background }]}>
            <View style={regular ? styles.split : styles.root}>
                <View
                    style={
                        regular ? [styles.side, { borderRightColor: theme.hairline }] : styles.root
                    }>
                    {sidebar}
                </View>
                {regular ? (
                    <View style={styles.main}>
                        <WorkspacePane
                            workspace={selectedEntry?.workspace ?? null}
                            projectName={selectedEntry?.projectName ?? ""}
                            activeSessionId={activeSessionId}
                            focusRequestId={
                                paneFocus !== null && paneFocus.sessionId === activeSessionId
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
                                if (selectedEntry) handleNewSession(selectedEntry.workspace);
                            }}
                        />
                    </View>
                ) : null}
            </View>

            <NewSessionSheet
                workspace={newSessionWorkspace}
                onClose={() => setNewSessionWorkspace(null)}
                onCreated={handleSessionCreated}
            />
            <NewTaskSheet
                open={newTaskOpen}
                keepRunningOnClose={newTaskKeepRunning}
                onCreatingChange={handleNewTaskCreating}
                defaultProjectId={defaultProjectId}
                onClose={() => setNewTaskOpen(false)}
                onOpened={handleTaskOpened}
            />
        </SafeAreaView>
    );
}

const styles = StyleSheet.create({
    root: { flex: 1 },
    split: { flex: 1, flexDirection: "row" },
    side: {
        width: SIDEBAR_SPLIT_WIDTH,
        borderRightWidth: StyleSheet.hairlineWidth,
    },
    main: { flex: 1, minWidth: 0 },
});
