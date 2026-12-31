import { fromBase64Url, toBase64Url, utf8 } from "./bytes";
import type { RelayKeys } from "./secrets";

const CHALLENGE_TTL_MS = 5 * 60_000;
const RANDOM_BYTES = 16;

/** `<time in base36>.<random>.<signature of the two>`, so the relay needn't remember it. */
export async function createChallenge(keys: RelayKeys, now: number): Promise<string> {
    const random = toBase64Url(crypto.getRandomValues(new Uint8Array(RANDOM_BYTES)));
    const signed = `${now.toString(36)}.${random}`;
    const signature = await crypto.subtle.sign("HMAC", keys.challenge, utf8(signed));
    return `${signed}.${toBase64Url(new Uint8Array(signature))}`;
}

export async function checkChallenge(
    keys: RelayKeys,
    challenge: string,
    now: number,
): Promise<boolean> {
    const [time, random, signatureText, ...rest] = challenge.split(".");
    if (!time || !random || !signatureText || rest.length > 0) return false;
    const signature = fromBase64Url(signatureText);
    if (!signature) return false;
    const signed = utf8(`${time}.${random}`);
    if (!(await crypto.subtle.verify("HMAC", keys.challenge, signature, signed))) return false;
    const age = now - parseInt(time, 36);
    return age >= 0 && age <= CHALLENGE_TTL_MS;
}
