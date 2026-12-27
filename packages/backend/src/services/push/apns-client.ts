import { createHash, sign } from "node:crypto";
import http2 from "node:http2";
import type { PushAlertData, PushRegistration } from "@taskflow/shared";
import { isRecord } from "../cli-probe";
import type { PushKey } from "./push-key-store";

type ApnsEnvironment = PushRegistration["environment"];

export interface ApnsMessage extends PushRegistration {
    text: string;
    /** A notification replaces an earlier one with the same ID. */
    collapseId: string;
    data: PushAlertData;
    /** Shows Approve and Deny on phones that know the category. */
    answerable?: boolean;
    /** Milliseconds. Apple stops trying to deliver it after this. */
    expiresAt: number;
}

export type ApnsResult =
    | { ok: true }
    /** `retryAfterMs`: one more try is allowed after this long. The caller decides whether it still makes sense. */
    | {
          ok: false;
          reason: "bad-token" | "bad-key" | "failed";
          message: string;
          retryAfterMs?: number;
      }
    | { ok: false; reason: "not-wanted" };

export interface ApnsClient {
    /**
     * Makes one attempt and never throws. `mayStart` is asked with the connection open, right
     * before the request goes out; false sends nothing.
     */
    send(key: PushKey, message: ApnsMessage, mayStart: () => boolean): Promise<ApnsResult>;
    keyChanged(): void;
    dispose(): void;
}

interface ApnsClientDeps {
    origins?: Record<ApnsEnvironment, string>;
    now?: () => number;
    timeoutMs?: number;
}

const APPLE: Record<ApnsEnvironment, string> = {
    development: "https://api.sandbox.push.apple.com",
    production: "https://api.push.apple.com",
};
/** The phone registers its buttons under this name. */
const ANSWERABLE_CATEGORY = "taskflow.request";
const TIMEOUT_MS = 10_000;
/** Apple wants a signature reused for at least 20 minutes and refuses one older than an hour. */
const JWT_LIFETIME_MS = 50 * 60_000;
const IDLE_MS = 60 * 60_000;
const COLLAPSE_ID_BYTES = 64;

const NETWORK_RETRY_MS = 2_000;
const TOO_MANY_RETRY_MS = 30_000;
/** Apple's rule for its own errors. */
const SERVER_ERROR_RETRY_MS = 15 * 60_000;

const BAD_KEY: ApnsResult = {
    ok: false,
    reason: "bad-key",
    message: "Apple refused the push key. Check the key ID and team ID.",
};
const UNREACHABLE: ApnsResult = {
    ok: false,
    reason: "failed",
    message: "Couldn't reach Apple's push service.",
    retryAfterMs: NETWORK_RETRY_MS,
};

interface Connection {
    session: http2.ClientHttp2Session;
    /** False when it ended before it opened. */
    opened: Promise<boolean>;
    /** Null, like a request that got no answer. */
    ended: Promise<null>;
    lastUsedAt: number;
    idleTimer?: ReturnType<typeof setTimeout>;
}

interface Answer {
    status: number;
    body: string;
}

function signJwt({ p8, keyId, teamId }: PushKey, issuedAt: number): string {
    const encode = (part: object) => Buffer.from(JSON.stringify(part)).toString("base64url");
    const claims = { iss: teamId, iat: Math.floor(issuedAt / 1000) };
    const content = `${encode({ alg: "ES256", kid: keyId })}.${encode(claims)}`;
    const signature = sign("sha256", Buffer.from(content), {
        key: p8,
        dsaEncoding: "ieee-p1363",
    });
    return `${content}.${signature.toString("base64url")}`;
}

function collapseHeader(id: string): string {
    if (Buffer.byteLength(id) <= COLLAPSE_ID_BYTES) return id;
    // 64 characters of hex.
    return createHash("sha256").update(id).digest("hex");
}

/** Apple's reason is one word. Anything else comes from something in between and isn't repeated. */
function answerReason({ status, body }: Answer): string {
    try {
        const value: unknown = JSON.parse(body);
        if (
            isRecord(value) &&
            typeof value.reason === "string" &&
            /^\w{1,64}$/.test(value.reason)
        ) {
            return value.reason;
        }
    } catch {
        // Not Apple's JSON.
    }
    return `HTTP ${status}`;
}

function readAnswer(answer: Answer): ApnsResult {
    const { status } = answer;
    if (status === 200) return { ok: true };
    const reason = answerReason(answer);
    const message = `Apple refused the notification: ${reason}`;
    const failed = (retryAfterMs?: number): ApnsResult => ({
        ok: false,
        reason: "failed",
        message,
        ...(retryAfterMs !== undefined && { retryAfterMs }),
    });
    if (
        status === 410 ||
        (status === 400 && (reason === "BadDeviceToken" || reason === "DeviceTokenNotForTopic"))
    ) {
        return { ok: false, reason: "bad-token", message };
    }
    if (status === 403) return reason === "ExpiredProviderToken" ? failed(0) : BAD_KEY;
    if (status === 429 && reason === "TooManyRequests") return failed(TOO_MANY_RETRY_MS);
    if (status >= 500) return failed(SERVER_ERROR_RETRY_MS);
    return failed();
}

/** Null when the stream ends without a whole answer. */
function readStream(stream: http2.ClientHttp2Stream): Promise<Answer | null> {
    return new Promise((resolve) => {
        let status = 0;
        const chunks: Buffer[] = [];
        stream.on("response", (headers) => (status = Number(headers[":status"])));
        stream.on("data", (chunk: Buffer) => chunks.push(chunk));
        stream.on("end", () =>
            resolve(status ? { status, body: Buffer.concat(chunks).toString() } : null),
        );
        stream.on("error", () => resolve(null));
        stream.on("close", () => resolve(null));
    });
}

export function createApnsClient({
    origins = APPLE,
    now = Date.now,
    timeoutMs = TIMEOUT_MS,
}: ApnsClientDeps = {}): ApnsClient {
    /** The connections new requests may use. */
    const connections = new Map<ApnsEnvironment, Connection>();
    /** Every connection that hasn't ended, also those only finishing their requests. */
    const live = new Set<Connection>();
    let signed: { key: PushKey; jwt: string; issuedAt: number } | null = null;
    let disposed = false;

    function jwtFor(key: PushKey): string {
        const age = signed ? now() - signed.issuedAt : 0;
        if (
            !signed ||
            age < 0 ||
            age >= JWT_LIFETIME_MS ||
            signed.key.p8 !== key.p8 ||
            signed.key.keyId !== key.keyId ||
            signed.key.teamId !== key.teamId
        ) {
            const issuedAt = now();
            signed = { key, jwt: signJwt(key, issuedAt), issuedAt };
        }
        return signed.jwt;
    }

    function connect(environment: ApnsEnvironment): Connection {
        const session = http2.connect(origins[environment]);
        const opened = Promise.withResolvers<boolean>();
        const ended = Promise.withResolvers<null>();
        const connection: Connection = {
            session,
            opened: opened.promise,
            ended: ended.promise,
            lastUsedAt: now(),
        };
        const end = () => {
            retire(connection);
            live.delete(connection);
            opened.resolve(false);
            ended.resolve(null);
        };
        session.on("connect", () => opened.resolve(true));
        session.on("goaway", () => retire(connection));
        session.on("error", end);
        session.on("close", end);
        session.unref();
        live.add(connection);
        connections.set(environment, connection);
        return connection;
    }

    /** No new requests on it. Those already running may finish. */
    function retire(connection: Connection): void {
        clearTimeout(connection.idleTimer);
        for (const [environment, current] of connections) {
            if (current === connection) connections.delete(environment);
        }
        if (!connection.session.closed && !connection.session.destroyed) connection.session.close();
        // A peer that is gone never lets it close, and every request is over by then.
        setTimeout(() => connection.session.destroy(), timeoutMs).unref();
    }

    function connectionTo(environment: ApnsEnvironment): Connection {
        let connection = connections.get(environment);
        if (
            connection &&
            (connection.session.closed ||
                connection.session.destroyed ||
                now() - connection.lastUsedAt >= IDLE_MS)
        ) {
            retire(connection);
            connection = undefined;
        }
        const usable = connection ?? connect(environment);
        usable.lastUsedAt = now();
        clearTimeout(usable.idleTimer);
        usable.idleTimer = setTimeout(() => retire(usable), IDLE_MS);
        usable.idleTimer.unref();
        return usable;
    }

    async function attempt(
        key: PushKey,
        message: ApnsMessage,
        mayStart: () => boolean,
        late: Promise<null>,
    ): Promise<ApnsResult> {
        const connection = connectionTo(message.environment);
        let stream: http2.ClientHttp2Stream | undefined;
        try {
            if (!(await Promise.race([connection.opened, late]))) {
                retire(connection);
                return UNREACHABLE;
            }
            let jwt: string;
            try {
                jwt = jwtFor(key);
            } catch {
                return BAD_KEY;
            }
            if (!mayStart()) return { ok: false, reason: "not-wanted" };
            stream = connection.session.request({
                ":method": "POST",
                ":path": `/3/device/${encodeURIComponent(message.token)}`,
                authorization: `bearer ${jwt}`,
                "apns-topic": message.bundleId,
                "apns-push-type": "alert",
                "apns-priority": "10",
                "apns-expiration": String(Math.floor(message.expiresAt / 1000)),
                "apns-collapse-id": collapseHeader(message.collapseId),
            });
            const answered = readStream(stream);
            stream.end(
                JSON.stringify({
                    aps: {
                        alert: { body: message.text },
                        sound: "default",
                        "thread-id": message.collapseId,
                        ...(message.answerable && { category: ANSWERABLE_CATEGORY }),
                    },
                    taskflow: message.data,
                }),
            );
            const answer = await Promise.race([answered, late, connection.ended]);
            if (!answer) {
                stream.close(http2.constants.NGHTTP2_CANCEL);
                retire(connection);
                return UNREACHABLE;
            }
            const result = readAnswer(answer);
            // Refused as too old, so the next try needs a new one.
            if (answerReason(answer) === "ExpiredProviderToken" && signed?.jwt === jwt)
                signed = null;
            return result;
        } catch {
            retire(connection);
            return UNREACHABLE;
        }
    }

    return {
        async send(key, message, mayStart) {
            if (disposed) return { ok: false, reason: "not-wanted" };
            const late = Promise.withResolvers<null>();
            const timer = setTimeout(() => late.resolve(null), timeoutMs);
            try {
                return await attempt(key, message, mayStart, late.promise);
            } finally {
                clearTimeout(timer);
            }
        },
        keyChanged() {
            signed = null;
            for (const connection of [...connections.values()]) retire(connection);
        },
        dispose() {
            disposed = true;
            signed = null;
            for (const connection of [...live]) {
                retire(connection);
                connection.session.destroy();
            }
        },
    };
}
