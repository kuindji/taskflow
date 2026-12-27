/**
 * The URL to open for a link tapped in an agent's Markdown, or null. Only web links open (in
 * the browser); other schemes (an app's own `taskflow://` links included) stay inert.
 */
export function webLinkUrl(raw: string): string | null {
    const url = raw.trim();
    if (!/^https?:\/\/[^\s/?#]+/i.test(url)) return null;
    return url;
}

/**
 * Agents often write a URL as inline code. A code span that is one whole web URL is a link, too;
 * `<`, and `*` in the host, are left out because they mark placeholders. The native side compiles
 * the pattern as well, so it stays within the syntax all engines share.
 */
export const MARKDOWN_LINK_RECOGNITION = {
    inlineCode: /https?:\/\/[^\s<>*/?#]+(?:[/?#][^\s<>]*)?/i,
};
