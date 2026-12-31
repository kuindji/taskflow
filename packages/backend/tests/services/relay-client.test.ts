import { afterEach, describe, expect, test } from "bun:test";
import { createDecipheriv } from "node:crypto";
import {
    APNS_UNREACHABLE,
    RELAY_MESSAGES,
    type RelaySendRequest,
    type RelaySendResponse,
} from "@taskflow/shared/push-relay";
import {
    createRelayClient,
    type RelayClient,
    type RelayMessage,
} from "../../src/services/push/relay-client";

const SECRET = Buffer.alloc(32, 7);
const MESSAGE: RelayMessage = {
    access: {
        url: "https://relay.example.com",
        ticket: "v1.the-ticket",
        key: {
            id: Buffer.alloc(8, 1).toString("base64url"),
            secret: SECRET.toString("base64url"),
        },
    },
    contents: {
        text: "The secret text",
        answerable: true,
        thread: "s1",
        data: { device: "a", sessionId: "s1", requestId: "r1" },
    },
    group: "ab".repeat(16),
    expiresAt: 1_800_000_000_000,
};
const UNREACHABLE = {
    ok: false,
    reason: "failed",
    message: "Couldn't reach Taskflow's notification service.",
    retryAfterMs: 2_000,
} as const;

const always = () => true;

describe("relay client", () => {
    let client: RelayClient | undefined;
    let requests: Array<{ url: string; init: RequestInit }> = [];

    function clientFor(
        answer: (init: RequestInit) => Response | Promise<Response>,
        timeoutMs?: number,
    ): RelayClient {
        client = createRelayClient({
            fetch: async (url, init) => {
                requests.push({ url, init });
                return answer(init);
            },
            timeoutMs,
        });
        return client;
    }

    /** Answers only once the request is given up. */
    const hang = ({ signal }: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
            signal?.addEventListener("abort", () => reject(new Error("aborted")));
        });

    afterEach(() => {
        client?.dispose();
        client = undefined;
        requests = [];
    });

    test("sends the ticket and a box, and nothing readable", async () => {
        const result = await clientFor(() => Response.json({ ok: true })).send(MESSAGE, always);
        expect(result).toEqual({ ok: true });
        expect(requests).toHaveLength(1);
        const [{ url, init }] = requests;
        expect(url).toBe("https://relay.example.com/v1/notifications");
        expect(init).toMatchObject({
            method: "POST",
            headers: { "content-type": "application/json" },
            redirect: "manual",
        });
        const text = init.body as string;
        expect(text).not.toContain("secret text");
        expect(text).not.toContain(MESSAGE.access.key.secret);
        const body = JSON.parse(text) as RelaySendRequest;
        const { ticket, group, expiresAt, envelope, ...others } = body;
        expect({ ticket, group, expiresAt }).toEqual({
            ticket: "v1.the-ticket",
            group: MESSAGE.group,
            expiresAt: MESSAGE.expiresAt,
        });
        expect(others).toEqual({});
        const sealed = Buffer.from(envelope.c, "base64url");
        const decipher = createDecipheriv(
            "aes-256-gcm",
            SECRET,
            Buffer.from(envelope.n, "base64url"),
        );
        decipher.setAAD(Buffer.from("taskflow-push-v1"));
        decipher.setAuthTag(sealed.subarray(-16));
        const opened = decipher.update(sealed.subarray(0, -16), undefined, "utf8");
        expect(JSON.parse(opened + decipher.final("utf8"))).toMatchObject(MESSAGE.contents);
    });

    test.each<[string, RelaySendResponse]>([
        [
            "a dead token",
            {
                ok: false,
                reason: "bad-token",
                message: "Apple refused the notification: Unregistered",
            },
        ],
        [
            "a refused ticket",
            { ok: false, reason: "bad-ticket", message: RELAY_MESSAGES.badTicket },
        ],
        ["a failure", { ok: false, reason: "failed", message: RELAY_MESSAGES.problem }],
        [
            "a wait",
            {
                ok: false,
                reason: "failed",
                message: RELAY_MESSAGES.tooMany,
                retryAfterMs: 60_000,
            },
        ],
        ["Apple being away", APNS_UNREACHABLE],
    ])("passes on %s", async (_name, response) => {
        const relay = clientFor(() => Response.json(response));
        expect(await relay.send(MESSAGE, always)).toEqual(response);
    });

    test.each<[string, string]>([
        ["the ticket", `Refused ${MESSAGE.access.ticket}`],
        ["a word after Apple's", `Apple refused the notification: ${MESSAGE.access.ticket}`],
        ["anything unknown", "Visit https://example.com"],
    ])("doesn't repeat %s from an answer, but keeps what it means", async (_name, message) => {
        for (const reason of ["bad-ticket", "bad-token", "failed"] as const) {
            const relay = clientFor(() => Response.json({ ok: false, reason, message }));
            expect(await relay.send(MESSAGE, always)).toEqual({
                ok: false,
                reason,
                message: RELAY_MESSAGES.problem,
            });
        }
    });

    test.each<[string, () => Response]>([
        ["a login page", () => new Response("<html>Log in</html>")],
        ["an empty page", () => new Response("")],
        ["JSON of something else", () => Response.json({ status: "fine" })],
        ["null", () => Response.json(null)],
        ["a failure without a message", () => Response.json({ ok: false, reason: "bad-ticket" })],
        ["an unknown reason", () => Response.json({ ok: false, reason: "new", message: "x" })],
        [
            "a wait that is no time",
            () => Response.json({ ok: false, reason: "failed", message: "x", retryAfterMs: "1" }),
        ],
        [
            "a wait in the past",
            () => Response.json({ ok: false, reason: "failed", message: "x", retryAfterMs: -1 }),
        ],
        [
            "a refused ticket in an error page",
            () => Response.json({ ok: false, reason: "bad-ticket", message: "x" }, { status: 502 }),
        ],
        ["the relay's own error", () => Response.json({ error: "internal" }, { status: 500 })],
        ["a redirect", () => Response.redirect("https://portal.example.com/login", 302)],
    ])("takes %s for a relay it can't reach", async (_name, answer) => {
        expect(await clientFor(answer).send(MESSAGE, always)).toEqual(UNREACHABLE);
        expect(requests).toHaveLength(1);
    });

    test("doesn't fail its caller when the network does", async () => {
        const relay = clientFor(() => Promise.reject(new Error("v1.the-ticket is unreachable")));
        const result = await relay.send(MESSAGE, always);
        expect(result).toEqual(UNREACHABLE);
        const printed = JSON.stringify(result);
        for (const hidden of ["the-ticket", "secret text", MESSAGE.access.key.secret]) {
            expect(printed).not.toContain(hidden);
        }
    });

    test("gives up on a relay that doesn't answer", async () => {
        expect(await clientFor(hang, 10).send(MESSAGE, always)).toEqual(UNREACHABLE);
    });

    test("gives up on an answer that never ends", async () => {
        const relay = clientFor(
            ({ signal }) =>
                new Response(
                    new ReadableStream({
                        start(controller) {
                            controller.enqueue(new TextEncoder().encode('{"ok":'));
                            signal?.addEventListener("abort", () =>
                                controller.error(new Error("aborted")),
                            );
                        },
                    }),
                ),
            10,
        );
        expect(await relay.send(MESSAGE, always)).toEqual(UNREACHABLE);
    });

    test("sends nothing when it is no longer wanted", async () => {
        const relay = clientFor(() => Response.json({ ok: true }));
        expect(await relay.send(MESSAGE, () => false)).toEqual({ ok: false, reason: "not-wanted" });
        expect(requests).toEqual([]);
    });

    test("says when an alert can't fit, without a retry", async () => {
        const relay = clientFor(() => Response.json({ ok: true }));
        const contents = { ...MESSAGE.contents, thread: "x".repeat(2000) };
        expect(await relay.send({ ...MESSAGE, contents }, always)).toEqual({
            ok: false,
            reason: "failed",
            message: "The notification is too long.",
        });
        expect(requests).toEqual([]);
    });

    test("ends what is running when disposed, and starts nothing after", async () => {
        const relay = clientFor(hang);
        const running = relay.send(MESSAGE, always);
        relay.dispose();
        expect(await running).toEqual(UNREACHABLE);
        expect(await relay.send(MESSAGE, always)).toEqual({ ok: false, reason: "not-wanted" });
        expect(requests).toHaveLength(1);
    });
});
