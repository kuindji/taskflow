// Ported from t3code (MIT): apps/web/src/components/chat/ChatMarkdownMedia.tsx at 9fee7d719e (ChatMarkdownImage: lazy image in a bounded frame, a neutral loading frame, the "Image unavailable" pill, click / Enter / Space to expand).
import type { CSSProperties, KeyboardEvent, MouseEvent } from "react";
import { cn } from "../utils/cn";
import { fitImageBox } from "./lone-image-frame";
import { MediaActions } from "./MediaActions";
import { useMediaItemUrl } from "./media-item-url";
import { galleryAt, type MediaItem } from "./media-items";
import { useSessionMedia } from "./media-context";

/** The widest a minted image is drawn; narrower columns shrink it through `max-width: 100%`. */
const CHAT_IMAGE_MAX_PX = 480;
const FRAME_CLASS = "border-border/40 rounded-lg border";
/** An image with no known size, and the loading frame: bounded by CSS like t3's markdown media. */
const BOUNDS_CLASS = "max-h-[30rem] max-w-[min(100%,30rem)]";

const UNAVAILABLE_LABEL: Record<MediaItem["kind"], string> = {
    image: "Image unavailable",
    video: "Video unavailable",
    audio: "Audio unavailable",
};

/** The pill shown in place of media that cannot load. */
export function MediaUnavailable({
    kind = "image",
    alt,
}: {
    kind?: MediaItem["kind"];
    alt?: string;
}) {
    return (
        <span
            data-media-unavailable=""
            className="border-border/40 bg-muted/40 text-muted-foreground inline-flex items-center gap-1.5 rounded-md border px-2 py-1 align-middle text-xs">
            <svg
                aria-hidden
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                className="size-3.5 shrink-0">
                <path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3" />
                <path d="M12 9v4" />
                <path d="M12 17h.01" />
            </svg>
            {[UNAVAILABLE_LABEL[kind], alt?.trim()].filter(Boolean).join(" · ")}
        </span>
    );
}

interface ChatImageFrame {
    width: number;
    height: number;
    /** How the image fills the box; `cover` by default. */
    fit?: "cover" | "contain";
    /** Shrinks with a narrower column, keeping its shape, instead of holding a fixed box. */
    scalable?: boolean;
}

interface ChatImageProps {
    item: MediaItem;
    /** The message's media, in order; the viewer opens on `item` within it. */
    gallery: MediaItem[];
    alt?: string;
    /** A `#…` from the authored destination, appended to a minted URL. */
    fragment?: string;
    /** A fixed box (thumbnails, collages) instead of the image's own fitted size. */
    frame?: ChatImageFrame;
    /** False inside a link: the link decides what a click opens. */
    interactive?: boolean;
    className?: string;
}

/**
 * A chat image: minted resources load through the session's media cache, direct URIs as is. Sized
 * from the mint's dimensions (`fitImageBox`, at most 480 px) unless `frame` fixes the box.
 */
export function ChatImage({
    item,
    gallery,
    alt = "",
    fragment,
    frame,
    interactive = true,
    className,
}: ChatImageProps) {
    const media = useSessionMedia();
    const { state, onLoadError } = useMediaItemUrl(item, fragment);

    if (state.status === "unavailable") return <MediaUnavailable kind="image" alt={alt} />;

    const frameStyle: CSSProperties | undefined = frame
        ? frame.scalable
            ? { width: frame.width, aspectRatio: `${frame.width} / ${frame.height}` }
            : { width: frame.width, height: frame.height }
        : undefined;
    const scalableClass = frame?.scalable && "h-auto max-w-full";

    if (state.status === "loading") {
        return (
            <span
                aria-busy="true"
                aria-label={alt || item.name || "Loading image"}
                style={frameStyle}
                className={cn(
                    "bg-muted/60 inline-block overflow-hidden align-middle",
                    FRAME_CLASS,
                    scalableClass,
                    !frame && cn("aspect-video w-full", BOUNDS_CLASS),
                    className,
                )}
            />
        );
    }

    const open = (event: MouseEvent | KeyboardEvent) => {
        if (!media) return;
        event.preventDefault();
        event.stopPropagation();
        const { items, index } = galleryAt(gallery, item);
        media.openViewer(items, index, fragment ? { fragment } : undefined);
    };
    const interactiveProps = interactive
        ? {
              role: "button" as const,
              tabIndex: 0,
              "aria-label": alt ? `Preview ${alt}` : "Preview image",
              onClick: open,
              onKeyDown: (event: KeyboardEvent) => {
                  if (event.key === "Enter" || event.key === " ") open(event);
              },
          }
        : {};

    let sizeStyle: CSSProperties | undefined = frameStyle;
    if (!frame && state.width !== undefined && state.height !== undefined) {
        const box = fitImageBox(
            { width: state.width, height: state.height },
            CHAT_IMAGE_MAX_PX,
            CHAT_IMAGE_MAX_PX,
        );
        sizeStyle = { width: box.width, aspectRatio: `${box.width} / ${box.height}` };
    }

    const img = (
        <img
            {...interactiveProps}
            src={state.url}
            alt={alt}
            loading="lazy"
            decoding="async"
            draggable={false}
            onError={onLoadError}
            style={sizeStyle}
            className={cn(
                "inline-block align-middle",
                FRAME_CLASS,
                frame
                    ? frame.fit === "contain"
                        ? "object-contain"
                        : "object-cover"
                    : "h-auto max-w-full object-contain",
                scalableClass,
                !frame && !sizeStyle && cn("w-auto", BOUNDS_CLASS),
                interactive &&
                    "focus-visible:ring-ring cursor-zoom-in focus-visible:ring-2 focus-visible:outline-none",
                className,
            )}
        />
    );
    // Inside a link the link's own menu stays.
    return interactive ? <MediaActions item={item}>{img}</MediaActions> : img;
}
