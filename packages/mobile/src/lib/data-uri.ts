/** The media type of a `data:` header (`image/png;base64` → `image/png`); null when absent. */
export function mimeTypeOf(contentType: string | null): string | null {
    const mime = contentType?.split(";", 1)[0]?.trim().toLowerCase();
    return mime ? mime : null;
}

function hexValue(code: number): number {
    if (code >= 0x30 && code <= 0x39) return code - 0x30;
    const lower = code | 0x20;
    if (lower >= 0x61 && lower <= 0x66) return lower - 0x61 + 10;
    return -1;
}

/** Writes `point` as UTF-8 at `at`; returns the new length. */
function writeUtf8(point: number, out: Uint8Array, at: number): number {
    if (point < 0x800) {
        out[at] = 0xc0 | (point >> 6);
        out[at + 1] = 0x80 | (point & 0x3f);
        return at + 2;
    }
    if (point < 0x10000) {
        out[at] = 0xe0 | (point >> 12);
        out[at + 1] = 0x80 | ((point >> 6) & 0x3f);
        out[at + 2] = 0x80 | (point & 0x3f);
        return at + 3;
    }
    out[at] = 0xf0 | (point >> 18);
    out[at + 1] = 0x80 | ((point >> 12) & 0x3f);
    out[at + 2] = 0x80 | ((point >> 6) & 0x3f);
    out[at + 3] = 0x80 | (point & 0x3f);
    return at + 4;
}

/**
 * Percent-decodes straight to bytes (`%89` is the byte 0x89, not UTF-8), other characters as
 * UTF-8. Stops as soon as the output passes `maxBytes`; null on a malformed escape.
 */
function percentDecode(payload: string, maxBytes: number): Uint8Array | "too-large" | null {
    // One UTF-16 unit never encodes to more than 3 bytes.
    const out = new Uint8Array(Math.min(payload.length * 3, maxBytes + 4));
    let length = 0;
    for (let i = 0; i < payload.length; i++) {
        const code = payload.charCodeAt(i);
        if (code === 0x25) {
            const high = hexValue(payload.charCodeAt(i + 1));
            const low = hexValue(payload.charCodeAt(i + 2));
            if (high < 0 || low < 0) return null;
            out[length++] = high * 16 + low;
            i += 2;
        } else if (code < 0x80) {
            out[length++] = code;
        } else {
            const point = payload.codePointAt(i) ?? code;
            if (point > 0xffff) i++;
            length = writeUtf8(point, out, length);
        }
        if (length > maxBytes) return "too-large";
    }
    return out.slice(0, length);
}

function base64Decode(payload: string, maxBytes: number): Uint8Array | "too-large" | null {
    const clean = payload.replace(/\s+/g, "");
    const padding = clean.endsWith("==") ? 2 : clean.endsWith("=") ? 1 : 0;
    // Exact from the length: refuse before allocating the body.
    if (Math.floor((clean.length * 3) / 4) - padding > maxBytes) return "too-large";
    let binary: string;
    try {
        binary = atob(clean);
    } catch {
        return null;
    }
    return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

/**
 * A `data:` URI's bytes and media type, decoded locally with the byte cap applied while
 * decoding. `too-large` past `maxBytes`; null when it isn't a well-formed data URI.
 */
export function decodeDataUri(
    url: string,
    maxBytes: number,
): { mimeType: string | null; bytes: Uint8Array } | "too-large" | null {
    const match = /^data:([^,]*),([\s\S]*)$/i.exec(url);
    if (match === null) return null;
    const meta = match[1] ?? "";
    const payload = match[2] ?? "";
    const bytes = /;base64$/i.test(meta)
        ? base64Decode(payload, maxBytes)
        : percentDecode(payload, maxBytes);
    if (bytes === null || bytes === "too-large") return bytes;
    return { mimeType: mimeTypeOf(meta), bytes };
}
