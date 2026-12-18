import { useEffect, useMemo, useState, type ReactNode } from "react";
import type { SdkSessionMedia, SdkTransport } from "../types";
import { SessionMediaContext, type SessionMedia } from "./media-context";
import { createMediaUrlCache, type MediaUrlCache } from "./media-url-cache";

// Section 6 brings the viewer.
const noViewer: SessionMedia["openViewer"] = () => {};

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
 * Owns one media URL cache per `(transport, origin, readSupported)`; a change of any of them
 * (a reattach at a new port, an old backend upgraded) disposes it and starts a new one.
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
    const [cache, setCache] = useState<MediaUrlCache | null>(null);

    // An effect, not a memo: the cache subscribes to the transport, and StrictMode's second
    // mount must get a live cache, not the one its first cleanup disposed.
    useEffect(() => {
        const next = createMediaUrlCache({ transport, origin, supported: readSupported });
        setCache(next);
        return () => {
            next.dispose();
            setCache((current) => (current === next ? null : current));
        };
    }, [transport, origin, readSupported]);

    const openViewer = openViewerOverride ?? noViewer;

    const value = useMemo<SessionMedia>(
        () => ({ sessionId, cache, attachmentsSupported, openViewer }),
        [cache, sessionId, attachmentsSupported, openViewer],
    );
    return <SessionMediaContext.Provider value={value}>{children}</SessionMediaContext.Provider>;
}
