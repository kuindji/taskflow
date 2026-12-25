import {
    chatTileOpacity,
    contrastRatio,
    deriveTheme,
    ensureContrast,
    ensureSelfTintedContrast,
    isLightColor,
    mixColors,
    parseCssColor,
    type AnsiColors,
    type CssVariables,
    type OptionalCssVariables,
    type ThemeColors,
    type ThemeSource,
} from "@taskflow/shared";

/** Resolved React Native colours for one Taskflow theme. Every colour is `#rrggbb`. */
export interface MobileTheme {
    isLight: boolean;
    background: string;
    /** How strongly the tile behind a chat shows: `accent` on `background`. */
    chatTileOpacity: number;
    foreground: string;
    card: string;
    cardForeground: string;
    cardMutedForeground: string;
    subtleSurface: string;
    secondary: string;
    secondaryForeground: string;
    secondaryMutedForeground: string;
    muted: string;
    mutedForeground: string;
    accent: string;
    accentForeground: string;
    primary: string;
    primaryForeground: string;
    success: string;
    successForeground: string;
    warning: string;
    info: string;
    destructive: string;
    destructiveForeground: string;
    border: string;
    /** `border` at 80% over the background. */
    hairline: string;
    /** The active task or workspace, on the background: the theme's tint, or `accent` at 15%. */
    selected: string;
    /** `selected` for chosen options and pressed rows on cards, sheets and menus. */
    selectedOnCard: string;
    selectedForeground: string;
    /** Hairlines inside a `selected` block. */
    selectedHairline: string;
    warningTint: string;
    destructiveTint: string;
    destructiveTintForeground: string;
    infoTint: string;
    /** Matte fallback and rim tokens for frosted glass buttons and dropdown popovers. */
    glassFallbackFill: string;
    glassFallbackForeground: string;
    glassFallbackMutedForeground: string;
    glassRim: string;
    dropdownSurface: string;
    dropdownForeground: string;
    dropdownMutedForeground: string;
    /** Git badge and standalone behind-count pill pairings. */
    gitBadgeFill: string;
    gitAddText: string;
    gitDelText: string;
    gitBehindText: string;
    behindPillFill: string;
    behindPillText: string;
    /** Agent pill fill/text/border pairings for Claude, Codex (and other SDK agents), and Shell. */
    agentClaudeFill: string;
    agentClaudeText: string;
    agentClaudeBorder: string;
    agentCodexFill: string;
    agentCodexText: string;
    agentCodexBorder: string;
    agentShellFill: string;
    agentShellText: string;
    agentShellBorder: string;
    /** Contrast-checked ANSI chromatic tokens for chat badges, inline code, and cards. */
    ansiRed: string;
    ansiGreen: string;
    ansiYellow: string;
    ansiBlue: string;
    ansiMagenta: string;
    ansiCyan: string;
    /** Contrast-checked theme accent for headings and small chromatic text. */
    chatAccent: string;
    /** The owner's messages: the theme's tint, or `accent` at 13% over the background. */
    userBubble: string;
    userBubbleForeground: string;
    planAccent: string;
    planTint: string;
    /** The panel of requests behind the composer: neutral, and darker than the composer. */
    requestPanel: string;
    requestPanelForeground: string;
    /** For code tokens and command output. */
    ansi: AnsiColors;
    /** What terminals are drawn with, and what the machine is told about it. */
    terminal: ThemeColors;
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

/** `#rrggbb` for a readable colour, composited over `base` when it is translucent. */
function normalise(value: string | undefined, base: string): string | null {
    const color = value === undefined ? null : parseCssColor(value);
    return value !== undefined && color ? mixColors(value, base, color.a) : null;
}

const TINT_MIX =
    /^color-mix\(in srgb, var\((--[\w-]+)\) ([\d.]+)%, (?:var\((--[\w-]+)\)|transparent)\)$/;

/**
 * An optional tint on `surface`: a plain colour, or a mix of a token with another one or with
 * nothing. Null when the theme has none, or one that can't be read.
 */
function optionalTint(
    css: CssVariables,
    name: keyof OptionalCssVariables,
    surface: string,
): string | null {
    const value = css[name];
    const mix = value === undefined ? null : TINT_MIX.exec(value.trim());
    if (!mix) return normalise(value, surface);
    const read = (token: string | undefined) =>
        token === undefined ? surface : normalise(css[token as keyof CssVariables], surface);
    const over = read(mix[1]);
    const under = read(mix[3]);
    return over && under ? mixColors(over, under, Number(mix[2]) / 100) : null;
}

/** Ensures a chromatic token meets 4.5:1 on background, card, and its own soft tint. */
function legibleChatColor(
    raw: string,
    background: string,
    card: string,
    foreground: string,
): string {
    return ensureSelfTintedContrast(raw, [background, card], card, 0.14, TEXT_FLOOR, foreground);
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
    const muted = token("--muted", secondary);
    const accent = token("--accent", foreground);
    const primary = token("--primary", foreground);
    const success = token("--success", foreground);
    const warning = ensureContrast(
        token("--warning", foreground),
        [background],
        SECONDARY_TEXT_FLOOR,
        foreground,
    );
    const info = token("--info", accent);
    const destructive = token("--destructive", foreground);
    const border = token("--border", secondary);
    const isLight = isLightColor(background);
    const ansi: AnsiColors = { ...source.colors.ansi };
    for (const name of Object.keys(ansi) as (keyof AnsiColors)[]) {
        ansi[name] = normalise(ansi[name], background) ?? foreground;
    }

    const ansiRed = legibleChatColor(token("--ansi-red", ansi.red), background, card, foreground);
    const ansiGreen = legibleChatColor(
        token("--ansi-green", ansi.green),
        background,
        card,
        foreground,
    );
    const ansiYellow = legibleChatColor(
        token("--ansi-yellow", ansi.yellow),
        background,
        card,
        foreground,
    );
    const ansiBlue = legibleChatColor(
        token("--ansi-blue", ansi.blue),
        background,
        card,
        foreground,
    );
    const ansiMagenta = legibleChatColor(
        token("--ansi-magenta", ansi.magenta),
        background,
        card,
        foreground,
    );
    const ansiCyan = legibleChatColor(
        token("--ansi-cyan", ansi.cyan),
        background,
        card,
        foreground,
    );
    const chatAccent = legibleChatColor(
        token("--ansi-accent", accent),
        background,
        card,
        foreground,
    );

    const subtleSurface = mixColors(foreground, background, 0.04);
    const selected =
        optionalTint(css, "--row-selected", background) ?? mixColors(accent, background, 0.15);
    const selectedOnCard = optionalTint(css, "--row-selected", card) ?? selected;
    const selectedHairline =
        optionalTint(css, "--row-ring", selected) ?? mixColors(accent, selected, 0.2);
    const selectedForeground = ensureContrast(
        foreground,
        [selected, selectedOnCard],
        TEXT_FLOOR,
        foreground,
    );
    const warningTint = mixColors(warning, background, 0.14);
    const destructiveTint = mixColors(destructive, background, 0.14);
    const destructiveTintForeground = ensureContrast(
        foreground,
        [destructiveTint],
        TEXT_FLOOR,
        foreground,
    );
    const infoTint = mixColors(info, background, 0.12);
    const successForeground = ensureContrast(
        token("--success-foreground", background, success),
        [success],
        TEXT_FLOOR,
        background,
    );

    const cardForeground = ensureContrast(
        token("--card-foreground", foreground, card),
        [card],
        TEXT_FLOOR,
        foreground,
    );
    const secondaryForeground = ensureContrast(
        token("--secondary-foreground", foreground, secondary),
        [secondary],
        TEXT_FLOOR,
        foreground,
    );
    const mutedForeground = ensureContrast(
        token("--muted-foreground", foreground),
        [background, card],
        SECONDARY_TEXT_FLOOR,
        foreground,
    );
    const cardMutedForeground = ensureContrast(mutedForeground, [card], TEXT_FLOOR, cardForeground);
    const secondaryMutedForeground = ensureContrast(
        mutedForeground,
        [secondary],
        TEXT_FLOOR,
        secondaryForeground,
    );

    const glassFallbackFill = isLight
        ? mixColors(WHITE, card, 0.7)
        : mixColors(foreground, card, 0.08);
    const dropdownSurface = isLight
        ? mixColors(WHITE, card, 0.8)
        : mixColors(foreground, card, 0.06);
    const glassFallbackForeground = ensureContrast(
        foreground,
        [glassFallbackFill],
        TEXT_FLOOR,
        foreground,
    );
    const glassFallbackMutedForeground = ensureContrast(
        mutedForeground,
        [glassFallbackFill],
        TEXT_FLOOR,
        glassFallbackForeground,
    );
    const dropdownForeground = ensureContrast(
        foreground,
        [dropdownSurface],
        TEXT_FLOOR,
        foreground,
    );
    const dropdownMutedForeground = ensureContrast(
        mutedForeground,
        [dropdownSurface],
        TEXT_FLOOR,
        dropdownForeground,
    );
    const glassRim = isLight ? mixColors(BLACK, border, 0.14) : mixColors(WHITE, card, 0.14);

    const gitBadgeFill = mixColors(muted, background, 0.68);
    const gitAddText = ensureContrast(ansiGreen, [gitBadgeFill], TEXT_FLOOR, foreground);
    const gitDelText = ensureContrast(ansiRed, [gitBadgeFill], TEXT_FLOOR, foreground);
    const gitBehindText = ensureContrast(info, [gitBadgeFill], TEXT_FLOOR, foreground);
    const behindPillFill = infoTint;
    const behindPillText = ensureContrast(info, [behindPillFill], TEXT_FLOOR, foreground);

    const agentPillAlpha = isLight ? 0.14 : 0.16;
    const agentClaudeFill = mixColors(warning, background, agentPillAlpha);
    const agentClaudeText = ensureContrast(ansiYellow, [agentClaudeFill], TEXT_FLOOR, foreground);
    const agentClaudeBorder = mixColors(warning, border, 0.35);
    const agentCodexFill = mixColors(success, background, agentPillAlpha);
    const agentCodexText = ensureContrast(ansiGreen, [agentCodexFill], TEXT_FLOOR, foreground);
    const agentCodexBorder = mixColors(success, border, 0.35);
    const agentShellFill = mixColors(info, background, agentPillAlpha);
    const agentShellText = ensureContrast(ansiBlue, [agentShellFill], TEXT_FLOOR, foreground);
    const agentShellBorder = mixColors(info, border, 0.35);

    const userBubble =
        optionalTint(css, "--message-fill", background) ?? mixColors(accent, background, 0.13);
    const userBubbleForeground = ensureContrast(foreground, [userBubble], TEXT_FLOOR, foreground);

    const planAccent = ansiMagenta;
    const planTint = mixColors(planAccent, card, 0.08);
    const requestPanel = mixColors(background, card, 0.42);

    return {
        isLight,
        background,
        chatTileOpacity: chatTileOpacity(accent, background),
        foreground,
        card,
        cardForeground,
        cardMutedForeground,
        subtleSurface,
        secondary,
        secondaryForeground,
        secondaryMutedForeground,
        muted,
        mutedForeground,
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
        success,
        successForeground,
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
        selected,
        selectedOnCard,
        selectedForeground,
        selectedHairline,
        warningTint,
        destructiveTint,
        destructiveTintForeground,
        infoTint,
        glassFallbackFill,
        glassFallbackForeground,
        glassFallbackMutedForeground,
        glassRim,
        dropdownSurface,
        dropdownForeground,
        dropdownMutedForeground,
        gitBadgeFill,
        gitAddText,
        gitDelText,
        gitBehindText,
        behindPillFill,
        behindPillText,
        agentClaudeFill,
        agentClaudeText,
        agentClaudeBorder,
        agentCodexFill,
        agentCodexText,
        agentCodexBorder,
        agentShellFill,
        agentShellText,
        agentShellBorder,
        ansiRed,
        ansiGreen,
        ansiYellow,
        ansiBlue,
        ansiMagenta,
        ansiCyan,
        chatAccent,
        userBubble,
        userBubbleForeground,
        planAccent,
        planTint,
        requestPanel,
        requestPanelForeground: ensureContrast(
            cardForeground,
            [requestPanel],
            TEXT_FLOOR,
            cardForeground,
        ),
        ansi,
        terminal: {
            background: sourceBackground,
            foreground: sourceForeground,
            cursor: normalise(source.colors.cursor, sourceBackground) ?? sourceForeground,
            cursorText: normalise(source.colors.cursorText, sourceBackground) ?? sourceBackground,
            selection: normalise(source.colors.selection, sourceBackground) ?? sourceForeground,
            selectionText:
                normalise(source.colors.selectionText, sourceBackground) ?? sourceBackground,
            ansi,
        },
    };
}

/** Text on the warning colour. */
export function pendingForeground(theme: MobileTheme): string {
    return contrastRatio(theme.background, theme.warning) >=
        contrastRatio(theme.foreground, theme.warning)
        ? theme.background
        : theme.foreground;
}
