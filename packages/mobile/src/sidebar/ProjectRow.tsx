import type { ReactElement } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";

import {
    workspaceAccessibilityLabel,
    type PillModel,
    type ProjectSection,
} from "../lib/sidebar-model";
import { FONT_CODE } from "../theme/ThemeProvider";
import { useTheme } from "../theme/useTheme";
import { ChevronIcon } from "../ui/Icons";
import { TYPE } from "../ui/type";
import { AgentPill } from "./AgentPill";
import { ExpandedWorkspace } from "./ExpandedWorkspace";
import { GitBadge } from "./GitBadge";
import { StatusDot } from "./StatusDot";

const CHEVRON_HIT_SLOP = { top: 8, bottom: 8, left: 8, right: 8 };

/**
 * Project row mirroring desktop `ProjectGroup`:
 * chevron (28 pt column with 44 pt hitSlop) folds tasks; tapping anywhere else opens
 * the project workspace (expands on iPhone, selects on two panes).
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
}): ReactElement {
    const theme = useTheme();
    const { section, folded, expanded, selected } = props;
    const active = expanded || selected;
    const hasAnyPills =
        section.workspace.pills.length > 0 || section.tasks.some((t) => t.pills.length > 0);
    const hasRowPills = section.workspace.git !== null || section.workspace.pills.length > 0;
    const countLabel = `${section.taskCount} ${section.taskCount === 1 ? "task" : "tasks"}`;

    return (
        <View style={[styles.card, active && { backgroundColor: theme.selected }]}>
            <View style={styles.head}>
                <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={
                        folded ? `Show ${section.name} tasks` : `Hide ${section.name} tasks`
                    }
                    accessibilityState={{ expanded: !folded }}
                    hitSlop={CHEVRON_HIT_SLOP}
                    onPress={props.onToggleFold}
                    style={styles.chevronBtn}>
                    <ChevronIcon color={theme.foreground} size={8} rotated={!folded} />
                </Pressable>
                <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={workspaceAccessibilityLabel(section.workspace, countLabel)}
                    accessibilityState={{ expanded, selected }}
                    onPress={props.onPressWorkspace}
                    style={styles.hit}>
                    <View style={styles.line}>
                        {folded && hasAnyPills ? <StatusDot status={section.aggregate} /> : null}
                        <Text numberOfLines={1} style={[styles.name, { color: theme.foreground }]}>
                            {section.name}
                        </Text>
                        {section.branch ? (
                            <Text
                                numberOfLines={1}
                                style={[styles.branch, { color: theme.mutedForeground }]}>
                                ({section.branch})
                            </Text>
                        ) : null}
                        <Text style={[styles.count, { color: theme.mutedForeground }]}>
                            {countLabel}
                        </Text>
                    </View>
                    {hasRowPills ? (
                        <View style={styles.pills}>
                            {section.workspace.git ? (
                                <GitBadge git={section.workspace.git} />
                            ) : null}
                            {section.workspace.pills.map((pill) => (
                                <AgentPill key={pill.sessionId} pill={pill} />
                            ))}
                        </View>
                    ) : null}
                </Pressable>
            </View>
            {expanded ? (
                <ExpandedWorkspace
                    workspace={section.workspace}
                    onOpenSession={props.onOpenSession}
                    onNewSession={props.onNewSession}
                />
            ) : null}
        </View>
    );
}

const styles = StyleSheet.create({
    // 4 pt margin + 28 pt chevron = 32 pt left alignment shared with task titles.
    card: {
        marginLeft: 4,
        marginRight: 8,
        marginTop: 6,
        marginBottom: 2,
        borderRadius: 12,
    },
    head: { flexDirection: "row", alignItems: "flex-start" },
    chevronBtn: {
        width: 28,
        minHeight: 44,
        alignItems: "center",
        justifyContent: "center",
    },
    hit: {
        flex: 1,
        minWidth: 0,
        paddingTop: 12,
        paddingBottom: 10,
        paddingRight: 12,
    },
    line: { flexDirection: "row", alignItems: "center", gap: 6 },
    name: { fontSize: TYPE.second, fontWeight: "600", flexShrink: 1 },
    branch: { fontFamily: FONT_CODE, fontSize: TYPE.caption, flexShrink: 1 },
    count: { marginLeft: "auto", fontSize: TYPE.caption },
    pills: {
        flexDirection: "row",
        flexWrap: "wrap",
        alignItems: "center",
        gap: 5,
        marginTop: 6,
    },
});
