import { describe, expect, test } from "bun:test";
import type { PhoneAlertSettings } from "@taskflow/shared";

import { createAlertSettings } from "./alert-settings";

const NOTHING: PhoneAlertSettings = { enabled: false, requests: false, finished: false };
const DEFAULTS: PhoneAlertSettings = { enabled: false, requests: true, finished: false };

function setup() {
    const stored = Promise.withResolvers<Partial<PhoneAlertSettings>>();
    const saved: Partial<PhoneAlertSettings>[] = [];
    const settings = createAlertSettings({
        load: () => stored.promise,
        save: (patch) => {
            saved.push(patch);
            return Promise.resolve();
        },
    });
    return { settings, saved, answer: stored.resolve, fail: stored.reject };
}

async function loaded(stored: Partial<PhoneAlertSettings>) {
    const { settings, answer } = setup();
    const load = settings.load();
    answer(stored);
    await load;
    return settings.get();
}

describe("createAlertSettings", () => {
    test("everything is off until the stored values have loaded", async () => {
        const { settings, answer } = setup();
        const load = settings.load();
        expect(settings.get()).toEqual(NOTHING);
        expect(settings.isLoaded()).toBe(false);
        let changes = 0;
        settings.subscribe(() => (changes += 1));
        answer({ enabled: true });
        await load;
        expect(settings.get()).toEqual({ ...DEFAULTS, enabled: true });
        expect(settings.isLoaded()).toBe(true);
        expect(changes).toBe(1);
    });

    test("nothing stored means off, on, off", async () => {
        expect(await loaded({})).toEqual(DEFAULTS);
    });

    test("a failed read means the defaults too", async () => {
        const { settings, fail } = setup();
        const load = settings.load();
        fail(new Error("storage"));
        await load;
        expect(settings.get()).toEqual(DEFAULTS);
        expect(settings.isLoaded()).toBe(true);
    });

    test("a stored choice is kept, on or off", async () => {
        expect((await loaded({ enabled: true })).enabled).toBe(true);
        expect((await loaded({ enabled: false })).enabled).toBe(false);
        expect(await loaded({ requests: false, finished: true })).toEqual({
            enabled: false,
            requests: false,
            finished: true,
        });
    });

    test("a set during the load isn't undone, and the other switches still load", async () => {
        const { settings, answer } = setup();
        const load = settings.load();
        settings.set({ enabled: false });
        expect(settings.isLoaded()).toBe(false);
        answer({ enabled: true, finished: true });
        await load;
        expect(settings.get()).toEqual({ enabled: false, requests: true, finished: true });
    });

    test("one switch doesn't change or save another", async () => {
        const { settings, saved, answer } = setup();
        const load = settings.load();
        answer({ enabled: true });
        await load;
        settings.set({ finished: true });
        expect(settings.get()).toEqual({ enabled: true, requests: true, finished: true });
        settings.set({ requests: false });
        expect(settings.get()).toEqual({ enabled: true, requests: false, finished: true });
        expect(saved).toEqual([{ finished: true }, { requests: false }]);
    });

    test("listeners hear each change until they leave", () => {
        const { settings } = setup();
        const seen: boolean[] = [];
        const off = settings.subscribe(() => seen.push(settings.get().enabled));
        settings.set({ enabled: true });
        settings.set({ enabled: false });
        off();
        settings.set({ enabled: true });
        expect(seen).toEqual([true, false]);
    });

    test("the value is the same object until something changes", () => {
        const { settings } = setup();
        const before = settings.get();
        expect(settings.get()).toBe(before);
        settings.set({ enabled: true });
        expect(settings.get()).not.toBe(before);
    });

    test("a failed save keeps the value for this run", async () => {
        const settings = createAlertSettings({
            load: () => Promise.resolve({}),
            save: () => Promise.reject(new Error("full")),
        });
        await settings.load();
        settings.set({ enabled: true });
        await Promise.resolve();
        expect(settings.get().enabled).toBe(true);
    });
});
