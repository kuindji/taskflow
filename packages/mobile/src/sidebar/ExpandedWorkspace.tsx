import { mixColors } from "@taskflow/shared";
import type { ReactElement } from "react";
import { StyleSheet, View } from "react-native";

import type { PillModel, WorkspaceModel } from "../lib/sidebar-model";
import { useTheme } from "../theme/useTheme";
import { AppText } from "../ui/AppText";
import { Button } from "../ui/Button";
import { PenIcon } from "../ui/PenIcon";
import { FailedWorktreeRecoveryBox } from "./FailedWorktreeRecoveryBox";
import { SessionRow } from "./SessionRow";

/**
 * Inline expanded workspace inside an iPhone project row or task card.
 * Owns zero horizontal padding so the parent (`TaskCard` or `ProjectRow`) enforces the 44 pt rail.
 */
export function ExpandedWorkspace(props: {
    workspace: WorkspaceModel;
    onOpenSession: (pill: PillModel) => void;
    onNewSession: () => void;
}): ReactElement {
    const theme = useTheme();
    const { workspace } = props;
    const hairline = mixColors(theme.accent, theme.selected, 0.2);

    return (
        <View style={styles.container}>
            <View style={[styles.divider, { backgroundColor: hairline }]} />
            {workspace.recovery ? (
                <View style={styles.recoveryWrap}>
                    <FailedWorktreeRecoveryBox
                        key={workspace.recovery.rootTaskId}
                        recovery={workspace.recovery}
                    />
                </View>
            ) : workspace.git?.branch ? (
                <View style={styles.branchRow}>
                    <PenIcon name="git-branch" color={theme.mutedForeground} size={12} />
                    {workspace.kind === "project" ? (
                        <AppText style={[styles.branchPrefix, { color: theme.mutedForeground }]}>
                            Main checkout on
                        </AppText>
                    ) : null}
                    <AppText mono style={[styles.branchName, { color: theme.selectedForeground }]}>
                        {workspace.git.branch}
                    </AppText>
                    {workspace.git.behind > 0 ? (
                        <AppText style={[styles.behind, { color: theme.info }]}>
                            {workspace.git.behind} behind upstream
                        </AppText>
                    ) : null}
                </View>
            ) : null}

            {workspace.pills.map((pill) => (
                <SessionRow
                    key={pill.sessionId}
                    pill={pill}
                    onPress={() => props.onOpenSession(pill)}
                />
            ))}

            {workspace.pills.length === 0 && !workspace.recovery ? (
                <AppText style={[styles.empty, { color: theme.mutedForeground }]}>
                    No agents yet.
                </AppText>
            ) : null}

            <Button
                variant="primary"
                size="sm"
                icon="plus"
                label="New session"
                onPress={props.onNewSession}
                style={styles.newSession}
            />
        </View>
    );
}

const styles = StyleSheet.create({
    container: { paddingBottom: 3 },
    divider: {
        height: StyleSheet.hairlineWidth,
        marginTop: 8,
        marginBottom: 8,
    },
    recoveryWrap: { marginBottom: 8 },
    branchRow: {
        flexDirection: "row",
        flexWrap: "wrap",
        alignItems: "center",
        gap: 6,
        paddingBottom: 8,
    },
    branchPrefix: { fontSize: 12, lineHeight: 16 },
    branchName: { fontSize: 12, lineHeight: 16 },
    behind: { fontSize: 12, lineHeight: 16 },
    empty: { fontSize: 12.5, lineHeight: 17, paddingBottom: 8 },
    newSession: { marginTop: 4 },
});
