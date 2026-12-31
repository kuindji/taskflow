/** What the phone, the computer and the push relay (`packages/relay`) say to each other. */

export {
    APNS_BAD_KEY,
    APNS_UNREACHABLE,
    apnsReason,
    readApnsAnswer,
    type ApnsAnswer,
} from "./apns-answer";

export { isRelayMessage, RELAY_MESSAGES } from "./relay-messages";

/** Where Apple delivers a phone's notifications. */
export interface PushAddress {
    /** The app's device token, in hex. */
    token: string;
    bundleId: string;
    environment: "development" | "production";
}

export interface RelayChallengeResponse {
    challenge: string;
}

export interface RelayTicketRequest extends PushAddress {
    challenge: string;
    /** Base64, as Apple gives it. */
    keyId: string;
    /** Base64, as Apple gives it. */
    attestation: string;
}

export interface RelayTicketResponse {
    ticket: string;
    /** When the phone should ask for a new one, in ms. */
    renewAt: number;
}

/** An encrypted notification. Every part is base64url without padding. */
export interface PushEnvelope {
    v: 1;
    /** Key ID, 8 bytes. */
    k: string;
    /** Nonce, 12 bytes. */
    n: string;
    /** Ciphertext, then the 16-byte tag. */
    c: string;
}

export interface RelaySendRequest {
    ticket: string;
    envelope: PushEnvelope;
    /** 32 hex characters. Notifications of one group replace each other. */
    group: string;
    /** In ms. */
    expiresAt: number;
}

export type PushSendFailure = {
    ok: false;
    reason: "bad-token" | "bad-key" | "failed";
    message: string;
    retryAfterMs?: number;
};

export type RelaySendResponse =
    { ok: true } | PushSendFailure | { ok: false; reason: "bad-ticket"; message: string };

export const RELAY_PATHS = {
    challenge: "/v1/challenge",
    ticket: "/v1/tickets",
    send: "/v1/notifications",
} as const;

/** The text a phone has Apple attest. No part of a valid address contains a line break. */
export function attestedText(challenge: string, address: PushAddress): string {
    return [challenge, address.token, address.bundleId, address.environment].join("\n");
}

/** Null when anything in it is malformed. */
export function parsePushAddress(value: unknown): PushAddress | null {
    if (typeof value !== "object" || value === null) return null;
    const { token, bundleId, environment } = value as Record<string, unknown>;
    if (typeof token !== "string" || !/^(?:[0-9a-f]{2}){32,100}$/i.test(token)) return null;
    if (typeof bundleId !== "string" || !/^[A-Za-z0-9.-]{1,155}$/.test(bundleId)) return null;
    if (environment !== "development" && environment !== "production") return null;
    return { token: token.toLowerCase(), bundleId, environment };
}
