// Ported from t3code (MIT): apps/web/src/components/chat/ChatMarkdownMedia.tsx at 9fee7d719e (ChatMarkdownAssetImage with maxHeightRem: an image in its own shape under a height cap; a pending image holds its frame without asking for the file).
import { cn } from "../utils/cn";
import { ChatImage } from "./ChatImage";
import { loneImageFrameSize } from "./lone-image-frame";
import { useMediaItemUrl } from "./media-item-url";
import type { MediaItem } from "./media-items";

interface ImageSize {
    width: number;
    height: number;
}

interface ChatThumbnailProps {
    item: MediaItem;
    /** The media the viewer opens on this image: the message's or the work group's. */
    gallery: MediaItem[];
    /** The tallest the image is drawn, in px. */
    maxHeight: number;
    /** A size known before the mint answers (an attachment's recorded size). */
    knownSize?: ImageSize;
    fit?: "cover" | "contain";
    className?: string;
}

/**
 * An image in its own shape, at most `maxHeight` tall and never upscaled: sized from the mint's
 * dimensions, else `knownSize`, else a `maxHeight` square.
 */
export function ChatThumbnail({
    item,
    gallery,
    maxHeight,
    knownSize,
    fit = "contain",
    className,
}: ChatThumbnailProps) {
    const { state } = useMediaItemUrl(item);
    const minted =
        state.status === "ready" && state.width !== undefined && state.height !== undefined
            ? { width: state.width, height: state.height }
            : null;
    const frame = loneImageFrameSize(minted ?? knownSize ?? null, maxHeight);
    return (
        <ChatImage
            item={item}
            gallery={gallery}
            alt={item.name}
            frame={{ ...frame, fit }}
            className={cn("max-w-full", className)}
        />
    );
}

/** The frame an image holds while its file may not exist yet; nothing is minted. */
export function PendingThumbnail({ size, label }: { size: number; label: string }) {
    return (
        <span
            data-pending-image=""
            aria-busy="true"
            aria-label={label}
            style={{ width: size, height: size }}
            className="border-border/40 bg-muted/60 inline-block max-w-full rounded-lg border align-middle"
        />
    );
}
