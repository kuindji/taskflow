import { describe, expect, test } from "bun:test";

import { createAlertPreference } from "./alert-preference";

function setup() {
    let settle: { resolve: (v: boolean | null) => void; reject: (e: Error) => void } | null = null;
    const saved: boolean[] = [];
    const preference = createAlertPreference({
        load: () => new Promise((resolve, reject) => (settle = { resolve, reject })),
        save: (enabled) => {
            saved.push(enabled);
            return Promise.resolve();
        },
    });
    return {
        preference,
        saved,
        answer: (value: boolean | null) => settle?.resolve(value),
        fail: () => settle?.reject(new Error("storage")),
    };
}

describe("createAlertPreference", () => {
    test("is off until the stored value has loaded", async () => {
        const { preference, answer } = setup();
        expect(preference.isEnabled()).toBe(false);
        const load = preference.load();
        expect(preference.isEnabled()).toBe(false);
        let changes = 0;
        preference.subscribe(() => (changes += 1));
        answer(true);
        await load;
        expect(preference.isEnabled()).toBe(true);
        expect(changes).toBe(1);
    });

    test("nothing stored, or a failed read, means on", async () => {
        const empty = setup();
        const load = empty.preference.load();
        empty.answer(null);
        await load;
        expect(empty.preference.isEnabled()).toBe(true);

        const broken = setup();
        const failed = broken.preference.load();
        broken.fail();
        await failed;
        expect(broken.preference.isEnabled()).toBe(true);
    });

    test("stored off stays off", async () => {
        const { preference, answer } = setup();
        const load = preference.load();
        answer(false);
        await load;
        expect(preference.isEnabled()).toBe(false);
    });

    test("a set before the load ends wins", async () => {
        const { preference, answer } = setup();
        const load = preference.load();
        preference.set(false);
        answer(true);
        await load;
        expect(preference.isEnabled()).toBe(false);
    });

    test("set saves and notifies, and a failed save changes nothing here", async () => {
        const { preference, saved } = setup();
        const seen: boolean[] = [];
        const off = preference.subscribe(() => seen.push(preference.isEnabled()));
        preference.set(true);
        preference.set(false);
        expect(saved).toEqual([true, false]);
        expect(seen).toEqual([true, false]);
        off();
        preference.set(true);
        expect(seen).toHaveLength(2);

        const unsaved = createAlertPreference({
            load: () => Promise.resolve(null),
            save: () => Promise.reject(new Error("full")),
        });
        unsaved.set(false);
        await Promise.resolve();
        expect(unsaved.isEnabled()).toBe(false);
    });
});
