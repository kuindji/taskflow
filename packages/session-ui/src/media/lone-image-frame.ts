// Ported from t3code (MIT): apps/web/src/components/chat/TimelineUserMessageRow.logic.ts at 9fee7d719e (loneImageFrameSize), with an unknown-size fallback added; collageCellFrame from the collage grid of TimelineUserMessageRow.tsx.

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

/** A collage is 20rem wide, split by 1px hairlines. */
const COLLAGE_WIDTH_PX = 320;
const COLLAGE_GAP_PX = 1;

/**
 * A collage cell's box in a `COLLAGE_WIDTH_PX` collage split by `COLLAGE_GAP_PX` lines: two side
 * by side 192 tall; three as one tall image left (3fr) and two stacked right (2fr); four or more
 * in 96 rows of two, an odd last one across both columns.
 */
export function collageCellFrame(count: number, index: number): ImageBoxSize {
    const half = (COLLAGE_WIDTH_PX - COLLAGE_GAP_PX) / 2;
    if (count === 2) return { width: half, height: 192 };
    if (count === 3) {
        const columns = COLLAGE_WIDTH_PX - COLLAGE_GAP_PX;
        return index === 0
            ? { width: (columns * 3) / 5, height: 192 }
            : { width: (columns * 2) / 5, height: (192 - COLLAGE_GAP_PX) / 2 };
    }
    const spansRow = count % 2 === 1 && index === count - 1;
    return { width: spansRow ? COLLAGE_WIDTH_PX : half, height: 96 };
}
