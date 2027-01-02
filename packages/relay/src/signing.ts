import { p256 } from "@noble/curves/nist.js";
import { fromBase64, fromBase64Url, toBase64Url, utf8, type Bytes } from "./bytes";

/** Apple wants a token reused for at least 20 minutes and refuses one older than an hour. */
const STEP_SECONDS = 40 * 60;

/** Milliseconds until the next quantized JWT step boundary. */
export function msUntilNextTokenStep(now: number): number {
    const stepMs = STEP_SECONDS * 1000;
    const nextStepMs = (Math.floor(now / stepMs) + 1) * stepMs;
    return Math.max(1000, nextStepMs - now);
}

interface ApnsKey {
    /** PEM */
    p8: string;
    keyId: string;
    teamId: string;
}

/** The key's secret number. The error never shows the key. */
async function readSecret(p8: string): Promise<Bytes> {
    const der = fromBase64(p8.replace(/-----[A-Z ]+-----|\s/g, ""));
    try {
        if (!der) throw new Error("not base64");
        // Only to read the format. WebCrypto's own signatures are random.
        const algorithm = { name: "ECDSA", namedCurve: "P-256" };
        const key = await crypto.subtle.importKey("pkcs8", der, algorithm, true, ["sign"]);
        const { d } = await crypto.subtle.exportKey("jwk", key);
        const secret = d && fromBase64Url(d);
        if (!secret) throw new Error("no secret");
        return secret;
    } catch {
        throw new Error("The push key can't be read.");
    }
}

function encodePart(part: object): string {
    return toBase64Url(utf8(JSON.stringify(part)));
}

/**
 * The token that proves to Apple who is sending. Apple refuses new ones made too often, and the
 * relay runs in many copies that can't talk to each other. So for a whole step every copy makes
 * the same text: the time is rounded down and the signature isn't random.
 */
export async function apnsToken(key: ApnsKey, now: number): Promise<string> {
    const iat = Math.floor(now / 1000 / STEP_SECONDS) * STEP_SECONDS;
    const header = encodePart({ alg: "ES256", kid: key.keyId });
    const content = `${header}.${encodePart({ iss: key.teamId, iat })}`;
    const signature = p256.sign(utf8(content), await readSecret(key.p8), { lowS: false });
    return `${content}.${toBase64Url(signature)}`;
}
