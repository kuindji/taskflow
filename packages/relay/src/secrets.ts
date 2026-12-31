import { fromBase64, utf8 } from "./bytes";

const MIN_SECRET_BYTES = 32;

export interface RelayKeys {
    /** Signs challenges. */
    challenge: CryptoKey;
    /** Turns a challenge into its ticket's ID. */
    ticketId: CryptoKey;
    /** Seals and opens tickets. */
    seal: CryptoKey;
    /** Only opens tickets, while the sealing secret is being changed. */
    previousSeal: CryptoKey | null;
}

async function importSecret(secret: string): Promise<CryptoKey> {
    const bytes = fromBase64(secret.trim());
    if (!bytes || bytes.length < MIN_SECRET_BYTES) {
        throw new Error(`A sealing secret must be base64 of at least ${MIN_SECRET_BYTES} bytes.`);
    }
    return crypto.subtle.importKey("raw", bytes, "HKDF", false, ["deriveKey"]);
}

function hkdf(info: string): HkdfParams {
    return { name: "HKDF", hash: "SHA-256", salt: new Uint8Array(), info: utf8(info) };
}

function deriveHmac(secret: CryptoKey, info: string, usages: KeyUsage[]): Promise<CryptoKey> {
    const algorithm = { name: "HMAC", hash: "SHA-256", length: 256 };
    return crypto.subtle.deriveKey(hkdf(info), secret, algorithm, false, usages);
}

function deriveSeal(secret: CryptoKey, usages: KeyUsage[]): Promise<CryptoKey> {
    const algorithm = { name: "AES-GCM", length: 256 };
    return crypto.subtle.deriveKey(hkdf("taskflow-seal-v1"), secret, algorithm, false, usages);
}

/** The relay's keys, all from its sealing secret. A blank `previous` counts as none. */
export async function deriveKeys(sealingSecret: string, previous?: string): Promise<RelayKeys> {
    const secret = await importSecret(sealingSecret);
    return {
        challenge: await deriveHmac(secret, "taskflow-challenge-v1", ["sign", "verify"]),
        ticketId: await deriveHmac(secret, "taskflow-ticket-id-v1", ["sign"]),
        seal: await deriveSeal(secret, ["encrypt", "decrypt"]),
        previousSeal: previous?.trim()
            ? await deriveSeal(await importSecret(previous), ["decrypt"])
            : null,
    };
}
