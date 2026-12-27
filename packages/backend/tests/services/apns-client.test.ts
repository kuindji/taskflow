import { afterEach, describe, expect, test } from "bun:test";
import { generateKeyPairSync, verify } from "node:crypto";
import http2 from "node:http2";
import { join } from "node:path";
import {
    createApnsClient,
    type ApnsClient,
    type ApnsMessage,
    type ApnsResult,
} from "../../src/services/push/apns-client";
import type { PushKey } from "../../src/services/push/push-key-store";

const TOKEN = "ab".repeat(32);
const HOUR = 3_600_000;
const pair = generateKeyPairSync("ec", { namedCurve: "P-256" });
const KEY: PushKey = {
    p8: pair.privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
    keyId: "ABC1234567",
    teamId: "9SX8S58CA8",
};
const MESSAGE: ApnsMessage = {
    token: TOKEN,
    bundleId: "com.example.app",
    environment: "development",
    text: "Claude needs approval in Some task",
    collapseId: "session-1",
    data: { device: "pairing-1", sessionId: "session-1", requestId: "request-1" },
    expiresAt: 1_800_000_000_999,
};

interface Answer {
    status: number;
    reason?: string;
    /** Sent as it is, instead of a reason. */
    text?: string;
}

interface Received {
    headers: http2.IncomingHttpHeaders;
    body: string;
}

const cleanups: (() => void)[] = [];
afterEach(() => {
    for (const cleanup of cleanups.splice(0).reverse()) cleanup();
});

/** Apple's push service, answering 200 unless told otherwise. A null answer never comes. */
async function fakeApple() {
    const server = http2.createServer();
    const sessions: http2.ServerHttp2Session[] = [];
    const received: Received[] = [];
    const apple = {
        origin: "",
        sessions,
        received,
        answer: { status: 200 } as Answer | null,
        onRequest: () => {},
        jwt: (index: number) => String(received[index].headers.authorization).slice(7),
    };
    server.on("session", (session) => {
        session.on("error", () => {});
        sessions.push(session);
    });
    server.on("stream", (stream, headers) => {
        stream.on("error", () => {});
        let body = "";
        stream.on("data", (chunk: Buffer) => (body += chunk.toString()));
        stream.on("end", () => {
            received.push({ headers, body });
            apple.onRequest();
            const { answer } = apple;
            if (!answer) return;
            stream.respond({ ":status": answer.status });
            stream.end(
                answer.text ?? (answer.reason ? JSON.stringify({ reason: answer.reason }) : ""),
            );
        });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("no port");
    apple.origin = `http://127.0.0.1:${address.port}`;
    cleanups.push(() => {
        for (const session of sessions) session.destroy();
        server.close();
    });
    return apple;
}

function clientFor(
    development: string,
    {
        production = development,
        ...deps
    }: { production?: string; now?: () => number; timeoutMs?: number } = {},
): ApnsClient {
    const client = createApnsClient({ origins: { development, production }, ...deps });
    cleanups.push(() => client.dispose());
    return client;
}

const always = () => true;

async function until(condition: () => boolean): Promise<void> {
    const deadline = Date.now() + 3_000;
    while (!condition()) {
        if (Date.now() > deadline) throw new Error("it didn't happen");
        await Bun.sleep(5);
    }
}

function decodePart(part: string): unknown {
    return JSON.parse(Buffer.from(part, "base64url").toString());
}

describe("apns client", () => {
    test("sends the request Apple expects", async () => {
        const apple = await fakeApple();
        const client = clientFor(apple.origin, { now: () => 1_700_000_000_500 });
        expect(await client.send(KEY, MESSAGE, always)).toEqual({ ok: true });

        const [{ headers, body }] = apple.received;
        expect(headers).toMatchObject({
            ":method": "POST",
            ":path": `/3/device/${TOKEN}`,
            "apns-topic": "com.example.app",
            "apns-push-type": "alert",
            "apns-priority": "10",
            "apns-expiration": "1800000000",
            "apns-collapse-id": "session-1",
        });
        expect(JSON.parse(body)).toEqual({
            aps: {
                alert: { body: "Claude needs approval in Some task" },
                sound: "default",
                "thread-id": "session-1",
            },
            taskflow: { device: "pairing-1", sessionId: "session-1", requestId: "request-1" },
        });

        await client.send(KEY, { ...MESSAGE, answerable: true }, always);
        expect(JSON.parse(apple.received[1].body)).toMatchObject({
            aps: { category: "taskflow.request" },
        });

        expect(headers.authorization).toStartWith("bearer ");
        const [header, claims, signature] = apple.jwt(0).split(".");
        expect(decodePart(header)).toEqual({ alg: "ES256", kid: "ABC1234567" });
        expect(decodePart(claims)).toEqual({ iss: "9SX8S58CA8", iat: 1_700_000_000 });
        expect(
            verify(
                "sha256",
                Buffer.from(`${header}.${claims}`),
                { key: pair.publicKey, dsaEncoding: "ieee-p1363" },
                Buffer.from(signature, "base64url"),
            ),
        ).toBe(true);
    });

    test("a collapse ID stays within Apple's 64 bytes and stays distinct", async () => {
        const apple = await fakeApple();
        const client = clientFor(apple.origin);
        const long = "x".repeat(64);
        for (const collapseId of [long, `${long}1`, `${long}2`]) {
            await client.send(KEY, { ...MESSAGE, collapseId }, always);
        }
        const sent = apple.received.map(({ headers }) => String(headers["apns-collapse-id"]));
        expect(sent[0]).toBe(long);
        expect(new Set(sent).size).toBe(3);
        for (const id of sent) expect(Buffer.byteLength(id)).toBeLessThanOrEqual(64);
    });

    test("each environment has its own host", async () => {
        const [development, production] = [await fakeApple(), await fakeApple()];
        const client = clientFor(development.origin, { production: production.origin });
        await client.send(KEY, { ...MESSAGE, environment: "production" }, always);
        expect([development.received.length, production.received.length]).toEqual([0, 1]);
        await client.send(KEY, MESSAGE, always);
        expect([development.received.length, production.received.length]).toEqual([1, 1]);
    });

    test("signs once in 50 minutes", async () => {
        const apple = await fakeApple();
        let now = 1_700_000_000_000;
        const client = clientFor(apple.origin, { now: () => now });
        await client.send(KEY, MESSAGE, always);
        now += 49 * 60_000;
        await client.send(KEY, MESSAGE, always);
        now += 2 * 60_000;
        await client.send(KEY, MESSAGE, always);
        expect(apple.jwt(1)).toBe(apple.jwt(0));
        expect(apple.jwt(2)).not.toBe(apple.jwt(0));
    });

    test("another key is never sent with the first one's signature", async () => {
        const apple = await fakeApple();
        const client = clientFor(apple.origin);
        await client.send(KEY, MESSAGE, always);
        await client.send({ ...KEY, keyId: "NEW1234567" }, MESSAGE, always);
        expect(decodePart(apple.jwt(1).split(".")[0])).toEqual({ alg: "ES256", kid: "NEW1234567" });
    });

    test("a changed key gets a new signature and a new connection", async () => {
        const apple = await fakeApple();
        const client = clientFor(apple.origin);
        await client.send(KEY, MESSAGE, always);
        client.keyChanged();
        expect(await client.send(KEY, MESSAGE, always)).toEqual({ ok: true });
        // ES256 signatures are random, so a second one differs also for the same claims.
        expect(apple.jwt(1)).not.toBe(apple.jwt(0));
        expect(apple.sessions).toHaveLength(2);
    });

    const refused = (reason: string) => `Apple refused the notification: ${reason}`;
    const badKey = "Apple refused the push key. Check the key ID and team ID.";
    const answers: [Answer, Omit<Extract<ApnsResult, { message: string }>, "ok">][] = [
        [
            { status: 410, reason: "Unregistered" },
            { reason: "bad-token", message: refused("Unregistered") },
        ],
        [
            { status: 400, reason: "BadDeviceToken" },
            { reason: "bad-token", message: refused("BadDeviceToken") },
        ],
        [
            { status: 400, reason: "DeviceTokenNotForTopic" },
            { reason: "bad-token", message: refused("DeviceTokenNotForTopic") },
        ],
        [
            { status: 400, reason: "BadTopic" },
            { reason: "failed", message: refused("BadTopic") },
        ],
        [
            { status: 403, reason: "InvalidProviderToken" },
            { reason: "bad-key", message: badKey },
        ],
        [{ status: 403 }, { reason: "bad-key", message: badKey }],
        [
            { status: 403, reason: "ExpiredProviderToken" },
            { reason: "failed", message: refused("ExpiredProviderToken"), retryAfterMs: 0 },
        ],
        [
            { status: 429, reason: "TooManyRequests" },
            { reason: "failed", message: refused("TooManyRequests"), retryAfterMs: 30_000 },
        ],
        [
            { status: 429, reason: "TooManyProviderTokenUpdates" },
            { reason: "failed", message: refused("TooManyProviderTokenUpdates") },
        ],
        [
            { status: 503, reason: "ServiceUnavailable" },
            { reason: "failed", message: refused("ServiceUnavailable"), retryAfterMs: 900_000 },
        ],
        [
            { status: 502, text: `<html>${TOKEN}</html>` },
            { reason: "failed", message: refused("HTTP 502"), retryAfterMs: 900_000 },
        ],
        [
            { status: 413, text: JSON.stringify({ reason: `bad ${TOKEN}` }) },
            { reason: "failed", message: refused("HTTP 413") },
        ],
        [
            { status: 404, text: "null" },
            { reason: "failed", message: refused("HTTP 404") },
        ],
    ];
    test.each(answers)("reads Apple's answer %j", async (answer, result) => {
        const apple = await fakeApple();
        apple.answer = answer;
        const client = clientFor(apple.origin);
        expect(await client.send(KEY, MESSAGE, always)).toStrictEqual({ ok: false, ...result });
        expect(apple.received).toHaveLength(1);
    });

    test("an expired signature is made again for the next try", async () => {
        const apple = await fakeApple();
        const client = clientFor(apple.origin);
        apple.answer = { status: 403, reason: "ExpiredProviderToken" };
        await client.send(KEY, MESSAGE, always);
        apple.answer = { status: 200 };
        expect(await client.send(KEY, MESSAGE, always)).toEqual({ ok: true });
        expect(apple.jwt(1)).not.toBe(apple.jwt(0));
    });

    test("sends nothing when it is no longer wanted once connected", async () => {
        const apple = await fakeApple();
        const client = clientFor(apple.origin);
        let wanted = true;
        let asked = 0;
        const sending = client.send(KEY, MESSAGE, () => {
            asked++;
            return wanted;
        });
        expect(asked).toBe(0);
        wanted = false;
        expect(await sending).toEqual({ ok: false, reason: "not-wanted" });
        expect(asked).toBe(1);
        await until(() => apple.sessions.length === 1);
        await Bun.sleep(50);
        expect(apple.received).toEqual([]);
    });

    test("sends share one connection", async () => {
        const apple = await fakeApple();
        const client = clientFor(apple.origin);
        await Promise.all([client.send(KEY, MESSAGE, always), client.send(KEY, MESSAGE, always)]);
        await client.send(KEY, MESSAGE, always);
        expect(apple.received).toHaveLength(3);
        expect(apple.sessions).toHaveLength(1);
    });

    test.each(["goaway", "destroy"] as const)("replaces a connection after %s", async (how) => {
        const apple = await fakeApple();
        const client = clientFor(apple.origin);
        await client.send(KEY, MESSAGE, always);
        apple.sessions[0][how]();
        await Bun.sleep(50);
        expect(await client.send(KEY, MESSAGE, always)).toEqual({ ok: true });
        expect(apple.sessions).toHaveLength(2);
    });

    test("a request already running gets its answer after GOAWAY", async () => {
        const apple = await fakeApple();
        apple.onRequest = () => apple.sessions[0].goaway();
        const client = clientFor(apple.origin);
        expect(await client.send(KEY, MESSAGE, always)).toEqual({ ok: true });
    });

    test("a request already running gets its answer after the key changed", async () => {
        const apple = await fakeApple();
        const client = clientFor(apple.origin);
        apple.onRequest = () => client.keyChanged();
        expect(await client.send(KEY, MESSAGE, always)).toEqual({ ok: true });
    });

    test("replaces a connection nobody used for an hour", async () => {
        const apple = await fakeApple();
        let now = Date.now();
        const client = clientFor(apple.origin, { now: () => now });
        await client.send(KEY, MESSAGE, always);
        now += HOUR - 1000;
        await client.send(KEY, MESSAGE, always);
        expect(apple.sessions).toHaveLength(1);
        now += HOUR + 1000;
        await client.send(KEY, MESSAGE, always);
        expect(apple.sessions).toHaveLength(2);
    });

    const unreachable = {
        ok: false,
        reason: "failed",
        message: "Couldn't reach Apple's push service.",
        retryAfterMs: 2000,
    } as const;

    test("gives up on a server that never answers, and starts over next time", async () => {
        const apple = await fakeApple();
        apple.answer = null;
        const client = clientFor(apple.origin, { timeoutMs: 200 });
        const start = performance.now();
        expect(await client.send(KEY, MESSAGE, always)).toEqual(unreachable);
        expect(performance.now() - start).toBeLessThan(1500);
        apple.answer = { status: 200 };
        expect(await client.send(KEY, MESSAGE, always)).toEqual({ ok: true });
        expect(apple.sessions).toHaveLength(2);
    });

    test("a slow answer doesn't break off another send on the same connection", async () => {
        const apple = await fakeApple();
        apple.answer = null;
        const client = clientFor(apple.origin, { timeoutMs: 400 });
        const slow = client.send(KEY, MESSAGE, always);
        await until(() => apple.received.length === 1);
        await Bun.sleep(250);
        const answerLater = Promise.withResolvers<null>();
        apple.onRequest = () => answerLater.resolve(null);
        apple.answer = { status: 200 };
        const quick = client.send(KEY, MESSAGE, always);
        await answerLater.promise;
        expect(await quick).toEqual({ ok: true });
        expect(await slow).toEqual(unreachable);
    });

    test("a connection lost during a request fails it at once", async () => {
        const apple = await fakeApple();
        apple.answer = null;
        apple.onRequest = () => apple.sessions[0].destroy();
        const client = clientFor(apple.origin, { timeoutMs: 5000 });
        const start = performance.now();
        expect(await client.send(KEY, MESSAGE, always)).toEqual(unreachable);
        expect(performance.now() - start).toBeLessThan(2000);
    });

    test("a refused connection is a result, not an error", async () => {
        const closed = Bun.serve({ port: 0, fetch: () => new Response() });
        const origin = `http://127.0.0.1:${closed.port}`;
        await closed.stop(true);
        const client = clientFor(origin, { timeoutMs: 5000 });
        expect(await client.send(KEY, MESSAGE, always)).toEqual(unreachable);
        expect(await client.send(KEY, MESSAGE, always)).toEqual(unreachable);
    });

    test("a key that can't sign is a result, not an error", async () => {
        const apple = await fakeApple();
        const client = clientFor(apple.origin);
        expect(await client.send({ ...KEY, p8: "broken" }, MESSAGE, always)).toEqual({
            ok: false,
            reason: "bad-key",
            message: badKey,
        });
        expect(apple.received).toEqual([]);
    });

    test("dispose closes every connection and ends what is running", async () => {
        const apple = await fakeApple();
        const client = clientFor(apple.origin, { timeoutMs: 5000 });
        await client.send(KEY, MESSAGE, always);
        await client.send(KEY, { ...MESSAGE, environment: "production" }, always);
        let closed = 0;
        for (const session of apple.sessions) session.on("close", () => closed++);
        apple.answer = null;
        const running = client.send(KEY, MESSAGE, always);
        await until(() => apple.received.length === 3);
        client.dispose();
        expect((await running).ok).toBe(false);
        await until(() => closed === 2);
        expect(await client.send(KEY, MESSAGE, always)).toEqual({
            ok: false,
            reason: "not-wanted",
        });
        expect(apple.sessions).toHaveLength(2);
    });

    test("an open connection doesn't keep the process alive", async () => {
        const apple = await fakeApple();
        const module = join(import.meta.dir, "../../src/services/push/apns-client.ts");
        const script = `
            const { createApnsClient } = await import(${JSON.stringify(module)});
            const origin = ${JSON.stringify(apple.origin)};
            const client = createApnsClient({ origins: { development: origin, production: origin } });
            const result = await client.send(${JSON.stringify(KEY)}, ${JSON.stringify(MESSAGE)}, () => true);
            console.log(JSON.stringify(result));
        `;
        const child = Bun.spawn([process.execPath, "-e", script], { stdout: "pipe" });
        const timer = setTimeout(() => child.kill("SIGKILL"), 8000);
        expect(await child.exited).toBe(0);
        clearTimeout(timer);
        expect(await new Response(child.stdout).text()).toBe('{"ok":true}\n');
    }, 15_000);
});
