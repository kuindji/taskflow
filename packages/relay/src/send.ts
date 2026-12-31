import {
    RELAY_MESSAGES,
    type RelaySendRequest,
    type RelaySendResponse,
} from "@taskflow/shared/push-relay";
import { sendToApple } from "./apns";
import { hashToken, isBlocked, isServed } from "./device";
import type { Env, RelayDeps } from "./env";
import { deriveKeys } from "./secrets";
import { openTicket } from "./ticket";

const MAX_LIFETIME_MS = 60 * 60_000;
/** How long the limits count. */
const LIMIT_PERIOD_MS = 60_000;

const BAD_TICKET: RelaySendResponse = {
    ok: false,
    reason: "bad-ticket",
    message: RELAY_MESSAGES.badTicket,
};
const TOO_MANY: RelaySendResponse = {
    ok: false,
    reason: "failed",
    message: RELAY_MESSAGES.tooMany,
    retryAfterMs: LIMIT_PERIOD_MS,
};

export async function sendNotification(
    request: RelaySendRequest,
    env: Env,
    deps: RelayDeps,
): Promise<RelaySendResponse> {
    const now = deps.now();
    const keys = await deriveKeys(env.SEALING_SECRET, env.SEALING_SECRET_PREVIOUS);
    const ticket = await openTicket(keys, request.ticket, now);
    if (!ticket || !isServed(env, ticket)) return BAD_TICKET;
    const tokenHash = await hashToken(ticket.token);
    if (isBlocked(env, tokenHash)) return BAD_TICKET;

    const allowed =
        (await env.TICKET_LIMIT.limit({ key: ticket.id })).success &&
        (await env.DEVICE_LIMIT.limit({ key: tokenHash })).success;
    if (!allowed) {
        console.warn(`Too many notifications for phone ${tokenHash}`);
        return TOO_MANY;
    }

    const { envelope, group } = request;
    const expiresAt = Math.min(request.expiresAt, now + MAX_LIFETIME_MS);
    return sendToApple({ address: ticket, envelope, group, expiresAt }, env, deps);
}
