import { LegendList, type LegendListRef } from "@legendapp/list/react-native";
import { useMobileStore, type MobileConnectionStatus } from "@taskflow/mobile-core";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactElement } from "react";
import { Pressable, RefreshControl, StyleSheet, Text, View } from "react-native";

import { UnreachableNotice } from "../connection/UnreachableNotice";
import { useConnection } from "../connection/useConnection";
import type { SavedMachine } from "../lib/machines";
import type { PillModel, ProjectSection, WorkspaceModel } from "../lib/sidebar-model";
import type { WorkspaceSelection } from "../lib/workspace-selection";
import { useTheme } from "../theme/useTheme";
import { Button } from "../ui/Button";
import { ChevronIcon, MachinesIcon, PlusIcon } from "../ui/Icons";
import { TYPE } from "../ui/type";
import { ProjectRow } from "./ProjectRow";
import { TaskCard } from "./TaskCard";

type SidebarItem =
    | {
          kind: "project";
          key: string;
          section: ProjectSection;
          folded: boolean;
          expanded: boolean;
          selected: boolean;
      }
    | {
          kind: "task";
          key: string;
          workspace: WorkspaceModel;
          expanded: boolean;
          selected: boolean;
      }
    | { kind: "empty"; key: "empty" }
    | { kind: "archived"; key: "archived" };

/**
 * The home sidebar: machine title (tap -> Machines), connection line, `+` New task,
 * pull-to-refresh, flattened project/task LegendList, and Archived row at the end.
 */
export function SidebarScreen(props: {
    machine: SavedMachine;
    sections: readonly ProjectSection[];
    selection: WorkspaceSelection;
    mode: "compact" | "split";
    revealRequest?: { workspaceId: string; seq: number } | null;
    onRevealHandled?: (seq: number) => void;
    onMachines: () => void;
    onNewTask: () => void;
    onArchived: () => void;
    onToggleFold: (projectId: string) => void;
    onPressWorkspace: (workspace: WorkspaceModel) => void;
    onOpenSession: (workspace: WorkspaceModel, pill: PillModel) => void;
    onNewSession: (workspace: WorkspaceModel) => void;
}): ReactElement {
    const theme = useTheme();
    const { state, controller, transport, refreshArchived } = useConnection();
    const loading = useMobileStore((s) => s.loading);
    const initialLoaded = useMobileStore((s) => s.initialLoaded);
    const loadError = useMobileStore((s) => s.loadError);
    const refreshTasks = useMobileStore((s) => s.refreshTasks);
    const loadInitialData = useMobileStore((s) => s.loadInitialData);

    const [refreshing, setRefreshing] = useState(false);
    const [socketStatus, setSocketStatus] = useState<MobileConnectionStatus | null>(null);
    const listRef = useRef<LegendListRef | null>(null);
    const lastRevealSeqRef = useRef(0);

    const connectedClient = state.kind === "connected" ? state.client : null;
    useEffect(() => {
        if (!connectedClient) {
            setSocketStatus(null);
            return;
        }
        setSocketStatus(connectedClient.getStatus());
        return connectedClient.onStatusChange(setSocketStatus);
    }, [connectedClient]);

    const handleRefresh = useCallback(async () => {
        if (!transport) return;
        setRefreshing(true);
        try {
            if (loadError) {
                await loadInitialData(transport);
            } else {
                await refreshTasks(transport);
                const openId =
                    props.mode === "split"
                        ? props.selection.selectedId
                        : props.selection.expandedId;
                if (openId && !openId.startsWith("project:")) {
                    await refreshArchived();
                }
            }
        } finally {
            setRefreshing(false);
        }
    }, [
        transport,
        loadError,
        loadInitialData,
        refreshTasks,
        refreshArchived,
        props.mode,
        props.selection.selectedId,
        props.selection.expandedId,
    ]);

    const handleRetryLoad = useCallback(() => {
        if (!transport) return;
        void loadInitialData(transport);
    }, [transport, loadInitialData]);

    const rows = useMemo<SidebarItem[]>(() => {
        const foldedSet = new Set(props.selection.foldedProjects);
        const list: SidebarItem[] = [];
        for (const section of props.sections) {
            const folded = foldedSet.has(section.projectId);
            const wsId = section.workspace.id;
            list.push({
                kind: "project",
                key: wsId,
                section,
                folded,
                expanded: props.mode === "compact" && props.selection.expandedId === wsId,
                selected: props.mode === "split" && props.selection.selectedId === wsId,
            });
            if (!folded) {
                for (const task of section.tasks) {
                    list.push({
                        kind: "task",
                        key: task.id,
                        workspace: task,
                        expanded:
                            props.mode === "compact" && props.selection.expandedId === task.id,
                        selected: props.mode === "split" && props.selection.selectedId === task.id,
                    });
                }
            }
        }
        if (list.length === 0 && initialLoaded && !loading && !loadError) {
            list.push({ kind: "empty", key: "empty" });
        }
        list.push({ kind: "archived", key: "archived" });
        return list;
    }, [props.sections, props.selection, props.mode, initialLoaded, loading, loadError]);

    const revealRequest = props.revealRequest;
    const onRevealHandled = props.onRevealHandled;
    useEffect(() => {
        if (!revealRequest || lastRevealSeqRef.current === revealRequest.seq) return;
        const index = rows.findIndex((row) => row.key === revealRequest.workspaceId);
        if (index === -1) return;
        lastRevealSeqRef.current = revealRequest.seq;
        onRevealHandled?.(revealRequest.seq);
        void listRef.current
            ?.scrollToIndex({ index, animated: true, viewPosition: 0.2 })
            ?.catch(() => {});
    }, [revealRequest, onRevealHandled, rows]);

    const isUnreachable = state.kind === "unreachable";
    const isReconnecting =
        state.kind === "connecting" ||
        (state.kind === "connected" && socketStatus !== null && socketStatus !== "connected");
    const online = state.kind === "connected" && !isReconnecting;

    const connectionLine = isUnreachable
        ? "Can't reach this machine"
        : isReconnecting
          ? "Reconnecting…"
          : state.kind === "connected" && state.updateSuggested
            ? "Connected · update available"
            : "Connected";

    const dotColor = isUnreachable
        ? theme.destructive
        : online
          ? theme.success
          : theme.mutedForeground;

    const renderItem = useCallback(
        ({ item }: { item: SidebarItem }): ReactElement => {
            if (item.kind === "project") {
                return (
                    <ProjectRow
                        section={item.section}
                        folded={item.folded}
                        expanded={item.expanded}
                        selected={item.selected}
                        onToggleFold={() => props.onToggleFold(item.section.projectId)}
                        onPressWorkspace={() => props.onPressWorkspace(item.section.workspace)}
                        onOpenSession={(pill) => props.onOpenSession(item.section.workspace, pill)}
                        onNewSession={() => props.onNewSession(item.section.workspace)}
                    />
                );
            }
            if (item.kind === "task") {
                return (
                    <TaskCard
                        workspace={item.workspace}
                        expanded={item.expanded}
                        selected={item.selected}
                        onPress={() => props.onPressWorkspace(item.workspace)}
                        onOpenSession={(pill) => props.onOpenSession(item.workspace, pill)}
                        onNewSession={() => props.onNewSession(item.workspace)}
                    />
                );
            }
            if (item.kind === "empty") {
                return (
                    <Text style={[styles.empty, { color: theme.mutedForeground }]}>
                        No projects on {props.machine.label} yet. Add one on the Mac.
                    </Text>
                );
            }
            return (
                <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="Archived"
                    onPress={props.onArchived}
                    style={({ pressed }) => [
                        styles.archivedRow,
                        { borderTopColor: theme.hairline },
                        pressed && styles.pressed,
                    ]}>
                    <Text style={[styles.archivedText, { color: theme.mutedForeground }]}>
                        Archived
                    </Text>
                    <ChevronIcon color={theme.mutedForeground} size={7} />
                </Pressable>
            );
        },
        [props, theme],
    );

    return (
        <View style={[styles.screen, { backgroundColor: theme.background }]}>
            <View style={styles.head}>
                <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="Switch machine"
                    onPress={props.onMachines}
                    style={styles.machineBtn}>
                    <Text numberOfLines={1} style={[styles.title, { color: theme.foreground }]}>
                        {props.machine.label}
                    </Text>
                    <View style={styles.lineRow}>
                        <View style={[styles.connDot, { backgroundColor: dotColor }]} />
                        <Text
                            numberOfLines={1}
                            style={[styles.connLine, { color: theme.mutedForeground }]}>
                            {connectionLine}
                        </Text>
                    </View>
                </Pressable>
                <View style={styles.headActions}>
                    <Pressable
                        accessibilityRole="button"
                        accessibilityLabel="New task"
                        disabled={!transport || props.sections.length === 0}
                        onPress={props.onNewTask}
                        style={({ pressed }) => [
                            styles.iconBtn,
                            (!transport || props.sections.length === 0) && styles.disabledIcon,
                            pressed && styles.pressed,
                        ]}>
                        <PlusIcon color={theme.accent} />
                    </Pressable>
                    <Pressable
                        accessibilityRole="button"
                        accessibilityLabel="Machines"
                        onPress={props.onMachines}
                        style={({ pressed }) => [styles.iconBtn, pressed && styles.pressed]}>
                        <MachinesIcon color={theme.accent} />
                    </Pressable>
                </View>
            </View>

            {isUnreachable ? (
                <UnreachableNotice
                    label={props.machine.label}
                    retrying={state.retrying}
                    onRetry={() => controller.retry()}
                />
            ) : null}

            {loadError ? (
                <View
                    accessibilityRole="alert"
                    style={[
                        styles.loadErrorStrip,
                        {
                            backgroundColor: theme.destructiveTint,
                            borderColor: theme.destructive,
                        },
                    ]}>
                    <Text style={[styles.loadErrorTitle, { color: theme.foreground }]}>
                        Couldn't load everything from {props.machine.label}.
                    </Text>
                    <Text style={[styles.loadErrorMsg, { color: theme.mutedForeground }]}>
                        {loadError}
                    </Text>
                    <Button
                        label="Try again"
                        disabled={!transport}
                        onPress={handleRetryLoad}
                        style={styles.retryBtn}
                    />
                </View>
            ) : null}

            <View style={[styles.listWrap, isUnreachable && styles.offline]}>
                <LegendList
                    ref={listRef}
                    data={rows}
                    keyExtractor={(item) => item.key}
                    renderItem={renderItem}
                    estimatedItemSize={68}
                    contentContainerStyle={styles.listContent}
                    refreshControl={
                        <RefreshControl
                            refreshing={refreshing}
                            onRefresh={() => void handleRefresh()}
                            tintColor={theme.mutedForeground}
                        />
                    }
                />
            </View>
        </View>
    );
}

const styles = StyleSheet.create({
    screen: { flex: 1 },
    head: {
        flexDirection: "row",
        alignItems: "flex-end",
        gap: 8,
        paddingLeft: 20,
        paddingRight: 12,
        paddingTop: 10,
        paddingBottom: 10,
    },
    machineBtn: { flex: 1, minWidth: 0 },
    title: { fontSize: TYPE.large, fontWeight: "800", lineHeight: 34 },
    lineRow: { flexDirection: "row", alignItems: "center", gap: 6, marginTop: 4 },
    connDot: { width: 8, height: 8, borderRadius: 4 },
    connLine: { fontSize: TYPE.caption, flexShrink: 1 },
    headActions: { flexDirection: "row", alignItems: "center", gap: 2 },
    iconBtn: {
        width: 44,
        height: 44,
        alignItems: "center",
        justifyContent: "center",
        borderRadius: 10,
    },
    disabledIcon: { opacity: 0.35 },
    pressed: { opacity: 0.6 },
    loadErrorStrip: {
        marginHorizontal: 16,
        marginBottom: 10,
        padding: 12,
        borderRadius: 14,
        borderWidth: StyleSheet.hairlineWidth,
        gap: 4,
    },
    loadErrorTitle: { fontSize: TYPE.second, fontWeight: "600" },
    loadErrorMsg: { fontSize: TYPE.caption },
    retryBtn: { marginTop: 6, alignSelf: "flex-start" },
    listWrap: { flex: 1 },
    offline: { opacity: 0.45 },
    listContent: { paddingBottom: 32 },
    empty: {
        paddingHorizontal: 24,
        paddingVertical: 32,
        fontSize: TYPE.second,
        lineHeight: 22,
        textAlign: "center",
    },
    archivedRow: {
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "space-between",
        marginTop: 16,
        marginHorizontal: 20,
        paddingTop: 14,
        paddingBottom: 14,
        borderTopWidth: StyleSheet.hairlineWidth,
        minHeight: 44,
    },
    archivedText: { fontSize: TYPE.second, fontWeight: "500" },
});
