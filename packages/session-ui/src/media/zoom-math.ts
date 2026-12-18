// Ported from t3code (MIT): apps/web/src/components/chat/ZoomableImage.tsx at 9fee7d719e (the fit scale and the anchor-preserving scroll of changeZoom).

interface Size {
    width: number;
    height: number;
}

/** A zoom level and the client position of the scrolling viewport's top-left corner. */
interface ZoomFrame {
    zoom: number;
    left: number;
    top: number;
}

/**
 * The scale that fits an image of `natural` size into `viewport`. A raster image never scales up;
 * a vector scales without loss, and an SVG without width and height reports a tiny default size.
 */
export function fitScale(natural: Size, viewport: Size, isSvg: boolean): number {
    return Math.min(
        isSvg ? Infinity : 1,
        viewport.width / (natural.width || 1),
        viewport.height / (natural.height || 1),
    );
}

/**
 * The scroll position that keeps the content under `anchor` (a client point) in place when the
 * zoom changes from `prev` to `next`. The viewport may move while it resizes, so each frame carries
 * its own client position.
 */
export function anchoredScroll(
    prev: ZoomFrame & { scrollLeft: number; scrollTop: number },
    next: ZoomFrame,
    anchor: { x: number; y: number },
): { left: number; top: number } {
    const contentX = (prev.scrollLeft + anchor.x - prev.left) / prev.zoom;
    const contentY = (prev.scrollTop + anchor.y - prev.top) / prev.zoom;
    return {
        left: contentX * next.zoom - (anchor.x - next.left),
        top: contentY * next.zoom - (anchor.y - next.top),
    };
}
