import {
    parsePushAddress,
    type PushEnvelope,
    type RelaySendRequest,
    type RelayTicketRequest,
} from "@taskflow/shared/push-relay";
import { fromBase64Url } from "./bytes";

/** All that a phone or a computer sends fits in it. */
const MAX_BODY_BYTES = 16 * 1024;
const MAX_ATTESTATION_LENGTH = 12 * 1024;
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;

type Fields = Record<string, unknown>;

/** Counts what arrives, as a sender needn't tell the length. */
export async function readBody(
    request: Request,
): Promise<{ text: string } | { error: "too-large" | "malformed" }> {
    if (!request.body) return { text: "" };
    const reader = (request.body as ReadableStream<Uint8Array>).getReader();
    const decoder = new TextDecoder("utf-8", { fatal: true });
    let text = "";
    let length = 0;
    try {
        for (;;) {
            const { done, value } = await reader.read();
            if (done) return { text: text + decoder.decode() };
            length += value.length;
            if (length > MAX_BODY_BYTES) break;
            text += decoder.decode(value, { stream: true });
        }
    } catch {
        // It broke off, or it isn't UTF-8.
        return { error: "malformed" };
    }
    // Whether the sender stops makes no difference.
    reader.cancel().catch(() => {});
    return { error: "too-large" };
}

function parseFields(value: unknown): Fields | null {
    return typeof value === "object" && value !== null ? (value as Fields) : null;
}

function parseJson(text: string): Fields | null {
    try {
        return parseFields(JSON.parse(text));
    } catch {
        return null;
    }
}

function isMatch(value: unknown, pattern: RegExp): value is string {
    return typeof value === "string" && pattern.test(value);
}

/** Null when anything in it is malformed. */
export function parseTicketRequest(text: string): RelayTicketRequest | null {
    const value = parseJson(text);
    const address = parsePushAddress(value);
    if (!value || !address) return null;
    const { challenge, keyId, attestation } = value;
    if (!isMatch(challenge, /^[\w.-]{1,256}$/)) return null;
    if (!isMatch(keyId, BASE64) || keyId.length > 64) return null;
    if (!isMatch(attestation, BASE64) || attestation.length > MAX_ATTESTATION_LENGTH) return null;
    return { ...address, challenge, keyId, attestation };
}

/** The length alone doesn't tell: some texts are what no bytes are written like. */
function isBase64Url(value: unknown, pattern: RegExp): value is string {
    return isMatch(value, pattern) && fromBase64Url(value) !== null;
}

function parseEnvelope(value: unknown): PushEnvelope | null {
    const { v, k, n, c } = parseFields(value) ?? {};
    if (v !== 1) return null;
    if (!isBase64Url(k, /^[\w-]{11}$/) || !isBase64Url(n, /^[\w-]{16}$/)) return null;
    if (!isBase64Url(c, /^[\w-]{24,2600}$/)) return null;
    return { v, k, n, c };
}

/** Null when anything in it is malformed. */
export function parseSendRequest(text: string): RelaySendRequest | null {
    const value = parseJson(text);
    const envelope = parseEnvelope(value?.envelope);
    if (!value || !envelope) return null;
    const { ticket, group, expiresAt } = value;
    if (!isMatch(ticket, /^[\w.-]{1,1024}$/)) return null;
    if (!isMatch(group, /^[0-9a-f]{32}$/)) return null;
    if (typeof expiresAt !== "number" || !Number.isSafeInteger(expiresAt) || expiresAt <= 0) {
        return null;
    }
    return { ticket, envelope, group, expiresAt };
}
