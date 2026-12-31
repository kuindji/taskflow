import { describe, expect, test } from "bun:test";
import type {
    MobilePushRegisterPayload,
    MobilePushRegisterResponse,
    PhoneAlertSettings,
    PushRegistration,
} from "@taskflow/shared";

import type { PushPermission } from "../native/push";
import {
    createPushSync,
    pushStatusLine,
    RELAY_RETRY_MAX_MS,
    RELAY_RETRY_MS,
    TOKEN_WAIT_MS,
    type PushConnectionRelay,
    type PushStatus,
} from "./push-sync";
import { createRelayStore, RelayUnsupportedError, type RelayEntry } from "./relay-access";

const ON: PhoneAlertSettings = { enabled: true, requests: true, finished: false };
const OFF: PhoneAlertSettings = { ...ON, enabled: false };
const PHONE: PushRegistration = {
    token: "aa",
    bundleId: "com.bearingkind.taskflow.dev",
    environment: "development",
};
const READY: MobilePushRegisterResponse = { key: "set", lastError: null };

const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

interface Sent {
    machine: string;
    payload: MobilePushRegisterPayload;
    answer: (response: MobilePushRegisterResponse) => void;
    fail: (error: Error) => void;
}

function setup(
    initial: {
        settings?: PhoneAlertSettings;
        permission?: PushPermission;
        connected?: boolean;
        /** What iOS answers when asked. */
        answer?: PushPermission;
        /** Requests wait for the test instead of getting `READY`. */
        manual?: boolean;
        relay?: (machine: string) => PushConnectionRelay;
    } = {},
) {
    const world = {
        settings: initial.settings ?? ON,
        loaded: true,
        permission: initial.permission ?? "granted",
        anyChatOn: false,
        active: true,
        response: READY,
        connection: initial.connected === false ? null : { machine: "a", epoch: 1 },
        read: (): Promise<PushRegistration> => Promise.resolve(PHONE),
        now: 0,
    };
    const sent: Sent[] = [];
    const timers: { run: () => void; delayMs: number; cancelled: boolean }[] = [];
    let asked = 0;
    let reads = 0;
    let tokenListener: (token: string) => void = () => {};
    const sync = createPushSync({
        permission: () => Promise.resolve(world.permission),
        askPermission: () => {
            asked += 1;
            world.permission = initial.answer ?? "granted";
            return Promise.resolve(world.permission);
        },
        readRegistration: () => {
            reads += 1;
            return world.read();
        },
        onTokenChange: (run) => {
            tokenListener = run;
            return () => {
                tokenListener = () => {};
            };
        },
        settings: { get: () => world.settings, isLoaded: () => world.loaded },
        anyChatOn: () => world.anyChatOn,
        isActive: () => world.active,
        connection: () => {
            const { connection } = world;
            if (!connection) return null;
            return {
                isCurrent: () => world.connection === connection,
                send: (payload) =>
                    new Promise((resolve, reject) => {
                        const { machine } = connection;
                        sent.push({ machine, payload, answer: resolve, fail: reject });
                        if (!initial.manual) resolve(world.response);
                    }),
                relay: initial.relay?.(connection.machine) ?? null,
            };
        },
        now: () => world.now,
        schedule: (run, delayMs) => {
            const timer = { run, delayMs, cancelled: false };
            timers.push(timer);
            return () => {
                timer.cancelled = true;
            };
        },
    });
    return {
        world,
        sent,
        sync,
        timers,
        asked: () => asked,
        reads: () => reads,
        newToken: (token: string) => tokenListener(token),
        async run() {
            sync.sync();
            await settle();
        },
        payloads: () => sent.map(({ payload }) => payload),
    };
}

describe("registering", () => {
    test("the first connection sends the token and the switches", async () => {
        const t = setup();
        await t.run();
        expect(t.payloads()).toEqual([{ registration: PHONE, alerts: ON }]);
        expect(t.sync.getStatus()).toBe("ready");
    });

    test("a reconnect sends again without reading the token again", async () => {
        const t = setup();
        await t.run();
        t.world.connection = null;
        await t.run();
        expect(t.sync.getStatus()).toBe("checking");
        t.world.connection = { machine: "a", epoch: 2 };
        await t.run();
        expect(t.sent).toHaveLength(2);
        expect(t.reads()).toBe(1);
        expect(t.sync.getStatus()).toBe("ready");
    });

    test("nothing is sent before the switches are loaded", async () => {
        const t = setup({ permission: "undetermined" });
        t.world.loaded = false;
        await t.run();
        expect(t.sent).toHaveLength(0);
        expect(t.asked()).toBe(0);
    });

    test("the answer of a machine left meanwhile is dropped", async () => {
        const t = setup({ manual: true });
        await t.run();
        t.world.connection = { machine: "b", epoch: 2 };
        t.sync.sync();
        t.sent[0]?.answer({ key: "missing", lastError: null });
        await settle();
        expect(t.sync.getStatus()).toBe("checking");
        expect(t.sent[1]?.machine).toBe("b");
        t.sent[1]?.answer(READY);
        await settle();
        expect(t.sync.getStatus()).toBe("ready");
    });

    test("a machine left while iOS is asked gets nothing", async () => {
        const t = setup();
        let give: (registration: PushRegistration) => void = () => {};
        t.world.read = () => new Promise((resolve) => (give = resolve));
        await t.run();
        t.world.connection = { machine: "b", epoch: 2 };
        t.sync.sync();
        give(PHONE);
        await settle();
        expect(t.sent.map(({ machine }) => machine)).toEqual(["b"]);
    });

    test("quick flips of a switch end with the last state sent", async () => {
        const t = setup({ manual: true });
        await t.run();
        for (const settings of [OFF, ON, OFF]) {
            t.world.settings = settings;
            t.sync.sync();
        }
        t.sent[0]?.answer(READY);
        await settle();
        t.sent[1]?.answer(READY);
        await settle();
        expect(t.sent).toHaveLength(2);
        expect(t.sent[1]?.payload.alerts).toEqual(OFF);
        expect(t.sync.getStatus()).toBe("off");
    });

    test("with everything off the machine still hears it, and iOS isn't asked", async () => {
        const t = setup({ settings: OFF, permission: "undetermined" });
        await t.run();
        expect(t.payloads()).toEqual([{ registration: null, alerts: OFF }]);
        expect(t.asked()).toBe(0);
        expect(t.sync.getStatus()).toBe("off");
    });

    test("a failed request is tried again at the next chance", async () => {
        const t = setup({ manual: true });
        await t.run();
        t.sent[0]?.fail(new Error("Request timed out"));
        await settle();
        expect(t.sync.getStatus()).toBe("checking");
        t.sync.sync();
        await settle();
        t.sent[1]?.answer(READY);
        await settle();
        expect(t.sync.getStatus()).toBe("ready");
    });

    test("nothing happens after dispose", async () => {
        const t = setup({ manual: true });
        await t.run();
        t.sync.dispose();
        t.sent[0]?.answer(READY);
        t.newToken("bb");
        await t.run();
        expect(t.sent).toHaveLength(1);
        expect(t.sync.getStatus()).toBe("checking");
    });
});

describe("permission", () => {
    test("asks when notifications are on, and registers after a yes", async () => {
        const t = setup({ permission: "undetermined" });
        await t.run();
        expect(t.asked()).toBe(1);
        expect(t.payloads()).toEqual([{ registration: PHONE, alerts: ON }]);
    });

    test("a chat set to On from the desktop asks too", async () => {
        const t = setup({ settings: OFF, permission: "undetermined" });
        await t.run();
        expect(t.asked()).toBe(0);
        t.world.anyChatOn = true;
        await t.run();
        expect(t.asked()).toBe(1);
        expect(t.sent.at(-1)?.payload).toEqual({ registration: PHONE, alerts: OFF });
        expect(t.sync.getStatus()).toBe("ready");
    });

    test("denied: no registration, and the status says so", async () => {
        const t = setup({ permission: "denied" });
        await t.run();
        expect(t.asked()).toBe(0);
        expect(t.reads()).toBe(0);
        expect(t.payloads()).toEqual([{ registration: null, alerts: ON }]);
        expect(t.sync.getStatus()).toBe("denied");
    });

    test("asks once per run, also when iOS keeps the answer open", async () => {
        const t = setup({ permission: "undetermined", answer: "undetermined" });
        await t.run();
        await t.run();
        expect(t.asked()).toBe(1);
        expect(t.sync.getStatus()).toBe("checking");
    });

    test("waits with the question until the app is active", async () => {
        const t = setup({ permission: "undetermined" });
        t.world.active = false;
        await t.run();
        expect(t.asked()).toBe(0);
        t.world.active = true;
        await t.run();
        expect(t.asked()).toBe(1);
    });

    test("asks without a connection", async () => {
        const t = setup({ permission: "undetermined", connected: false });
        await t.run();
        expect(t.asked()).toBe(1);
        expect(t.sent).toHaveLength(0);
    });

    test("allowed later in iOS Settings", async () => {
        const t = setup({ permission: "denied" });
        await t.run();
        t.world.permission = "granted";
        await t.run();
        expect(t.sent.at(-1)?.payload.registration).toEqual(PHONE);
        expect(t.sync.getStatus()).toBe("ready");
    });
});

describe("the machine's answer", () => {
    test("no key", async () => {
        const t = setup();
        t.world.response = { key: "missing", lastError: null };
        await t.run();
        expect(t.sync.getStatus()).toBe("no-key");
    });

    test("the last notification failed", async () => {
        const t = setup();
        t.world.response = { key: "set", lastError: "Apple refused the key." };
        await t.run();
        const status = t.sync.getStatus();
        expect(status).toEqual({ error: "Apple refused the key." });
        await t.run();
        expect(t.sync.getStatus()).toBe(status);
    });

    test("an older Taskflow", async () => {
        const t = setup({ manual: true });
        await t.run();
        t.sent[0]?.fail(
            new Error('Message type "mobile:push-register" is not permitted for mobile'),
        );
        await settle();
        expect(t.sync.getStatus()).toBe("old-machine");
    });

    test("listeners hear a change, and only a change", async () => {
        const t = setup();
        const heard: unknown[] = [];
        t.sync.subscribe(() => heard.push(t.sync.getStatus()));
        await t.run();
        await t.run();
        expect(heard).toEqual(["checking", "ready"]);
    });
});

describe("the token", () => {
    test("without one the device is unavailable, and the next connection registers", async () => {
        const t = setup();
        t.world.read = () => Promise.reject(new Error("no token"));
        await t.run();
        expect(t.sync.getStatus()).toBe("unavailable");
        expect(t.payloads()).toEqual([{ registration: null, alerts: ON }]);
        t.world.read = () => Promise.resolve(PHONE);
        t.world.connection = { machine: "a", epoch: 2 };
        await t.run();
        expect(t.sent.at(-1)?.payload.registration).toEqual(PHONE);
        expect(t.sync.getStatus()).toBe("ready");
    });

    test("a listener that fires during the read causes one registration", async () => {
        const t = setup();
        t.world.read = () => {
            t.newToken(PHONE.token);
            return Promise.resolve(PHONE);
        };
        await t.run();
        t.newToken(PHONE.token);
        await settle();
        expect(t.reads()).toBe(1);
        expect(t.sent).toHaveLength(1);
    });

    test("a new token is registered without reading", async () => {
        const t = setup();
        await t.run();
        t.newToken("bb");
        await settle();
        expect(t.reads()).toBe(1);
        expect(t.sent.at(-1)?.payload.registration).toEqual({ ...PHONE, token: "bb" });
    });

    test("a read iOS leaves open doesn't hold the rest, and counts when it ends", async () => {
        const t = setup();
        let give: (registration: PushRegistration) => void = () => {};
        t.world.read = () => new Promise((resolve) => (give = resolve));
        await t.run();
        expect(t.sent).toHaveLength(0);
        const wait = t.timers.at(-1);
        expect(wait?.delayMs).toBe(TOKEN_WAIT_MS);
        wait?.run();
        await settle();
        expect(t.sync.getStatus()).toBe("unavailable");
        // Later changes don't wait for it again.
        t.world.settings = { ...ON, finished: true };
        await t.run();
        expect(t.payloads().at(-1)).toEqual({ registration: null, alerts: t.world.settings });
        give(PHONE);
        await settle();
        expect(t.reads()).toBe(1);
        expect(t.sent.at(-1)?.payload.registration).toEqual(PHONE);
        expect(t.sync.getStatus()).toBe("ready");
    });
});

describe("through the relay", () => {
    const URL = "https://relay.example";
    const RELAY: MobilePushRegisterResponse = { key: "missing", route: "relay", lastError: null };
    const NONE: MobilePushRegisterResponse = { key: "missing", route: "none", lastError: null };
    const OWN_KEY: MobilePushRegisterResponse = { key: "set", route: "own-key", lastError: null };
    const DAY = 24 * 60 * 60_000;

    interface Asked {
        machine: string;
        token: string;
        give: () => void;
        fail: (error: Error) => void;
    }

    /** Requests to the machine wait for the test; so do those to the relay with `slow`. */
    function withRelay(options: Parameters<typeof setup>[0] & { slow?: boolean } = {}) {
        const { slow, ...initial } = options;
        const disk = { raw: null as string | null, failing: false, full: false };
        const store = createRelayStore({
            read: () =>
                disk.failing ? Promise.reject(new Error("locked")) : Promise.resolve(disk.raw),
            write: (raw) => {
                if (disk.full) return Promise.reject(new Error("no write"));
                disk.raw = raw;
                return Promise.resolve();
            },
            now: () => t.world.now,
        });
        const relay = { error: null as Error | null };
        const requests: Asked[] = [];
        const t = setup({
            manual: true,
            ...initial,
            relay: (machine) => ({
                device: machine,
                current: ({ token }) => store.current(machine, token, URL),
                request: ({ token }) =>
                    new Promise((resolve, reject) => {
                        const n = requests.length + 1;
                        const give = () => resolve(entry(n, { device: machine, token }));
                        requests.push({ machine, token, give, fail: reject });
                        if (relay.error) reject(relay.error);
                        else if (!slow) give();
                    }),
                add: store.add,
                confirm: store.confirm,
                drop: store.drop,
            }),
        });
        /** The ticket's number for renewals, or null when none was sent. */
        const entry = (n: number, overrides: Partial<RelayEntry> = {}): RelayEntry => ({
            device: "a",
            url: URL,
            token: PHONE.token,
            ticket: `ticket-${n}`,
            renewAt: t.world.now + 30 * DAY,
            keyId: `key-${n}`,
            secret: `secret-${n}`,
            ...overrides,
        });
        const access = (n: number) => ({
            url: URL,
            ticket: `ticket-${n}`,
            key: { id: `key-${n}`, secret: `secret-${n}` },
        });
        return {
            ...t,
            store,
            disk,
            relay,
            requests,
            entry,
            registration: (n?: number): PushRegistration =>
                n === undefined ? PHONE : { ...PHONE, relay: access(n) },
            stored: () => JSON.parse(disk.raw ?? "[]") as RelayEntry[],
            registrations: () => t.payloads().map(({ registration }) => registration),
            async have(...entries: RelayEntry[]) {
                for (const one of entries) {
                    await store.add(one);
                    await store.confirm(one);
                }
            },
            async answer(...responses: (MobilePushRegisterResponse | Error)[]) {
                for (const response of responses) {
                    const last = t.sent.at(-1);
                    if (response instanceof Error) last?.fail(response);
                    else last?.answer(response);
                    await settle();
                }
            },
            /** The planned tries that weren't cancelled or used. */
            retries: () =>
                t.timers.filter(
                    ({ delayMs, cancelled }) => !cancelled && delayMs !== TOKEN_WAIT_MS,
                ),
            async retry() {
                const timer = this.retries().at(-1);
                if (!timer) throw new Error("no retry is planned");
                timer.cancelled = true;
                t.world.now += timer.delayMs;
                timer.run();
                await settle();
            },
        };
    }

    test("the first ticket: registers without, then with it, and confirms it", async () => {
        const t = withRelay();
        await t.run();
        expect(t.registrations()).toEqual([PHONE]);
        await t.answer(NONE);
        expect(t.payloads()).toEqual([
            { registration: PHONE, alerts: ON },
            { registration: t.registration(1), alerts: ON },
        ]);
        // Stored before the machine hears of it.
        expect(t.stored()).toEqual([t.entry(1, { pending: true })]);
        await t.answer(RELAY);
        expect(t.stored()).toEqual([t.entry(1)]);
        expect(t.sync.getStatus()).toBe("ready");
        expect(t.retries()).toEqual([]);
        await t.run();
        await t.answer(RELAY);
        expect(t.registrations().at(-1)).toEqual(t.registration(1));
        expect(t.requests).toHaveLength(1);
    });

    test("a machine with its own key never leads to the relay", async () => {
        const t = withRelay();
        await t.run();
        await t.answer(OWN_KEY);
        expect(t.sync.getStatus()).toBe("ready");
        expect(t.requests).toHaveLength(0);
        expect(t.disk.raw).toBeNull();
    });

    test("an own key neither confirms nor drops a ticket", async () => {
        const t = withRelay();
        await t.store.add(t.entry(1));
        await t.run();
        await t.answer({ ...OWN_KEY, lastError: "Apple refused the key." });
        expect(t.stored()).toEqual([t.entry(1, { pending: true })]);
        expect(t.sync.getStatus()).toEqual({ error: "Apple refused the key." });
    });

    test("a key added on the machine and removed again brings the same ticket back", async () => {
        const t = withRelay();
        await t.have(t.entry(1));
        for (const answer of [RELAY, OWN_KEY, RELAY]) {
            await t.run();
            await t.answer(answer);
            expect(t.sync.getStatus()).toBe("ready");
        }
        expect(t.registrations()).toEqual([1, 1, 1].map(t.registration));
        expect(t.requests).toHaveLength(0);
    });

    test("an old ticket is confirmed first and then renewed", async () => {
        const t = withRelay();
        await t.have(t.entry(7));
        t.world.now = 30 * DAY;
        await t.run();
        await t.answer(RELAY);
        expect(t.registrations()).toEqual([t.registration(7), t.registration(1)]);
        await t.answer(RELAY);
        expect(t.stored().map(({ keyId, expiresAt }) => [keyId, expiresAt])).toEqual([
            ["key-7", 30 * DAY + 60 * 60_000],
            ["key-1", undefined],
        ]);
        expect(t.sync.getStatus()).toBe("ready");
    });

    test("a failed renewal of a working ticket stays ready and is tried again", async () => {
        const t = withRelay();
        await t.have(t.entry(7));
        t.world.now = 30 * DAY;
        t.relay.error = new Error("The relay answered 500");
        await t.run();
        await t.answer(RELAY);
        expect(t.sync.getStatus()).toBe("ready");
        expect(t.requests).toHaveLength(1);
        // Confirming the old one again doesn't cut the wait short.
        await t.run();
        await t.answer(RELAY);
        expect(t.requests).toHaveLength(1);
        t.relay.error = null;
        await t.retry();
        await t.answer(RELAY, RELAY);
        expect(t.requests).toHaveLength(2);
        expect(t.registrations().at(-1)).toEqual(t.registration(2));
        expect(t.sync.getStatus()).toBe("ready");
        expect(t.retries()).toEqual([]);
    });

    test("a ticket that is due again right away isn't renewed in a loop", async () => {
        const t = withRelay();
        await t.have(t.entry(7, { renewAt: 0 }));
        t.world.now = 1;
        const { now } = t.world;
        await t.run();
        await t.answer(RELAY);
        // This phone's clock is far ahead of the relay's.
        t.world.now = now + 60 * DAY;
        await t.answer(RELAY);
        for (let i = 0; i < 3; i += 1) {
            await t.run();
            await t.answer(RELAY);
        }
        expect(t.requests).toHaveLength(1);
        expect(t.sync.getStatus()).toBe("ready");
        expect(t.retries().map(({ delayMs }) => delayMs)).toEqual([RELAY_RETRY_MS]);
    });

    test("a refused ticket is dropped and replaced once", async () => {
        const t = withRelay();
        await t.have(t.entry(7));
        await t.run();
        await t.answer(NONE);
        expect(t.registrations()).toEqual([t.registration(7), t.registration(1)]);
        expect(t.stored().map(({ keyId }) => keyId)).toEqual(["key-1"]);
        // The new one is refused too.
        await t.answer(NONE);
        expect(t.stored()).toEqual([]);
        expect(t.sync.getStatus()).toBe("relay-failed");
        for (let i = 0; i < 10; i += 1) {
            await t.run();
            await t.answer(NONE);
            expect(t.registrations().at(-1)).toEqual(PHONE);
            expect(t.sync.getStatus()).toBe("relay-failed");
        }
        expect(t.requests).toHaveLength(1);
        expect(t.retries().map(({ delayMs }) => delayMs)).toEqual([RELAY_RETRY_MS]);
        await t.retry();
        await t.answer(NONE, RELAY);
        expect(t.requests).toHaveLength(2);
        expect(t.registrations().at(-1)).toEqual(t.registration(2));
        expect(t.sync.getStatus()).toBe("ready");
    });

    test("a new device token gets a new ticket", async () => {
        const t = withRelay();
        await t.have(t.entry(7));
        await t.run();
        await t.answer(RELAY);
        t.newToken("bb");
        await settle();
        expect(t.registrations().at(-1)).toEqual({ ...PHONE, token: "bb" });
        await t.answer(NONE);
        expect(t.requests.map(({ token }) => token)).toEqual(["bb"]);
        expect(t.registrations().at(-1)).toEqual({ ...t.registration(1), token: "bb" });
    });

    test("a lost answer to a new ticket sends it again, then confirms it", async () => {
        const t = withRelay();
        await t.have(t.entry(7));
        t.world.now = 30 * DAY;
        await t.run();
        await t.answer(RELAY, new Error("Request timed out"));
        expect(t.sync.getStatus()).toBe("ready");
        expect(t.stored().map(({ keyId, pending }) => [keyId, pending])).toEqual([
            ["key-7", undefined],
            ["key-1", true],
        ]);
        await t.retry();
        expect(t.registrations().at(-1)).toEqual(t.registration(1));
        await t.answer(RELAY);
        expect(t.stored().map(({ expiresAt }) => expiresAt !== undefined)).toEqual([true, false]);
        expect(t.requests).toHaveLength(1);
        expect(t.retries()).toEqual([]);
    });

    test("a new ticket is sent again until an answer comes, however many are lost", async () => {
        const t = withRelay();
        await t.run();
        await t.answer(NONE, new Error("Request timed out"));
        for (const wait of [1, 2, 4]) {
            expect(t.retries().map(({ delayMs }) => delayMs)).toEqual([wait * RELAY_RETRY_MS]);
            // Losing more answers during the wait doesn't make it longer.
            await t.run();
            await t.answer(new Error("Request timed out"));
            await t.retry();
            expect(t.registrations().at(-1)).toEqual(t.registration(1));
            await t.answer(new Error("Request timed out"));
        }
        await t.retry();
        await t.answer(RELAY);
        expect(t.sync.getStatus()).toBe("ready");
        expect(t.requests).toHaveLength(1);
        expect(t.retries()).toEqual([]);
    });

    test("a refused ticket that can't be deleted isn't sent again", async () => {
        const t = withRelay();
        await t.have(t.entry(7));
        t.disk.full = true;
        await t.run();
        await t.answer(NONE);
        expect(t.sync.getStatus()).toBe("relay-failed");
        await t.run();
        expect(t.registrations()).toEqual([t.registration(7), PHONE]);
        await t.answer(NONE);
        t.disk.full = false;
        await t.retry();
        expect(t.registrations().at(-1)).toEqual(PHONE);
        await t.answer(NONE, RELAY);
        expect(t.stored().map(({ keyId }) => keyId)).toEqual(["key-2"]);
        expect(t.sync.getStatus()).toBe("ready");
    });

    test("a ticket whose confirmation can't be saved isn't replaced yet", async () => {
        const t = withRelay();
        await t.store.add(t.entry(7, { renewAt: 0 }));
        t.disk.full = true;
        await t.run();
        await t.answer(RELAY);
        // The machine uses this key, and a new ticket would take its place.
        expect(t.requests).toHaveLength(0);
        expect(t.stored().map(({ keyId }) => keyId)).toEqual(["key-7"]);
        expect(t.sync.getStatus()).toBe("ready");
        t.disk.full = false;
        await t.retry();
        await t.answer(RELAY, RELAY);
        expect(t.stored().map(({ keyId }) => keyId)).toEqual(["key-7", "key-1"]);
        expect(t.retries()).toEqual([]);
    });

    test("a lost first answer changes nothing", async () => {
        const t = withRelay();
        await t.have(t.entry(7));
        const { raw } = t.disk;
        await t.run();
        await t.answer(new Error("Request timed out"));
        expect(t.disk.raw).toBe(raw);
        expect(t.requests).toHaveLength(0);
        expect(t.sync.getStatus()).toBe("checking");
    });

    test("a key set during the renewal wins, and the new ticket stays for later", async () => {
        const t = withRelay();
        await t.run();
        await t.answer(NONE, OWN_KEY);
        expect(t.sync.getStatus()).toBe("ready");
        expect(t.stored()).toEqual([t.entry(1, { pending: true })]);
        await t.run();
        await t.answer(RELAY);
        expect(t.registrations().at(-1)).toEqual(t.registration(1));
        expect(t.requests).toHaveLength(1);
    });

    test("an older Taskflow works with its key, and without one has to be updated", async () => {
        const t = withRelay();
        await t.run();
        await t.answer({ key: "set", lastError: null });
        expect(t.sync.getStatus()).toBe("ready");
        await t.run();
        await t.answer({ key: "missing", lastError: null });
        expect(t.sync.getStatus()).toBe("old-machine");
        expect(t.requests).toHaveLength(0);
    });

    test("the refusal of an earlier ticket is no longer news", async () => {
        const t = withRelay();
        await t.have(t.entry(7));
        await t.run();
        await t.answer({ ...RELAY, lastError: "The relay refused the ticket." });
        expect(t.sync.getStatus()).toBe("ready");
        await t.run();
        await t.answer({ ...RELAY, lastError: "Too many notifications at once." });
        expect(t.sync.getStatus()).toEqual({ error: "Too many notifications at once." });
    });

    test.each<[string, Parameters<typeof setup>[0], PushStatus]>([
        ["switched off", { settings: OFF }, "off"],
        ["denied", { permission: "denied" }, "denied"],
    ])("%s: the relay isn't asked", async (_, initial, status) => {
        const t = withRelay(initial);
        await t.run();
        await t.answer(NONE);
        expect(t.requests).toHaveLength(0);
        expect(t.sent).toHaveLength(1);
        expect(t.sync.getStatus()).toBe(status);
    });

    test("the wait doubles up to an hour, and coming back to the app doesn't shorten it", async () => {
        const t = withRelay();
        t.relay.error = new Error("The relay answered 500");
        await t.run();
        await t.answer(NONE);
        const waits: number[] = [];
        for (let i = 0; i < 8; i += 1) {
            expect(t.sync.getStatus()).toBe("relay-failed");
            await t.run();
            await t.answer(NONE);
            expect(t.requests).toHaveLength(i + 1);
            waits.push(...t.retries().map(({ delayMs }) => delayMs));
            await t.retry();
            await t.answer(NONE);
        }
        expect(waits.map((ms) => ms / RELAY_RETRY_MS)).toEqual([1, 2, 4, 8, 16, 32, 60, 60]);
        expect(RELAY_RETRY_MAX_MS).toBe(60 * RELAY_RETRY_MS);
    });

    test("a device without App Attest isn't asked again", async () => {
        const t = withRelay();
        t.relay.error = new RelayUnsupportedError("no");
        for (let i = 0; i < 3; i += 1) {
            await t.run();
            await t.answer(NONE);
            expect(t.sync.getStatus()).toBe("relay-unsupported");
        }
        expect(t.requests).toHaveLength(1);
        expect(t.retries()).toEqual([]);
    });

    test("dispose cancels the next try", async () => {
        const t = withRelay();
        t.relay.error = new Error("The relay answered 500");
        await t.run();
        await t.answer(NONE);
        expect(t.retries()).toHaveLength(1);
        t.sync.dispose();
        expect(t.retries()).toHaveLength(0);
    });

    test("one machine's wait doesn't hold up another", async () => {
        const t = withRelay();
        t.relay.error = new Error("The relay answered 500");
        await t.run();
        await t.answer(NONE);
        t.relay.error = null;
        t.world.connection = { machine: "b", epoch: 2 };
        await t.run();
        await t.answer(NONE, RELAY);
        expect(t.requests.map(({ machine }) => machine)).toEqual(["a", "b"]);
        expect(t.sync.getStatus()).toBe("ready");
        // Back on the first one, which still waits.
        t.world.connection = { machine: "a", epoch: 3 };
        await t.run();
        await t.answer(NONE);
        expect(t.requests).toHaveLength(2);
        expect(t.sync.getStatus()).toBe("relay-failed");
    });

    test("a machine left during the request stores nothing and sends nothing", async () => {
        const t = withRelay({ slow: true });
        await t.run();
        await t.answer(NONE);
        t.world.connection = { machine: "b", epoch: 2 };
        t.requests[0]?.give();
        await settle();
        expect(t.disk.raw).toBeNull();
        expect(t.sent).toHaveLength(1);
        expect(t.retries()).toEqual([]);
    });

    test("a request that fails after a switch says nothing about the next machine", async () => {
        for (const error of [new Error("no"), new RelayUnsupportedError("no")]) {
            const t = withRelay({ slow: true });
            const heard: PushStatus[] = [];
            t.sync.subscribe(() => heard.push(t.sync.getStatus()));
            await t.run();
            await t.answer(NONE);
            t.world.connection = { machine: "b", epoch: 2 };
            t.requests[0]?.fail(error);
            await settle();
            expect(heard).toEqual(["checking"]);
        }
    });

    test("a ticket that can't be stored isn't sent", async () => {
        const t = withRelay({ slow: true });
        await t.run();
        await t.answer(NONE);
        t.disk.failing = true;
        t.requests[0]?.give();
        await settle();
        expect(t.sent).toHaveLength(1);
        expect(t.sync.getStatus()).toBe("relay-failed");
        expect(t.retries()).toHaveLength(1);
    });

    test("an unreadable Keychain doesn't stop a machine with its own key", async () => {
        const t = withRelay();
        await t.have(t.entry(7));
        t.disk.failing = true;
        await t.run();
        await t.answer(OWN_KEY);
        expect(t.registrations()).toEqual([PHONE]);
        expect(t.sync.getStatus()).toBe("ready");
        // Without a key it is tried again, and no new ticket takes the place of the unread one.
        await t.run();
        await t.answer(NONE);
        expect(t.requests).toHaveLength(0);
        expect(t.sync.getStatus()).toBe("relay-failed");
        t.disk.failing = false;
        await t.retry();
        await t.answer(RELAY);
        expect(t.registrations().at(-1)).toEqual(t.registration(7));
        expect(t.sync.getStatus()).toBe("ready");
        expect(t.retries()).toEqual([]);
    });
});

describe("the line in Settings", () => {
    test.each<[PushStatus, string | null]>([
        ["off", null],
        ["checking", null],
        ["ready", "Notifications also arrive while the app is closed."],
        [
            "no-key",
            "Only while the app is open. To get them when it's closed, add a push key on studio: Settings → Mobile Access.",
        ],
        ["denied", "Notifications are turned off for Taskflow in iOS Settings."],
        ["old-machine", "Update Taskflow on studio to get notifications while the app is closed."],
        ["unavailable", "This device can't receive notifications while the app is closed."],
        [
            "relay-failed",
            "Couldn't set up notifications for when the app is closed. Taskflow will try again.",
        ],
        [
            "relay-unsupported",
            "This device can't confirm that it runs the real app, so notifications only arrive while the app is open.",
        ],
        [{ error: "Apple said no." }, "The last notification wasn't sent. Apple said no."],
    ])("%p", (status, line) => {
        expect(pushStatusLine(status, "studio")).toBe(line);
    });
});
