import type { ReactElement } from "react";
import { Pressable, StyleSheet, View } from "react-native";

import {
    workspaceAccessibilityLabel,
    type PillModel,
    type WorkspaceModel,
} from "../lib/sidebar-model";
import { useTheme } from "../theme/useTheme";
import { AppText } from "../ui/AppText";
import { PenIcon } from "../ui/PenIcon";
import { RADIUS, SIDEBAR_RAIL } from "../ui/tokens";
import { AgentPill } from "./AgentPill";
import { ExpandedWorkspace } from "./ExpandedWorkspace";
import { GitBadge } from "./GitBadge";
import { swipeAccessibility } from "./swipe-context";
import { SwipeRow } from "./SwipeRow";

/**
 * Task card mirroring desktop `TaskCard`:
 * left edge aligns dead-flush with project names (32 pt margin + 12 pt padding = 44 pt).
 * Also the master workspace's row, which stands at the projects' level: its icon takes the place
 * of a project's chevron.
 */
export function TaskCard(props: {
    workspace: WorkspaceModel;
    expanded: boolean;
    selected: boolean;
    onPress: () => void;
    onOpenSession: (pill: PillModel) => void;
    onNewSession: () => void;
    /** Opens the task's chats from a swipe; not set where a panel has them. */
    onChats?: () => void;
}): ReactElement {
    const theme = useTheme();
    const { workspace, expanded, selected, onChats } = props;
    const active = expanded || selected;
    const isMaster = workspace.kind === "master";
    const titleColor = active ? theme.selectedForeground : theme.foreground;
    const showDescription =
        workspace.description.length > 0 && workspace.description !== workspace.title;
    // Expanded, the sessions have their own rows below.
    const pills = expanded ? [] : workspace.pills;
    const hasPills = workspace.git !== null || pills.length > 0;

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
                        accessibilityRole="button"
                        accessibilityLabel={workspaceAccessibilityLabel(workspace)}
                        accessibilityState={{ expanded, selected }}
                        {...swipeAccessibility("Chats", onChats)}
                        onPress={props.onPress}
                        style={[
                            styles.head,
                            !expanded && styles.headCollapsed,
                            isMaster && styles.masterHead,
                        ]}>
                        {isMaster ? (
                            <View style={styles.masterIcon}>
                                <PenIcon name="monitor" color={titleColor} size={15} />
                            </View>
                        ) : null}
                        <AppText
                            weight={isMaster ? "semibold" : "medium"}
                            numberOfLines={2}
                            style={[
                                styles.title,
                                isMaster && styles.masterTitle,
                                { color: titleColor },
                            ]}>
                            {workspace.title}
                        </AppText>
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
}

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
    },
    headCollapsed: { paddingBottom: 6 },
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
