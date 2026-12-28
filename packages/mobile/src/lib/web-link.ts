import { INLINE_CODE_WEB_URL } from "@taskflow/shared";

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
const lineRef = /(?::\d+(?:[-:]\d+)?|#L\d+(?:-L?\d+)?)/;
// Extensions safe as bare words in prose without colliding with English (a.m., p.m.),
// JS APIs (console.log), or product/domain names (Node.js, bun.sh).
const bareExt =
    /(?:[cm]?tsx?|jsx|[cm]js|jsonc?|html?|css|scss|vue|svelte|swift|mm|hpp|cc|cpp|cs|rs|rb|py|php|java|kt|kts|bash|sql|ya?ml|toml|xml|mdx?|markdown|txt|diff|patch|csv|png|apng|jpe?g|jfif|gif|webp|avif|svg|bmp|ico|heic|heif|tiff?)/;
// Ambiguous extensions still match in prose when given a path or line reference, and in inline code.
const extraExt = /(?:js|m|h|c|go|sh|log)/;
const allExt = new RegExp(`(?:${bareExt.source}|${extraExt.source})`);
const segment = /[\w@.+%-]+/;
const pathed = new RegExp(
    `(?:[a-z]:)?(?:[\\w@.+%-]*[\\\\/])+${segment.source}\\.${allExt.source}${lineRef.source}?`,
);
const bareWithLine = new RegExp(`${segment.source}\\.${allExt.source}${lineRef.source}`);
const bareSafe = new RegExp(`${segment.source}\\.${bareExt.source}`);
const proseFile = new RegExp(`(?:${pathed.source}|${bareWithLine.source}|${bareSafe.source})`);
const codeFile = new RegExp(`(?:[a-z]:)?[\\w@.+%/\\\\-]+\\.${allExt.source}${lineRef.source}?`);
export const MARKDOWN_LINK_RECOGNITION = {
    text: new RegExp("(?<![\\w:/\\\\@.])" + proseFile.source + "(?![\\w/]|\\.\\w)", "i"),
    inlineCode: new RegExp(INLINE_CODE_WEB_URL.source + "|" + codeFile.source, "i"),
};
