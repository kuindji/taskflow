/** A conservative width: a narrow phone fits more characters per line than this. */
const CHARS_PER_LINE = 30;

/** Every terminator the native text renderer treats as a line break (CRLF is two of them). */
const LINE_BREAKS = new Set(["\n", "\r", "\u000b", "\u000c", "\u0085", "\u2028", "\u2029"]);

function splitLines(text: string): string[] {
    const lines: string[] = [];
    let start = 0;
    for (let i = 0; i < text.length; i += 1) {
        if (!LINE_BREAKS.has(text[i] ?? "")) continue;
        lines.push(text.slice(start, i));
        // CRLF is one break.
        if (text[i] === "\r" && text[i + 1] === "\n") i += 1;
        start = i + 1;
    }
    lines.push(text.slice(start));
    return lines;
}

/** Display width in narrow-character cells: CJK, fullwidth forms and emoji take two. */
function displayWidth(line: string): number {
    let width = 0;
    for (const char of line) {
        const code = char.codePointAt(0) ?? 0;
        width += code >= 0x1100 ? 2 : 1;
    }
    return width;
}

/**
 * Whether `detail` may take more than `maxLines` rendered lines. Errs towards true, so the card
 * offers "Show more" whenever text could be hidden before the owner grants a request.
 */
export function detailMayClip(detail: string, maxLines: number): boolean {
    let lines = 0;
    for (const line of splitLines(detail)) {
        lines += Math.max(1, Math.ceil(displayWidth(line) / CHARS_PER_LINE));
    }
    return lines > maxLines;
}
