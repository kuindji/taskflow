import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { attestedText, RELAY_PATHS, type PushAddress } from "@taskflow/shared/push-relay";
import type { RelayDeps } from "../src/env";
import { createRelay } from "../src/relay";
import { createFakeAttestation } from "./fake-attestation";
import { BUNDLE_ID, captureLog, fakeApple, fakeEnv, TEAM_ID, type FakeEnv } from "./fake-env";

const NOW = Date.UTC(2026, 11, 31);
const LIMIT = 16 * 1024;
const ORIGIN = "https://relay.example.com";
const ADDRESS: PushAddress = {
    token: "ab".repeat(32),
    bundleId: BUNDLE_ID,
    environment: "production",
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

/** Every answer, whatever it is, is JSON nobody keeps and no website can read. */
async function ask(path: string, init?: RequestInit) {
    const request = new Request(ORIGIN + path, init);
    request.headers.set("CF-Connecting-IP", "192.0.2.1");
    const response = await createRelay(deps).fetch(request, env);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("content-type")).toStartWith("application/json");
    expect(response.headers.get("access-control-allow-origin")).toBeNull();
    const body = (await response.json()) as Record<string, unknown>;
    return { status: response.status, body };
}

function post(path: string, body: unknown) {
    return ask(path, { method: "POST", body: JSON.stringify(body) });
}

async function getChallenge(): Promise<string> {
    return String((await ask(RELAY_PATHS.challenge)).body.challenge);
}

/** What a phone sends for its ticket. From here on the relay trusts this proof's root. */
async function ticketRequest() {
    const challenge = await getChallenge();
    const { root, ...proof } = await createFakeAttestation({
        appId: `${TEAM_ID}.${BUNDLE_ID}`,
        clientData: attestedText(challenge, ADDRESS),
        environment: "production",
        now: NOW,
    });
    deps.attestationRoot = root;
    return { ...ADDRESS, challenge, ...proof };
}

function sendRequest(ticket: string) {
    return {
        ticket,
        envelope: { v: 1, k: "k".repeat(11), n: "n".repeat(16), c: "c".repeat(24) },
        group: "0123456789abcdef".repeat(2),
        expiresAt: NOW + 60_000,
    };
}

test("a phone gets a ticket and a computer sends with it", async () => {
    const request = await ticketRequest();
    const issued = await post(RELAY_PATHS.ticket, request);
    expect(issued).toEqual({
        status: 200,
        body: { ticket: expect.any(String), renewAt: NOW + 30 * 24 * 60 * 60_000 },
    });
    const sent = await post(RELAY_PATHS.send, sendRequest(String(issued.body.ticket)));
    expect(sent).toEqual({ status: 200, body: { ok: true } });
    expect(apple.sent[0]?.url).toEndWith(ADDRESS.token);
});

describe("refusals", () => {
    test("a refused proof gets no reason; the log has it", async () => {
        const request = { ...(await ticketRequest()), token: "cd".repeat(32) };
        expect(await post(RELAY_PATHS.ticket, request)).toEqual({
            status: 403,
            body: { error: "refused" },
        });
        expect(log.lines().join()).toContain("made for another request");
    });

    test("a refused notification is an answer like any other", async () => {
        const answer = await post(RELAY_PATHS.send, sendRequest("t1.AAAA"));
        expect(answer).toMatchObject({ status: 200, body: { ok: false, reason: "bad-ticket" } });
    });

    test("challenges and tickets share one limit per IP address", async () => {
        env.REGISTER_LIMIT.allowed = 2;
        const request = await ticketRequest();
        expect((await post(RELAY_PATHS.ticket, request)).status).toBe(200);
        expect((await post(RELAY_PATHS.ticket, request)).status).toBe(429);
        expect((await ask(RELAY_PATHS.challenge)).status).toBe(429);
        expect(new Set(env.REGISTER_LIMIT.keys)).toEqual(new Set(["192.0.2.1"]));
        // Sending has limits of its own.
        expect((await post(RELAY_PATHS.send, sendRequest("t1.AAAA"))).status).toBe(200);
    });

    test.each([
        ["GET", "/"],
        ["GET", "/v1/challenge/"],
        ["GET", "/v2/challenge"],
        ["POST", RELAY_PATHS.challenge],
        ["GET", RELAY_PATHS.ticket],
        ["GET", RELAY_PATHS.send],
        ["PUT", RELAY_PATHS.send],
        ["OPTIONS", RELAY_PATHS.send],
    ])("%s %s is nothing", async (method, path) => {
        expect((await ask(path, { method })).status).toBe(404);
    });

    test("an unexpected error stays in the log", async () => {
        env.SEALING_SECRET = "";
        expect(await ask(RELAY_PATHS.challenge)).toEqual({
            status: 500,
            body: { error: "internal" },
        });
        expect(log.lines()).toHaveLength(1);
        expect(log.lines()[0]).toContain("sealing secret");
    });
});

describe("malformed", () => {
    test.each(["", "{", "null", "[]", '"text"', "1"])("JSON %j", async (body) => {
        for (const path of [RELAY_PATHS.ticket, RELAY_PATHS.send]) {
            expect((await ask(path, { method: "POST", body })).status).toBe(400);
        }
    });

    test.each<[string, unknown]>([
        ["ticket", undefined],
        ["ticket", ""],
        ["ticket", "t".repeat(1025)],
        ["group", "0".repeat(31)],
        ["group", "0".repeat(33)],
        ["group", "g".repeat(32)],
        ["expiresAt", "1800000000000"],
        ["expiresAt", 0],
        ["expiresAt", 1.5],
        ["expiresAt", 1e300],
        ["envelope", null],
    ])("notification with %s %j", async (field, value) => {
        const request = { ...sendRequest("t1.AAAA"), [field]: value };
        expect((await post(RELAY_PATHS.send, request)).status).toBe(400);
    });

    test.each<[string, unknown]>([
        ["v", 2],
        ["v", undefined],
        ["k", "k".repeat(10)],
        ["k", "k".repeat(12)],
        ["n", "n".repeat(15)],
        ["n", "n".repeat(17)],
        ["n", `${"n".repeat(15)}=`],
        ["c", "c".repeat(23)],
        ["c", "c".repeat(2601)],
        ["c", `${"c".repeat(24)}\n`],
        ["c", 24],
        // No bytes are written like these.
        ["k", `${"k".repeat(10)}l`],
        ["c", "c".repeat(25)],
        ["c", `${"c".repeat(25)}d`],
    ])("notification with a box whose %s is %j", async (field, value) => {
        const request = sendRequest("t1.AAAA");
        const envelope = { ...request.envelope, [field]: value };
        expect((await post(RELAY_PATHS.send, { ...request, envelope })).status).toBe(400);
    });

    test("text that is no UTF-8", async () => {
        const text = JSON.stringify({ ...sendRequest("t1.AAAA"), extra: "?" });
        const body = Buffer.from(text);
        expect((await ask(RELAY_PATHS.send, { method: "POST", body })).status).toBe(200);
        body[text.indexOf("?")] = 0xff;
        expect((await ask(RELAY_PATHS.send, { method: "POST", body })).status).toBe(400);
        const cut = Buffer.concat([Buffer.from(text), Buffer.from([0xc3])]);
        expect((await ask(RELAY_PATHS.send, { method: "POST", body: cut })).status).toBe(400);
    });

    test("a body that breaks off, and the log doesn't repeat why", async () => {
        for (const path of [RELAY_PATHS.ticket, RELAY_PATHS.send]) {
            const body = new ReadableStream<Uint8Array>({
                pull: (controller) => controller.error(new Error("lost")),
            });
            expect((await ask(path, { method: "POST", body })).status).toBe(400);
        }
        expect(log.lines()).toEqual([]);
    });

    test("not the longest box there may be", async () => {
        const request = sendRequest("t1.AAAA");
        const envelope = { ...request.envelope, c: "c".repeat(2600) };
        expect((await post(RELAY_PATHS.send, { ...request, envelope })).status).toBe(200);
    });

    test.each<[string, unknown]>([
        ["token", "xyz"],
        ["bundleId", "a b"],
        ["environment", "test"],
        ["challenge", undefined],
        ["challenge", "a".repeat(257)],
        ["keyId", "?"],
        ["keyId", "A".repeat(65)],
        ["attestation", ""],
        ["attestation", "A".repeat(12 * 1024 + 1)],
        ["attestation", "<>"],
    ])("ticket request with %s %j", async (field, value) => {
        const request = {
            ...ADDRESS,
            challenge: "a.b.c",
            keyId: "AAAA",
            attestation: "A".repeat(12 * 1024),
        };
        expect((await post(RELAY_PATHS.ticket, request)).status).toBe(403);
        expect((await post(RELAY_PATHS.ticket, { ...request, [field]: value })).status).toBe(400);
    });
});

describe("a body over 16 KB", () => {
    const padded = (length: number) => {
        const text = JSON.stringify(sendRequest("t1.AAAA"));
        return text + " ".repeat(length - text.length);
    };

    test("is refused, and one of exactly 16 KB isn't", async () => {
        for (const path of [RELAY_PATHS.ticket, RELAY_PATHS.send]) {
            const init = { method: "POST", body: padded(LIMIT + 1) };
            expect((await ask(path, init)).status).toBe(413);
        }
        const init = { method: "POST", body: padded(LIMIT) };
        expect((await ask(RELAY_PATHS.send, init)).status).toBe(200);
    });

    test("is refused by its bytes, not its characters", async () => {
        const init = { method: "POST", body: JSON.stringify("é".repeat(LIMIT / 2)) };
        expect((await ask(RELAY_PATHS.send, init)).status).toBe(413);
    });

    test("isn't read to its end when it doesn't say its length", async () => {
        let chunks = 0;
        let cancelled = false;
        const body = new ReadableStream<Uint8Array>({
            pull(controller) {
                chunks++;
                controller.enqueue(new Uint8Array(1024).fill(32));
            },
            cancel() {
                cancelled = true;
            },
        });
        expect((await ask(RELAY_PATHS.send, { method: "POST", body })).status).toBe(413);
        expect(chunks).toBeLessThan(25);
        expect(cancelled).toBe(true);
    });

    test("is still too large when its sender can't be stopped", async () => {
        const body = new ReadableStream<Uint8Array>({
            pull: (controller) => controller.enqueue(new Uint8Array(LIMIT + 1)),
            cancel: () => Promise.reject(new Error("lost")),
        });
        expect((await ask(RELAY_PATHS.send, { method: "POST", body })).status).toBe(413);
    });
});
