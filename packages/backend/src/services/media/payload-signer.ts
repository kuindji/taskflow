import { createHmac, timingSafeEqual } from "crypto";

export interface PayloadSigner {
    /** `base64url(JSON claims) + "." + base64url(HMAC-SHA256)`. */
    sign(claims: unknown): string;
    /**
     * The claims when the signature is valid and they pass `isClaims`; null for
     * a malformed, tampered or foreign token.
     */
    verify<T>(token: string, isClaims: (value: unknown) => value is T): T | null;
}

const BASE64URL = /^[A-Za-z0-9_-]+$/;

/** Signs JSON claims with HMAC-SHA256; verification compares in constant time. */
export function createPayloadSigner(key: string): PayloadSigner {
    const mac = (payload: string): Buffer => createHmac("sha256", key).update(payload).digest();

    return {
        sign(claims) {
            const payload = Buffer.from(JSON.stringify(claims), "utf-8").toString("base64url");
            return `${payload}.${mac(payload).toString("base64url")}`;
        },
        verify(token, isClaims) {
            const parts = token.split(".");
            if (parts.length !== 2) return null;
            const [payload, signature] = parts;
            if (!BASE64URL.test(payload) || !BASE64URL.test(signature)) return null;
            const given = Buffer.from(signature, "base64url");
            // Re-encoding refuses non-canonical spellings of the same bytes.
            if (given.toString("base64url") !== signature) return null;
            const expected = mac(payload);
            if (given.byteLength !== expected.byteLength || !timingSafeEqual(given, expected)) {
                return null;
            }
            let claims: unknown;
            try {
                claims = JSON.parse(Buffer.from(payload, "base64url").toString("utf-8"));
            } catch {
                return null;
            }
            return isClaims(claims) ? claims : null;
        },
    };
}
