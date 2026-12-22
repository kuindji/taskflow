import { createContext } from "react";
import type { MarkdownStyle } from "react-native-enriched-markdown";

import type { MobileTheme } from "../lib/theme-build";
import { FONT_CODE, FONT_SANS } from "../theme/ThemeProvider";

/** Shared by `ThemedMarkdown` and custom block renderers (`CodeBlock`) for muted narration. */
export const MarkdownMutedContext = createContext(false);

/**
 * Markdown typography for assistant text and plans, in the machine's theme colours. An image
 * that shares a line with text (`label: ![](x)`, in a list, table or link) is drawn by the
 * renderer in a square of `inlineImage.size`, fitted inside it; the default 20 pt is an icon,
 * so it is a thumbnail here, larger in a regular-width (iPad) window. Lines grow to fit it.
 */
export function buildMarkdownStyle(
    theme: MobileTheme,
    regularWidth: boolean,
    muted = false,
): MarkdownStyle {
    const textColor = muted ? theme.mutedForeground : theme.foreground;
    const body = {
        color: textColor,
        fontFamily: FONT_SANS.regular,
        fontSize: muted ? 13.5 : 16,
        lineHeight: muted ? 19 : 23,
    };
    // Clear DEFAULT_HEADING_FONT_WEIGHT ("bold") to "" so StyleConfig passes nil to RCTFont
    // and Rubik-SemiBold renders with its own static cut without synthetic weight override.
    const heading = (fontSize: number, color = textColor) => ({
        color,
        fontFamily: FONT_SANS.semibold,
        fontSize,
        fontWeight: "",
        marginTop: muted ? 6 : 10,
        marginBottom: muted ? 4 : 6,
    });
    return {
        paragraph: { ...body, marginBottom: muted ? 4 : 8 },
        h1: heading(muted ? 15 : 22, muted ? theme.mutedForeground : theme.chatAccent),
        h2: heading(muted ? 14.5 : 20, muted ? theme.mutedForeground : theme.chatAccent),
        h3: heading(muted ? 14 : 18),
        h4: heading(muted ? 13.5 : 16),
        list: { ...body, bulletColor: theme.mutedForeground, markerColor: theme.mutedForeground },
        blockquote: {
            ...body,
            color: muted ? theme.mutedForeground : theme.cardForeground,
            borderWidth: 0,
            borderColor: "transparent",
            backgroundColor: muted ? theme.subtleSurface : theme.planTint,
        },
        link: { color: muted ? theme.mutedForeground : theme.accent },
        inlineImage: { size: regularWidth ? 200 : 120 },
        code: {
            color: muted ? theme.mutedForeground : theme.ansiCyan,
            backgroundColor: muted ? theme.subtleSurface : theme.card,
            // The renderer's own default is a light pink outline.
            borderColor: "transparent",
            fontFamily: FONT_CODE,
        },
        // Matches StrongRenderer.m's `useNormalWeight` path so ENRMUpdateFont passes weight=nil
        // and uses the exact Rubik-SemiBold cut without requesting synthetic bold.
        strong: {
            color: textColor,
            fontFamily: FONT_SANS.semibold,
            fontWeight: "normal",
        },
        table: {
            ...body,
            fontSize: muted ? 12.5 : 14,
            borderColor: theme.hairline,
            headerBackgroundColor: muted ? theme.subtleSurface : theme.card,
            headerTextColor: textColor,
            rowEvenBackgroundColor: theme.background,
            rowOddBackgroundColor: muted ? theme.subtleSurface : theme.card,
        },
    };
}
