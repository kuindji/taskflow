import { describe, expect, test } from "bun:test";

import { createRelayStore, type RelayEntry } from "./relay-access";

const URL = "https://relay.example";
const HOUR = 60 * 60_000;

function entry(keyId: string, overrides: Partial<RelayEntry> = {}): RelayEntry {
    return {
        device: "pair-a",
        url: URL,
        token: "aa",
        ticket: `ticket-${keyId}`,
        renewAt: 1_000,
        keyId,
        secret: `secret-${keyId}`,
        ...overrides,
    };
}

function setup(raw: string | null = null) {
    const disk = { raw, writes: 0, failing: false, now: 0 };
    const open = () =>
        createRelayStore({
            read: async () => {
                if (disk.failing) throw new Error("locked");
                return disk.raw;
            },
            write: async (next) => {
                // Slow, so two changes at once would overlap.
                await new Promise((resolve) => setTimeout(resolve, 1));
                disk.writes += 1;
                disk.raw = next;
            },
            now: () => disk.now,
        });
    return {
        disk,
        open,
        store: open(),
        saved: () => JSON.parse(disk.raw ?? "[]") as RelayEntry[],
        keys: () => (JSON.parse(disk.raw ?? "[]") as RelayEntry[]).map(({ keyId }) => keyId),
    };
}

describe("the relay store", () => {
    test("gives an entry only for its own device, token and address", async () => {
        const { store } = setup();
        await store.add(entry("k1"));
        expect((await store.current("pair-a", "aa", URL))?.keyId).toBe("k1");
        expect(await store.current("pair-b", "aa", URL)).toBeNull();
        expect(await store.current("pair-a", "bb", URL)).toBeNull();
        expect(await store.current("pair-a", "aa", "https://other.example")).toBeNull();
    });

    test("a new entry comes first and leaves the confirmed one, also after a restart", async () => {
        const { store, open, keys } = setup();
        await store.add(entry("k1"));
        await store.confirm(entry("k1"));
        await store.add(entry("k2"));
        expect(keys()).toEqual(["k1", "k2"]);
        expect((await store.current("pair-a", "aa", URL))?.keyId).toBe("k2");
        expect((await open().current("pair-a", "aa", URL))?.keyId).toBe("k2");
    });

    test("a new entry takes the place of an unconfirmed one of its device only", async () => {
        const { store, keys } = setup();
        await store.add(entry("k1"));
        await store.add(entry("other", { device: "pair-b" }));
        await store.add(entry("k2"));
        expect(keys()).toEqual(["other", "k2"]);
    });

    test("a confirmed entry ends the older ones of its device in an hour", async () => {
        const { store, disk, saved } = setup();
        await store.add(entry("k1"));
        await store.confirm(entry("k1"));
        await store.add(entry("other", { device: "pair-b" }));
        await store.add(entry("k2"));
        disk.now = 5;
        await store.confirm(entry("k2"));
        expect(saved()).toEqual([
            entry("k1", { expiresAt: 5 + HOUR }),
            entry("other", { device: "pair-b", pending: true }),
            entry("k2"),
        ]);
        expect((await store.current("pair-a", "aa", URL))?.keyId).toBe("k2");
    });

    test("confirming again writes nothing and moves no end", async () => {
        const { store, disk, saved } = setup();
        await store.add(entry("k1"));
        await store.confirm(entry("k1"));
        await store.add(entry("k2"));
        await store.confirm(entry("k2"));
        const { writes } = disk;
        disk.now = HOUR / 2;
        await store.confirm(entry("k2"));
        expect(disk.writes).toBe(writes);
        expect(saved()[0]?.expiresAt).toBe(HOUR);
    });

    test("a replaced entry is never current again, also when the new one is dropped", async () => {
        const { store } = setup();
        await store.add(entry("k1"));
        await store.confirm(entry("k1"));
        await store.add(entry("k2"));
        await store.confirm(entry("k2"));
        await store.drop(entry("k2"));
        expect(await store.current("pair-a", "aa", URL)).toBeNull();
    });

    test("dropping an unconfirmed entry leaves the confirmed one", async () => {
        const { store } = setup();
        await store.add(entry("k1"));
        await store.confirm(entry("k1"));
        await store.add(entry("k2"));
        await store.drop(entry("k2"));
        expect((await store.current("pair-a", "aa", URL))?.keyId).toBe("k1");
    });

    test("confirming or dropping what is gone changes nothing", async () => {
        const { store, disk } = setup();
        await store.add(entry("k1"));
        await store.forget("pair-a");
        const { writes } = disk;
        await store.confirm(entry("k1"));
        await store.drop(entry("k1"));
        await store.forget("pair-a");
        expect(disk.writes).toBe(writes);
        expect(disk.raw).toBe("[]");
    });

    test("forgets one pairing", async () => {
        const { store, keys } = setup();
        await store.add(entry("k1"));
        await store.add(entry("k2", { device: "pair-b" }));
        await store.forget("pair-a");
        expect(keys()).toEqual(["k2"]);
    });

    test("keeps only the given pairings, without what has expired", async () => {
        const { store, disk, keys } = setup();
        await store.add(entry("k1"));
        await store.confirm(entry("k1"));
        await store.add(entry("k2"));
        await store.confirm(entry("k2"));
        await store.add(entry("k3", { device: "pair-b" }));
        disk.now = HOUR - 1;
        await store.keepOnly(["pair-a"]);
        expect(keys()).toEqual(["k1", "k2"]);
        disk.now = HOUR;
        await store.keepOnly(["pair-a"]);
        expect(keys()).toEqual(["k2"]);
        await store.keepOnly([]);
        expect(keys()).toEqual([]);
    });

    test("a failed read rejects, writes nothing and doesn't stop later changes", async () => {
        const { store, disk, keys } = setup(JSON.stringify([entry("k1")]));
        disk.failing = true;
        const failed = await Promise.allSettled([
            store.keepOnly([]),
            store.add(entry("k2")),
            store.current("pair-a", "aa", URL),
        ]);
        expect(failed.map(({ status }) => status)).toEqual(["rejected", "rejected", "rejected"]);
        expect(disk.writes).toBe(0);
        disk.failing = false;
        await store.add(entry("k2"));
        expect(keys()).toEqual(["k1", "k2"]);
    });

    test("two changes at once both count", async () => {
        const { store, keys } = setup();
        await Promise.all([store.add(entry("k1")), store.add(entry("k2", { device: "pair-b" }))]);
        expect(keys()).toEqual(["k1", "k2"]);
    });

    test.each(["not json", "{}", '[{"keyId":"k1"},null]'])(
        "unreadable contents count as empty: %s",
        async (raw) => {
            const { store, keys } = setup(raw);
            expect(await store.current("pair-a", "aa", URL)).toBeNull();
            await store.add(entry("k2"));
            expect(keys()).toEqual(["k2"]);
        },
    );
});
