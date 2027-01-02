import {
    StackActions,
    type NavigationAction,
    type NavigationContainerRefWithCurrent,
} from "@react-navigation/native";
import { useMobileStore } from "@taskflow/mobile-core";
import { Dimensions } from "react-native";

import { isRegularWidth } from "../lib/layout";
import type { AlertTarget, OpenAlertResult } from "../lib/push-open";
import {
    buildMasterWorkspace,
    buildSidebar,
    findWorkspace,
    workspaceOfSession,
} from "../lib/sidebar-model";
import { openSession } from "./open-session";
import { fullscreenHtmlRender } from "../session/html-render/fullscreen-render-store";
import { dismissMediaViewer } from "../session/media/media-reset";
import type { RootStackParamList } from "./types";
import { workspaceTarget } from "./workspace-target";

/**
 * Shows the chat an alert is about: for a tap on the banner or on a notification. A tap on the
 * agent that wrote a message opens its chat the same way.
 */
export function openAlert(
    navigationRef: NavigationContainerRefWithCurrent<RootStackParamList>,
    { sessionId, requestId }: AlertTarget,
): OpenAlertResult {
    if (!navigationRef.isReady()) return "not-ready";
    // New Task or New Session holds a submission it can't drop; it stays on top.
    if (workspaceTarget.isSheetBusy()) return "busy";
    // Only where the chat is matters here.
    const state = { ...useMobileStore.getState(), unsentSince: {} };
    const sections = buildSidebar(state);
    const master = buildMasterWorkspace(state);
    // The desktop may have moved the session since the alert (into a subtask, it's hidden).
    const workspaceId = workspaceOfSession(sections, master, sessionId);
    if (workspaceId === null || findWorkspace(sections, master, workspaceId) === null)
        return "missing";
    dismissMediaViewer();
    fullscreenHtmlRender.close();
    const target = { workspaceId, sessionId, requestId };
    // An iPhone opens the session as a screen; everything else is the sidebar's selection.
    if (!isRegularWidth(Dimensions.get("window").width)) {
        workspaceTarget.post({ ...target, reveal: false });
        // The container's own `getState` has none until something has navigated.
        const navigation = {
            getState: () => navigationRef.getRootState(),
            dispatch: (action: NavigationAction) => navigationRef.dispatch(action),
        };
        openSession(navigation, sessionId, requestId ?? undefined);
        return "opened";
    }
    if ((navigationRef.getRootState()?.routes.length ?? 0) > 1) {
        navigationRef.dispatch(StackActions.popToTop());
    }
    workspaceTarget.post({ ...target, reveal: true });
    return "opened";
}
