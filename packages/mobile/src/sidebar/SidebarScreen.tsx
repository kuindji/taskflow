import { LegendList, type LegendListRef } from "@legendapp/list/react-native";
import { useMobileStore } from "@taskflow/mobile-core";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactElement } from "react";
import { Pressable, RefreshControl, StyleSheet, View } from "react-native";

import { UnreachableNotice } from "../connection/UnreachableNotice";
import { useConnection } from "../connection/useConnection";
import { useSocketStatus } from "../connection/useSocketStatus";
import type { SavedMachine } from "../lib/machines";
import type { PillModel, PillStatus, ProjectSection, WorkspaceModel } from "../lib/sidebar-model";
import type { WorkspaceSelection } from "../lib/workspace-selection";
import { useTheme } from "../theme/useTheme";
import { AppText } from "../ui/AppText";
import { Button } from "../ui/Button";
import { AmbientGlow, GradientEdgeHeader } from "../ui/Chrome";
import { EnsureDropdownHost } from "../ui/Dropdown";
import type { DropdownOption } from "../ui/dropdown-context";
import { GlassMenuButton } from "../ui/GlassMenuButton";
import { GlassIconButton, GlassPillGroup } from "../ui/GlassSurface";
import { PenIcon } from "../ui/PenIcon";
import { RADIUS, SPACING } from "../ui/tokens";
import { TYPE } from "../ui/type";
import { ProjectRow } from "./ProjectRow";
import { StatusDot } from "./StatusDot";
import { TaskCard } from "./TaskCard";

type SidebarMenuAction = "new-task" | "archived-tasks" | "toggle-archived-projects";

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
    | { kind: "empty"; key: "empty" };

/**
 * The home sidebar: floating gradient header with machine switcher + glass actions,
 * pull-to-refresh, and flattened project/task LegendList.
 */
export function SidebarScreen(props: {
    machine: SavedMachine;
    sections: readonly ProjectSection[];
    selection: WorkspaceSelection;
    mode: "compact" | "split";
    revealRequest?: { workspaceId: string; seq: number } | null;
    onRevealHandled?: (seq: number) => void;
    showArchivedProjects?: boolean;
    archivedProjectCount?: number;
    canCreateTask?: boolean;
    onToggleArchivedProjects?: () => void;
    onMachines: () => void;
    onNewTask: () => void;
    onArchived: () => void;
    onToggleFold: (projectId: string) => void;
    onPressWorkspace: (workspace: WorkspaceModel) => void;
    onOpenSession: (workspace: WorkspaceModel, pill: PillModel) => void;
    onNewSession: (workspace: WorkspaceModel) => void;
}): ReactElement {
    const theme = useTheme();
    const { state, controller, transport, refreshArchived, reloadData } = useConnection();
    const loading = useMobileStore((s) => s.loading);
    const initialLoaded = useMobileStore((s) => s.initialLoaded);
    const loadError = useMobileStore((s) => s.loadError);
    const refreshTasks = useMobileStore((s) => s.refreshTasks);

    const [refreshing, setRefreshing] = useState(false);
    const [headerHeight, setHeaderHeight] = useState(0);
    const socketStatus = useSocketStatus();
    const listRef = useRef<LegendListRef | null>(null);
    const lastRevealSeqRef = useRef(0);

    const handleRefresh = useCallback(async () => {
        if (!transport) return;
        setRefreshing(true);
        try {
            if (loadError) {
                // The store records a failed load; a failed theme list keeps the last theme.
                await reloadData().catch(() => {});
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
        reloadData,
        refreshTasks,
        refreshArchived,
        props.mode,
        props.selection.selectedId,
        props.selection.expandedId,
    ]);

    const handleRetryLoad = useCallback(() => {
        if (!transport) return;
        // Through the connection, so the machine's theme comes with the data.
        reloadData().catch(() => {});
    }, [transport, reloadData]);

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
        return list;
    }, [props.sections, props.selection, props.mode, initialLoaded, loading, loadError]);

    const revealRequest = props.revealRequest;
    const onRevealHandled = props.onRevealHandled;
    useEffect(() => {
        if (!revealRequest || headerHeight <= 0 || lastRevealSeqRef.current === revealRequest.seq) {
            return;
        }
        const index = rows.findIndex((row) => row.key === revealRequest.workspaceId);
        if (index === -1) return;
        lastRevealSeqRef.current = revealRequest.seq;
        onRevealHandled?.(revealRequest.seq);
        void listRef.current
            ?.scrollToIndex({
                index,
                animated: true,
                viewPosition: 0,
                viewOffset: headerHeight + 8,
            })
            ?.catch(() => {});
    }, [revealRequest, headerHeight, onRevealHandled, rows]);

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
            ? "Connected, update available"
            : "Connected";

    const connectionDotStatus: PillStatus = isUnreachable
        ? "idle"
        : online
          ? "working"
          : "initializing";

    const renderItem = useCallback(
        ({ item }: { item: SidebarItem }): ReactElement => {
            if (item.kind === "project") {
                return (
                    <View style={isUnreachable ? styles.offline : undefined}>
                        <ProjectRow
                            section={item.section}
                            folded={item.folded}
                            expanded={item.expanded}
                            selected={item.selected}
                            onToggleFold={() => props.onToggleFold(item.section.projectId)}
                            onPressWorkspace={() => props.onPressWorkspace(item.section.workspace)}
                            onOpenSession={(pill) =>
                                props.onOpenSession(item.section.workspace, pill)
                            }
                            onNewSession={() => props.onNewSession(item.section.workspace)}
                        />
                    </View>
                );
            }
            if (item.kind === "task") {
                return (
                    <View style={isUnreachable ? styles.offline : undefined}>
                        <TaskCard
                            workspace={item.workspace}
                            expanded={item.expanded}
                            selected={item.selected}
                            onPress={() => props.onPressWorkspace(item.workspace)}
                            onOpenSession={(pill) => props.onOpenSession(item.workspace, pill)}
                            onNewSession={() => props.onNewSession(item.workspace)}
                        />
                    </View>
                );
            }
            return (
                <AppText style={[styles.empty, { color: theme.mutedForeground }]}>
                    No projects on {props.machine.label} yet. Add one on the Mac.
                </AppText>
            );
        },
        [isUnreachable, props, theme],
    );

    const archivedProjectCount = props.archivedProjectCount ?? 0;
    const showArchivedProjects = props.showArchivedProjects ?? false;
    const canCreateTask = props.canCreateTask ?? props.sections.length > 0;
    const menuOptions = useMemo<DropdownOption<SidebarMenuAction>[]>(() => {
        const list: DropdownOption<SidebarMenuAction>[] = [
            {
                value: "new-task",
                label: "New task",
                icon: "plus",
                iconColor: theme.accent,
                disabled: !transport || !canCreateTask,
            },
            {
                value: "archived-tasks",
                label: "Archived tasks",
                icon: "archive",
                dividerBefore: true,
            },
        ];
        if (props.onToggleArchivedProjects && (archivedProjectCount > 0 || showArchivedProjects)) {
            list.push({
                value: "toggle-archived-projects",
                label: showArchivedProjects ? "Hide archived projects" : "Show archived projects",
                icon: "archive",
                meta: archivedProjectCount > 0 ? String(archivedProjectCount) : undefined,
            });
        }
        return list;
    }, [
        theme.accent,
        transport,
        canCreateTask,
        props.onToggleArchivedProjects,
        archivedProjectCount,
        showArchivedProjects,
    ]);

    const handleMenuSelect = useCallback(
        (action: SidebarMenuAction) => {
            if (action === "new-task") props.onNewTask();
            else if (action === "archived-tasks") props.onArchived();
            else if (action === "toggle-archived-projects") props.onToggleArchivedProjects?.();
        },
        [props],
    );

    const listHeader =
        isUnreachable || loadError ? (
            <View>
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
                        style={[styles.loadErrorStrip, { backgroundColor: theme.destructiveTint }]}>
                        <AppText
                            weight="semibold"
                            style={[
                                styles.loadErrorTitle,
                                { color: theme.destructiveTintForeground },
                            ]}>
                            Couldn't load everything from {props.machine.label}.
                        </AppText>
                        <AppText
                            style={[
                                styles.loadErrorMsg,
                                { color: theme.destructiveTintForeground },
                            ]}>
                            {loadError}
                        </AppText>
                        <Button
                            variant="subtle"
                            size="sm"
                            label="Try again"
                            disabled={!transport}
                            onPress={handleRetryLoad}
                            style={styles.retryBtn}
                        />
                    </View>
                ) : null}
            </View>
        ) : null;

    return (
        <EnsureDropdownHost style={[styles.screen, { backgroundColor: theme.background }]}>
            <AmbientGlow />
            <LegendList
                ref={listRef}
                data={rows}
                extraData={isUnreachable}
                keyExtractor={(item) => item.key}
                renderItem={renderItem}
                estimatedItemSize={64}
                ListHeaderComponent={listHeader}
                contentContainerStyle={[styles.listContent, { paddingTop: headerHeight }]}
                showsVerticalScrollIndicator={false}
                refreshControl={
                    <RefreshControl
                        refreshing={refreshing}
                        onRefresh={() => void handleRefresh()}
                        progressViewOffset={headerHeight}
                        tintColor={theme.mutedForeground}
                    />
                }
            />
            <GradientEdgeHeader onMeasuredHeight={setHeaderHeight}>
                <View style={styles.head}>
                    <Pressable
                        accessibilityRole="button"
                        accessibilityLabel="Switch machine"
                        onPress={props.onMachines}
                        style={({ pressed }) => [styles.machineBtn, pressed && styles.pressed]}>
                        <View style={styles.titleRow}>
                            <AppText
                                weight="semibold"
                                numberOfLines={1}
                                style={[styles.title, { color: theme.foreground }]}>
                                {props.machine.label}
                            </AppText>
                            <PenIcon
                                name="chevron"
                                color={theme.mutedForeground}
                                size={14}
                                turn="down"
                            />
                        </View>
                        <View style={styles.lineRow}>
                            <StatusDot
                                status={connectionDotStatus}
                                interrupted={isUnreachable}
                                size={7}
                            />
                            <AppText
                                numberOfLines={1}
                                style={[styles.connLine, { color: theme.mutedForeground }]}>
                                {connectionLine}
                            </AppText>
                        </View>
                    </Pressable>
                    <GlassPillGroup>
                        <GlassIconButton
                            icon="monitor"
                            color={theme.foreground}
                            accessibilityLabel="Machines"
                            onPress={props.onMachines}
                        />
                        <GlassMenuButton
                            accessibilityLabel="More actions"
                            options={menuOptions}
                            onSelect={handleMenuSelect}
                        />
                    </GlassPillGroup>
                </View>
            </GradientEdgeHeader>
        </EnsureDropdownHost>
    );
}

const styles = StyleSheet.create({
    screen: { flex: 1 },
    head: {
        flexDirection: "row",
        alignItems: "center",
        gap: 10,
        paddingLeft: 18,
        paddingRight: 14,
        paddingTop: 8,
        paddingBottom: 10,
    },
    machineBtn: { flex: 1, minWidth: 0 },
    titleRow: {
        flexDirection: "row",
        alignItems: "center",
        gap: 6,
    },
    title: { fontSize: 23, lineHeight: 28, flexShrink: 1 },
    lineRow: { flexDirection: "row", alignItems: "center", gap: 6, marginTop: 3 },
    connLine: { fontSize: 12.5, lineHeight: 16, flexShrink: 1 },
    pressed: { opacity: 0.6 },
    loadErrorStrip: {
        marginHorizontal: SPACING.md,
        marginBottom: 12,
        padding: 14,
        borderRadius: RADIUS.md,
        gap: 4,
    },
    loadErrorTitle: { fontSize: TYPE.sm, lineHeight: 19 },
    loadErrorMsg: { fontSize: TYPE.xs, lineHeight: 17 },
    retryBtn: { marginTop: 6, alignSelf: "flex-start" },
    offline: { opacity: 0.45 },
    listContent: { paddingBottom: SPACING.xl },
    empty: {
        paddingHorizontal: SPACING.lg,
        paddingVertical: SPACING.xl,
        fontSize: TYPE.sm,
        lineHeight: 21,
        textAlign: "center",
    },
});
