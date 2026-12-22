import type { ReactElement } from "react";
import { Pressable, StyleSheet, View } from "react-native";

import {
    workspaceAccessibilityLabel,
    type PillModel,
    type WorkspaceModel,
} from "../lib/sidebar-model";
import { useTheme } from "../theme/useTheme";
import { AppText } from "../ui/AppText";
import { RADIUS, SIDEBAR_RAIL } from "../ui/tokens";
import { AgentPill } from "./AgentPill";
import { ExpandedWorkspace } from "./ExpandedWorkspace";
import { GitBadge } from "./GitBadge";

/**
 * Task card mirroring desktop `TaskCard`:
 * left edge aligns dead-flush with project names (32 pt margin + 12 pt padding = 44 pt).
 */
export function TaskCard(props: {
    workspace: WorkspaceModel;
    expanded: boolean;
    selected: boolean;
    onPress: () => void;
    onOpenSession: (pill: PillModel) => void;
    onNewSession: () => void;
}): ReactElement {
    const theme = useTheme();
    const { workspace, expanded, selected } = props;
    const active = expanded || selected;
    const showDescription =
        workspace.description.length > 0 && workspace.description !== workspace.title;
    const hasPills = workspace.git !== null || workspace.pills.length > 0;

    return (
        <View>
            {workspace.pinnedSeparatorBefore ? (
                <View style={[styles.separator, { backgroundColor: theme.hairline }]} />
            ) : null}
            <View
                style={[
                    styles.card,
                    expanded ? styles.cardExpanded : styles.cardCollapsed,
                    active && { backgroundColor: theme.selected },
                ]}>
                <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={workspaceAccessibilityLabel(workspace)}
                    accessibilityState={{ expanded, selected }}
                    hitSlop={{ top: 5, bottom: expanded ? 0 : 6, left: 12, right: 12 }}
                    onPress={props.onPress}>
                    <AppText
                        weight="medium"
                        numberOfLines={2}
                        style={[
                            styles.title,
                            { color: active ? theme.selectedForeground : theme.foreground },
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
                            {workspace.git ? <GitBadge git={workspace.git} /> : null}
                            {workspace.pills.map((pill) => (
                                <AgentPill key={pill.sessionId} pill={pill} />
                            ))}
                        </View>
                    ) : null}
                </Pressable>
                {expanded ? (
                    <ExpandedWorkspace
                        workspace={workspace}
                        onOpenSession={props.onOpenSession}
                        onNewSession={props.onNewSession}
                    />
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
        paddingLeft: SIDEBAR_RAIL.taskPadLeft,
        paddingRight: 12,
        paddingTop: 5,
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
