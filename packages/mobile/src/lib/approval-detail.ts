/** A conservative width: a narrow phone fits more characters per line than this. */
const CHARS_PER_LINE = 30;

/**
 * Whether `detail` may take more than `maxLines` rendered lines. Errs towards true, so the card
 * offers "Show more" whenever text could be hidden before the owner grants a request.
 */
export function detailMayClip(detail: string, maxLines: number): boolean {
    let lines = 0;
    for (const line of detail.split("\n")) {
        lines += Math.max(1, Math.ceil(line.length / CHARS_PER_LINE));
    }
    return lines > maxLines;
}
