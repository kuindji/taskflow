import { cn } from "../utils/cn";
import { MediaUnavailable } from "./ChatImage";
import { useMediaPlaybackUrl } from "./media-playback-url";
import type { MediaItem } from "./media-items";

interface ChatAudioProps {
    item: MediaItem;
    alt?: string;
    /** A `#…` from the authored destination (`#t=10`), appended to a minted URL. */
    fragment?: string;
    className?: string;
}

/** A compact chat audio player; it fetches nothing until played. */
export function ChatAudio({ item, alt = "", fragment, className }: ChatAudioProps) {
    const { state, onError, onLoadedMetadata } = useMediaPlaybackUrl(item, fragment);
    if (state.status === "unavailable") return <MediaUnavailable kind="audio" alt={alt} />;
    if (state.status === "loading") {
        return (
            <span
                aria-busy="true"
                aria-label={alt || item.name || "Loading audio"}
                className="border-border/40 bg-muted/60 inline-block h-10 w-72 max-w-full rounded-full border align-middle"
            />
        );
    }
    return (
        <audio
            src={state.url}
            controls
            preload="none"
            aria-label={alt || item.name}
            onError={onError}
            onLoadedMetadata={onLoadedMetadata}
            className={cn("inline-block h-10 w-72 max-w-full align-middle", className)}
        />
    );
}
