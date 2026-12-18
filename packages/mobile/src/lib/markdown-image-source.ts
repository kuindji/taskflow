import { mediaItemFromDestination, type MediaItem } from "@taskflow/session-ui/core";

/**
 * The item a Markdown image destination (`![](url)`) renders as on the phone, or null when it
 * can't render (blocked, a `data:` URI that declares no media type, a `blob:` URL). The kind
 * comes from the extension and defaults to image, since image URLs often have none. Relative
 * paths stay relative: the backend resolves them against the session cwd.
 */
export function markdownImageItem(url: string): MediaItem | null {
    const item = mediaItemFromDestination(url, { kind: "image" });
    // A `blob:` URL names an object in some other page's memory: nothing on the phone has it.
    if (item?.source.kind === "direct" && /^blob:/i.test(item.source.uri)) return null;
    return item;
}
