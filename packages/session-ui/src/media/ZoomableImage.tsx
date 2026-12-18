// Ported from t3code (MIT): apps/web/src/components/chat/ZoomableImage.tsx at 9fee7d719e (scroll-based zoom up to 8×, anchor-preserving zoom, ctrl+wheel pinch, click to toggle fit ↔ 2×, drag to pan, + = - 0 keys, the aria-live zoom level, pan for the viewer's arrow keys).
import { type Ref, useImperativeHandle, useRef, useState, useSyncExternalStore } from "react";
import { flushSync } from "react-dom";
import { cn } from "../utils/cn";
import { anchoredScroll, fitScale } from "./zoom-math";

const MAX_ZOOM = 8;
/** A pointer that moves further than this between press and release drags instead of clicking. */
const CLICK_SLOP_PX = 4;

interface ViewerSize {
    width: number;
    height: number;
}

let viewerSize: ViewerSize = { width: 0, height: 0 };

// Cached so an unchanged size keeps its identity: a new one resets the zoom.
function getViewerSize(): ViewerSize {
    const { innerWidth: width, innerHeight: height } = window;
    if (width !== viewerSize.width || height !== viewerSize.height) viewerSize = { width, height };
    return viewerSize;
}

function subscribeViewerSize(onChange: () => void) {
    window.addEventListener("resize", onChange);
    return () => window.removeEventListener("resize", onChange);
}

export interface ZoomableImageHandle {
    /** Scrolls a zoomed image by (dx, dy) pixels; false when it did not move. */
    pan: (dx: number, dy: number) => boolean;
}

interface ZoomableImageProps {
    src: string;
    alt: string;
    isSvg?: boolean;
    onError?: () => void;
    ref?: Ref<ZoomableImageHandle>;
}

export function ZoomableImage({ src, alt, isSvg = false, onError, ref }: ZoomableImageProps) {
    const viewportRef = useRef<HTMLDivElement>(null);
    const [naturalSize, setNaturalSize] = useState({ width: 0, height: 0 });
    const size = useSyncExternalStore(subscribeViewerSize, getViewerSize);
    const [zoom, setZoom] = useState(1);
    // A resized viewer refits the image.
    const [zoomViewerSize, setZoomViewerSize] = useState(size);
    if (zoomViewerSize !== size) {
        setZoomViewerSize(size);
        setZoom(1);
    }
    const dragRef = useRef<{
        pointerId: number;
        x: number;
        y: number;
        left: number;
        top: number;
    } | null>(null);
    const suppressClickRef = useRef(false);
    const [dragging, setDragging] = useState(false);
    const maxWidth = Math.max(1, size.width * 0.92 - (size.width >= 640 ? 96 : 0));
    const maxHeight = Math.max(1, Math.min(size.height * 0.86, size.height - 160));
    const fit = fitScale(naturalSize, { width: maxWidth, height: maxHeight }, isSvg);
    const width = naturalSize.width * fit * zoom;
    const height = naturalSize.height * fit * zoom;

    useImperativeHandle(
        ref,
        () => ({
            pan(dx, dy) {
                const viewport = viewportRef.current;
                if (!viewport || zoom <= 1) return false;
                const { scrollLeft, scrollTop } = viewport;
                viewport.scrollLeft += dx;
                viewport.scrollTop += dy;
                return viewport.scrollLeft !== scrollLeft || viewport.scrollTop !== scrollTop;
            },
        }),
        [zoom],
    );

    const changeZoom = (next: number, point?: { x: number; y: number }) => {
        const viewport = viewportRef.current;
        const clamped = Math.min(MAX_ZOOM, Math.max(1, next));
        if (!viewport || zoom === clamped) return;
        const bounds = viewport.getBoundingClientRect();
        const anchor = point ?? {
            x: bounds.left + viewport.clientWidth / 2,
            y: bounds.top + viewport.clientHeight / 2,
        };
        // The new size must be laid out before the scroll position can keep the anchor in place.
        flushSync(() => setZoom(clamped));
        const resized = viewport.getBoundingClientRect();
        const scroll = anchoredScroll(
            {
                zoom,
                left: bounds.left,
                top: bounds.top,
                scrollLeft: viewport.scrollLeft,
                scrollTop: viewport.scrollTop,
            },
            { zoom: clamped, left: resized.left, top: resized.top },
            anchor,
        );
        viewport.scrollLeft = scroll.left;
        viewport.scrollTop = scroll.top;
    };

    const attachViewport = (viewport: HTMLDivElement) => {
        viewportRef.current = viewport;
        // Trackpad pinch arrives as a ctrlKey wheel; plain wheels pan through native overflow
        // scrolling. React's onWheel is passive and cannot stop the browser's own page zoom.
        const wheel = (event: WheelEvent) => {
            if (!event.ctrlKey || event.deltaY === 0) return;
            event.preventDefault();
            const delta =
                event.deltaY *
                (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? viewport.clientHeight : 1);
            changeZoom(zoom * Math.exp(-delta * 0.01), { x: event.clientX, y: event.clientY });
        };
        viewport.addEventListener("wheel", wheel, { passive: false });
        return () => {
            viewport.removeEventListener("wheel", wheel);
            viewportRef.current = null;
        };
    };

    return (
        <div className="min-w-0">
            <div
                ref={attachViewport}
                role="region"
                aria-label={`${alt}, zoomable image`}
                aria-description="Click to zoom in or return to fit. Pinch or Ctrl+scroll to zoom, scroll or drag to pan. Use Enter to toggle zoom, plus or minus to zoom, and 0 to fit."
                tabIndex={0}
                className={cn(
                    "bg-background ring-border/70 overflow-auto overscroll-contain rounded-lg shadow-2xl ring-1 outline-none",
                    "focus-visible:outline-ring focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-solid",
                )}
                style={{
                    width: width || undefined,
                    height: height || undefined,
                    maxWidth,
                    maxHeight,
                    cursor: zoom > 1 ? (dragging ? "grabbing" : "grab") : "zoom-in",
                }}
                onClick={(event) => {
                    // Pointer capture emits a click after dragging; preserve zoom.
                    if (suppressClickRef.current || event.detail > 1) return;
                    changeZoom(zoom > 1 ? 1 : 2, { x: event.clientX, y: event.clientY });
                }}
                onKeyDown={(event) => {
                    if (event.ctrlKey || event.metaKey || event.altKey) return;
                    if (event.key === "Enter" || event.key === " ") {
                        event.preventDefault();
                        if (!event.repeat) changeZoom(zoom > 1 ? 1 : 2);
                    } else if (event.key === "+" || event.key === "=") {
                        event.preventDefault();
                        changeZoom(zoom * 1.5);
                    } else if (event.key === "-") {
                        event.preventDefault();
                        changeZoom(zoom / 1.5);
                    } else if (event.key === "0") {
                        event.preventDefault();
                        changeZoom(1);
                    }
                }}
                onPointerDown={(event) => {
                    if (dragRef.current) return;
                    suppressClickRef.current = false;
                    if (event.pointerType !== "mouse" || event.button !== 0 || zoom <= 1) return;
                    const viewport = event.currentTarget;
                    const bounds = viewport.getBoundingClientRect();
                    // A press on a scrollbar is the browser's.
                    if (
                        event.clientX - bounds.left >= viewport.clientWidth ||
                        event.clientY - bounds.top >= viewport.clientHeight
                    )
                        return;
                    dragRef.current = {
                        pointerId: event.pointerId,
                        x: event.clientX,
                        y: event.clientY,
                        left: viewport.scrollLeft,
                        top: viewport.scrollTop,
                    };
                    viewport.setPointerCapture(event.pointerId);
                    setDragging(true);
                }}
                onPointerMove={(event) => {
                    const drag = dragRef.current;
                    if (!drag || drag.pointerId !== event.pointerId) return;
                    if (
                        Math.hypot(event.clientX - drag.x, event.clientY - drag.y) > CLICK_SLOP_PX
                    ) {
                        suppressClickRef.current = true;
                    }
                    event.currentTarget.scrollLeft = drag.left - (event.clientX - drag.x);
                    event.currentTarget.scrollTop = drag.top - (event.clientY - drag.y);
                }}
                onPointerUp={(event) => {
                    if (dragRef.current?.pointerId !== event.pointerId) return;
                    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
                        event.currentTarget.releasePointerCapture(event.pointerId);
                    }
                    dragRef.current = null;
                    setDragging(false);
                }}
                onLostPointerCapture={(event) => {
                    if (dragRef.current?.pointerId !== event.pointerId) return;
                    dragRef.current = null;
                    setDragging(false);
                }}>
                <img
                    src={src}
                    alt={alt}
                    draggable={false}
                    className="block max-w-none select-none"
                    style={naturalSize.width ? { width, height } : { maxWidth, maxHeight }}
                    onLoad={(event) => {
                        setNaturalSize({
                            width: event.currentTarget.naturalWidth,
                            height: event.currentTarget.naturalHeight,
                        });
                    }}
                    onError={onError}
                />
            </div>
            <span className="sr-only" aria-live="polite">
                {`${Math.round(zoom * 100)}% zoom`}
            </span>
        </div>
    );
}
