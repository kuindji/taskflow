import type { ReactElement, ReactNode } from "react";
import { StyleSheet, View } from "react-native";

import type { WorkspaceModel } from "../lib/sidebar-model";
import { useTheme } from "../theme/useTheme";
import { AppText } from "../ui/AppText";
import { PenIcon } from "../ui/PenIcon";
import { RADIUS } from "../ui/tokens";

/** Two-pane workspace header mirroring desktop `TaskHeader`: title, borderless branch pill, project name. */
export function WorkspaceHeader(props: {
    workspace: WorkspaceModel;
    projectName: string;
    right?: ReactNode;
}): ReactElement {
    const theme = useTheme();
    const { workspace, projectName } = props;
    const { git } = workspace;
    const hasDiff = git !== null && (git.additions > 0 || git.deletions > 0);

    return (
        <View style={styles.header}>
            <AppText
                weight="semibold"
                numberOfLines={1}
                style={[styles.title, { color: theme.foreground }]}>
                {workspace.title}
            </AppText>
            {git ? (
                <View
                    style={[
                        styles.branchChip,
                        {
                            backgroundColor: git.failed
                                ? theme.destructiveTint
                                : theme.gitBadgeFill,
                        },
                    ]}>
                    <PenIcon
                        name="git-branch"
                        color={git.failed ? theme.ansiRed : theme.mutedForeground}
                        size={12}
                    />
                    {git.failed ? (
                        <AppText mono style={[styles.code, { color: theme.ansiRed }]}>
                            setup failed
                        </AppText>
                    ) : (
                        <>
                            {git.branch ? (
                                <AppText
                                    mono
                                    numberOfLines={1}
                                    style={[styles.branchName, { color: theme.foreground }]}>
                                    {git.branch}
                                </AppText>
                            ) : null}
                            {git.behind > 0 ? (
                                <AppText mono style={[styles.code, { color: theme.gitBehindText }]}>
                                    ↓{git.behind}
                                </AppText>
                            ) : null}
                            {hasDiff ? (
                                <>
                                    <AppText
                                        mono
                                        style={[styles.code, { color: theme.gitAddText }]}>
                                        +{git.additions}
                                    </AppText>
                                    <AppText
                                        mono
                                        style={[styles.code, { color: theme.gitDelText }]}>
                                        -{git.deletions}
                                    </AppText>
                                </>
                            ) : null}
                        </>
                    )}
                </View>
            ) : null}
            <View style={styles.spacer} />
            {workspace.kind === "task" ? (
                <AppText
                    numberOfLines={1}
                    style={[styles.project, { color: theme.mutedForeground }]}>
                    {projectName}
                </AppText>
            ) : null}
            {props.right ?? null}
        </View>
    );
}

const styles = StyleSheet.create({
    header: {
        flexDirection: "row",
        alignItems: "center",
        gap: 10,
        paddingHorizontal: 20,
        paddingTop: 10,
        paddingBottom: 8,
        minHeight: 46,
    },
    title: { fontSize: 19, lineHeight: 24, flexShrink: 1 },
    branchChip: {
        flexDirection: "row",
        alignItems: "center",
        gap: 6,
        paddingHorizontal: 10,
        paddingVertical: 4,
        borderRadius: RADIUS.pill,
        flexShrink: 1,
        maxWidth: 320,
    },
    branchName: { fontSize: 12, lineHeight: 16, flexShrink: 1 },
    code: { fontSize: 12, lineHeight: 16 },
    spacer: { flex: 1 },
    project: { fontSize: 13, lineHeight: 18, flexShrink: 1 },
});
