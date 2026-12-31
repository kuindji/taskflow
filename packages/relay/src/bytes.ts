export type Bytes = Uint8Array<ArrayBuffer>;

const encoder = new TextEncoder();

export function utf8(text: string): Bytes {
    return encoder.encode(text);
}

export function concatBytes(...parts: Uint8Array[]): Bytes {
    const all = new Uint8Array(parts.reduce((length, part) => length + part.length, 0));
    let offset = 0;
    for (const part of parts) {
        all.set(part, offset);
        offset += part.length;
    }
    return all;
}

export async function sha256(bytes: Bytes): Promise<Bytes> {
    return new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
}

/** Null when the text isn't base64. */
export function fromBase64(text: string): Bytes | null {
    let binary: string;
    try {
        binary = atob(text);
    } catch {
        return null;
    }
    return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}

/** Without padding. */
export function toBase64Url(bytes: Uint8Array): string {
    let binary = "";
    for (const byte of bytes) binary += String.fromCharCode(byte);
    return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

/** Null unless it is exactly what `toBase64Url` writes, so one value has one spelling. */
export function fromBase64Url(text: string): Bytes | null {
    const bytes = fromBase64(text.replaceAll("-", "+").replaceAll("_", "/"));
    return bytes && toBase64Url(bytes) === text ? bytes : null;
}
