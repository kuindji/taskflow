import { mixColors } from "@taskflow/shared";
import * as Haptics from "expo-haptics";
import { memo, useMemo, type ReactElement } from "react";
import { Pressable, StyleSheet, View } from "react-native";

import {
    workspaceAccessibilityLabel,
    type PillModel,
    type WorkspaceModel,
} from "../lib/sidebar-model";
import { useTheme } from "../theme/useTheme";
import { AppText } from "../ui/AppText";
import type { DropdownOption } from "../ui/dropdown-context";
import { PenIcon } from "../ui/PenIcon";
import { RADIUS, SIDEBAR_RAIL } from "../ui/tokens";
import { useActionMenu } from "../ui/use-action-menu";
import { AgentPill } from "./AgentPill";
import { ExpandedWorkspace } from "./ExpandedWorkspace";
import { GitBadge } from "./GitBadge";
import { StatusDot } from "./StatusDot";
import { rowAccessibility } from "./swipe-context";
import { SwipeRow } from "./SwipeRow";

/**
 * Task card mirroring desktop `TaskCard`:
 * left edge aligns dead-flush with project names (32 pt margin + 12 pt padding = 44 pt).
 * A collapsed task is one line: its title and a status dot per agent. A long press collapses or
 * expands it.
 * Also the master workspace's row, which stands at the projects' level: its icon takes the place
 * of a project's chevron.
 */
export const TaskCard = memo(function TaskCard(props: {
    workspace: WorkspaceModel;
    expanded: boolean;
    selected: boolean;
    onPress: () => void;
    onOpenSession: (pill: PillModel) => void;
    onNewSession: () => void;
    /** Opens the task's chats from a swipe; not set where a panel has them. */
    onChats?: () => void;
    /** Not set on a row that can't be collapsed. */
    onSetCollapsed?: (collapsed: boolean) => void;
}): ReactElement {
    const theme = useTheme();
    const { workspace, selected, onChats, onSetCollapsed } = props;
    const { collapsed } = workspace;
    const expanded = props.expanded && !collapsed;
    const active = expanded || selected;
    const isMaster = workspace.kind === "master";
    const titleColor = active
        ? theme.selectedForeground
        : collapsed
          ? mixColors(theme.foreground, theme.background, 0.68)
          : theme.foreground;
    const toggleLabel = collapsed ? "Expand task" : "Collapse task";
    const canCollapse = onSetCollapsed !== undefined;
    const options = useMemo<DropdownOption[]>(
        () => (canCollapse ? [{ value: "toggle", label: toggleLabel }] : []),
        [canCollapse, toggleLabel],
    );
    const toggleCollapsed = onSetCollapsed && (() => onSetCollapsed(!collapsed));
    const {
        ref: menuRef,
        isOpen: menuOpen,
        toggle: toggleMenu,
    } = useActionMenu({
        options,
        onSelect: () => toggleCollapsed?.(),
        align: "start",
    });
    const openMenu = () => {
        void Haptics.selectionAsync().catch(() => {});
        toggleMenu();
    };
    const showDescription =
        !collapsed && workspace.description.length > 0 && workspace.description !== workspace.title;
    // Expanded, the sessions have their own rows below.
    const pills = expanded ? [] : workspace.pills;
    const hasPills = !collapsed && (workspace.git !== null || pills.length > 0);

    return (
        <View>
            {workspace.pinnedSeparatorBefore ? (
                <View style={[styles.separator, { backgroundColor: theme.hairline }]} />
            ) : null}
            <View
                style={[
                    styles.card,
                    isMaster && styles.masterCard,
                    expanded ? styles.cardExpanded : styles.cardCollapsed,
                    active && { backgroundColor: theme.selected },
                ]}>
                <SwipeRow
                    actionLabel="Chats"
                    enabled={onChats !== undefined}
                    onAction={() => onChats?.()}>
                    <Pressable
                        ref={menuRef}
                        accessibilityRole="button"
                        accessibilityLabel={workspaceAccessibilityLabel(workspace)}
                        accessibilityState={{ expanded, selected }}
                        {...rowAccessibility(
                            { label: "Chats", run: onChats },
                            { label: toggleLabel, run: toggleCollapsed },
                        )}
                        onPress={props.onPress}
                        onLongPress={canCollapse ? openMenu : undefined}
                        style={[
                            styles.head,
                            !expanded && styles.headCollapsed,
                            isMaster && styles.masterHead,
                            collapsed && styles.line,
                            menuOpen && !active && { backgroundColor: theme.selected },
                        ]}>
                        {isMaster ? (
                            <View style={styles.masterIcon}>
                                <PenIcon name="monitor" color={titleColor} size={15} />
                            </View>
                        ) : null}
                        <AppText
                            weight={isMaster ? "semibold" : collapsed ? "regular" : "medium"}
                            numberOfLines={collapsed ? 1 : 2}
                            style={[
                                styles.title,
                                isMaster && styles.masterTitle,
                                collapsed && styles.lineTitle,
                                { color: titleColor },
                            ]}>
                            {workspace.title}
                        </AppText>
                        {collapsed && workspace.git?.failed ? (
                            <GitBadge git={workspace.git} />
                        ) : null}
                        {collapsed && pills.length > 0 ? (
                            <View style={styles.dots}>
                                {pills.map((pill) => (
                                    <StatusDot
                                        key={pill.sessionId}
                                        status={pill.status}
                                        interrupted={pill.state === "interrupted"}
                                    />
                                ))}
                            </View>
                        ) : null}
                        {showDescription ? (
                            <AppText
                                numberOfLines={1}
                                style={[styles.description, { color: theme.mutedForeground }]}>
                                {workspace.description}
                            </AppText>
                        ) : null}
                        {hasPills ? (
                            <View style={styles.pills}>
                                {workspace.git ? (
                                    <GitBadge git={workspace.git} showBranch={expanded} />
                                ) : null}
                                {pills.map((pill) => (
                                    <AgentPill key={pill.sessionId} pill={pill} />
                                ))}
                            </View>
                        ) : null}
                    </Pressable>
                </SwipeRow>
                {expanded ? (
                    <View style={[styles.expandedBody, isMaster && styles.masterBody]}>
                        <ExpandedWorkspace
                            workspace={workspace}
                            onOpenSession={props.onOpenSession}
                            onNewSession={props.onNewSession}
                        />
                    </View>
                ) : null}
            </View>
        </View>
    );
});

const styles = StyleSheet.create({
    separator: {
        height: StyleSheet.hairlineWidth,
        marginLeft: SIDEBAR_RAIL.contentX,
        marginRight: 22,
        marginVertical: 4,
    },
    // 32 pt margin + 12 pt padding = 44 pt left edge aligned with project names.
    card: {
        marginLeft: SIDEBAR_RAIL.taskInset,
        marginRight: SIDEBAR_RAIL.blockInset,
        marginBottom: 2,
    },
    // 6 pt margin + 38 pt column = the same 44 pt.
    masterCard: { marginLeft: SIDEBAR_RAIL.blockInset },
    masterHead: { paddingLeft: SIDEBAR_RAIL.chevronWidth, paddingTop: 7 },
    masterBody: { paddingLeft: SIDEBAR_RAIL.chevronWidth },
    masterIcon: { position: "absolute", left: 9.5, top: 10 },
    // A project name's size.
    masterTitle: { fontSize: 16, lineHeight: 21 },
    head: {
        paddingLeft: SIDEBAR_RAIL.taskPadLeft,
        paddingRight: 12,
        paddingTop: 5,
        borderRadius: 14,
    },
    headCollapsed: { paddingBottom: 6 },
    line: {
        flexDirection: "row",
        alignItems: "center",
        gap: 8,
        paddingTop: 7,
        paddingBottom: 7,
    },
    lineTitle: { flex: 1 },
    dots: { flexDirection: "row", alignItems: "center", gap: 4 },
    expandedBody: {
        paddingLeft: SIDEBAR_RAIL.taskPadLeft,
        paddingRight: 12,
        paddingTop: 8,
        paddingBottom: 6,
    },
    cardCollapsed: { borderRadius: 14 },
    cardExpanded: { borderRadius: RADIUS.md },
    title: { fontSize: 14.5, lineHeight: 19 },
    description: { fontSize: 12, lineHeight: 16, marginTop: 1 },
    pills: {
        flexDirection: "row",
        flexWrap: "wrap",
        alignItems: "center",
        gap: 5,
        marginTop: 3,
    },
});
