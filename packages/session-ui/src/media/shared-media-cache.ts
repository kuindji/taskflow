import type { SdkTransport } from "../types";
import { createMediaUrlCache, type MediaUrlCache } from "./media-url-cache";

interface SharedCache {
    cache: MediaUrlCache;
    refs: number;
}

/** One cache (and so one six-mint queue) per backend, shared by every chat pane on it. */
const sharedCaches = new WeakMap<SdkTransport, Map<string, SharedCache>>();

/**
 * Takes a reference on the shared cache for `(transport, origin, supported)`. The last
 * `release()` disposes it.
 */
export function acquireMediaUrlCache(
    transport: SdkTransport,
    origin: string,
    supported: boolean,
): { cache: MediaUrlCache; release: () => void } {
    let byKey = sharedCaches.get(transport);
    if (!byKey) {
        byKey = new Map();
        sharedCaches.set(transport, byKey);
    }
    const key = `${supported ? "1" : "0"}|${origin}`;
    let shared = byKey.get(key);
    if (!shared) {
        shared = { cache: createMediaUrlCache({ transport, origin, supported }), refs: 0 };
        byKey.set(key, shared);
    }
    shared.refs += 1;
    const held = shared;
    const owner = byKey;
    let released = false;
    const release = () => {
        if (released) return;
        released = true;
        held.refs -= 1;
        if (held.refs > 0) return;
        held.cache.dispose();
        owner.delete(key);
    };
    return { cache: held.cache, release };
}
