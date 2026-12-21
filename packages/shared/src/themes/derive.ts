import type { ThemeSource, ResolvedTheme, CssVariables, XtermTheme } from "../types/theme";
import {
    contrastRatio,
    darken,
    ensureContrast,
    ensureSelfTintedContrast,
    hexToRgba,
    isLightColor,
    mixColors,
    parseCssColor,
} from "./color-utils";

const READABLE_FILL_TEXT_FLOOR = 4.5;
const BADGE_TINT_ALPHA = 0.14;

function readableForeground(fill: string, preferred: string): string {
    if (
        parseCssColor(fill) !== null &&
        parseCssColor(preferred) !== null &&
        contrastRatio(preferred, fill) >= READABLE_FILL_TEXT_FLOOR
    ) {
        return preferred;
    }
    if (parseCssColor(fill) === null) return preferred;
    return isLightColor(fill) ? "#000000" : "#ffffff";
}

export function deriveTheme(source: ThemeSource): ResolvedTheme {
    const { colors } = source;
    const { ansi } = colors;
    const overrides = source.overrides;

    const effectiveBg = overrides?.["--background"] ?? colors.background;
    const effectiveFg = overrides?.["--foreground"] ?? colors.foreground;
    const effectiveAccent = overrides?.["--accent"] ?? ansi.blue;
    const bgIsLight = isLightColor(effectiveBg);
    // Keep `--card` readable on imported themes whose `ansi.black` flips polarity against background.
    const defaultCard =
        parseCssColor(ansi.black) !== null && isLightColor(ansi.black) !== bgIsLight
            ? mixColors(colors.foreground, colors.background, 0.04)
            : ansi.black;
    const effectiveCard = overrides?.["--card"] ?? defaultCard;
    const effectiveMutedFg = overrides?.["--muted-foreground"] ?? ansi.brightBlack;

    const samePolarityCard =
        parseCssColor(effectiveCard) !== null && isLightColor(effectiveCard) === bgIsLight
            ? effectiveCard
            : null;
    const baseSurfaces = samePolarityCard ? [effectiveBg, samePolarityCard] : [effectiveBg];
    const tintAnchor = samePolarityCard ?? effectiveBg;
    // Include the subtle 4% lifted code-block / work-group surface used on top of `bg-card`.
    const liftedSurface =
        parseCssColor(tintAnchor) !== null && parseCssColor(effectiveFg) !== null
            ? mixColors(effectiveFg, tintAnchor, 0.04)
            : null;
    const contrastSurfaces = liftedSurface ? [...baseSurfaces, liftedSurface] : baseSurfaces;
    const legibleAnsi = (raw: string) =>
        ensureSelfTintedContrast(
            raw,
            contrastSurfaces,
            tintAnchor,
            BADGE_TINT_ALPHA,
            READABLE_FILL_TEXT_FLOOR,
            effectiveFg,
        );

    const derived: CssVariables = {
        "--background": colors.background,
        "--foreground": colors.foreground,
        "--card": defaultCard,
        "--card-foreground": colors.foreground,
        "--popover": colors.selection,
        "--popover-foreground": colors.foreground,
        "--primary": colors.foreground,
        "--primary-foreground": colors.background,
        "--secondary": colors.selection,
        "--secondary-foreground": ansi.brightWhite,
        "--accent": ansi.blue,
        "--accent-foreground": colors.background,
        "--muted": colors.selection,
        "--muted-foreground": ansi.brightBlack,
        "--destructive": ansi.red,
        "--destructive-foreground": readableForeground(ansi.red, colors.background),
        "--success": ansi.green,
        "--success-foreground": readableForeground(ansi.green, colors.background),
        "--warning": ansi.yellow,
        "--warning-foreground": colors.background,
        "--info": ansi.blue,
        "--info-foreground": colors.background,
        "--border": colors.selection,
        "--input": colors.selection,
        "--ring": ansi.blue,
        "--island-base": hexToRgba(ansi.black, 0.5),
        "--dialog-shell": darken(ansi.black, 0.4),
        "--window-shell-fullscreen": darken(ansi.black, 0.5),
        "--chart-1": ansi.blue,
        "--chart-2": ansi.green,
        "--chart-3": ansi.yellow,
        "--chart-4": ansi.red,
        "--chart-5": ansi.magenta,
        "--ansi-red": legibleAnsi(ansi.red),
        "--ansi-green": legibleAnsi(ansi.green),
        "--ansi-yellow": legibleAnsi(ansi.yellow),
        "--ansi-blue": legibleAnsi(ansi.blue),
        "--ansi-magenta": legibleAnsi(ansi.magenta),
        "--ansi-cyan": legibleAnsi(ansi.cyan),
        "--ansi-accent": legibleAnsi(effectiveAccent),
        "--ansi-comment": ensureContrast(
            effectiveMutedFg,
            contrastSurfaces,
            READABLE_FILL_TEXT_FLOOR,
            effectiveFg,
            20,
        ),
        "--sidebar-background": colors.background,
        "--sidebar-foreground": colors.foreground,
        "--sidebar-primary": colors.foreground,
        "--sidebar-primary-foreground": colors.background,
        "--sidebar-accent": ansi.blue,
        "--sidebar-accent-foreground": colors.background,
        "--sidebar-border": colors.selection,
        "--sidebar-ring": ansi.blue,
    };

    const css: CssVariables = overrides ? { ...derived, ...overrides } : derived;
    if (overrides?.["--destructive-foreground"] === undefined) {
        css["--destructive-foreground"] = readableForeground(
            css["--destructive"],
            css["--background"],
        );
    }
    if (overrides?.["--success-foreground"] === undefined) {
        css["--success-foreground"] = readableForeground(css["--success"], css["--background"]);
    }

    const xterm: XtermTheme = {
        background: css["--card"],
        foreground: colors.foreground,
        cursor: colors.cursor,
        cursorAccent: colors.cursorText,
        selectionBackground: colors.selection,
        black: ansi.black,
        red: ansi.red,
        green: ansi.green,
        yellow: ansi.yellow,
        blue: ansi.blue,
        magenta: ansi.magenta,
        cyan: ansi.cyan,
        white: ansi.white,
        brightBlack: ansi.brightBlack,
        brightRed: ansi.brightRed,
        brightGreen: ansi.brightGreen,
        brightYellow: ansi.brightYellow,
        brightBlue: ansi.brightBlue,
        brightMagenta: ansi.brightMagenta,
        brightCyan: ansi.brightCyan,
        brightWhite: ansi.brightWhite,
    };

    return { source, css, xterm };
}
