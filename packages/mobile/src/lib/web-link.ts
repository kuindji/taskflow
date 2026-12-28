/**
 * The URL to open for a link tapped in an agent's Markdown, or null. Only web links open (in
 * the browser); other schemes (an app's own `taskflow://` links included) stay inert.
 */
export function webLinkUrl(raw: string): string | null {
    const url = raw.trim();
    if (!/^https?:\/\/[^\s/?#]+/i.test(url)) return null;
    return url;
}

// Only common file extensions in prose, so dotted identifiers don't all turn into links.
// Explicit Markdown destinations can still name any file. Native compiles these patterns too.
const file =
    /(?:[a-z]:)?[\w@.+%/\\-]+\.(?:[cm]?[jt]sx?|jsonc?|html?|css|scss|vue|svelte|swift|m|mm|h|hpp|c|cc|cpp|cs|go|rs|rb|py|php|java|kt|kts|sh|bash|sql|ya?ml|toml|xml|mdx?|markdown|txt|diff|patch|log|csv|png|apng|jpe?g|jfif|gif|webp|avif|svg|bmp|ico|heic|heif|tiff?)(?::\d+(?:[-:]\d+)?|#L\d+(?:-L?\d+)?)?/i;
const web = /https?:\/\/[^\s<>*/?#]+(?:[/?#][^\s<>]*)?/i;
export const MARKDOWN_LINK_RECOGNITION = {
    text: new RegExp("(?<![\\w:/\\\\@.])" + file.source + "(?![\\w/]|\\.\\w)", "i"),
    inlineCode: new RegExp(web.source + "|" + file.source, "i"),
};
