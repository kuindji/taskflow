import type { ReactElement } from "react";
import { StyleSheet, Text, View } from "react-native";

import { sessionRowLabel, type WorkspaceModel } from "../lib/sidebar-model";
import { FailedWorktreeRecoveryBox } from "../sidebar/FailedWorktreeRecoveryBox";
import { useTheme } from "../theme/useTheme";
import { TYPE } from "../ui/type";
import { SessionPlaceholder } from "./SessionPlaceholder";
import { TabBar } from "./TabBar";
import { WorkspaceHeader } from "./WorkspaceHeader";

/** Right-hand pane on regular widths (iPad): header, optional recovery box, tab bar, session body. */
export function WorkspacePane(props: {
    workspace: WorkspaceModel | null;
    projectName: string;
    activeSessionId: string | null;
    machineLabel: string;
    onSelectTab: (sessionId: string) => void;
    onNewSession: () => void;
}): ReactElement {
    const theme = useTheme();
    const { workspace } = props;

    if (!workspace) {
        return (
            <View style={[styles.empty, { backgroundColor: theme.background }]}>
                <Text style={[styles.emptyText, { color: theme.mutedForeground }]}>
                    Pick a task
                </Text>
            </View>
        );
    }

    const activePill = workspace.pills.find((pill) => pill.sessionId === props.activeSessionId);

    return (
        <View style={[styles.pane, { backgroundColor: theme.background }]}>
            <WorkspaceHeader workspace={workspace} projectName={props.projectName} />
            {workspace.recovery ? (
                <View style={styles.recoveryWrap}>
                    <FailedWorktreeRecoveryBox
                        key={workspace.recovery.rootTaskId}
                        recovery={workspace.recovery}
                    />
                </View>
            ) : null}
            <TabBar
                pills={workspace.pills}
                activeSessionId={props.activeSessionId}
                onSelectTab={props.onSelectTab}
                onNewSession={props.onNewSession}
            />
            {activePill ? (
                <SessionPlaceholder
                    label={activePill.label}
                    type={activePill.type}
                    mode={activePill.mode}
                    workspaceTitle={workspace.title}
                    machineLabel={props.machineLabel}
                    statusText={sessionRowLabel(activePill).text}
                />
            ) : (
                <View style={styles.empty}>
                    <Text style={[styles.emptyText, { color: theme.mutedForeground }]}>
                        No agents yet.
                    </Text>
                </View>
            )}
        </View>
    );
}

const styles = StyleSheet.create({
    pane: { flex: 1, minWidth: 0 },
    recoveryWrap: { paddingHorizontal: 16, paddingBottom: 10 },
    empty: { flex: 1, alignItems: "center", justifyContent: "center", padding: 24 },
    emptyText: { fontSize: TYPE.second },
});
