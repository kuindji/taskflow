import type { ReactElement } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";

import {
    workspaceAccessibilityLabel,
    type PillModel,
    type WorkspaceModel,
} from "../lib/sidebar-model";
import { useTheme } from "../theme/useTheme";
import { TYPE } from "../ui/type";
import { AgentPill } from "./AgentPill";
import { ExpandedWorkspace } from "./ExpandedWorkspace";
import { GitBadge } from "./GitBadge";

/**
 * Task card mirroring desktop `TaskCard`:
 * left edge aligns with the project name (32 pt margin + 12 pt padding = 44 pt).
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
            <View style={[styles.card, active && { backgroundColor: theme.selected }]}>
                <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={workspaceAccessibilityLabel(workspace)}
                    accessibilityState={{ expanded, selected }}
                    onPress={props.onPress}
                    style={styles.hit}>
                    <Text numberOfLines={2} style={[styles.title, { color: theme.foreground }]}>
                        {workspace.title}
                    </Text>
                    {showDescription ? (
                        <Text
                            numberOfLines={1}
                            style={[styles.description, { color: theme.mutedForeground }]}>
                            {workspace.description}
                        </Text>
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
        marginLeft: 44,
        marginRight: 20,
        marginVertical: 4,
    },
    // 32 pt margin + 12 pt padding = 44 pt left edge aligned with project name.
    card: {
        marginLeft: 32,
        marginRight: 8,
        marginBottom: 2,
        borderRadius: 12,
    },
    hit: {
        paddingHorizontal: 12,
        paddingTop: 9,
        paddingBottom: 10,
        borderRadius: 12,
    },
    title: { fontSize: TYPE.second, fontWeight: "500", lineHeight: 20 },
    description: { fontSize: TYPE.caption, marginTop: 2 },
    pills: {
        flexDirection: "row",
        flexWrap: "wrap",
        alignItems: "center",
        gap: 5,
        marginTop: 7,
    },
});
