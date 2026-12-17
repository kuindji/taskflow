import type { ReactElement } from "react";
import { StyleSheet, Text, View } from "react-native";

import type { PillModel, WorkspaceModel } from "../lib/sidebar-model";
import { FONT_CODE } from "../theme/ThemeProvider";
import { useTheme } from "../theme/useTheme";
import { Button } from "../ui/Button";
import { TYPE } from "../ui/type";
import { FailedWorktreeRecoveryBox } from "./FailedWorktreeRecoveryBox";
import { SessionRow } from "./SessionRow";

/** Inline expanded workspace inside an iPhone project row or task card. */
export function ExpandedWorkspace(props: {
    workspace: WorkspaceModel;
    onOpenSession: (pill: PillModel) => void;
    onNewSession: () => void;
}): ReactElement {
    const theme = useTheme();
    const { workspace } = props;

    return (
        <View style={styles.container}>
            {workspace.recovery ? (
                <View style={styles.recoveryWrap}>
                    <FailedWorktreeRecoveryBox
                        key={workspace.recovery.rootTaskId}
                        recovery={workspace.recovery}
                    />
                </View>
            ) : workspace.git?.branch ? (
                <View style={styles.branchRow}>
                    {workspace.kind === "project" ? (
                        <Text style={[styles.branchPrefix, { color: theme.mutedForeground }]}>
                            Main checkout on
                        </Text>
                    ) : null}
                    <Text style={[styles.branchName, { color: theme.foreground }]}>
                        {workspace.git.branch}
                    </Text>
                    {workspace.git.behind > 0 ? (
                        <Text style={[styles.behind, { color: theme.info }]}>
                            {workspace.git.behind} behind upstream
                        </Text>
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
                <Text style={[styles.empty, { color: theme.mutedForeground }]}>No agents yet.</Text>
            ) : null}

            <Button
                variant="primary"
                label="New session"
                onPress={props.onNewSession}
                style={styles.newSession}
            />
        </View>
    );
}

const styles = StyleSheet.create({
    container: { paddingHorizontal: 8, paddingBottom: 10 },
    recoveryWrap: { marginBottom: 8 },
    branchRow: {
        flexDirection: "row",
        flexWrap: "wrap",
        alignItems: "baseline",
        gap: 6,
        paddingHorizontal: 4,
        paddingBottom: 8,
    },
    branchPrefix: { fontSize: TYPE.caption },
    branchName: { fontFamily: FONT_CODE, fontSize: 12 },
    behind: { fontSize: TYPE.caption },
    empty: { fontSize: TYPE.caption, paddingHorizontal: 4, paddingBottom: 8 },
    newSession: { marginTop: 4, minHeight: 40 },
});
