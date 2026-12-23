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
import { AppState } from "react-native";

import { alertSettings } from "../alerts/alert-settings-store";
import { useConnection } from "../connection/useConnection";
import { createPushSync, type PushSync } from "../lib/push-sync";
import { hasChatSetToNotify } from "../lib/session-lookup";
import {
    askPushPermission,
    onPushTokenChange,
    pushPermission,
    readPushRegistration,
} from "../native/push";
import { useForeground } from "../native/use-foreground";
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
    const { projects, tasks } = useMobileStore.getState();
    return hasChatSetToNotify(projects, tasks);
}

/** Notifications from Apple: keeps the connected machine's registration of this device current. */
export function PushProvider(props: { children: ReactNode }): ReactElement {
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
    const someChatNotifies = useMobileStore((s) => hasChatSetToNotify(s.projects, s.tasks));
    // Coming back from iOS Settings may bring another permission.
    const foreground = useForeground();

    useEffect(() => {
        latestTransport.set(transport);
        sync.sync();
    }, [sync, latestTransport, readyEpoch, transport, alerts, someChatNotifies, foreground]);

    const value = useMemo(() => ({ status, sync: sync.sync }), [status, sync]);
    return <PushContext.Provider value={value}>{props.children}</PushContext.Provider>;
}
