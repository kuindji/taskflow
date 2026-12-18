import { useEffect, useMemo, useState, type ReactNode } from "react";
import type { SdkSessionMedia, SdkTransport } from "../types";
import { SessionMediaContext, type SessionMedia } from "./media-context";
import { createMediaUrlCache, type MediaUrlCache } from "./media-url-cache";

// Section 6 brings the viewer.
const noViewer: SessionMedia["openViewer"] = () => {};

interface SharedCache {
    cache: MediaUrlCache;
    refs: number;
}

/** One cache (and so one six-mint queue) per backend, shared by every chat pane on it. */
const sharedCaches = new WeakMap<SdkTransport, Map<string, SharedCache>>();

function acquireCache(transport: SdkTransport, origin: string, supported: boolean) {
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

interface HeldCache {
    cache: MediaUrlCache;
    transport: SdkTransport;
    origin: string;
    readSupported: boolean;
}

interface SdkMediaProviderProps {
    sessionId: string;
    transport: SdkTransport;
    /** Absent: the host knows nothing about media; minted media shows as unavailable. */
    media: SdkSessionMedia | undefined;
    /** Overrides the viewer (tests, hosts with their own); a no-op until Section 6 brings one. */
    openViewer?: SessionMedia["openViewer"];
    children: ReactNode;
}

/**
 * Holds the shared media URL cache for `(transport, origin, readSupported)`; a change of any of
 * them (a reattach at a new port, an old backend upgraded) releases it and takes another. The
 * last provider to release a cache disposes it.
 */
export function SdkMediaProvider({
    sessionId,
    transport,
    media,
    openViewer: openViewerOverride,
    children,
}: SdkMediaProviderProps) {
    const origin = media?.origin ?? "";
    const readSupported = media?.readSupported ?? false;
    const attachmentsSupported = media?.attachmentsSupported ?? false;
    const [held, setHeld] = useState<HeldCache | null>(null);

    // An effect, not a memo: the cache subscribes to the transport, and StrictMode's second
    // mount must get a live cache, not the one its first cleanup released.
    useEffect(() => {
        const { cache: next, release } = acquireCache(transport, origin, readSupported);
        const entry: HeldCache = { cache: next, transport, origin, readSupported };
        setHeld(entry);
        return () => {
            release();
            setHeld((current) => (current === entry ? null : current));
        };
    }, [transport, origin, readSupported]);

    // Until the effect swaps it, a held cache for other props (a reattach) is not shown.
    const cache =
        held &&
        held.transport === transport &&
        held.origin === origin &&
        held.readSupported === readSupported
            ? held.cache
            : null;

    const openViewer = openViewerOverride ?? noViewer;

    const value = useMemo<SessionMedia>(
        () => ({ sessionId, cache, attachmentsSupported, openViewer }),
        [cache, sessionId, attachmentsSupported, openViewer],
    );
    return <SessionMediaContext.Provider value={value}>{children}</SessionMediaContext.Provider>;
}
