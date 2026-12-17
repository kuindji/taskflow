import { useMobileStore } from "@taskflow/mobile-core";
import {
    useCallback,
    useEffect,
    useMemo,
    useReducer,
    useRef,
    useState,
    type ReactElement,
} from "react";
import { Alert, StyleSheet, useWindowDimensions, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

import { useConnection } from "../connection/useConnection";
import { isRegularWidth } from "../lib/layout";
import type { SavedMachine } from "../lib/machines";
import {
    buildSidebar,
    type PillModel,
    type ProjectSection,
    type WorkspaceModel,
} from "../lib/sidebar-model";
import {
    activeTabFor,
    defaultProjectIdForSelection,
    INITIAL_WORKSPACE_SELECTION,
    reduceSelection,
} from "../lib/workspace-selection";
import { NewTaskSheet } from "../sidebar/NewTaskSheet";
import { SidebarScreen } from "../sidebar/SidebarScreen";
import { useTheme } from "../theme/useTheme";
import { WorkspacePane } from "../workspace/WorkspacePane";

const SIDEBAR_SPLIT_WIDTH = 360;

function findWorkspace(
    sections: readonly ProjectSection[],
    workspaceId: string | null,
): { workspace: WorkspaceModel; projectName: string } | null {
    if (!workspaceId) return null;
    for (const section of sections) {
        if (section.workspace.id === workspaceId) {
            return { workspace: section.workspace, projectName: section.name };
        }
        for (const task of section.tasks) {
            if (task.id === workspaceId) {
                return { workspace: task, projectName: section.name };
            }
        }
    }
    return null;
}

/**
 * Owns workspace selection and renders either the compact iPhone sidebar or the 360 pt
 * two-pane split layout on regular widths (≥ 700 pt). Keeping selection here preserves it
 * across iPad rotation and Split View transitions.
 */
export function HomeSplit(props: {
    machine: SavedMachine;
    onMachines: () => void;
    onArchived: () => void;
    onOpenSession: (workspace: WorkspaceModel, pill: PillModel) => void;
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
    const [revealRequest, setRevealRequest] = useState<{ workspaceId: string; seq: number } | null>(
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

    const handleToggleFold = useCallback((projectId: string) => {
        dispatch({ type: "toggle-fold", projectId });
    }, []);

    const handlePressWorkspace = useCallback(
        (workspace: WorkspaceModel) => {
            if (regular) {
                dispatch({ type: "select", workspaceId: workspace.id });
                return;
            }
            dispatch({ type: "toggle-expand", workspaceId: workspace.id });
        },
        [regular],
    );

    const handleNewSession = useCallback((workspace: WorkspaceModel) => {
        Alert.alert(
            "New session",
            `Starting a new session in "${workspace.title}" arrives in the next section.`,
        );
    }, []);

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
            if (sessionId) {
                const ref = task?.sessions.find((s) => s.id === sessionId);
                const title = task?.title.trim() || task?.description.trim() || "New task";
                props.onOpenSession(
                    {
                        id: taskId,
                        kind: "task",
                        projectId: task?.projectId ?? "",
                        taskId,
                        title,
                        description: "",
                        git: null,
                        recovery: null,
                        pills: [],
                        pinnedSeparatorBefore: false,
                    },
                    {
                        sessionId,
                        type: ref?.type ?? "claude",
                        label: ref?.label ?? "Session",
                        mode: ref?.mode === "cli" ? "cli" : "sdk",
                        state: ref?.state ?? "live",
                        status: "initializing",
                        pending: 0,
                        pendingKind: null,
                    },
                );
            }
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
            onNewTask={() => setNewTaskOpen(true)}
            onArchived={props.onArchived}
            onToggleFold={handleToggleFold}
            onPressWorkspace={handlePressWorkspace}
            onOpenSession={props.onOpenSession}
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
                            machineLabel={props.machine.label}
                            onSelectTab={(sessionId) => {
                                if (!selectedEntry) return;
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

            <NewTaskSheet
                open={newTaskOpen}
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
