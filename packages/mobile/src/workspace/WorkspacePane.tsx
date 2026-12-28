import { closedChatOwner, useMobileStore } from "@taskflow/mobile-core";
import { useEffect, useState, type ReactElement } from "react";
import { StyleSheet, View } from "react-native";

import { useConnection } from "../connection/useConnection";
import { ChatsPanel } from "../chats/ChatsPanel";
import { findSessionContext } from "../lib/session-lookup";
import { workspaceOwner, type PillModel, type WorkspaceModel } from "../lib/sidebar-model";
import { confirmAndCloseSession } from "../session/close-session";
import { SessionMenuButton } from "../session/SessionMenuButton";
import { SessionScreen } from "../session/SessionScreen";
import { FailedWorktreeRecoveryBox } from "../sidebar/FailedWorktreeRecoveryBox";
import { useTheme } from "../theme/useTheme";
import { AppText } from "../ui/AppText";
import { GradientEdgeHeader } from "../ui/Chrome";
import { EnsureDropdownHost } from "../ui/Dropdown";
import { GlassIconButton } from "../ui/GlassSurface";
import { PageTile } from "../ui/PageBackdrop";
import { TYPE } from "../ui/type";
import { TabBar } from "./TabBar";
import { WorkspaceHeader } from "./WorkspaceHeader";

/**
 * Right-hand pane on regular widths (iPad): floating gradient header containing workspace title,
 * optional failed-worktree recovery card, and pill tab bar over the session body.
 */
export function WorkspacePane(props: {
    workspace: WorkspaceModel | null;
    projectName: string;
    activeSessionId: string | null;
    /** A pending request card to scroll the active session to (an alert tap). */
    focusRequestId: string | null;
    onSelectTab: (sessionId: string) => void;
    /** The session is over and has nothing left to show. */
    onLeaveTab: (workspaceId: string, sessionId: string) => void;
    onNewSession: () => void;
    /** The panel with the workspace's chats; null where they open from somewhere else.
     * Master has none, whatever this is. */
    chats: {
        open: boolean;
        mode: "beside" | "over";
        onOpenChange: (open: boolean) => void;
        onOpenChat: (workspaceId: string, sessionId: string) => void;
    } | null;
    /** A sheet covers the pane. */
    obscured: boolean;
}): ReactElement {
    const theme = useTheme();
    const { transport, terminalsSupported } = useConnection();
    const refreshTasks = useMobileStore((s) => s.refreshTasks);
    const { workspace } = props;
    const [paneHeaderHeight, setPaneHeaderHeight] = useState(0);

    useEffect(() => {
        if (!workspace) setPaneHeaderHeight(0);
    }, [workspace]);

    if (!workspace) {
        return (
            <View style={[styles.empty, { backgroundColor: theme.background }]}>
                <PageTile />
                <AppText style={[styles.emptyText, { color: theme.mutedForeground }]}>
                    Pick a task
                </AppText>
            </View>
        );
    }

    const { activeSessionId } = props;
    const chatsOwner = closedChatOwner(workspaceOwner(workspace));
    const chats = chatsOwner && props.chats;
    // A terminal that ended while it was shown stays, without a pill.
    const activePill = workspace.pills.find((pill) => pill.sessionId === activeSessionId);
    const leaveTab = (sessionId: string) => props.onLeaveTab(workspace.id, sessionId);

    const closeTab = (pill: PillModel) => {
        const session = findSessionContext(useMobileStore.getState(), pill.sessionId)?.ref;
        if (!transport || !session) return;
        confirmAndCloseSession({
            transport,
            session,
            restorable: chatsOwner !== null,
            refreshTasks,
            onClosed: () => leaveTab(session.id),
        });
    };

    return (
        <View style={styles.row}>
            <EnsureDropdownHost style={[styles.pane, { backgroundColor: theme.background }]}>
                {activeSessionId !== null ? (
                    <SessionScreen
                        key={activeSessionId}
                        sessionId={activeSessionId}
                        focusRequestId={props.focusRequestId}
                        obscured={props.obscured || (chats?.open === true && chats.mode === "over")}
                        topInset={paneHeaderHeight}
                        topInsetReady={paneHeaderHeight > 0}
                        onGone={() => leaveTab(activeSessionId)}
                    />
                ) : (
                    <View style={styles.pane} />
                )}
                <GradientEdgeHeader onMeasuredHeight={setPaneHeaderHeight}>
                    <WorkspaceHeader
                        workspace={workspace}
                        projectName={props.projectName}
                        right={
                            <>
                                {chats ? (
                                    <GlassIconButton
                                        icon="chats"
                                        color={chats.open ? theme.accent : undefined}
                                        accessibilityLabel="Chats"
                                        accessibilityExpanded={chats.open}
                                        onPress={() => chats.onOpenChange(!chats.open)}
                                    />
                                ) : null}
                                {activePill ? (
                                    <SessionMenuButton
                                        key={activePill.sessionId}
                                        sessionId={activePill.sessionId}
                                        dismissKey={props.obscured ? "covered" : "visible"}
                                        onClosed={() => leaveTab(activePill.sessionId)}
                                    />
                                ) : null}
                            </>
                        }
                    />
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
                        activeSessionId={activeSessionId}
                        onSelectTab={props.onSelectTab}
                        canCloseTerminals={terminalsSupported}
                        onCloseTab={transport ? closeTab : undefined}
                        onNewSession={props.onNewSession}
                    />
                </GradientEdgeHeader>
            </EnsureDropdownHost>
            {chatsOwner && chats?.open ? (
                <ChatsPanel
                    workspaceId={workspace.id}
                    owner={chatsOwner}
                    mode={chats.mode}
                    onOpenChat={(sessionId) => chats.onOpenChat(workspace.id, sessionId)}
                    onClose={() => chats.onOpenChange(false)}
                />
            ) : null}
        </View>
    );
}

const styles = StyleSheet.create({
    row: { flex: 1, flexDirection: "row" },
    pane: { flex: 1, minWidth: 0 },
    recoveryWrap: { paddingHorizontal: 16, paddingBottom: 10 },
    empty: { flex: 1, alignItems: "center", justifyContent: "center", padding: 24 },
    emptyText: { fontSize: TYPE.sm },
});
