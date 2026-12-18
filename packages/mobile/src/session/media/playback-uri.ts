import type { MediaItem, SessionMedia } from "@taskflow/session-ui/core";

/**
 * The URL a player opens once the owner taps play: a freshly minted one for a resource (never a
 * cached URL that may be about to expire), the URI itself for direct and local items.
 */
export async function playbackUri(media: SessionMedia | null, item: MediaItem): Promise<string> {
    if (item.source.kind !== "resource") return item.source.uri;
    if (!media?.cache) throw new Error("Media unavailable");
    const minted = await media.cache.mintFresh(media.sessionId, item.source.resource);
    return minted.url;
}
