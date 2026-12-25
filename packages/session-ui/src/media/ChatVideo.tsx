// Ported from t3code (MIT): apps/web/src/components/media/MediaVideoPlayer.tsx at 9fee7d719e (`preload="none"` until the player scrolls into view, metadata once visible or when IntersectionObserver is missing).
import { cn } from "../utils/cn";
import { useSeen } from "../utils/use-seen";
import { MediaUnavailable } from "./ChatImage";
import { useMediaPlaybackUrl } from "./media-playback-url";
import type { MediaItem } from "./media-items";

interface ChatVideoProps {
    item: MediaItem;
    alt?: string;
    /** A `#…` from the authored destination (`#t=10`), appended to a minted URL. */
    fragment?: string;
    className?: string;
}

/** A chat video with native controls; it fetches nothing until it is on screen. */
export function ChatVideo({ item, alt = "", fragment, className }: ChatVideoProps) {
    const { state, onError, onLoadedMetadata } = useMediaPlaybackUrl(item, fragment);
    const [seen, seenRef] = useSeen();

    if (state.status === "unavailable") return <MediaUnavailable kind="video" alt={alt} />;
    if (state.status === "loading") {
        return (
            <span
                aria-busy="true"
                aria-label={alt || item.name || "Loading video"}
                className="border-border/40 bg-muted/60 inline-block aspect-video w-full max-w-[min(100%,30rem)] rounded-lg border align-middle"
            />
        );
    }
    return (
        <video
            ref={seenRef}
            src={state.url}
            controls
            playsInline
            preload={seen ? "metadata" : "none"}
            aria-label={alt || item.name}
            onError={onError}
            onLoadedMetadata={onLoadedMetadata}
            className={cn(
                "border-border/40 inline-block max-h-[30rem] max-w-[min(100%,30rem)] rounded-lg border bg-black align-middle",
                className,
            )}
        />
    );
}
