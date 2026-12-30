import { beforeEach, describe, expect, mock, test } from "bun:test";

const stored = new Map<string, string>();

await mock.module("@react-native-async-storage/async-storage", () => ({
    default: {
        getItem: async (key: string) => stored.get(key) ?? null,
        setItem: async (key: string, value: string) => {
            stored.set(key, value);
        },
        multiGet: async (keys: string[]) => keys.map((key) => [key, stored.get(key) ?? null]),
        multiSet: async (pairs: [string, string][]) => {
            for (const [key, value] of pairs) stored.set(key, value);
        },
    },
}));

const { loadAlertSettings, loadHomeView, saveAlertSettings, saveHomeView } =
    await import("./preferences");

describe("alert settings", () => {
    beforeEach(() => stored.clear());

    test("leaves out what was never stored", async () => {
        expect(await loadAlertSettings()).toEqual({});
    });

    test("keeps a choice made before there were three switches", async () => {
        stored.set("taskflow.alertsEnabled", "true");
        expect(await loadAlertSettings()).toEqual({ enabled: true });
        stored.set("taskflow.alertsEnabled", "false");
        expect(await loadAlertSettings()).toEqual({ enabled: false });
    });

    test("saves each switch under its own key", async () => {
        await saveAlertSettings({ requests: false });
        await saveAlertSettings({ finished: true });
        expect(Object.fromEntries(stored)).toEqual({
            "taskflow.alertRequests": "false",
            "taskflow.alertFinished": "true",
        });
        expect(await loadAlertSettings()).toEqual({ requests: false, finished: true });
    });
});

test("the main screen shows projects unless the chats were stored", async () => {
    stored.clear();
    expect(await loadHomeView()).toBe("projects");
    await saveHomeView("chats");
    expect(await loadHomeView()).toBe("chats");
    stored.set("taskflow.homeView", "something else");
    expect(await loadHomeView()).toBe("projects");
});
