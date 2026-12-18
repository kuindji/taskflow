import {
    galleryAt,
    mediaItemFromDestination,
    type MediaItem,
    type MediaUrlState,
} from "@taskflow/session-ui/core";
import {
    classifyMarkdownMediaSource,
    isMediaLinkTarget,
    mediaKindFromPath,
    type SdkMediaResource,
} from "@taskflow/shared";

import type { MarkdownImagePlacement } from "react-native-enriched-markdown";

import { markdownImageItem } from "./markdown-image-source";
import { webLinkUrl } from "./web-link";

/** What a tap on media in an agent's Markdown does. */
export type MediaPressRoute =
    | { kind: "viewer"; items: MediaItem[]; index: number; fragment?: string }
    | { kind: "audio"; item: MediaItem }
    | { kind: "web"; url: string };

/**
 * What an image paragraph (`![](url)`) renders as: video and audio by their extension, an
 * image otherwise (extensionless URLs included). Null when nothing can render: a blocked
 * source, or a file embed without a media extension (`messageMediaItems` leaves it out too).
 */
export function markdownBlockMedia(
    url: string,
): { kind: MediaItem["kind"]; item: MediaItem } | null {
    const source = classifyMarkdownMediaSource(url);
    if (source.kind === "file" && mediaKindFromPath(source.path) === null) return null;
    const item = markdownImageItem(url);
    return item ? { kind: item.kind, item } : null;
}

function viewerRoute(items: MediaItem[], item: MediaItem, fragment?: string): MediaPressRoute {
    const gallery = galleryAt(items, item);
    return fragment ? { kind: "viewer", ...gallery, fragment } : { kind: "viewer", ...gallery };
}

/**
 * Image paragraphs are replaced by `MarkdownMediaBlock` (the renderer's `image` slot), so the
 * native resolver has nothing to load for them; images inline, in lists, tables and links stay
 * native.
 */
export function rendererOwnsImage(placement: MarkdownImagePlacement): boolean {
    return placement === "root" || placement === "blockquote" || placement === "admonition";
}

/** A native image's tap (`onImagePress`): the viewer on this message's gallery. */
export function routeImagePress(items: MediaItem[], url: string): MediaPressRoute | null {
    const item = markdownImageItem(url);
    return item ? viewerRoute(items, item) : null;
}

/**
 * A link's tap (`onLinkPress`, linked thumbnails included: they report their link target).
 * Image and video targets open the viewer on this message's gallery, a file link keeping its
 * `#t=…`; audio opens the audio sheet; web pages open in the browser; anything else is inert.
 */
export function routeLinkPress(items: MediaItem[], url: string): MediaPressRoute | null {
    const item = isMediaLinkTarget(url) ? mediaItemFromDestination(url) : null;
    if (item) {
        if (item.kind === "audio") return { kind: "audio", item };
        const source = classifyMarkdownMediaSource(url);
        return viewerRoute(items, item, source.kind === "file" ? source.fragment : undefined);
    }
    const web = webLinkUrl(url);
    return web ? { kind: "web", url: web } : null;
}

/**
 * The ready revisions of a message's resource items as one stable string: it changes when a
 * file's revision changes or a resource first becomes ready, not when its URL is re-signed.
 */
export function mediaRevisionDigest(
    items: readonly MediaItem[],
    read: (resource: SdkMediaResource) => MediaUrlState | null,
): string {
    const parts: string[] = [];
    for (const item of items) {
        if (item.source.kind !== "resource") continue;
        const state = read(item.source.resource);
        if (state?.status !== "ready") continue;
        parts.push(`${item.key}@${state.revision ?? ""}`);
    }
    return parts.join("\n");
}
