/** How `smoke.ts` tells `smoke-worker.ts` which root to trust and where its Apple is. */
export const ROOT_HEADER = "x-test-root";
export const APPLE_HEADER = "x-test-apple";

/** A throwaway sealing secret, in the form the relay's owner enters it. */
export function randomSecret(bytes = 32): string {
    return Buffer.from(crypto.getRandomValues(new Uint8Array(bytes))).toString("base64");
}

/**
 * Another base64url character at `index`. The highest bit always carries data. The lowest one of a
 * last character may not, so changing it tells whether two spellings of one value are accepted.
 */
export function withChangedCharacter(
    text: string,
    index: number,
    bit: "highest" | "lowest" = "highest",
): string {
    const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    const changed = alphabet.indexOf(text[index] ?? "") ^ (bit === "highest" ? 32 : 1);
    return text.slice(0, index) + (alphabet[changed] ?? "A") + text.slice(index + 1);
}
