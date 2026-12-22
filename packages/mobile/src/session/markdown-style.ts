import type { MarkdownStyle } from "react-native-enriched-markdown";

import type { MobileTheme } from "../lib/theme-build";
import { FONT_CODE, FONT_SANS } from "../theme/ThemeProvider";

/**
 * Markdown typography for assistant text and plans, in the machine's theme colours. An image
 * that shares a line with text (`label: ![](x)`, in a list, table or link) is drawn by the
 * renderer in a square of `inlineImage.size`, fitted inside it; the default 20 pt is an icon,
 * so it is a thumbnail here, larger in a regular-width (iPad) window. Lines grow to fit it.
 */
export function buildMarkdownStyle(theme: MobileTheme, regularWidth: boolean): MarkdownStyle {
    const body = {
        color: theme.foreground,
        fontFamily: FONT_SANS.regular,
        fontSize: 16,
        lineHeight: 23,
    };
    // Clear DEFAULT_HEADING_FONT_WEIGHT ("bold") to "" so StyleConfig passes nil to RCTFont
    // and Rubik-SemiBold renders with its own static cut without synthetic weight override.
    const heading = (fontSize: number, color = theme.foreground) => ({
        color,
        fontFamily: FONT_SANS.semibold,
        fontSize,
        fontWeight: "",
        marginTop: 10,
        marginBottom: 6,
    });
    return {
        paragraph: { ...body, marginBottom: 8 },
        h1: heading(22, theme.chatAccent),
        h2: heading(20, theme.chatAccent),
        h3: heading(18),
        h4: heading(16),
        list: { ...body, bulletColor: theme.mutedForeground, markerColor: theme.mutedForeground },
        blockquote: {
            ...body,
            color: theme.cardForeground,
            borderWidth: 0,
            borderColor: "transparent",
            backgroundColor: theme.planTint,
        },
        link: { color: theme.accent },
        inlineImage: { size: regularWidth ? 200 : 120 },
        code: {
            color: theme.ansiCyan,
            backgroundColor: theme.card,
            // The renderer's own default is a light pink outline.
            borderColor: "transparent",
            fontFamily: FONT_CODE,
        },
        // Matches StrongRenderer.m's `useNormalWeight` path so ENRMUpdateFont passes weight=nil
        // and uses the exact Rubik-SemiBold cut without requesting synthetic bold.
        strong: {
            color: theme.foreground,
            fontFamily: FONT_SANS.semibold,
            fontWeight: "normal",
        },
        table: {
            ...body,
            fontSize: 14,
            borderColor: theme.hairline,
            headerBackgroundColor: theme.card,
            headerTextColor: theme.foreground,
            rowEvenBackgroundColor: theme.background,
            rowOddBackgroundColor: theme.card,
        },
    };
}
