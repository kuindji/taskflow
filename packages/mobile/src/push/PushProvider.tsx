import type { NavigationContainerRefWithCurrent } from "@react-navigation/native";
import { useMobileStore } from "@taskflow/mobile-core";
import { MSG, type MobilePushRegisterResponse } from "@taskflow/shared";
import {
    useEffect,
    useMemo,
    useState,
    useSyncExternalStore,
    type ReactElement,
    type ReactNode,
} from "react";
import { Alert, AppState } from "react-native";

import { alertSettings } from "../alerts/alert-settings-store";
import { shownAlerts } from "../alerts/shown-alerts-store";
import { useConnection } from "../connection/useConnection";
import { createPushOpen, type PushOpen } from "../lib/push-open";
import { createPushSync, type PushSync } from "../lib/push-sync";
import { hasChatSetToNotify } from "../lib/session-lookup";
import {
    askPushPermission,
    onPushTap,
    onPushTokenChange,
    pushPermission,
    readPushRegistration,
    setForegroundPushRule,
} from "../native/push";
import { useForeground } from "../native/use-foreground";
import { openAlert } from "../navigation/open-alert";
import type { RootStackParamList } from "../navigation/types";
import { workspaceTarget } from "../navigation/workspace-target";
import { PushContext } from "./usePush";

function schedule(run: () => void, delayMs: number): () => void {
    const timer = setTimeout(run, delayMs);
    return () => clearTimeout(timer);
}

/** What a render knows, for the code that asks later. */
function createLatest<T>(value: T): { get: () => T; set: (next: T) => void } {
    return {
        get: () => value,
        set: (next) => {
            value = next;
        },
    };
}

function anyChatOn(): boolean {
    return hasChatSetToNotify(useMobileStore.getState());
}

/** Opens the chat of a tapped notification, also when the tap launched the app. */
function usePushTaps(
    navigationRef: NavigationContainerRefWithCurrent<RootStackParamList>,
    navigationReady: boolean,
): void {
    const { controller, reloadData, state, machines } = useConnection();
    const [ready] = useState(() => createLatest(navigationReady));
    const [taps] = useState<PushOpen>(() =>
        createPushOpen({
            machines: controller.getMachines,
            connection: controller.getState,
            lists: () => {
                const { initialLoaded, listLoads } = useMobileStore.getState();
                return { loaded: initialLoaded, loads: listLoads };
            },
            isNavigationReady: ready.get,
            isSheetBusy: workspaceTarget.isSheetBusy,
            switchTo: controller.switchTo,
            reload: () => {
                // The store keeps a failed load's error.
                reloadData().catch(() => {});
            },
            openAlert: (target) => openAlert(navigationRef, target),
            say: (message) => Alert.alert("Nothing to open", message),
            schedule,
        }),
    );
    const projects = useMobileStore((s) => s.projects);
    const tasks = useMobileStore((s) => s.tasks);
    const masterSessions = useMobileStore((s) => s.masterSessions);
    const loaded = useMobileStore((s) => s.initialLoaded);
    const listLoads = useMobileStore((s) => s.listLoads);

    // In an effect, so the screens already show what changed.
    useEffect(() => {
        ready.set(navigationReady);
        taps.advance();
    }, [
        taps,
        ready,
        navigationReady,
        state,
        machines,
        projects,
        tasks,
        masterSessions,
        loaded,
        listLoads,
    ]);

    useEffect(() => {
        setForegroundPushRule(shownAlerts.showPush);
        const offTap = onPushTap(taps.tapped);
        return () => {
            offTap();
            taps.dispose();
        };
    }, [taps]);
}

/**
 * Notifications from Apple: keeps the connected machine's registration of this device current, and
 * opens what is tapped.
 */
export function PushProvider(props: {
    navigationRef: NavigationContainerRefWithCurrent<RootStackParamList>;
    /** The navigator of the current connection is up; a machine switch replaces it. */
    navigationReady: boolean;
    children: ReactNode;
}): ReactElement {
    usePushTaps(props.navigationRef, props.navigationReady);
    const { controller, transport, readyEpoch } = useConnection();
    const [latestTransport] = useState(() => createLatest(transport));

    const [sync] = useState<PushSync>(() =>
        createPushSync({
            permission: pushPermission,
            askPermission: askPushPermission,
            readRegistration: readPushRegistration,
            onTokenChange: onPushTokenChange,
            settings: alertSettings,
            anyChatOn,
            isActive: () => AppState.currentState === "active",
            connection: () => {
                const epoch = controller.getReadyEpoch();
                const current = latestTransport.get();
                if (epoch === 0 || !current) return null;
                return {
                    // New for every ready socket, so a switch and a reconnect both end it.
                    isCurrent: () => controller.getReadyEpoch() === epoch,
                    send: (payload) =>
                        current.sendRequest<MobilePushRegisterResponse>(
                            MSG.MOBILE_PUSH_REGISTER,
                            payload,
                        ),
                };
            },
            schedule,
        }),
    );
    const status = useSyncExternalStore(sync.subscribe, sync.getStatus);
    const alerts = useSyncExternalStore(alertSettings.subscribe, alertSettings.get);
    const someChatNotifies = useMobileStore(hasChatSetToNotify);
    // Coming back from iOS Settings may bring another permission.
    const foreground = useForeground();

    useEffect(() => {
        latestTransport.set(transport);
        sync.sync();
    }, [sync, latestTransport, readyEpoch, transport, alerts, someChatNotifies, foreground]);

    const value = useMemo(() => ({ status, sync: sync.sync }), [status, sync]);
    return <PushContext.Provider value={value}>{props.children}</PushContext.Provider>;
}
