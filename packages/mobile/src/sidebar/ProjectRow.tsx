import type { ReactElement } from "react";
import { Pressable, StyleSheet, View } from "react-native";

import {
    projectAccessibilityLabel,
    projectGitBadgeMode,
    type PillModel,
    type ProjectSection,
} from "../lib/sidebar-model";
import { useTheme } from "../theme/useTheme";
import { AppText } from "../ui/AppText";
import { PenIcon } from "../ui/PenIcon";
import { SIDEBAR_RAIL } from "../ui/tokens";
import { AgentPill } from "./AgentPill";
import { ExpandedWorkspace } from "./ExpandedWorkspace";
import { GitBadge } from "./GitBadge";
import { StatusDot } from "./StatusDot";
import { swipeAccessibility } from "./swipe-context";
import { SwipeRow } from "./SwipeRow";

/**
 * Project row mirroring desktop `ProjectGroup`:
 * leading 38 pt chevron column (with folded status dot tucked inside it) keeps
 * project name, project pills, and expanded body pinned to exact x = 44 pt.
 */
export function ProjectRow(props: {
    section: ProjectSection;
    folded: boolean;
    expanded: boolean;
    selected: boolean;
    onToggleFold: () => void;
    onPressWorkspace: () => void;
    onOpenSession: (pill: PillModel) => void;
    onNewSession: () => void;
    /** Opens the project's closed chats from a swipe; not set where a panel has them. */
    onChats?: () => void;
}): ReactElement {
    const theme = useTheme();
    const { section, folded, expanded, selected, onChats } = props;
    const active = expanded || selected;
    const hasProjectPills = section.workspace.pills.length > 0;
    const hasAnyPills = hasProjectPills || section.tasks.some((t) => t.pills.length > 0);
    const showProjectGit = projectGitBadgeMode(section.workspace.git) !== "hidden";

    return (
        <View style={[styles.card, active && { backgroundColor: theme.selected }]}>
            <SwipeRow
                actionLabel="Chats"
                enabled={onChats !== undefined}
                onAction={() => onChats?.()}>
                <View style={styles.head}>
                    <Pressable
                        accessibilityRole="button"
                        accessibilityLabel={
                            folded ? `Show ${section.name} tasks` : `Hide ${section.name} tasks`
                        }
                        accessibilityState={{ expanded: !folded }}
                        hitSlop={hasProjectPills ? { top: 6, bottom: 6 } : { top: 5, bottom: 5 }}
                        onPress={props.onToggleFold}
                        style={[styles.chevronBtn, hasProjectPills && styles.chevronBtnWithPills]}>
                        <PenIcon
                            name="chevron"
                            color={active ? theme.selectedForeground : theme.foreground}
                            size={13}
                            turn={folded ? undefined : "down"}
                        />
                        {folded && hasAnyPills ? (
                            <View style={styles.foldedDot}>
                                <StatusDot status={section.aggregate} size={7} />
                            </View>
                        ) : null}
                    </Pressable>
                    <Pressable
                        accessibilityRole="button"
                        accessibilityLabel={projectAccessibilityLabel(section, folded)}
                        accessibilityState={{ expanded, selected }}
                        {...swipeAccessibility("Chats", onChats)}
                        hitSlop={hasProjectPills ? { top: 6, bottom: 2 } : { top: 5, bottom: 5 }}
                        onPress={props.onPressWorkspace}
                        style={[styles.hit, hasProjectPills && styles.hitWithPills]}>
                        <View style={styles.line}>
                            <AppText
                                weight="semibold"
                                numberOfLines={1}
                                style={[
                                    styles.name,
                                    { color: active ? theme.selectedForeground : theme.foreground },
                                ]}>
                                {section.name}
                            </AppText>
                            {section.branch ? (
                                <AppText
                                    mono
                                    numberOfLines={1}
                                    style={[styles.branch, { color: theme.mutedForeground }]}>
                                    ({section.branch})
                                </AppText>
                            ) : null}
                            {showProjectGit && section.workspace.git ? (
                                <View style={styles.gitWrap}>
                                    <GitBadge variant="project" git={section.workspace.git} />
                                </View>
                            ) : null}
                        </View>
                    </Pressable>
                </View>
                {section.workspace.pills.length > 0 ? (
                    <Pressable
                        accessibilityRole="button"
                        accessibilityLabel={projectAccessibilityLabel(section, folded)}
                        {...swipeAccessibility("Chats", onChats)}
                        onPress={props.onPressWorkspace}
                        style={styles.pills}>
                        {section.workspace.pills.map((pill) => (
                            <AgentPill key={pill.sessionId} pill={pill} />
                        ))}
                    </Pressable>
                ) : null}
            </SwipeRow>
            {expanded ? (
                <View style={styles.expandedBody}>
                    <ExpandedWorkspace
                        workspace={section.workspace}
                        onOpenSession={props.onOpenSession}
                        onNewSession={props.onNewSession}
                    />
                </View>
            ) : null}
        </View>
    );
}

const styles = StyleSheet.create({
    // 6 pt margin + 38 pt non-overlapping chevron column = 44 pt left rail.
    card: {
        marginHorizontal: SIDEBAR_RAIL.blockInset,
        marginTop: 0,
        marginBottom: 0,
        borderRadius: 14,
    },
    head: { flexDirection: "row", alignItems: "center" },
    chevronBtn: {
        width: SIDEBAR_RAIL.chevronWidth,
        // Lines the chevron up with the machine name above the list.
        paddingLeft: 9.5,
        paddingTop: 7,
        paddingBottom: 7,
        alignItems: "flex-start",
        justifyContent: "center",
    },
    chevronBtnWithPills: {
        paddingTop: 6,
        paddingBottom: 3,
    },
    foldedDot: {
        position: "absolute",
        right: 5,
    },
    hit: {
        flex: 1,
        minWidth: 0,
        justifyContent: "center",
        paddingTop: 7,
        paddingBottom: 7,
        paddingRight: 12,
    },
    hitWithPills: {
        paddingTop: 6,
        paddingBottom: 3,
    },
    line: { flexDirection: "row", alignItems: "center", gap: 6 },
    name: { fontSize: 14.5, lineHeight: 19, flexShrink: 1 },
    branch: { fontSize: 11.5, lineHeight: 16, flexShrink: 1 },
    gitWrap: { marginLeft: "auto", flexShrink: 0 },
    pills: {
        flexDirection: "row",
        flexWrap: "wrap",
        alignItems: "center",
        gap: 5,
        paddingLeft: SIDEBAR_RAIL.chevronWidth,
        paddingRight: 12,
        paddingBottom: 6,
    },
    expandedBody: {
        paddingLeft: SIDEBAR_RAIL.chevronWidth,
        paddingRight: 12,
        paddingBottom: 6,
    },
});
