// Ported from t3code (MIT): apps/mobile/src/lib/filePreviewGallery.ts at 9fee7d719e (image-only
// gallery, a source identifier per page, safe page names).
import type { MediaItem } from "@taskflow/session-ui/core";

/** What a tap on `items[index]` opens. */
export type ViewerTarget =
    /** The native pager over the gallery's images, `index` counted among them. */
    | { kind: "pager"; items: MediaItem[]; index: number }
    | { kind: "video"; item: MediaItem }
    | { kind: "audio"; item: MediaItem };

/**
 * The `PresentationSource` identifier of an item's thumbnail: the viewer opens from it and closes
 * into it. ChatImage and the viewer both use this, so it depends on the item key alone.
 */
export function viewerSourceId(item: MediaItem): string {
    return `media:${item.key}`;
}

export function viewerTarget(items: MediaItem[], index: number): ViewerTarget | null {
    const tapped = items[index];
    if (tapped === undefined) return null;
    if (tapped.kind === "video") return { kind: "video", item: tapped };
    if (tapped.kind === "audio") return { kind: "audio", item: tapped };
    const images = items.filter((item) => item.kind === "image");
    return { kind: "pager", items: images, index: images.indexOf(tapped) };
}

/** A page title: no control characters or path separators. */
function pageName(item: MediaItem): string {
    const name = item.name || "Image";
    return Array.from(name, (character) =>
        character.charCodeAt(0) < 32 || "/:\\".includes(character) ? "_" : character,
    ).join("");
}

/**
 * The arguments of the native `presentFiles` for a pager's items. Only local bitmaps (composer
 * drafts, already files on the phone) have a URI at once; every other slot starts null and is
 * filled from the media file cache with `updateFile`, so no signed URL reaches the viewer (SVGs
 * may need a raster first).
 */
export function pagerCall(items: MediaItem[]): {
    uris: (string | null)[];
    names: string[];
    sourceIds: string[];
} {
    return {
        uris: items.map((item) =>
            item.source.kind === "local" && !item.isSvg ? item.source.uri : null,
        ),
        names: items.map(pageName),
        sourceIds: items.map(viewerSourceId),
    };
}

const mountedSources = new Map<string, number>();

/**
 * Records a mounted `PresentationSource` (call from its effect, return the result as cleanup):
 * the viewer redraws a mounted SVG thumbnail and rasterises the ones that are not.
 */
export function mountPresentationSource(id: string): () => void {
    mountedSources.set(id, (mountedSources.get(id) ?? 0) + 1);
    let unmounted = false;
    return () => {
        if (unmounted) return;
        unmounted = true;
        const count = (mountedSources.get(id) ?? 1) - 1;
        if (count > 0) mountedSources.set(id, count);
        else mountedSources.delete(id);
    };
}

export function isPresentationSourceMounted(id: string): boolean {
    return mountedSources.has(id);
}
