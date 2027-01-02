import { LegendList, type LegendListRef } from "@legendapp/list/react-native";
import { closedChatOwner, useMobileStore } from "@taskflow/mobile-core";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactElement } from "react";
import { RefreshControl, StyleSheet, View } from "react-native";

import { ConnectionNotices } from "../connection/ConnectionNotices";
import { useConnection } from "../connection/useConnection";
import { createSwipeGroup } from "../lib/swipe-row";
import {
    type PillModel,
    type ProjectSection,
    workspaceOwner,
    type WorkspaceModel,
} from "../lib/sidebar-model";
import type { WorkspaceSelection } from "../lib/workspace-selection";
import { useTabBarClearance } from "../navigation/tab-bar-clearance";
import { useTheme } from "../theme/useTheme";
import { AppText } from "../ui/AppText";
import { EnsureDropdownHost } from "../ui/Dropdown";
import { PageBackdrop } from "../ui/PageBackdrop";
import { SPACING } from "../ui/tokens";
import { TYPE } from "../ui/type";
import { HomeHeader, type HomeHeaderProps } from "./HomeHeader";
import { ProjectRow } from "./ProjectRow";
import { SwipeGroupContext } from "./swipe-context";
import { TaskCard } from "./TaskCard";
import { useHomeRefresh } from "./useHomeRefresh";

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
          /** A task, or the master workspace. */
          kind: "workspace";
          key: string;
          workspace: WorkspaceModel;
          expanded: boolean;
          selected: boolean;
      }
    | { kind: "empty"; key: "empty" };

function sameGit(a: WorkspaceModel["git"], b: WorkspaceModel["git"]): boolean {
    if (a === b) return true;
    if (!a || !b) return false;
    return (
        a.failed === b.failed &&
        a.branch === b.branch &&
        a.behind === b.behind &&
        a.additions === b.additions &&
        a.deletions === b.deletions
    );
}

function samePills(a: readonly PillModel[], b: readonly PillModel[]): boolean {
    if (a === b) return true;
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
        const pa = a[i];
        const pb = b[i];
        if (
            pa.sessionId !== pb.sessionId ||
            pa.type !== pb.type ||
            pa.label !== pb.label ||
            pa.mode !== pb.mode ||
            pa.state !== pb.state ||
            pa.status !== pb.status ||
            pa.pending !== pb.pending ||
            pa.pendingKind !== pb.pendingKind ||
            pa.attention?.reason !== pb.attention?.reason ||
            pa.attention?.since !== pb.attention?.since
        ) {
            return false;
        }
    }
    return true;
}

function sameWorkspace(a: WorkspaceModel, b: WorkspaceModel): boolean {
    if (a === b) return true;
    return (
        a.id === b.id &&
        a.kind === b.kind &&
        a.title === b.title &&
        a.description === b.description &&
        a.branch === b.branch &&
        a.canStart === b.canStart &&
        a.pinnedSeparatorBefore === b.pinnedSeparatorBefore &&
        a.collapsed === b.collapsed &&
        sameGit(a.git, b.git) &&
        samePills(a.pills, b.pills)
    );
}

function sameSidebarItem(a: SidebarItem, b: SidebarItem): boolean {
    if (a === b) return true;
    if (a.kind !== b.kind || a.key !== b.key) return false;
    if (a.kind === "empty" && b.kind === "empty") return true;
    if (a.kind === "workspace" && b.kind === "workspace") {
        return (
            a.expanded === b.expanded &&
            a.selected === b.selected &&
            sameWorkspace(a.workspace, b.workspace)
        );
    }
    if (a.kind === "project" && b.kind === "project") {
        const aHasTaskPills = a.section.tasks.some((t) => t.pills.length > 0);
        const bHasTaskPills = b.section.tasks.some((t) => t.pills.length > 0);
        return (
            a.folded === b.folded &&
            a.expanded === b.expanded &&
            a.selected === b.selected &&
            a.section.name === b.section.name &&
            a.section.branch === b.section.branch &&
            a.section.aggregate === b.section.aggregate &&
            aHasTaskPills === bHasTaskPills &&
            sameWorkspace(a.section.workspace, b.section.workspace)
        );
    }
    return false;
}

/**
 * The main screen's project view: floating header, pull-to-refresh, and flattened project/task
 * LegendList.
 */
export function SidebarScreen(props: {
    header: HomeHeaderProps;
    sections: readonly ProjectSection[];
    /** Listed first; null when it isn't. */
    master: WorkspaceModel | null;
    selection: WorkspaceSelection;
    mode: "compact" | "split";
    revealRequest?: { workspaceId: string; seq: number } | null;
    onRevealHandled?: (seq: number) => void;
    onToggleFold: (projectId: string) => void;
    onPressWorkspace: (workspace: WorkspaceModel) => void;
    onSetCollapsed: (workspace: WorkspaceModel, collapsed: boolean) => void;
    onOpenSession: (workspace: WorkspaceModel, pill: PillModel) => void;
    onNewSession: (workspace: WorkspaceModel) => void;
    /** Rows then reveal their chats on a swipe; not set where a panel has them. */
    onChats?: (workspace: WorkspaceModel) => void;
    /** False while another tab or screen covers it. */
    shown: boolean;
}): ReactElement {
    const theme = useTheme();
    const { state } = useConnection();
    const loading = useMobileStore((s) => s.loading);
    const initialLoaded = useMobileStore((s) => s.initialLoaded);
    const loadError = useMobileStore((s) => s.loadError);

    const [swipeGroup] = useState(createSwipeGroup);
    const { shown } = props;
    useEffect(() => {
        if (!shown) swipeGroup.close();
    }, [shown, swipeGroup]);

    const [headerHeight, setHeaderHeight] = useState(0);
    const tabBarClearance = useTabBarClearance();
    const listRef = useRef<LegendListRef | null>(null);
    const lastRevealSeqRef = useRef(0);

    const { refreshing, refresh } = useHomeRefresh(
        props.mode === "split" ? props.selection.selectedId : props.selection.expandedId,
    );

    const rows = useMemo<SidebarItem[]>(() => {
        const foldedSet = new Set(props.selection.foldedProjects);
        const list: SidebarItem[] = [];
        const addWorkspace = (workspace: WorkspaceModel) => {
            const { id } = workspace;
            list.push({
                kind: "workspace",
                key: id,
                workspace,
                expanded: props.mode === "compact" && props.selection.expandedId === id,
                selected: props.mode === "split" && props.selection.selectedId === id,
            });
        };
        if (props.master) addWorkspace(props.master);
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
                section.tasks.forEach(addWorkspace);
            }
        }
        if (props.sections.length === 0 && initialLoaded && !loading && !loadError) {
            list.push({ kind: "empty", key: "empty" });
        }
        return list;
    }, [
        props.sections,
        props.master,
        props.selection,
        props.mode,
        initialLoaded,
        loading,
        loadError,
    ]);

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
    const listExtraData = useMemo(() => ({ isUnreachable, theme }), [isUnreachable, theme]);
    const { onToggleFold, onPressWorkspace, onOpenSession, onNewSession, onChats, onSetCollapsed } =
        props;
    const machineLabel = props.header.machine.label;
    const keyExtractor = useCallback((item: SidebarItem) => item.key, []);
    const getItemType = useCallback((item: SidebarItem) => item.kind, []);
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
                            onToggleFold={() => onToggleFold(item.section.projectId)}
                            onPressWorkspace={() => onPressWorkspace(item.section.workspace)}
                            onOpenSession={(pill) => onOpenSession(item.section.workspace, pill)}
                            onNewSession={() => onNewSession(item.section.workspace)}
                            onChats={onChats && (() => onChats(item.section.workspace))}
                        />
                    </View>
                );
            }
            if (item.kind === "workspace") {
                const hasChats = closedChatOwner(workspaceOwner(item.workspace)) !== null;
                return (
                    <View style={isUnreachable ? styles.offline : undefined}>
                        <TaskCard
                            workspace={item.workspace}
                            expanded={item.expanded}
                            selected={item.selected}
                            onPress={() => onPressWorkspace(item.workspace)}
                            onOpenSession={(pill) => onOpenSession(item.workspace, pill)}
                            onNewSession={() => onNewSession(item.workspace)}
                            onChats={
                                onChats && hasChats ? () => onChats(item.workspace) : undefined
                            }
                            onSetCollapsed={
                                item.workspace.kind === "task"
                                    ? (collapsed) => onSetCollapsed(item.workspace, collapsed)
                                    : undefined
                            }
                        />
                    </View>
                );
            }
            return (
                <AppText style={[styles.empty, { color: theme.mutedForeground }]}>
                    No projects on {machineLabel} yet. Add one on the Mac.
                </AppText>
            );
        },
        [
            isUnreachable,
            machineLabel,
            onChats,
            onNewSession,
            onOpenSession,
            onPressWorkspace,
            onSetCollapsed,
            onToggleFold,
            theme.mutedForeground,
        ],
    );

    return (
        <EnsureDropdownHost style={[styles.screen, { backgroundColor: theme.background }]}>
            <SwipeGroupContext.Provider value={swipeGroup}>
                <View onTouchStart={swipeGroup.touched} style={styles.fill}>
                    <PageBackdrop />
                    {/* The list would keep its place as this padding grows, and open scrolled down. */}
                    {headerHeight > 0 && (
                        <LegendList
                            ref={listRef}
                            data={rows}
                            extraData={listExtraData}
                            keyExtractor={keyExtractor}
                            getItemType={getItemType}
                            itemsAreEqual={sameSidebarItem}
                            renderItem={renderItem}
                            estimatedItemSize={64}
                            ListHeaderComponent={ConnectionNotices}
                            contentContainerStyle={{
                                paddingTop: headerHeight,
                                paddingBottom: tabBarClearance + SPACING.xl,
                            }}
                            showsVerticalScrollIndicator={false}
                            onScrollBeginDrag={swipeGroup.close}
                            refreshControl={
                                <RefreshControl
                                    refreshing={refreshing}
                                    onRefresh={() => void refresh()}
                                    progressViewOffset={headerHeight}
                                    tintColor={theme.mutedForeground}
                                />
                            }
                        />
                    )}
                    <HomeHeader {...props.header} onMeasuredHeight={setHeaderHeight} />
                </View>
            </SwipeGroupContext.Provider>
        </EnsureDropdownHost>
    );
}

const styles = StyleSheet.create({
    screen: { flex: 1 },
    fill: { flex: 1 },
    offline: { opacity: 0.45 },
    empty: {
        paddingHorizontal: SPACING.lg,
        paddingVertical: SPACING.xl,
        fontSize: TYPE.sm,
        lineHeight: 21,
        textAlign: "center",
    },
});
