import { File } from "expo-file-system";

import { MAX_SVG_BYTES, sanitizeSvg, svgViewport } from "../../lib/svg-sanitize";
import { MediaFileError } from "../../native/media-file-cache";

/**
 * The sanitised SVG at a local `file://` URI with the size it draws at. Rejects with a
 * `MediaFileError`: `too-large` past 1 MiB (a download is capped already, a local file isn't),
 * `unreadable` when nothing safe is left of it.
 */
export async function readSanitizedSvg(
    uri: string,
): Promise<{ xml: string; width: number; height: number }> {
    const file = new File(uri);
    if (file.size > MAX_SVG_BYTES) throw new MediaFileError("too-large");
    const sanitized = sanitizeSvg(await file.text());
    const viewport = sanitized === null ? null : svgViewport(sanitized);
    if (viewport === null) throw new MediaFileError("unreadable");
    return viewport;
}
