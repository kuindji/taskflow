import { StackActions, type NavigationContainerRefWithCurrent } from "@react-navigation/native";
import { useMobileStore } from "@taskflow/mobile-core";
import * as Haptics from "expo-haptics";
import { useCallback, useEffect, useRef, useState, type ReactElement, type ReactNode } from "react";
import { Alert, AppState, StyleSheet, useWindowDimensions, View } from "react-native";
import { FullWindowOverlay } from "react-native-screens";

import { useConnection } from "../connection/useConnection";
import { createAlertDetector, type AlertDetector, type MobileAlert } from "../lib/alert-detector";
import { isRegularWidth } from "../lib/layout";
import { buildSidebar, findWorkspace, workspaceOfSession } from "../lib/sidebar-model";
import { openSession } from "../navigation/open-session";
import type { RootStackParamList } from "../navigation/types";
import { workspaceTarget } from "../navigation/workspace-target";
import { AlertBanner } from "./AlertBanner";

function schedule(run: () => void, delayMs: number): () => void {
    const timer = setTimeout(run, delayMs);
    return () => clearTimeout(timer);
}

function buzz(alert: MobileAlert): void {
    const done =
        alert.kind === "exited"
            ? Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light)
            : Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning);
    done.catch(() => {});
}

interface BannerState {
    alert: MobileAlert;
    more: number;
}

/**
 * Raises a banner with a haptic while the app is open, when a session on the machine needs the
 * owner (a request opens, a turn ends waiting) or exits. It owns the alert detector, which sees
 * every live event before the store applies it, and replaces it on a machine switch.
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
                    buzz(alert);
                    setBanner((prev) => ({ alert, more: prev ? prev.more + 1 : 0 }));
                },
                getState: useMobileStore.getState,
                isForeground: () => AppState.currentState === "active",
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
        // A request can open before the reload lists its session's workspace.
        const offStore = useMobileStore.subscribe((state, prev) => {
            if (state.tasks !== prev.tasks || state.projects !== prev.projects) {
                detector.ownersChanged();
            }
        });
        return () => {
            setEventTap(null);
            sub.remove();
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
        const sections = buildSidebar(useMobileStore.getState());
        // The desktop may have moved the session since the alert (into a subtask, it's hidden);
        // an exit keeps its workspace.
        const currentWorkspaceId =
            alert.target === "session"
                ? workspaceOfSession(sections, alert.sessionId)
                : alert.workspaceId;
        if (currentWorkspaceId === null || findWorkspace(sections, currentWorkspaceId) === null) {
            Alert.alert(
                "Nothing to open",
                alert.target === "session"
                    ? "That session is no longer in the sidebar."
                    : "That workspace is no longer in the sidebar.",
            );
            return;
        }
        const target = {
            workspaceId: currentWorkspaceId,
            sessionId: alert.target === "session" ? alert.sessionId : null,
            requestId: alert.requestId,
        };
        // An iPhone opens the session as a screen; everything else is the sidebar's selection.
        if (alert.target === "session" && !regularRef.current) {
            workspaceTarget.post({ ...target, reveal: false });
            openSession(navigationRef, alert.sessionId, alert.requestId ?? undefined);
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
