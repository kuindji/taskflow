interface RGB {
    r: number;
    g: number;
    b: number;
}

function parseHex(hex: string): RGB {
    const h = hex.replace("#", "");
    if (h.length === 3) {
        return {
            r: parseInt(h[0] + h[0], 16),
            g: parseInt(h[1] + h[1], 16),
            b: parseInt(h[2] + h[2], 16),
        };
    }
    return {
        r: parseInt(h.slice(0, 2), 16),
        g: parseInt(h.slice(2, 4), 16),
        b: parseInt(h.slice(4, 6), 16),
    };
}

function toHex(n: number): string {
    return Math.round(Math.min(255, Math.max(0, n)))
        .toString(16)
        .padStart(2, "0");
}

export function lighten(hex: string, amount: number): string {
    const { r, g, b } = parseHex(hex);
    return `#${toHex(r + (255 - r) * amount)}${toHex(g + (255 - g) * amount)}${toHex(b + (255 - b) * amount)}`;
}

export function darken(hex: string, amount: number): string {
    const { r, g, b } = parseHex(hex);
    return `#${toHex(r * (1 - amount))}${toHex(g * (1 - amount))}${toHex(b * (1 - amount))}`;
}

export function hexToRgba(hex: string, alpha: number): string {
    const { r, g, b } = parseHex(hex);
    return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

interface RGBA extends RGB {
    a: number;
}

const HEX_COLOR = /^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
const RGB_FUNCTION = /^rgba?\(([\s\S]*)\)$/i;
// A CSS <number> or <percentage>: optional sign, digits with an optional fraction or a bare
// fraction, optional exponent.
const CSS_NUMBER = /^[-+]?(\d+(\.\d*)?|\.\d+)(e[-+]?\d+)?%?$/i;

function parseAlpha(value: string): number | null {
    if (!CSS_NUMBER.test(value)) return null;
    const n = value.endsWith("%") ? parseFloat(value) / 100 : parseFloat(value);
    return Math.min(1, Math.max(0, n));
}

function parseRgbFunction(args: string): RGBA | null {
    const [channelPart, slashAlpha, ...rest] = args.split("/").map((part) => part.trim());
    if (rest.length > 0) return null;
    const parts = channelPart.includes(",")
        ? channelPart.split(",").map((part) => part.trim())
        : channelPart.split(/\s+/);
    // Comma syntax carries alpha as a fourth argument; space syntax after a slash.
    const alphaPart = slashAlpha ?? (parts.length === 4 ? parts.pop() : undefined);
    if (parts.length !== 3 || !parts.every((part) => CSS_NUMBER.test(part))) return null;
    const [r, g, b] = parts.map((part) =>
        // CSS clamps out-of-range channels rather than rejecting them.
        Math.min(
            255,
            Math.max(0, part.endsWith("%") ? (parseFloat(part) / 100) * 255 : parseFloat(part)),
        ),
    );
    if (alphaPart === undefined) return { r, g, b, a: 1 };
    const a = parseAlpha(alphaPart);
    return a === null ? null : { r, g, b, a };
}

/** Reads `#rgb`, `#rrggbb`, `#rrggbbaa` and `rgb()`/`rgba()`; anything else is null. */
export function parseCssColor(value: string): RGBA | null {
    const text = value.trim();
    if (HEX_COLOR.test(text)) {
        const { r, g, b } = parseHex(text);
        const a = text.length === 9 ? parseInt(text.slice(7, 9), 16) / 255 : 1;
        return { r, g, b, a };
    }
    const fn = RGB_FUNCTION.exec(text);
    return fn ? parseRgbFunction(fn[1]) : null;
}

function requireColor(value: string): RGBA {
    const color = parseCssColor(value);
    if (!color) throw new Error(`Unreadable colour: ${value}`);
    return color;
}

/**
 * `amount` of `a` over `1 - amount` of `b`, like CSS `color-mix(in srgb, a amount, b)`.
 * Alpha is ignored. Returns `#rrggbb`.
 */
export function mixColors(a: string, b: string, amount: number): string {
    const x = requireColor(a);
    const y = requireColor(b);
    const t = Math.min(1, Math.max(0, amount));
    const mix = (p: number, q: number) => toHex(p * t + q * (1 - t));
    return `#${mix(x.r, y.r)}${mix(x.g, y.g)}${mix(x.b, y.b)}`;
}

function relativeLuminance({ r, g, b }: RGB): number {
    const linear = (channel: number) => {
        const c = channel / 255;
        return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    };
    return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
}

const LIGHT_LUMINANCE_THRESHOLD = Math.sqrt(0.05 * 1.05) - 0.05;

/** WCAG contrast ratio between two colours (1 to 21). Alpha is ignored. */
export function contrastRatio(a: string, b: string): number {
    const la = relativeLuminance(requireColor(a));
    const lb = relativeLuminance(requireColor(b));
    return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

/**
 * True when a colour is lighter than the WCAG midpoint (dark text has higher contrast than white).
 * Unreadable CSS values return false so callers default to dark polarity.
 */
export function isLightColor(value: string): boolean {
    const color = parseCssColor(value);
    return color !== null && relativeLuminance(color) > LIGHT_LUMINANCE_THRESHOLD;
}

const CONTRAST_BLACK = "#000000";
const CONTRAST_WHITE = "#ffffff";
const CONTRAST_STEPS = 20;

function passesAllContrast(color: string, surfaces: readonly string[], floor: number): boolean {
    return surfaces.every((surface) => contrastRatio(color, surface) >= floor);
}

function minContrastOver(color: string, surfaces: readonly string[]): number {
    return Math.min(...surfaces.map((surface) => contrastRatio(color, surface)));
}

/**
 * Returns `color` when it meets `floor` on every parseable surface. Otherwise mixes it toward
 * `toward`, or toward black/white when `toward` fails too, stopping at the first pass.
 * Non-parseable inputs are returned unchanged.
 */
export function ensureContrast(
    color: string,
    surfaces: readonly string[],
    floor: number,
    toward: string,
    steps = 10,
): string {
    if (parseCssColor(color) === null) return color;
    const valid = surfaces.filter((surface) => parseCssColor(surface) !== null);
    if (valid.length === 0 || passesAllContrast(color, valid, floor)) return color;
    const target =
        parseCssColor(toward) !== null && passesAllContrast(toward, valid, floor)
            ? toward
            : minContrastOver(CONTRAST_BLACK, valid) > minContrastOver(CONTRAST_WHITE, valid)
              ? CONTRAST_BLACK
              : CONTRAST_WHITE;
    for (let step = 1; step <= steps; step++) {
        const candidate = mixColors(target, color, step / steps);
        if (passesAllContrast(candidate, valid, floor)) return candidate;
    }
    return target;
}

/**
 * Ensures `color` meets `floor` on `baseSurfaces` AND on its own soft tint
 * `mixColors(candidate, tintAnchor, tintAlpha)`. Falls back to `ensureContrast` over
 * `baseSurfaces` if even black/white cannot clear the self-tinted surface (e.g. mid-grey `#777`).
 */
export function ensureSelfTintedContrast(
    color: string,
    baseSurfaces: readonly string[],
    tintAnchor: string,
    tintAlpha: number,
    floor: number,
    toward: string,
): string {
    if (parseCssColor(color) === null) return color;
    const validBase = baseSurfaces.filter((surface) => parseCssColor(surface) !== null);
    const hasAnchor = parseCssColor(tintAnchor) !== null;
    if (validBase.length === 0 && !hasAnchor) return color;

    const passesSelf = (candidate: string): boolean => {
        const surfaces = hasAnchor
            ? [...validBase, mixColors(candidate, tintAnchor, tintAlpha)]
            : validBase;
        return passesAllContrast(candidate, surfaces, floor);
    };

    if (passesSelf(color)) return color;

    const target =
        parseCssColor(toward) !== null && passesSelf(toward)
            ? toward
            : passesSelf(CONTRAST_BLACK) && !passesSelf(CONTRAST_WHITE)
              ? CONTRAST_BLACK
              : passesSelf(CONTRAST_WHITE) && !passesSelf(CONTRAST_BLACK)
                ? CONTRAST_WHITE
                : minContrastOver(CONTRAST_BLACK, validBase) >
                    minContrastOver(CONTRAST_WHITE, validBase)
                  ? CONTRAST_BLACK
                  : CONTRAST_WHITE;

    if (!passesSelf(target)) {
        return ensureContrast(color, validBase, floor, toward, CONTRAST_STEPS);
    }

    for (let step = 1; step <= CONTRAST_STEPS; step++) {
        const candidate = mixColors(target, color, step / CONTRAST_STEPS);
        if (passesSelf(candidate)) return candidate;
    }
    return target;
}

/** Contrast of the chat tile's strokes with the chat behind them: just enough to notice. */
const CHAT_TILE_CONTRAST = 1.065;
const CHAT_TILE_MAX_OPACITY = 0.08;
const CHAT_TILE_STEPS_PER_UNIT = 1000;

/**
 * How strongly to draw the tile behind a chat in `ink` on `surface`, so it is equally faint on
 * every theme. 0, for no tile, when a colour can't be read.
 */
export function chatTileOpacity(ink: string, surface: string): number {
    const top = parseCssColor(ink);
    const base = parseCssColor(surface);
    if (!top || !base) return 0;
    const baseLuminance = relativeLuminance(base);
    // Not `mixColors`: it rounds to 8 bits, which is coarser than these steps.
    const reaches = (opacity: number) => {
        const mix = (p: number, q: number) => p * opacity + q * (1 - opacity);
        const luminance = relativeLuminance({
            r: mix(top.r, base.r),
            g: mix(top.g, base.g),
            b: mix(top.b, base.b),
        });
        const lighter = Math.max(luminance, baseLuminance) + 0.05;
        return lighter / (Math.min(luminance, baseLuminance) + 0.05) >= CHAT_TILE_CONTRAST;
    };
    for (let step = 1; step < CHAT_TILE_MAX_OPACITY * CHAT_TILE_STEPS_PER_UNIT; step++) {
        const opacity = step / CHAT_TILE_STEPS_PER_UNIT;
        if (reaches(opacity)) return opacity;
    }
    return CHAT_TILE_MAX_OPACITY;
}
