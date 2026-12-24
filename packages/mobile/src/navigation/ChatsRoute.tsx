import { useIsFocused } from "@react-navigation/native";
import { useMobileStore } from "@taskflow/mobile-core";
import { useEffect, useRef, type ReactElement } from "react";
import { useWindowDimensions } from "react-native";

import { ChatsScreen } from "../chats/ChatsScreen";
import { chatsEntry } from "../lib/layout";
import { PROJECT_WORKSPACE_PREFIX } from "../lib/sidebar-model";
import { openListedSession, openRestoredSession } from "./open-session";
import type { RootScreenProps } from "./types";
import { workspaceTarget } from "./workspace-target";

export function ChatsRoute({ navigation, route }: RootScreenProps<"Chats">): ReactElement {
    const { owner, title } = route.params;
    const workspaceId =
        "taskId" in owner ? owner.taskId : `${PROJECT_WORKSPACE_PREFIX}${owner.projectId}`;
    // Two panes have a panel for this: when the window widens, open it there, beside the chat this
    // screen was opened from. A screen on top stays; this one waits until it has gone.
    const isPanel = chatsEntry(useWindowDimensions().width) === "panel";
    const isFocused = useIsFocused();
    const isHandedOver = useRef(false);
    useEffect(() => {
        if (!isPanel || !isFocused) return;
        isHandedOver.current = true;
        const below = navigation.getState().routes.at(-2);
        workspaceTarget.post({
            workspaceId,
            sessionId:
                below?.name === "Session" && below.params && "sessionId" in below.params
                    ? below.params.sessionId
                    : null,
            requestId: null,
            reveal: true,
            chats: true,
            keepTab: true,
        });
        navigation.popToTop();
    }, [isPanel, isFocused, workspaceId, navigation]);
    // Archived or deleted elsewhere: nothing in its history can be opened from here any more.
    const isGone = useMobileStore((s) => {
        // The lists are empty while a new connection loads them.
        if (!s.initialLoaded) return false;
        return "taskId" in owner
            ? !s.tasks.some((task) => task.id === owner.taskId)
            : !s.projects.some((project) => project.id === owner.projectId);
    });
    useEffect(() => {
        if (isGone && isFocused && !isPanel) navigation.goBack();
    }, [isGone, isFocused, isPanel, navigation]);
    return (
        <ChatsScreen
            owner={owner}
            title={title}
            onBack={() => navigation.goBack()}
            onOpenChat={(sessionId, restored) => {
                // Whoever has moved on meanwhile stays where they are.
                if (navigation.isFocused()) {
                    if (restored) openRestoredSession(navigation, sessionId);
                    else openListedSession(navigation, sessionId);
                } else if (isHandedOver.current) {
                    workspaceTarget.post({
                        workspaceId,
                        sessionId,
                        requestId: null,
                        reveal: false,
                        restored: true,
                    });
                }
            }}
        />
    );
}
