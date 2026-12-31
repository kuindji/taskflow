import type { NavigationContainerRefWithCurrent } from "@react-navigation/native";
import { useMobileStore } from "@taskflow/mobile-core";
import * as Haptics from "expo-haptics";
import { useCallback, useEffect, useState, type ReactElement, type ReactNode } from "react";
import { Alert, AppState, StyleSheet, View } from "react-native";
import { FullWindowOverlay } from "react-native-screens";

import { useConnection } from "../connection/useConnection";
import { createAlertDetector, type AlertDetector, type MobileAlert } from "../lib/alert-detector";
import { pairingId } from "../lib/machines";
import { SESSION_GONE } from "../lib/push-open";
import { openAlert } from "../navigation/open-alert";
import type { RootStackParamList } from "../navigation/types";
import { workspaceTarget } from "../navigation/workspace-target";
import { AlertBanner } from "./AlertBanner";
import { alertSettings } from "./alert-settings-store";
import { shownAlerts } from "./shown-alerts-store";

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
 * owner (a request opens, a turn ends waiting) and the notification settings want it. It owns the
 * alert detector, which sees every live event before the store applies it, and replaces it on a
 * machine switch.
 */
export function AlertProvider(props: {
    navigationRef: NavigationContainerRefWithCurrent<RootStackParamList>;
    children: ReactNode;
}): ReactElement {
    const { controller, setEventTap } = useConnection();
    const [banner, setBanner] = useState<BannerState | null>(null);

    useEffect(() => {
        let nextId = 0;
        /** False when the alert's push came first: the detector can wait for the workspace. */
        const claim = ({ sessionId, requestId, outcome }: MobileAlert): boolean => {
            const state = controller.getState();
            const device = "machine" in state ? pairingId(state.machine.token) : null;
            return shownAlerts.showBanner(
                device === null
                    ? null
                    : {
                          device,
                          sessionId,
                          requestId: requestId ?? undefined,
                          outcome: outcome ?? undefined,
                      },
            );
        };
        const create = (): AlertDetector =>
            createAlertDetector({
                emit: (alert) => {
                    if (!claim(alert)) return;
                    buzz();
                    setBanner((prev) => ({ alert, more: prev ? prev.more + 1 : 0 }));
                },
                getState: useMobileStore.getState,
                isForeground: () => AppState.currentState === "active",
                settings: alertSettings.get,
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
        const offSettings = alertSettings.subscribe(() => {
            setBanner((prev) => (prev && !detector.wants(prev.alert) ? null : prev));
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
            offSettings();
            offStore();
            detector.dispose();
        };
    }, [controller, setEventTap]);

    const dismiss = useCallback(
        (alertId: string) => setBanner((prev) => (prev?.alert.id === alertId ? null : prev)),
        [],
    );

    const { navigationRef } = props;
    const open = useCallback(() => {
        const alert = banner?.alert;
        setBanner(null);
        if (alert && openAlert(navigationRef, alert) === "missing") {
            Alert.alert("Nothing to open", SESSION_GONE);
        }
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
