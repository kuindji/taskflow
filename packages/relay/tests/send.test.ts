import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { createHash } from "node:crypto";
import type { PushAddress, PushSendFailure, RelaySendRequest } from "@taskflow/shared/push-relay";
import type { RelayDeps } from "../src/env";
import { deriveKeys } from "../src/secrets";
import { sendNotification } from "../src/send";
import { sealTicket } from "../src/ticket";
import { BUNDLE_ID, captureLog, fakeApple, fakeEnv, type FakeEnv } from "./fake-env";
import { randomSecret } from "./helpers";

const NOW = Date.UTC(2026, 11, 31);
const HOUR = 60 * 60_000;
const YEAR = 365 * 24 * HOUR;
const TOKEN = "ab".repeat(32);
/** As the README says to make it. */
const TOKEN_HASH = createHash("sha256").update(TOKEN).digest("hex").slice(0, 32);
const GROUP = "0123456789abcdef".repeat(2);
const ENVELOPE = {
    v: 1,
    k: "k".repeat(11),
    n: "n".repeat(16),
    c: "sealed-text-".repeat(4),
} as const;
const PROBLEM: PushSendFailure = {
    ok: false,
    reason: "failed",
    message: "Taskflow's notification service has a problem.",
};

let env: FakeEnv;
let apple: ReturnType<typeof fakeApple>;
let deps: RelayDeps;
let log: ReturnType<typeof captureLog>;

beforeEach(() => {
    env = fakeEnv();
    apple = fakeApple();
    deps = { fetch: apple.fetch, now: () => NOW };
    log = captureLog();
});
afterEach(() => {
    log.restore();
});

interface TicketChanges extends Partial<PushAddress> {
    id?: string;
    issuedAt?: number;
    secret?: string;
}

async function ticketWith({ secret, ...changes }: TicketChanges = {}): Promise<string> {
    return sealTicket(await deriveKeys(secret ?? env.SEALING_SECRET), {
        id: "ticket-1",
        token: TOKEN,
        bundleId: BUNDLE_ID,
        environment: "production",
        issuedAt: NOW,
        ...changes,
    });
}

async function requestWith(changes: Partial<RelaySendRequest> = {}): Promise<RelaySendRequest> {
    return {
        ticket: changes.ticket ?? (await ticketWith()),
        envelope: ENVELOPE,
        group: GROUP,
        expiresAt: NOW + HOUR / 2,
        ...changes,
    };
}

async function send(changes: Partial<RelaySendRequest> = {}) {
    return sendNotification(await requestWith(changes), env, deps);
}

describe("what Apple gets", () => {
    test("is exactly the general text and the sealed box", async () => {
        expect(await send()).toEqual({ ok: true });
        expect(apple.sent).toHaveLength(1);
        const { url, init, headers, body } = apple.sent[0];
        expect(url).toBe(`https://api.push.apple.com/3/device/${TOKEN}`);
        expect(init.method).toBe("POST");
        expect(init.redirect).toBe("manual");
        const { authorization, ...others } = headers;
        expect(others).toEqual({
            "content-type": "application/json",
            "apns-topic": BUNDLE_ID,
            "apns-push-type": "alert",
            "apns-priority": "10",
            "apns-expiration": String((NOW + HOUR / 2) / 1000),
            "apns-collapse-id": GROUP,
        });
        expect(authorization).toMatch(/^bearer [\w-]+\.[\w-]+\.[\w-]+$/);
        expect(body).toStrictEqual({
            aps: {
                alert: { body: "An agent needs you. Open Taskflow." },
                sound: "default",
                "mutable-content": 1,
                "thread-id": GROUP,
            },
            sealed: ENVELOPE,
        });
    });

    test("has nothing a sender adds", async () => {
        const envelope = { ...ENVELOPE, text: "added", aps: { alert: "added" } };
        const extra = { text: "added", aps: { alert: "added" }, sound: "added" };
        const request = { ...(await requestWith({ envelope })), ...extra };
        expect(await sendNotification(request, env, deps)).toEqual({ ok: true });
        expect(JSON.stringify(apple.sent[0]?.body)).not.toContain("added");
        expect(JSON.stringify(apple.sent[0]?.headers)).not.toContain("added");
    });

    test("goes to the sandbox for the development app", async () => {
        env.ENVIRONMENT = "development";
        const ticket = await ticketWith({ environment: "development" });
        expect(await send({ ticket })).toEqual({ ok: true });
        expect(apple.sent[0]?.url).toBe(`https://api.sandbox.push.apple.com/3/device/${TOKEN}`);
    });

    test("expires within an hour, whatever the sender asks", async () => {
        await send({ expiresAt: NOW + 2 * HOUR });
        expect(apple.sent[0]?.headers["apns-expiration"]).toBe(String((NOW + HOUR) / 1000));
    });

    test("is signed also when the IDs were entered with a line break", async () => {
        await send();
        env.APNS_KEY_ID += "\n";
        env.APNS_TEAM_ID += "\n";
        await send();
        const [first, second] = apple.sent.map(({ headers }) => headers.authorization);
        expect(second).toBe(first);
    });
});

describe("refusals before Apple", () => {
    const badTicket = { ok: false, reason: "bad-ticket" };
    const tooMany = { ok: false, reason: "failed", retryAfterMs: 60_000 };

    test.each([
        ["malformed", () => Promise.resolve("t1.AAAA")],
        ["sealed by someone else", () => ticketWith({ secret: randomSecret() })],
        ["expired", () => ticketWith({ issuedAt: NOW - YEAR - 1 })],
        ["for another app", () => ticketWith({ bundleId: "com.example.other" })],
        ["for another environment", () => ticketWith({ environment: "development" })],
    ])("a ticket that is %s", async (_, make) => {
        expect(await send({ ticket: await make() })).toMatchObject(badTicket);
        expect(apple.sent).toEqual([]);
        // It costs no one else's allowance.
        expect([env.TICKET_LIMIT.keys, env.DEVICE_LIMIT.keys]).toEqual([[], []]);
    });

    test("a blocked phone", async () => {
        env.BLOCKED = `${"0".repeat(32)}, ${TOKEN_HASH}`;
        expect(await send()).toMatchObject(badTicket);
        expect(apple.sent).toEqual([]);
        expect(env.TICKET_LIMIT.keys).toEqual([]);
        expect(await send({ ticket: await ticketWith({ token: "cd".repeat(32) }) })).toEqual({
            ok: true,
        });
    });

    test("a blocked phone also after the sealing secret changed", async () => {
        const ticket = await ticketWith();
        env.SEALING_SECRET_PREVIOUS = env.SEALING_SECRET;
        env.SEALING_SECRET = randomSecret();
        expect(await send({ ticket })).toEqual({ ok: true });
        env.BLOCKED = TOKEN_HASH;
        expect(await send({ ticket })).toMatchObject(badTicket);
        expect(await send()).toMatchObject(badTicket);
        expect(apple.sent).toHaveLength(1);
    });

    test("too many with one ticket", async () => {
        env.TICKET_LIMIT.allowed = 1;
        expect(await send()).toEqual({ ok: true });
        expect(await send()).toMatchObject(tooMany);
        expect(apple.sent).toHaveLength(1);
        expect(env.TICKET_LIMIT.keys).toEqual(["ticket-1", "ticket-1"]);
        // Asked only once the ticket is within its own limit.
        expect(env.DEVICE_LIMIT.keys).toHaveLength(1);
        expect(log.lines()).toHaveLength(1);
        expect(log.lines()[0]).toContain(TOKEN_HASH);
    });

    test("too many for one phone, however many tickets it has", async () => {
        env.DEVICE_LIMIT.allowed = 1;
        expect(await send({ ticket: await ticketWith({ id: "ticket-1" }) })).toEqual({ ok: true });
        expect(await send({ ticket: await ticketWith({ id: "ticket-2" }) })).toMatchObject(tooMany);
        expect(apple.sent).toHaveLength(1);
        expect(env.DEVICE_LIMIT.keys).toEqual([TOKEN_HASH, TOKEN_HASH]);
        expect(log.lines()).toHaveLength(1);
        expect(log.lines()[0]).toContain(TOKEN_HASH);
    });
});

describe("Apple's answers", () => {
    const refused = (reason: string) => `Apple refused the notification: ${reason}`;

    test.each<[number, string, Pick<PushSendFailure, "reason" | "retryAfterMs">]>([
        [410, "Unregistered", { reason: "bad-token" }],
        [400, "BadTopic", { reason: "failed" }],
        [429, "TooManyRequests", { reason: "failed", retryAfterMs: 30_000 }],
        [429, "TooManyProviderTokenUpdates", { reason: "failed", retryAfterMs: 30_000 }],
        [503, "ServiceUnavailable", { reason: "failed", retryAfterMs: 15 * 60_000 }],
    ])("%i %s", async (status, reason, result) => {
        apple.refuse(status, reason);
        expect(await send()).toStrictEqual({ ok: false, message: refused(reason), ...result });
    });

    test("a refused key is the relay's problem, and its log says why", async () => {
        apple.refuse(403, "InvalidProviderToken");
        expect(await send()).toStrictEqual(PROBLEM);
        expect(log.lines()).toHaveLength(1);
        expect(log.lines()[0]).toContain("InvalidProviderToken");
    });

    test("so is a key that can't be read", async () => {
        env.APNS_KEY = "broken-key-text";
        expect(await send()).toStrictEqual(PROBLEM);
        expect(apple.sent).toEqual([]);
        expect(log.lines()).toHaveLength(1);
        expect(log.lines()[0]).not.toContain("broken-key-text");
    });

    const unreachable: PushSendFailure = {
        ok: false,
        reason: "failed",
        message: "Couldn't reach Apple's push service.",
        retryAfterMs: 2_000,
    };

    test("none, because the network failed", async () => {
        apple.answer = () => Promise.reject(new Error(`no route to ${TOKEN}`));
        expect(await send()).toStrictEqual(unreachable);
    });

    test("none within 10 seconds", async () => {
        const timeout = spyOn(AbortSignal, "timeout").mockReturnValue(AbortSignal.abort());
        try {
            deps.fetch = (_, { signal }) =>
                signal?.aborted ? Promise.reject(new Error("aborted")) : apple.fetch(_, {});
            expect(await send()).toStrictEqual(unreachable);
            expect(timeout.mock.calls).toEqual([[10_000]]);
        } finally {
            timeout.mockRestore();
        }
    });

    test("one that breaks off", async () => {
        apple.answer = () =>
            new Response(new ReadableStream({ start: (it) => it.error(new Error("lost")) }));
        expect(await send()).toStrictEqual(unreachable);
    });
});

test("the log never shows a token, a ticket, a sealed text or Apple's signing token", async () => {
    const ticket = await ticketWith();
    await send({ ticket });
    for (const [status, reason] of [
        [403, "InvalidProviderToken"],
        [410, "Unregistered"],
        [500, `echo ${TOKEN}`],
    ] as const) {
        apple.refuse(status, reason);
        await send({ ticket });
    }
    const jwt = apple.sent[0].headers.authorization.slice("bearer ".length);
    // Some proxies answer with what they were sent.
    apple.answer = () => new Response(`${TOKEN} ${jwt} ${ENVELOPE.c}`, { status: 403 });
    await send({ ticket });
    apple.answer = () => Promise.reject(new Error(`${TOKEN} ${jwt}`));
    await send({ ticket });
    env.TICKET_LIMIT.allowed = 0;
    await send({ ticket });
    env.TICKET_LIMIT.allowed = Infinity;
    env.DEVICE_LIMIT.allowed = 0;
    await send({ ticket });
    await send({ ticket: `${ticket}x` });

    expect(log.lines().length).toBeGreaterThan(0);
    const shown = log.lines().join("\n");
    for (const secret of [TOKEN, ticket, ENVELOPE.c, jwt, env.SEALING_SECRET]) {
        expect(shown).not.toContain(secret);
    }
});
