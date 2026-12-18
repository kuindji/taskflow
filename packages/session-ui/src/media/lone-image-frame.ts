// Ported from t3code (MIT): apps/web/src/components/chat/TimelineUserMessageRow.logic.ts at 9fee7d719e (loneImageFrameSize), with an unknown-size fallback added.

interface ImageBoxSize {
    width: number;
    height: number;
}

const LONE_IMAGE_MAX_HEIGHT_PX = 192;
/** Keeps a sliver of an image tappable; past it the whole image still shows, letterboxed. */
const LONE_IMAGE_MIN_SIDE_PX = 24;

function isKnownSize(size: ImageBoxSize | null): size is ImageBoxSize {
    return size !== null && size.width > 0 && size.height > 0;
}

/**
 * A lone image's frame in a wide column: its own shape, at most `maxHeight` tall and never
 * upscaled. An unknown size is a `maxHeight` square.
 */
export function loneImageFrameSize(
    natural: ImageBoxSize | null,
    maxHeight = LONE_IMAGE_MAX_HEIGHT_PX,
): ImageBoxSize {
    if (!isKnownSize(natural)) return { width: maxHeight, height: maxHeight };
    const height = Math.min(natural.height, maxHeight);
    const width = Math.max(
        (height * natural.width) / natural.height,
        Math.min(LONE_IMAGE_MIN_SIDE_PX, natural.width),
    );
    return { width, height };
}

/**
 * Scales an image down, keeping its shape, to fit `availableWidth` and a `max` square; never
 * upscales. An unknown size is the largest square that fits.
 */
export function fitImageBox(
    natural: ImageBoxSize | null,
    availableWidth: number,
    max = 480,
): ImageBoxSize {
    const maxWidth = Math.max(0, Math.min(availableWidth, max));
    if (!isKnownSize(natural)) return { width: maxWidth, height: maxWidth };
    const scale = Math.min(1, maxWidth / natural.width, max / natural.height);
    return { width: natural.width * scale, height: natural.height * scale };
}
