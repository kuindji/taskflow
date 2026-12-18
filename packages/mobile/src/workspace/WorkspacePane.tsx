import type { ReactElement } from "react";
import { StyleSheet, Text, View } from "react-native";

import type { WorkspaceModel } from "../lib/sidebar-model";
import { SessionScreen } from "../session/SessionScreen";
import { FailedWorktreeRecoveryBox } from "../sidebar/FailedWorktreeRecoveryBox";
import { useTheme } from "../theme/useTheme";
import { TYPE } from "../ui/type";
import { TabBar } from "./TabBar";
import { WorkspaceHeader } from "./WorkspaceHeader";

/** Right-hand pane on regular widths (iPad): header, optional recovery box, tab bar, session body. */
export function WorkspacePane(props: {
    workspace: WorkspaceModel | null;
    projectName: string;
    activeSessionId: string | null;
    /** A pending request card to scroll the active session to (an alert tap). */
    focusRequestId: string | null;
    onSelectTab: (sessionId: string) => void;
    onNewSession: () => void;
    /** A sheet covers the pane. */
    obscured: boolean;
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
                <SessionScreen
                    key={activePill.sessionId}
                    sessionId={activePill.sessionId}
                    focusRequestId={props.focusRequestId}
                    obscured={props.obscured}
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
