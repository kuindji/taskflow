/** Crockford base 32: no I, L, O or U, so a typed code is hard to get wrong. */
export const PAIR_CODE_ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

/** Uppercases a typed or scanned pairing code and drops whitespace and dashes. */
export function normalizePairCode(input: string): string {
    return input.toUpperCase().replace(/[\s-]+/g, "");
}

/** The link a phone opens (or scans as a QR code) to pair with one machine. */
export function formatPairingLink(origin: string, code: string): string {
    return `taskflow://pair?host=${encodeURIComponent(origin)}&code=${code}`;
}
