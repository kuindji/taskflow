import { describe, expect, test } from "bun:test";

import type { FetchInitLike, FetchLike, FetchResponseLike } from "@taskflow/mobile-core";
import { attestedText, RELAY_PATHS, type PushAddress } from "@taskflow/shared/push-relay";

import {
    createRelayStore,
    forgetPairingKeys,
    RelayUnsupportedError,
    requestTicket,
    type RelayEntry,
} from "./relay-access";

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

    test("a pairing that can't be forgotten yet is tried again until it is", async () => {
        const { store, disk, keys } = setup();
        await store.add(entry("k1"));
        const waiting: (() => void)[] = [];
        disk.failing = true;
        forgetPairingKeys("pair-a", { store, schedule: (run) => waiting.push(run) });
        await new Promise((resolve) => setTimeout(resolve, 5));
        expect(waiting).toHaveLength(1);
        disk.failing = false;
        waiting[0]?.();
        await new Promise((resolve) => setTimeout(resolve, 5));
        expect(keys()).toEqual([]);
        expect(waiting).toHaveLength(1);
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

describe("asking for a ticket", () => {
    const TOKEN = "AB".repeat(32);
    const ADDRESS: PushAddress = {
        token: TOKEN,
        bundleId: "com.example.app",
        environment: "development",
    };
    const SENT = { ...ADDRESS, token: TOKEN.toLowerCase() };
    const TICKET = { ticket: "v1.sealed-ticket_1", renewAt: 123 };
    const json = (value: unknown, status = 200) => Response.json(value, { status });

    function relay(answers: Partial<Record<string, () => Promise<FetchResponseLike>>> = {}) {
        const requests: { url: string; init: FetchInitLike }[] = [];
        const attested: string[] = [];
        const all: typeof answers = {
            [RELAY_PATHS.challenge]: async () => json({ challenge: "nonce.1" }),
            [RELAY_PATHS.ticket]: async () => json(TICKET),
            ...answers,
        };
        const fetch: FetchLike = (url, init) => {
            requests.push({ url, init });
            const answer = all[url.slice(URL.length)];
            return answer ? answer() : Promise.reject(new Error(`no route: ${url}`));
        };
        const attest = async (text: string) => {
            attested.push(text);
            return { keyId: "a+/=", attestation: "b+/=" };
        };
        return { requests, attested, fetch, attest, url: URL };
    }

    async function failure(promise: Promise<unknown>): Promise<string> {
        const error: unknown = await promise.then(
            () => null,
            (err: unknown) => err,
        );
        if (!(error instanceof Error)) throw new Error("it didn't fail");
        return error.message;
    }

    test("attests the challenge with the address, and sends both", async () => {
        const r = relay();
        expect(await requestTicket(ADDRESS, r)).toEqual(TICKET);
        expect(r.attested).toEqual([attestedText("nonce.1", SENT)]);
        expect(r.requests.map(({ url, init }) => [init.method, url])).toEqual([
            ["GET", `${URL}/v1/challenge`],
            ["POST", `${URL}/v1/tickets`],
        ]);
        expect(JSON.parse(r.requests[1]?.init.body ?? "")).toEqual({
            ...SENT,
            challenge: "nonce.1",
            keyId: "a+/=",
            attestation: "b+/=",
        });
    });

    const page = async () => new Response("<html>Log in</html>");
    test.each<[string, () => Promise<FetchResponseLike>, string]>([
        ["403", async () => json({ error: "refused" }, 403), "The relay answered 403"],
        ["429", async () => json({ error: "too-many-requests" }, 429), "The relay answered 429"],
        ["500", async () => json({ error: "internal" }, 500), "The relay answered 500"],
        ["a login page", page, "The relay's answer can't be read"],
        ["other JSON", async () => json({ ok: true }), "The relay's answer can't be read"],
        ["null", async () => json(null), "The relay's answer can't be read"],
        [
            "no network",
            () => Promise.reject(new Error(`failed: ${TOKEN}`)),
            "Couldn't reach the relay",
        ],
    ])("fails without naming the token: %s", async (_, answer, message) => {
        for (const path of [RELAY_PATHS.challenge, RELAY_PATHS.ticket]) {
            const r = relay({ [path]: answer });
            expect(await failure(requestTicket(ADDRESS, r))).toBe(message);
        }
    });

    test.each([
        { ticket: "has a space", renewAt: 1 },
        { ticket: "", renewAt: 1 },
        { ticket: "fine" },
        { ticket: "fine", renewAt: "1" },
    ])("a ticket the computer wouldn't take fails: %p", async (answer) => {
        const r = relay({ [RELAY_PATHS.ticket]: async () => json(answer) });
        expect(await failure(requestTicket(ADDRESS, r))).toBe("The relay's answer can't be read");
    });

    test("gives up on a relay that doesn't answer, and stops the request", async () => {
        const r = relay({ [RELAY_PATHS.challenge]: () => new Promise(() => {}) });
        const message = await failure(requestTicket(ADDRESS, { ...r, timeoutMs: 5 }));
        expect(message).toBe("The relay took too long");
        expect(r.requests[0]?.init.signal?.aborted).toBe(true);
    });

    test("sends nothing more when Apple answers too late", async () => {
        const r = relay();
        let give: () => void = () => {};
        const attest = () =>
            new Promise<{ keyId: string; attestation: string }>((resolve) => {
                give = () => resolve({ keyId: "a", attestation: "b" });
            });
        await failure(requestTicket(ADDRESS, { ...r, attest, timeoutMs: 5 }));
        give();
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(r.requests).toHaveLength(1);
    });

    test("an unsupported device stays recognizable", async () => {
        const r = relay();
        const attest = () => Promise.reject(new RelayUnsupportedError("no App Attest"));
        const error: unknown = await requestTicket(ADDRESS, { ...r, attest }).catch(
            (err: unknown) => err,
        );
        expect(error).toBeInstanceOf(RelayUnsupportedError);
        expect(r.requests).toHaveLength(1);
    });
});
