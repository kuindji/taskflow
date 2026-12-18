import { useRef, useState, type SyntheticEvent } from "react";
import { useMediaUrl, useSessionMedia } from "./media-context";
import type { MediaItem } from "./media-items";

type MediaItemUrlState =
    | { status: "loading" }
    | { status: "ready"; url: string; width?: number; height?: number }
    | { status: "unavailable" };

/**
 * Where a chat media item loads from: a resource mints through the session's cache, a direct or
 * local URI is used as is. `fragment` (a `#…` from the authored destination) is appended to a
 * minted URL. `onLoadError` reports a failed load: a resource re-mints (and turns unavailable
 * on a second failure), a direct URI turns unavailable.
 */
export function useMediaItemUrl(
    item: MediaItem,
    fragment = "",
): { state: MediaItemUrlState; onLoadError: () => void } {
    const media = useSessionMedia();
    const resource = item.source.kind === "resource" ? item.source.resource : null;
    const minted = useMediaUrl(resource);
    const [failedUri, setFailedUri] = useState<string | null>(null);

    if (item.source.kind !== "resource") {
        const uri = item.source.uri;
        return {
            state: failedUri === uri ? { status: "unavailable" } : { status: "ready", url: uri },
            onLoadError: () => setFailedUri(uri),
        };
    }

    const shownUrl = minted?.status === "ready" ? minted.url : null;
    const onLoadError = () => {
        if (media?.cache && resource && shownUrl !== null) {
            media.cache.reportLoadError(media.sessionId, resource, shownUrl);
        }
    };
    if (minted === null || minted.status === "loading") {
        return { state: { status: "loading" }, onLoadError };
    }
    if (minted.status === "unavailable") return { state: { status: "unavailable" }, onLoadError };
    return {
        state: {
            status: "ready",
            url: `${minted.url}${fragment}`,
            ...(minted.width !== undefined ? { width: minted.width } : {}),
            ...(minted.height !== undefined ? { height: minted.height } : {}),
        },
        onLoadError,
    };
}

/**
 * `useMediaItemUrl` for an inline player: it keeps the URL it started with across background
 * refreshes (a new `src` would reload it). When that URL fails it takes the current one, or
 * reports the failure if there is none newer, and restores the playback position on reload.
 */
export function useMediaPlaybackUrl(
    item: MediaItem,
    fragment = "",
): {
    state: MediaItemUrlState;
    onError: (event: SyntheticEvent<HTMLMediaElement>) => void;
    onLoadedMetadata: (event: SyntheticEvent<HTMLMediaElement>) => void;
} {
    const { state, onLoadError } = useMediaItemUrl(item, fragment);
    const current = state.status === "ready" ? state.url : null;
    const [playing, setPlaying] = useState<{ key: string; url: string; failed: boolean } | null>(
        null,
    );
    const resumeAt = useRef(0);
    const pinned = playing?.key === item.key ? playing : null;

    if (current !== null && (pinned === null || (pinned.failed && pinned.url !== current))) {
        setPlaying({ key: item.key, url: current, failed: false });
    }
    const url = pinned && !pinned.failed ? pinned.url : current;

    return {
        state: state.status === "ready" && url !== null ? { ...state, url } : state,
        onError: (event) => {
            resumeAt.current = event.currentTarget.currentTime;
            if (url === null) return;
            setPlaying({ key: item.key, url, failed: true });
            if (url === current) onLoadError();
        },
        onLoadedMetadata: (event) => {
            if (resumeAt.current <= 0) return;
            event.currentTarget.currentTime = resumeAt.current;
            resumeAt.current = 0;
        },
    };
}
