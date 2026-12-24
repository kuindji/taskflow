import {
    StackActions,
    type NavigationAction,
    type NavigationContainerRefWithCurrent,
} from "@react-navigation/native";
import { useMobileStore } from "@taskflow/mobile-core";
import * as Haptics from "expo-haptics";
import { useCallback, useEffect, useRef, useState, type ReactElement, type ReactNode } from "react";
import { Alert, AppState, StyleSheet, useWindowDimensions, View } from "react-native";
import { FullWindowOverlay } from "react-native-screens";

import { useConnection } from "../connection/useConnection";
import { createAlertDetector, type AlertDetector, type MobileAlert } from "../lib/alert-detector";
import { isRegularWidth } from "../lib/layout";
import {
    buildMasterWorkspace,
    buildSidebar,
    findWorkspace,
    workspaceOfSession,
} from "../lib/sidebar-model";
import { openSession } from "../navigation/open-session";
import type { RootStackParamList } from "../navigation/types";
import { workspaceTarget } from "../navigation/workspace-target";
import { AlertBanner } from "./AlertBanner";
import { alertPreference } from "./alert-preference-store";

function schedule(run: () => void, delayMs: number): () => void {
    const timer = setTimeout(run, delayMs);
    return () => clearTimeout(timer);
}

function buzz(): void {
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning).catch(() => {});
}

interface BannerState {
    alert: MobileAlert;
    more: number;
}

/**
 * Raises a banner with a haptic while the app is open, when a session on the machine needs the
 * owner (a request opens, a turn ends waiting) and "Show notifications" is on. It owns the alert detector, which sees every live
 * event before the store applies it, and replaces it on a machine switch.
 */
export function AlertProvider(props: {
    navigationRef: NavigationContainerRefWithCurrent<RootStackParamList>;
    children: ReactNode;
}): ReactElement {
    const { setEventTap } = useConnection();
    const { width } = useWindowDimensions();
    const regular = isRegularWidth(width);
    const regularRef = useRef(regular);
    const [banner, setBanner] = useState<BannerState | null>(null);

    useEffect(() => {
        regularRef.current = regular;
    }, [regular]);

    useEffect(() => {
        let nextId = 0;
        const create = (): AlertDetector =>
            createAlertDetector({
                emit: (alert) => {
                    buzz();
                    setBanner((prev) => ({ alert, more: prev ? prev.more + 1 : 0 }));
                },
                getState: useMobileStore.getState,
                // With alerts off the detector still follows statuses, but schedules nothing.
                isForeground: () =>
                    AppState.currentState === "active" && alertPreference.isEnabled(),
                schedule,
                newId: () => `alert-${++nextId}`,
            });
        let detector = create();
        setEventTap({
            handle: (event, before) => detector.handle(event, before),
            reconnected: () => detector.resynced(),
            reset: () => {
                detector.dispose();
                detector = create();
                workspaceTarget.clear();
                setBanner(null);
            },
        });
        const sub = AppState.addEventListener("change", (next) => {
            if (next === "background") detector.backgrounded();
        });
        const offPreference = alertPreference.subscribe(() => {
            if (alertPreference.isEnabled()) return;
            // Alerts already waiting to show, and the one showing.
            detector.backgrounded();
            setBanner(null);
        });
        // A request can open before the reload lists its session's workspace.
        const offStore = useMobileStore.subscribe((state, prev) => {
            if (
                state.tasks !== prev.tasks ||
                state.projects !== prev.projects ||
                state.masterSessions !== prev.masterSessions
            ) {
                detector.ownersChanged();
            }
        });
        return () => {
            setEventTap(null);
            sub.remove();
            offPreference();
            offStore();
            detector.dispose();
        };
    }, [setEventTap]);

    const dismiss = useCallback(
        (alertId: string) => setBanner((prev) => (prev?.alert.id === alertId ? null : prev)),
        [],
    );

    const { navigationRef } = props;
    const open = useCallback(() => {
        const alert = banner?.alert;
        setBanner(null);
        if (!alert || !navigationRef.isReady()) return;
        // New Task or New Session holds a submission it can't drop; it stays on top.
        if (workspaceTarget.isSheetBusy()) return;
        const state = useMobileStore.getState();
        const sections = buildSidebar(state);
        const master = buildMasterWorkspace(state);
        // The desktop may have moved the session since the alert (into a subtask, it's hidden).
        const currentWorkspaceId = workspaceOfSession(sections, master, alert.sessionId);
        if (
            currentWorkspaceId === null ||
            findWorkspace(sections, master, currentWorkspaceId) === null
        ) {
            Alert.alert("Nothing to open", "That session is no longer in the sidebar.");
            return;
        }
        const target = {
            workspaceId: currentWorkspaceId,
            sessionId: alert.sessionId,
            requestId: alert.requestId,
        };
        // An iPhone opens the session as a screen; everything else is the sidebar's selection.
        if (!regularRef.current) {
            workspaceTarget.post({ ...target, reveal: false });
            // The container's own `getState` has none until something has navigated.
            const navigation = {
                getState: () => navigationRef.getRootState(),
                dispatch: (action: NavigationAction) => navigationRef.dispatch(action),
            };
            openSession(navigation, alert.sessionId, alert.requestId ?? undefined);
            return;
        }
        if ((navigationRef.getRootState()?.routes.length ?? 0) > 1) {
            navigationRef.dispatch(StackActions.popToTop());
        }
        workspaceTarget.post({ ...target, reveal: true });
    }, [banner, navigationRef]);

    return (
        <View style={styles.fill}>
            {props.children}
            {banner ? (
                // Its own window, so the banner stays visible and tappable over native sheets.
                // Not modal for VoiceOver: the screen under the banner stays reachable.
                <FullWindowOverlay unstable_accessibilityContainerViewIsModal={false}>
                    <AlertBanner
                        alert={banner.alert}
                        more={banner.more}
                        onPress={open}
                        onDismiss={dismiss}
                    />
                </FullWindowOverlay>
            ) : null}
        </View>
    );
}

const styles = StyleSheet.create({
    fill: { flex: 1 },
});
