import type { PushAlertData } from "@taskflow/shared";
import type { PushAddress } from "@taskflow/shared/push-relay";
import * as Application from "expo-application";
import * as Device from "expo-device";
import * as Notifications from "expo-notifications";

import { parsePushData } from "../lib/push-data";

export type PushPermission = "granted" | "denied" | "undetermined";

export async function pushPermission(): Promise<PushPermission> {
    return (await Notifications.getPermissionsAsync()).status;
}

/** Shows iOS's question when it was never answered; otherwise it only returns the answer. */
export async function askPushPermission(): Promise<PushPermission> {
    const { status } = await Notifications.requestPermissionsAsync({
        ios: { allowAlert: true, allowSound: true, allowBadge: false },
    });
    return status;
}

/** Throws when this device has no token: a simulator, or Apple didn't answer. */
export async function readPushRegistration(): Promise<PushAddress> {
    const bundleId = Application.applicationId;
    if (!Device.isDevice || !bundleId) throw new Error("This device can't receive notifications");
    const token: unknown = (await Notifications.getDevicePushTokenAsync()).data;
    if (typeof token !== "string") throw new Error("iOS gave no device token");
    return {
        token,
        bundleId,
        // It is read from the provisioning profile, which builds from TestFlight don't carry.
        environment:
            (await Application.getIosPushNotificationServiceEnvironmentAsync()) ?? "production",
    };
}

/** Also called when `readPushRegistration` gets the token. */
export function onPushTokenChange(run: (token: string) => void): () => void {
    const sub = Notifications.addPushTokenListener(({ data }) => {
        if (typeof data === "string") run(data);
    });
    return () => sub.remove();
}

/** Every tap on a notification, once; first the one that launched the app. */
export function onPushTap(run: (data: PushAlertData) => void): () => void {
    let last: string | null = null;
    const tapped = (response: Notifications.NotificationResponse) => {
        Notifications.clearLastNotificationResponse();
        if (response.actionIdentifier !== Notifications.DEFAULT_ACTION_IDENTIFIER) return;
        // The launch tap can come as an event too.
        const { date, request } = response.notification;
        const id = `${request.identifier}:${date}`;
        if (id === last) return;
        last = id;
        const data = parsePushData(response.notification);
        if (data) run(data);
    };
    const sub = Notifications.addNotificationResponseReceivedListener(tapped);
    const launch = Notifications.getLastNotificationResponse();
    if (launch) tapped(launch);
    return () => sub.remove();
}

/** Decides whether a notification that arrives while the app is open shows. */
export function setForegroundPushRule(show: (data: PushAlertData | null) => boolean): void {
    Notifications.setNotificationHandler({
        handleNotification: (notification) => {
            const shown = show(parsePushData(notification));
            return Promise.resolve({
                shouldShowBanner: shown,
                shouldShowList: shown,
                shouldPlaySound: shown,
                shouldSetBadge: false,
            });
        },
    });
}

/** Takes a chat's notification off the lock screen and out of Notification Center. */
export function clearPushes(sessionId: string): void {
    const clear = async () => {
        const delivered = await Notifications.getPresentedNotificationsAsync();
        await Promise.all(
            delivered
                .filter((notification) => parsePushData(notification)?.sessionId === sessionId)
                .map(({ request }) => Notifications.dismissNotificationAsync(request.identifier)),
        );
    };
    clear().catch((err: unknown) => {
        console.warn("[taskflow] couldn't clear a chat's notification", err);
    });
}
