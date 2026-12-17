import type { ReactElement } from "react";
import { StyleSheet, Text, View } from "react-native";

import type { WorkspaceModel } from "../lib/sidebar-model";
import { FONT_CODE } from "../theme/ThemeProvider";
import { useTheme } from "../theme/useTheme";
import { BranchIcon } from "../ui/Icons";
import { TYPE } from "../ui/type";

/** Two-pane workspace header mirroring desktop `TaskHeader`: title, branch chip with git numbers. */
export function WorkspaceHeader(props: {
    workspace: WorkspaceModel;
    projectName: string;
}): ReactElement {
    const theme = useTheme();
    const { workspace, projectName } = props;
    const { git } = workspace;
    const hasDiff = git !== null && (git.additions > 0 || git.deletions > 0);

    return (
        <View style={styles.header}>
            <Text numberOfLines={1} style={[styles.title, { color: theme.foreground }]}>
                {workspace.title}
            </Text>
            {git ? (
                <View style={[styles.branchChip, { borderColor: theme.border }]}>
                    <BranchIcon
                        color={git.failed ? theme.destructive : theme.mutedForeground}
                        size={13}
                    />
                    {git.failed ? (
                        <Text style={[styles.code, { color: theme.destructive }]}>
                            setup failed
                        </Text>
                    ) : (
                        <>
                            {git.branch ? (
                                <Text
                                    numberOfLines={1}
                                    style={[styles.branchName, { color: theme.foreground }]}>
                                    {git.branch}
                                </Text>
                            ) : null}
                            {git.behind > 0 ? (
                                <Text style={[styles.code, { color: theme.info }]}>
                                    ↓{git.behind}
                                </Text>
                            ) : null}
                            {hasDiff ? (
                                <>
                                    <Text style={[styles.code, { color: theme.success }]}>
                                        +{git.additions}
                                    </Text>
                                    <Text style={[styles.code, { color: theme.destructive }]}>
                                        -{git.deletions}
                                    </Text>
                                </>
                            ) : null}
                        </>
                    )}
                </View>
            ) : null}
            <View style={styles.spacer} />
            {workspace.kind === "task" ? (
                <Text numberOfLines={1} style={[styles.project, { color: theme.mutedForeground }]}>
                    {projectName}
                </Text>
            ) : null}
        </View>
    );
}

const styles = StyleSheet.create({
    header: {
        flexDirection: "row",
        alignItems: "center",
        gap: 10,
        paddingHorizontal: 20,
        paddingTop: 12,
        paddingBottom: 10,
        minHeight: 52,
    },
    title: { fontSize: TYPE.body, fontWeight: "700", flexShrink: 1 },
    branchChip: {
        flexDirection: "row",
        alignItems: "center",
        gap: 6,
        paddingHorizontal: 8,
        paddingVertical: 4,
        borderRadius: 8,
        borderWidth: 1,
        flexShrink: 1,
        maxWidth: 320,
    },
    branchName: { fontFamily: FONT_CODE, fontSize: 12, flexShrink: 1 },
    code: { fontFamily: FONT_CODE, fontSize: 12 },
    spacer: { flex: 1 },
    project: { fontSize: TYPE.caption, flexShrink: 1 },
});
