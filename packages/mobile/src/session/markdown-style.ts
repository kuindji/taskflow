import type { MarkdownStyle } from "react-native-enriched-markdown";

import type { MobileTheme } from "../lib/theme-build";
import { FONT_CODE } from "../theme/ThemeProvider";

/**
 * Markdown typography for assistant text and plans, in the machine's theme colours. An image
 * that shares a line with text (`label: ![](x)`, in a list, table or link) is drawn by the
 * renderer in a square of `inlineImage.size`, fitted inside it; the default 20 pt is an icon,
 * so it is a thumbnail here, larger in a regular-width (iPad) window. Lines grow to fit it.
 */
export function buildMarkdownStyle(theme: MobileTheme, regularWidth: boolean): MarkdownStyle {
    const body = { color: theme.foreground, fontSize: 16, lineHeight: 23 };
    const heading = (fontSize: number, color = theme.foreground) => ({
        color,
        fontSize,
        fontWeight: "600",
        marginTop: 8,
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
            borderColor: theme.planAccent,
            backgroundColor: theme.planTint,
        },
        link: { color: theme.accent },
        inlineImage: { size: regularWidth ? 200 : 120 },
        code: { color: theme.ansiCyan, backgroundColor: theme.card, fontFamily: FONT_CODE },
        strong: { color: theme.foreground },
        table: {
            ...body,
            fontSize: 14,
            borderColor: theme.border,
            headerBackgroundColor: theme.card,
            headerTextColor: theme.foreground,
            rowEvenBackgroundColor: theme.background,
            rowOddBackgroundColor: theme.card,
        },
    };
}
