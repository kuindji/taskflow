import {
    contrastRatio,
    deriveTheme,
    mixColors,
    parseCssColor,
    type AnsiColors,
    type CssVariables,
    type ThemeSource,
} from "@taskflow/shared";

/** Resolved React Native colours for one Taskflow theme. Every value is `#rrggbb`. */
export interface MobileTheme {
    background: string;
    foreground: string;
    card: string;
    cardForeground: string;
    secondary: string;
    secondaryForeground: string;
    muted: string;
    mutedForeground: string;
    accent: string;
    accentForeground: string;
    primary: string;
    primaryForeground: string;
    success: string;
    warning: string;
    info: string;
    destructive: string;
    destructiveForeground: string;
    border: string;
    /** `border` at 80% over the background. */
    hairline: string;
    /** `accent` at 15% over the background: the active task or workspace. */
    selected: string;
    warningTint: string;
    destructiveTint: string;
    infoTint: string;
    /** For code tokens and command output. */
    ansi: AnsiColors;
}

const BLACK = "#000000";
const WHITE = "#ffffff";
const TEXT_FLOOR = 4.5;
const SECONDARY_TEXT_FLOOR = 3;
/** A card closer than this to the background can't be told apart from it (Gruvbox). */
const CARD_MIN_CONTRAST = 1.05;
/** A card further than this reads as a different theme (a light theme whose black is black). */
const CARD_MAX_CONTRAST = 1.25;
const CARD_LIFT = 0.06;
const CONTRAST_STEP = 0.1;

/** `#rrggbb` for a readable colour, composited over `base` when it is translucent. */
function normalise(value: string | undefined, base: string): string | null {
    const color = value === undefined ? null : parseCssColor(value);
    return value !== undefined && color ? mixColors(value, base, color.a) : null;
}

function passes(color: string, surfaces: string[], floor: number): boolean {
    return surfaces.every((surface) => contrastRatio(color, surface) >= floor);
}

function minContrast(color: string, surfaces: string[]): number {
    return Math.min(...surfaces.map((surface) => contrastRatio(color, surface)));
}

/**
 * Returns `color` when it meets `floor` on every surface. Otherwise mixes it toward `toward`, or
 * toward black or white when `toward` fails too, in 10% steps, and stops at the first that passes.
 */
function ensureContrast(color: string, surfaces: string[], floor: number, toward: string): string {
    if (passes(color, surfaces, floor)) return color;
    const target = passes(toward, surfaces, floor)
        ? toward
        : minContrast(BLACK, surfaces) > minContrast(WHITE, surfaces)
          ? BLACK
          : WHITE;
    for (let step = 1; step <= 10; step++) {
        const candidate = mixColors(target, color, step * CONTRAST_STEP);
        if (passes(candidate, surfaces, floor)) return candidate;
    }
    return target;
}

export function buildMobileTheme(source: ThemeSource): MobileTheme {
    const css = deriveTheme(source).css;
    const plain = source.overrides ? deriveTheme({ ...source, overrides: undefined }).css : css;
    const sourceBackground = normalise(source.colors.background, BLACK) ?? BLACK;
    const sourceForeground = normalise(source.colors.foreground, sourceBackground) ?? WHITE;

    // A token an override made unreadable falls back to the same token derived without overrides.
    // Translucent tokens are composited over the background, the surface the app draws on.
    const background =
        normalise(css["--background"], sourceBackground) ??
        normalise(plain["--background"], BLACK) ??
        sourceBackground;
    // `surface` is what the token is drawn on; text tokens pass their own surface.
    const token = (name: keyof CssVariables, last: string, surface = background): string =>
        normalise(css[name], surface) ?? normalise(plain[name], surface) ?? last;

    const foreground = ensureContrast(
        token("--foreground", sourceForeground),
        [background],
        TEXT_FLOOR,
        sourceForeground,
    );

    let card = token("--card", background);
    const cardContrast = contrastRatio(card, background);
    if (cardContrast < CARD_MIN_CONTRAST || cardContrast > CARD_MAX_CONTRAST) {
        card = mixColors(foreground, background, CARD_LIFT);
    }

    const secondary = token("--secondary", card);
    const accent = token("--accent", foreground);
    const primary = token("--primary", foreground);
    const warning = ensureContrast(
        token("--warning", foreground),
        [background],
        SECONDARY_TEXT_FLOOR,
        foreground,
    );
    const info = token("--info", accent);
    const destructive = token("--destructive", foreground);
    const border = token("--border", secondary);
    const ansi: AnsiColors = { ...source.colors.ansi };
    for (const name of Object.keys(ansi) as (keyof AnsiColors)[]) {
        ansi[name] = normalise(ansi[name], background) ?? foreground;
    }

    return {
        background,
        foreground,
        card,
        cardForeground: ensureContrast(
            token("--card-foreground", foreground, card),
            [card],
            TEXT_FLOOR,
            foreground,
        ),
        secondary,
        secondaryForeground: ensureContrast(
            token("--secondary-foreground", foreground, secondary),
            [secondary],
            TEXT_FLOOR,
            foreground,
        ),
        muted: token("--muted", secondary),
        mutedForeground: ensureContrast(
            token("--muted-foreground", foreground),
            [background, card],
            SECONDARY_TEXT_FLOOR,
            foreground,
        ),
        accent,
        accentForeground: ensureContrast(
            token("--accent-foreground", background, accent),
            [accent],
            TEXT_FLOOR,
            background,
        ),
        primary,
        primaryForeground: ensureContrast(
            token("--primary-foreground", background, primary),
            [primary],
            TEXT_FLOOR,
            background,
        ),
        success: token("--success", foreground),
        warning,
        info,
        destructive,
        destructiveForeground: ensureContrast(
            token("--destructive-foreground", background, destructive),
            [destructive],
            TEXT_FLOOR,
            background,
        ),
        border,
        hairline: mixColors(border, background, 0.8),
        selected: mixColors(accent, background, 0.15),
        warningTint: mixColors(warning, background, 0.14),
        destructiveTint: mixColors(destructive, background, 0.14),
        infoTint: mixColors(info, background, 0.12),
        ansi,
    };
}
