/**
 * Leases held for one keyed owner (a renderer instance keyed by `rendererKey`): changing the key
 * or clearing it (unmount) releases every lease of the previous key, and a lease that arrives for
 * a key that is no longer current is released at once.
 */
export interface KeyedLeases {
    /** Makes `key` current (null: none); a different key releases everything held. */
    setKey(key: string | null): void;
    /**
     * Holds `release` under `key` for the file `id`. Returns false, having released it, when `key`
     * isn't current or `id` is already held.
     */
    hold(key: string, id: string, release: () => void): boolean;
}

export function createKeyedLeases(): KeyedLeases {
    let current: string | null = null;
    const held = new Map<string, () => void>();
    return {
        setKey(key) {
            if (key === current) return;
            current = key;
            const releases = [...held.values()];
            held.clear();
            for (const release of releases) release();
        },
        hold(key, id, release) {
            if (key !== current || held.has(id)) {
                release();
                return false;
            }
            held.set(id, release);
            return true;
        },
    };
}
