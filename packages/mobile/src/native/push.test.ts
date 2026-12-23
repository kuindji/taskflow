import { beforeEach, describe, expect, mock, test } from "bun:test";
import type { PushAlertData } from "@taskflow/shared";

type Listener = (value: unknown) => void;

const TAPPED = "default";
const ios = {
    isDevice: true,
    environment: "development" as string | null,
    launch: null as unknown,
    delivered: [] as unknown[],
    dismissed: [] as string[],
};
let onResponse: Listener = () => {};
let handler: { handleNotification: (n: unknown) => Promise<Record<string, boolean>> } | null = null;

await mock.module("expo-device", () => ({
    get isDevice() {
        return ios.isDevice;
    },
}));
await mock.module("expo-application", () => ({
    applicationId: "com.example.app",
    getIosPushNotificationServiceEnvironmentAsync: () => Promise.resolve(ios.environment),
}));
await mock.module("expo-notifications", () => ({
    DEFAULT_ACTION_IDENTIFIER: TAPPED,
    getDevicePushTokenAsync: () => Promise.resolve({ type: "ios", data: "aa" }),
    getLastNotificationResponse: () => ios.launch,
    clearLastNotificationResponse: () => {
        ios.launch = null;
    },
    addNotificationResponseReceivedListener: (listener: Listener) => {
        onResponse = listener;
        return { remove: () => {} };
    },
    setNotificationHandler: (next: typeof handler) => {
        handler = next;
    },
    getPresentedNotificationsAsync: () => Promise.resolve(ios.delivered),
    dismissNotificationAsync: (id: string) => {
        ios.dismissed.push(id);
        return Promise.resolve();
    },
}));

const { clearPushes, onPushTap, readPushRegistration, setForegroundPushRule } =
    await import("./push");

const notification = (identifier: string, taskflow: PushAlertData | undefined, date = 1) => ({
    date,
    request: { identifier, trigger: { type: "push", payload: { taskflow } }, content: {} },
});
const tap = (of: unknown, actionIdentifier = TAPPED) => ({ notification: of, actionIdentifier });
const ALERT = { device: "pair", sessionId: "s1" };

beforeEach(() => {
    Object.assign(ios, {
        isDevice: true,
        environment: "development",
        launch: null,
        delivered: [],
        dismissed: [],
    });
});

describe("readPushRegistration", () => {
    test("takes the environment from the app's signature", async () => {
        expect(await readPushRegistration()).toEqual({
            token: "aa",
            bundleId: "com.example.app",
            environment: "development",
        });
    });

    test("a build without a provisioning profile, as from TestFlight, is production", async () => {
        ios.environment = null;
        expect((await readPushRegistration()).environment).toBe("production");
    });

    test("a simulator has none", async () => {
        ios.isDevice = false;
        ios.environment = null;
        let failed = false;
        await readPushRegistration().catch(() => (failed = true));
        expect(failed).toBe(true);
    });
});

describe("onPushTap", () => {
    test("reports the tap that launched the app once", () => {
        const heard: PushAlertData[] = [];
        const launch = tap(notification("n1", ALERT));
        ios.launch = launch;
        onPushTap((data) => heard.push(data));
        onResponse(launch);
        expect(heard).toEqual([ALERT]);
        expect(ios.launch).toBeNull();
    });

    test("reports a later notification of the same chat", () => {
        const heard: PushAlertData[] = [];
        onPushTap((data) => heard.push(data));
        onResponse(tap(notification("n1", ALERT, 1)));
        onResponse(tap(notification("n1", ALERT, 2)));
        expect(heard).toHaveLength(2);
    });

    test("ignores other actions and other notifications", () => {
        const heard: PushAlertData[] = [];
        onPushTap((data) => heard.push(data));
        onResponse(tap(notification("n1", ALERT), "dismiss"));
        onResponse(tap(notification("n2", undefined)));
        expect(heard).toEqual([]);
    });
});

test("setForegroundPushRule shows or hides all of it, and never a badge", async () => {
    setForegroundPushRule((data) => data?.sessionId === "s1");
    const shown = await handler?.handleNotification(notification("n1", ALERT));
    const hidden = await handler?.handleNotification(notification("n2", { device: "pair" }));
    const all = (on: boolean) => ({
        shouldShowBanner: on,
        shouldShowList: on,
        shouldPlaySound: on,
        shouldSetBadge: false,
    });
    expect(shown).toEqual(all(true));
    expect(hidden).toEqual(all(false));
});

test("clearPushes removes the chat's notifications only", async () => {
    ios.delivered = [
        notification("n1", ALERT),
        notification("n2", { ...ALERT, sessionId: "s2" }),
        notification("n3", undefined),
    ];
    clearPushes("s1");
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(ios.dismissed).toEqual(["n1"]);
});
