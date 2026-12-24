interface RevealTiming {
    ms: number;
    /** Control points of a cubic Bézier curve. */
    curve: readonly [number, number, number, number];
}

/** How panels and groups open and close. */
export const REVEAL_OPEN: RevealTiming = { ms: 420, curve: [0.22, 1, 0.36, 1] };
export const REVEAL_CLOSE: RevealTiming = { ms: 300, curve: [0.32, 0.72, 0, 1] };
