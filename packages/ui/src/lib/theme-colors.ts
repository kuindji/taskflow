import {
    chatTileOpacity,
    ensureContrast,
    mixColors,
    parseCssColor,
    type CssVariables,
    type OptionalCssVariables,
} from "@taskflow/shared";

type UiColors = Record<
    "--destructive-text" | "--accent-button-foreground" | "--chat-tile-opacity",
    string
>;

const TEXT_CONTRAST = 4.5;
const STEPS = 20;

/** Tints the destructive styles put behind their own text (`bg-destructive/10` and `/14`). */
const DESTRUCTIVE_TINTS = [0.1, 0.14];
/** How much foreground the main button mixes into the accent on hover. */
const ACCENT_HOVER_MIX = 0.1;

/**
 * Text colours no theme defines, corrected until they are readable where the UI puts them, and
 * how strongly the tile behind a chat is drawn.
 * A theme can override any variable with any CSS colour. If one can't be read here, the
 * theme's own colour is used as it is.
 */
export function deriveUiColors(css: CssVariables): UiColors {
    const readable = (...names: Exclude<keyof CssVariables, keyof OptionalCssVariables>[]) =>
        names.every((name) => parseCssColor(css[name]) !== null);
    const foreground = css["--foreground"];
    const accent = css["--accent"];

    let destructiveText = css["--destructive"];
    if (readable("--ansi-red", "--foreground", "--destructive", "--card", "--background")) {
        const surfaces = [css["--card"], css["--background"]].flatMap((base) => [
            base,
            ...DESTRUCTIVE_TINTS.map((tint) => mixColors(css["--destructive"], base, tint)),
        ]);
        destructiveText = ensureContrast(
            css["--ansi-red"],
            surfaces,
            TEXT_CONTRAST,
            foreground,
            STEPS,
        );
    }

    let accentButtonForeground = css["--accent-foreground"];
    if (readable("--accent-foreground", "--accent", "--foreground")) {
        accentButtonForeground = ensureContrast(
            accentButtonForeground,
            [accent, mixColors(foreground, accent, ACCENT_HOVER_MIX)],
            TEXT_CONTRAST,
            "#000000",
            STEPS,
        );
    }

    return {
        "--destructive-text": destructiveText,
        "--accent-button-foreground": accentButtonForeground,
        "--chat-tile-opacity": String(chatTileOpacity(accent, css["--card"])),
    };
}
