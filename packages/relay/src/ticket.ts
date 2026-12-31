import { parsePushAddress, type PushAddress } from "@taskflow/shared/push-relay";
import { concatBytes, fromBase64Url, toBase64Url, utf8, type Bytes } from "./bytes";
import type { RelayKeys } from "./secrets";

const PREFIX = "t1.";
const NONCE_BYTES = 12;
const ID_BYTES = 16;
const TICKET_TTL_MS = 365 * 24 * 60 * 60_000;
const ADDITIONAL_DATA = utf8("taskflow-ticket-v1");

/** What a sealed ticket holds. Only the relay can read it. */
export interface Ticket extends PushAddress {
    id: string;
    /** In ms. */
    issuedAt: number;
}

/** One challenge always gives the same ID, so sending a proof again gains nothing. */
export async function ticketIdFor(keys: RelayKeys, challenge: string): Promise<string> {
    const hash = await crypto.subtle.sign("HMAC", keys.ticketId, utf8(challenge));
    return toBase64Url(new Uint8Array(hash, 0, ID_BYTES));
}

export async function sealTicket(keys: RelayKeys, ticket: Ticket): Promise<string> {
    const nonce = crypto.getRandomValues(new Uint8Array(NONCE_BYTES));
    const ciphertext = await crypto.subtle.encrypt(
        { name: "AES-GCM", iv: nonce, additionalData: ADDITIONAL_DATA },
        keys.seal,
        utf8(JSON.stringify(ticket)),
    );
    return PREFIX + toBase64Url(concatBytes(nonce, new Uint8Array(ciphertext)));
}

async function decrypt(key: CryptoKey, sealed: Bytes): Promise<string | null> {
    try {
        const plaintext = await crypto.subtle.decrypt(
            {
                name: "AES-GCM",
                iv: sealed.subarray(0, NONCE_BYTES),
                additionalData: ADDITIONAL_DATA,
            },
            key,
            sealed.subarray(NONCE_BYTES),
        );
        return new TextDecoder().decode(plaintext);
    } catch {
        // Another key sealed it, or it was changed.
        return null;
    }
}

function parseTicket(text: string): Ticket | null {
    const value = JSON.parse(text) as Record<string, unknown>;
    const address = parsePushAddress(value);
    const { id, issuedAt } = value;
    if (!address || typeof id !== "string" || typeof issuedAt !== "number") return null;
    return { ...address, id, issuedAt };
}

/** Null when it is expired, malformed or sealed by someone else. */
export async function openTicket(
    keys: RelayKeys,
    sealed: string,
    now: number,
): Promise<Ticket | null> {
    if (!sealed.startsWith(PREFIX)) return null;
    const bytes = fromBase64Url(sealed.slice(PREFIX.length));
    if (!bytes) return null;
    const text =
        (await decrypt(keys.seal, bytes)) ??
        (keys.previousSeal && (await decrypt(keys.previousSeal, bytes)));
    const ticket = text && parseTicket(text);
    return ticket && now - ticket.issuedAt <= TICKET_TTL_MS ? ticket : null;
}
