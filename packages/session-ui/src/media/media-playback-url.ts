import { useRef, useState, type SyntheticEvent } from "react";
import type { MediaItem } from "./media-items";
import { useMediaItemUrl, type MediaItemUrlState } from "./media-item-url";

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
