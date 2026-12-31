import type { PushSendFailure } from ".";

/** What Apple's push service said, unread. */
export interface ApnsAnswer {
    status: number;
    body: string;
}

const NETWORK_RETRY_MS = 2_000;
const TOO_MANY_RETRY_MS = 30_000;
/** Apple's rule for its own errors. */
const SERVER_ERROR_RETRY_MS = 15 * 60_000;

export const APNS_BAD_KEY: PushSendFailure = {
    ok: false,
    reason: "bad-key",
    message: "Apple refused the push key. Check the key ID and team ID.",
};
/** For a request that got no answer. */
export const APNS_UNREACHABLE: PushSendFailure = {
    ok: false,
    reason: "failed",
    message: "Couldn't reach Apple's push service.",
    retryAfterMs: NETWORK_RETRY_MS,
};

/** Apple's reason is one word. Anything else comes from something in between and isn't repeated. */
export function apnsReason({ status, body }: ApnsAnswer): string {
    try {
        const value: unknown = JSON.parse(body);
        if (typeof value === "object" && value !== null && "reason" in value) {
            const { reason } = value;
            if (typeof reason === "string" && /^\w{1,64}$/.test(reason)) return reason;
        }
    } catch {
        // Not Apple's JSON.
    }
    return `HTTP ${status}`;
}

export function readApnsAnswer(answer: ApnsAnswer): { ok: true } | PushSendFailure {
    const { status } = answer;
    if (status === 200) return { ok: true };
    const reason = apnsReason(answer);
    const message = `Apple refused the notification: ${reason}`;
    const failed = (retryAfterMs?: number): PushSendFailure => ({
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
    if (status === 403) return reason === "ExpiredProviderToken" ? failed(0) : APNS_BAD_KEY;
    if (status === 429 && reason === "TooManyRequests") return failed(TOO_MANY_RETRY_MS);
    if (status >= 500) return failed(SERVER_ERROR_RETRY_MS);
    return failed();
}
