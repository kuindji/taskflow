type HoldKind = "live" | "transcript";

interface Hold {
    kind: HoldKind;
    count: number;
    stop: () => void;
}

export interface HoldRegistry {
    /** Returns the release function. */
    acquire(key: string, kind: HoldKind, start: () => void, stop: () => void): () => void;
}

/**
 * Reference counts per session key, so two mounted views of one session (the iPad pane and a
 * pushed route) share one subscription. The first acquire starts it and the last release stops it.
 * Acquiring a key with a different kind stops the old hold first; releases of the old hold no-op.
 */
export function createHoldRegistry(): HoldRegistry {
    const holds = new Map<string, Hold>();
    return {
        acquire(key, kind, start, stop) {
            let hold = holds.get(key);
            if (hold && hold.kind !== kind) {
                holds.delete(key);
                hold.stop();
                hold = undefined;
            }
            if (!hold) {
                hold = { kind, count: 0, stop };
                holds.set(key, hold);
                start();
            }
            hold.count += 1;
            const owned = hold;
            let released = false;
            return () => {
                if (released) return;
                released = true;
                if (holds.get(key) !== owned) return;
                owned.count -= 1;
                if (owned.count === 0) {
                    holds.delete(key);
                    owned.stop();
                }
            };
        },
    };
}
