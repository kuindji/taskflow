interface LaunchEntry<T> {
    fingerprint: string;
    promise: Promise<T>;
    /** Set once the launch succeeds; in-flight entries have none and are never evicted. */
    settledAt?: number;
}

/**
 * Remembers recent launches by a client-chosen key so a retry after a lost reply (or one sent
 * while the first attempt is still starting) gets the original result instead of a second launch.
 * Failed launches are forgotten at once so the retry can start fresh.
 */
export function createLaunchDedupe<T>(opts: {
    ttlMs: number;
    maxEntries: number;
    now?: () => number;
}) {
    const now = opts.now ?? Date.now;
    const entries = new Map<string, LaunchEntry<T>>();

    function prune(): void {
        const cutoff = now() - opts.ttlMs;
        let settled = 0;
        for (const [key, entry] of entries) {
            if (entry.settledAt === undefined) continue;
            if (entry.settledAt <= cutoff) entries.delete(key);
            else settled += 1;
        }
        // Map iteration is insertion order, so the first settled entries are the oldest.
        for (const [key, entry] of entries) {
            if (settled <= opts.maxEntries) break;
            if (entry.settledAt === undefined) continue;
            entries.delete(key);
            settled -= 1;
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
                () => {
                    entry.settledAt = now();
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
