/**
 * The URL to open for a link tapped in an agent's Markdown, or null. Only web links open (in
 * the browser); other schemes (an app's own `taskflow://` links included) stay inert.
 */
export function webLinkUrl(raw: string): string | null {
    const url = raw.trim();
    if (!/^https?:\/\/[^\s/?#]+/i.test(url)) return null;
    return url;
}
