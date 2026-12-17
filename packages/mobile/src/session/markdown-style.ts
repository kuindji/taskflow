import type { MarkdownStyle } from "react-native-enriched-markdown";

import type { MobileTheme } from "../lib/theme-build";
import { FONT_CODE } from "../theme/ThemeProvider";

/** Markdown typography for assistant text and plans, in the machine's theme colours. */
export function buildMarkdownStyle(theme: MobileTheme): MarkdownStyle {
    const body = { color: theme.foreground, fontSize: 16, lineHeight: 23 };
    const heading = (fontSize: number) => ({
        color: theme.foreground,
        fontSize,
        fontWeight: "600",
        marginTop: 8,
        marginBottom: 6,
    });
    return {
        paragraph: { ...body, marginBottom: 8 },
        h1: heading(22),
        h2: heading(20),
        h3: heading(18),
        h4: heading(16),
        list: { ...body, bulletColor: theme.mutedForeground, markerColor: theme.mutedForeground },
        blockquote: {
            ...body,
            color: theme.mutedForeground,
            borderColor: theme.border,
            backgroundColor: theme.card,
        },
        link: { color: theme.accent },
        code: { color: theme.foreground, backgroundColor: theme.card, fontFamily: FONT_CODE },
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
