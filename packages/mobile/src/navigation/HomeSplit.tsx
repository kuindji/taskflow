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
    const { refreshArchived } = useConnection();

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
    const prevRegularRef = useRef(regular);
    const sectionsRef = useRef(sections);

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
    }, [regular]);

    const activeWorkspaceEntry = useMemo(
        () => findWorkspace(sections, regular ? selection.selectedId : selection.expandedId),
        [sections, regular, selection.selectedId, selection.expandedId],
    );

    const selectedEntry = useMemo(
        () => (regular ? findWorkspace(sections, selection.selectedId) : null),
        [regular, sections, selection.selectedId],
    );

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
                if (workspace.kind === "task") refreshArchived();
                return;
            }
            const willExpand = selection.expandedId !== workspace.id;
            dispatch({ type: "toggle-expand", workspaceId: workspace.id });
            if (willExpand && workspace.kind === "task") refreshArchived();
        },
        [regular, selection.expandedId, refreshArchived],
    );

    const handleNewSession = useCallback((workspace: WorkspaceModel) => {
        Alert.alert(
            "New session",
            `Starting a new session in "${workspace.title}" arrives in the next section.`,
        );
    }, []);

    const handleTaskOpened = useCallback(
        (taskId: string, sessionId?: string) => {
            refreshArchived();
            const task = useMobileStore.getState().tasks.find((t) => t.id === taskId);
            if (task?.projectId) {
                dispatch({ type: "unfold", projectId: task.projectId });
            }
            setRevealRequest((prev) => ({ workspaceId: taskId, seq: (prev?.seq ?? 0) + 1 }));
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
        [regular, refreshArchived, props],
    );

    const sidebar = (
        <SidebarScreen
            machine={props.machine}
            sections={sections}
            selection={selection}
            mode={regular ? "split" : "compact"}
            revealRequest={revealRequest}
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
            {regular ? (
                <View style={styles.split}>
                    <View style={[styles.side, { borderRightColor: theme.hairline }]}>
                        {sidebar}
                    </View>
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
                </View>
            ) : (
                sidebar
            )}

            <NewTaskSheet
                open={newTaskOpen}
                defaultProjectId={activeWorkspaceEntry?.workspace.projectId}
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
