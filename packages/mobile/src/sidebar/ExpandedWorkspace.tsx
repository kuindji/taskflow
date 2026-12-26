import type { ReactElement } from "react";
import { StyleSheet, View } from "react-native";

import type { PillModel, WorkspaceModel } from "../lib/sidebar-model";
import { Button } from "../ui/Button";
import { FailedWorktreeRecoveryBox } from "./FailedWorktreeRecoveryBox";
import { SessionRow } from "./SessionRow";

/**
 * Inline expanded workspace inside an iPhone project row or task card.
 * The parent (`TaskCard` or `ProjectRow`) sets the space around it, so it keeps the 44 pt rail.
 */
export function ExpandedWorkspace(props: {
    workspace: WorkspaceModel;
    onOpenSession: (pill: PillModel) => void;
    onNewSession: () => void;
}): ReactElement {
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
            ) : null}

            {workspace.pills.map((pill) => (
                <SessionRow
                    key={pill.sessionId}
                    pill={pill}
                    onPress={() => props.onOpenSession(pill)}
                />
            ))}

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
    recoveryWrap: { marginBottom: 8 },
    newSession: { marginTop: 4 },
});
