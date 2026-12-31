import type { PushAddress } from "@taskflow/shared/push-relay";
import { sha256, utf8 } from "./bytes";
import type { Env } from "./env";

const HASH_BYTES = 16;

/**
 * What the log, the limits and the block list call a phone. A token is long and random, so its
 * hash gives nothing away, and without a key it stays the same when the sealing secret changes.
 */
export async function hashToken(token: string): Promise<string> {
    const hash = await sha256(utf8(token));
    return Array.from(hash.subarray(0, HASH_BYTES), (byte) =>
        byte.toString(16).padStart(2, "0"),
    ).join("");
}

export function isBlocked(env: Env, tokenHash: string): boolean {
    return env.BLOCKED.split(",").some((entry) => entry.trim().toLowerCase() === tokenHash);
}

/** Each deployment serves one app in one environment. */
export function isServed(env: Env, address: PushAddress): boolean {
    return address.bundleId === env.BUNDLE_ID && address.environment === env.ENVIRONMENT;
}
