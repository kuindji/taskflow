import type { ClientContext } from "../ws/router";

const MAX_LAUNCH_ID_LENGTH = 128;

/** Launch ids are scoped per pairing (stable across phone reconnects) or to the desktop. */
export function launchScope(ctx: ClientContext): string {
    return ctx.principal === "mobile" ? `mobile:${ctx.mobileSessionId ?? ""}` : "local";
}

/** A client-chosen retry key: a non-empty string of bounded length. */
export function assertLaunchKey(value: unknown, name: string): asserts value is string {
    if (typeof value !== "string" || value.length === 0 || value.length > MAX_LAUNCH_ID_LENGTH) {
        throw new Error(`Invalid ${name}`);
    }
}

interface LaunchEntry<T> {
    fingerprint: string;
    promise: Promise<T>;
    /** Set once the launch succeeds; in-flight entries have none and are never evicted. */
    settled?: { at: number; value: T };
}

/**
 * Remembers recent launches by a client-chosen key so a retry after a lost reply (or one sent
 * while the first attempt is still starting) gets the original result instead of a second launch.
 * Failed launches are forgotten at once so the retry can start fresh. A launch whose result
 * `keep` still vouches for (e.g. its session is live) is never forgotten, so a retry long after
 * the TTL still finds it.
 */
export function createLaunchDedupe<T>(opts: {
    ttlMs: number;
    /** Cap on remembered launches that are neither in flight nor kept. */
    maxEntries: number;
    now?: () => number;
    keep?: (value: T) => boolean;
}) {
    const now = opts.now ?? Date.now;
    const entries = new Map<string, LaunchEntry<T>>();

    function evictable(entry: LaunchEntry<T>): entry is LaunchEntry<T> & {
        settled: { at: number; value: T };
    } {
        return entry.settled !== undefined && !(opts.keep?.(entry.settled.value) ?? false);
    }

    function prune(): void {
        const cutoff = now() - opts.ttlMs;
        let remaining = 0;
        for (const [key, entry] of entries) {
            if (!evictable(entry)) continue;
            if (entry.settled.at <= cutoff) entries.delete(key);
            else remaining += 1;
        }
        // Map iteration is insertion order, so the first evictable entries are the oldest.
        for (const [key, entry] of entries) {
            if (remaining <= opts.maxEntries) break;
            if (!evictable(entry)) continue;
            entries.delete(key);
            remaining -= 1;
        }
    }

    return {
        run(key: string, fingerprint: string, start: () => Promise<T>): Promise<T> {
            prune();
            const existing = entries.get(key);
            if (existing) {
                if (existing.fingerprint !== fingerprint) {
                    return Promise.reject(
                        new Error("This launchId was already used for a different request"),
                    );
                }
                return existing.promise;
            }
            const entry: LaunchEntry<T> = { fingerprint, promise: start() };
            entries.set(key, entry);
            entry.promise.then(
                (value) => {
                    entry.settled = { at: now(), value };
                    prune();
                },
                () => {
                    if (entries.get(key) === entry) entries.delete(key);
                },
            );
            return entry.promise;
        },
    };
}
