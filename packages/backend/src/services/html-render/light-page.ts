import type { MediaPart } from "../media/light-media";

/** Shorter media stays in the page: a request of its own would cost more than it saves. */
const MIN_BASE64_LENGTH = 12_000;
const LOOKBACK = 80;

const DATA_MEDIA = /data:((?:image\/(?:png|jpeg|gif|webp)|(?:video|audio)\/[\w.+-]+));base64,/iy;
const BASE64_RUN = /[A-Za-z0-9+/]*={0,2}/y;
const QUOTE = `(?:["']|&quot;|&#39;)?`;
const CSS_URL = new RegExp(`url\\(\\s*${QUOTE}$`, "i");
const ATTRIBUTE = new RegExp(`([\\w:-]+)\\s*=\\s*${QUOTE}$`);
/** A link to the data itself (often a download), or an SVG image: not fetched like other media. */
const LINK_ATTRIBUTE = /^(?:xlink:)?href$/i;
/**
 * Reading pixels back is allowed for data URLs, but not for media of another origin. Short
 * names come with a character base64 never has, so leftover data can't match by chance.
 */
const READS_PIXELS =
    /getImageData|toDataURL|toBlob|texImage2D|captureStream|createImageBitmap|\.gpu\b|["'`](?:experimental-)?webgl/;
/**
 * A script from elsewhere may read pixels too, and a `<base>` would send the new URLs, which are
 * credentials, to another site.
 */
const REMOTE_CODE_OR_BASE =
    /<base[\s/>]|<script[^>]{0,500}\ssrc\s*=|\bimport\s*\(|https?:\/\/[^\s"'`<>]*(?:\.[cm]?js\b|cdn|esm\.|unpkg|jsdelivr)|\bimport\b[^"'`;]{0,500}["']https?:/i;
/**
 * What may follow the data: the end of the value. Anything else (a
 * percent escape, a line break within the data, text a script appends) means that the data goes
 * on, or isn't what it seems.
 */
const VALUE_END = /\s*(?:["'`](?!\s*\+)|&quot;|&#39;|[)>])/y;

/**
 * The page with its large embedded images, videos and sounds replaced by the URLs `urlFor` gives,
 * so that it shows before they arrive. `html` is the file read as latin1: its indices are the
 * byte offsets in the file. Media only a script could name (an array of frames) stays as it is,
 * and so does every medium of a page that reads pixels or runs scripts from elsewhere.
 */
export function lightenPage(
    html: string,
    urlFor: (part: MediaPart, mimeType: string) => string,
): string {
    const pieces: string[] = [];
    let copied = 0;
    let found = html.indexOf("data:");
    while (found !== -1) {
        DATA_MEDIA.lastIndex = found;
        const header = DATA_MEDIA.exec(html);
        let next = found + "data:".length;
        if (header) {
            const offset = DATA_MEDIA.lastIndex;
            BASE64_RUN.lastIndex = offset;
            const length = BASE64_RUN.exec(html)?.[0].length ?? 0;
            next = offset + length;
            const before = html.slice(Math.max(copied, found - LOOKBACK), found);
            const attribute = ATTRIBUTE.exec(before)?.[1];
            const isMedia =
                CSS_URL.test(before) ||
                (attribute !== undefined && !LINK_ATTRIBUTE.test(attribute));
            VALUE_END.lastIndex = next;
            if (length >= MIN_BASE64_LENGTH && isMedia && VALUE_END.test(html)) {
                const url = urlFor({ offset, length }, header[1].toLowerCase());
                pieces.push(html.slice(copied, found), url);
                copied = next;
            }
        }
        found = html.indexOf("data:", next);
    }
    if (pieces.length === 0) return html;
    pieces.push(html.slice(copied));
    const light = pieces.join("");
    return READS_PIXELS.test(light) || REMOTE_CODE_OR_BASE.test(light) ? html : light;
}
