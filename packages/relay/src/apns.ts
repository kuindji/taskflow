import {
    APNS_UNREACHABLE,
    apnsReason,
    readApnsAnswer,
    RELAY_MESSAGES,
    type ApnsAnswer,
    type PushAddress,
    type PushEnvelope,
    type PushSendFailure,
} from "@taskflow/shared/push-relay";
import type { Env, RelayDeps } from "./env";
import { apnsToken, msUntilNextTokenStep } from "./signing";

const APPLE: Record<PushAddress["environment"], string> = {
    development: "https://api.sandbox.push.apple.com",
    production: "https://api.push.apple.com",
};
/** Shown when the phone can't open the box. */
const GENERAL_TEXT = "An agent needs you. Open Taskflow.";
const TIMEOUT_MS = 10_000;
const TOKEN_UPDATES_RETRY_MS = 30_000;

/** A computer can't do anything about the relay's own key. */
const RELAY_PROBLEM: PushSendFailure = {
    ok: false,
    reason: "failed",
    message: RELAY_MESSAGES.problem,
};

export interface ApnsNotification {
    address: PushAddress;
    envelope: PushEnvelope;
    group: string;
    /** In ms. */
    expiresAt: number;
}

/** The parts are named one by one, so nothing else a sender adds gets through. */
function buildPayload({ envelope: { v, k, n, c }, group }: ApnsNotification): string {
    return JSON.stringify({
        aps: {
            alert: { body: GENERAL_TEXT },
            sound: "default",
            "mutable-content": 1,
            "thread-id": group,
        },
        sealed: { v, k, n, c },
    });
}

/** Null when no whole answer came. Why isn't logged, as the error may name the address. */
async function post(
    notification: ApnsNotification,
    signingToken: string,
    { fetch }: RelayDeps,
): Promise<ApnsAnswer | null> {
    const { address, group, expiresAt } = notification;
    try {
        const response = await fetch(`${APPLE[address.environment]}/3/device/${address.token}`, {
            method: "POST",
            headers: {
                authorization: `bearer ${signingToken}`,
                "content-type": "application/json",
                "apns-topic": address.bundleId,
                "apns-push-type": "alert",
                "apns-priority": "10",
                "apns-expiration": String(Math.floor(expiresAt / 1000)),
                "apns-collapse-id": group,
            },
            body: buildPayload(notification),
            // Workers refuse "error" before anything is sent.
            redirect: "manual",
            signal: AbortSignal.timeout(TIMEOUT_MS),
        });
        return { status: response.status, body: await response.text() };
    } catch {
        return null;
    }
}

/** One attempt. */
export async function sendToApple(
    notification: ApnsNotification,
    env: Env,
    deps: RelayDeps,
): Promise<{ ok: true } | PushSendFailure> {
    let signingToken: string;
    try {
        signingToken = await apnsToken(
            {
                p8: env.APNS_KEY,
                keyId: env.APNS_KEY_ID.trim(),
                teamId: env.APNS_TEAM_ID.trim(),
            },
            deps.now(),
        );
    } catch {
        console.error("The push key can't be read.");
        return RELAY_PROBLEM;
    }

    const answer = await post(notification, signingToken, deps);
    if (!answer) return APNS_UNREACHABLE;
    const result = readApnsAnswer(answer);
    if (result.ok) return result;
    const reason = apnsReason(answer);
    if (result.reason === "bad-key") {
        console.error(`Apple refused the push key: ${reason}`);
        return RELAY_PROBLEM;
    }
    // Final for a computer with its own key. Here another copy's older token may cause it.
    if (reason === "TooManyProviderTokenUpdates") {
        return { ...result, retryAfterMs: TOKEN_UPDATES_RETRY_MS };
    }
    // The relay deterministically mints the same quantized JWT for the whole
    // step, so an immediate retry (`retryAfterMs: 0`) would send the same token.
    if (reason === "ExpiredProviderToken") {
        return { ...result, retryAfterMs: msUntilNextTokenStep(deps.now()) };
    }
    return result;
}
