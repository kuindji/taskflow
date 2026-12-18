// Ported from t3code (MIT): apps/web/src/components/media/MediaVideoPlayer.tsx at 9fee7d719e (`preload="none"` until the player scrolls into view, metadata once visible or when IntersectionObserver is missing).
import { useState } from "react";
import { cn } from "../utils/cn";
import { MediaUnavailable } from "./ChatImage";
import { useMediaPlaybackUrl } from "./media-playback-url";
import type { MediaItem } from "./media-items";

const hasIntersectionObserver = () => typeof IntersectionObserver !== "undefined";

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
    const [visible, setVisible] = useState(() => !hasIntersectionObserver());

    const observe = (video: HTMLVideoElement | null) => {
        if (!video || visible || !hasIntersectionObserver()) return undefined;
        const observer = new IntersectionObserver((entries) => {
            if (entries.some((entry) => entry.isIntersecting)) {
                observer.disconnect();
                setVisible(true);
            }
        });
        observer.observe(video);
        return () => observer.disconnect();
    };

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
            ref={observe}
            src={state.url}
            controls
            playsInline
            preload={visible ? "metadata" : "none"}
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
