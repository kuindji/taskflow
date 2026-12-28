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
    | { kind: "file"; path: string; line?: number }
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
 * `#t=…`; audio opens the audio sheet. Local text files open in the chat's read-only sheet.
 */
export function routeLinkPress(items: MediaItem[], url: string): MediaPressRoute | null {
    // Strip a source location before classifying: "main.ts:8" otherwise looks like a URI scheme.
    const suffix = /[?#]|^https?:/i.test(url) ? null : /:(\d+)(?:[-:]\d+)?$/.exec(url);
    const target =
        suffix && /[./\\]/.test(url.slice(0, suffix.index)) ? url.slice(0, suffix.index) : url;
    const item = isMediaLinkTarget(target) ? mediaItemFromDestination(target) : null;
    const source = classifyMarkdownMediaSource(target);
    if (item) {
        if (item.kind === "audio") return { kind: "audio", item };
        return viewerRoute(items, item, source.kind === "file" ? source.fragment : undefined);
    }
    if (source.kind === "file") {
        const line = Number.parseInt(
            (target !== url ? suffix?.[1] : /^#L(\d+)/i.exec(source.fragment)?.[1]) ?? "",
            10,
        );
        return { kind: "file", path: source.path, ...(line > 0 && { line }) };
    }
    const web = webLinkUrl(url);
    return web ? { kind: "web", url: web } : null;
}

/**
 * The ready resource items of a message as `[item key, revision]` pairs, in order: a re-signed URL
 * of the same revision changes nothing.
 */
export function readyRevisions(
    items: readonly MediaItem[],
    read: (resource: SdkMediaResource) => MediaUrlState | null,
): [string, string][] {
    const pairs: [string, string][] = [];
    for (const item of items) {
        if (item.source.kind !== "resource") continue;
        const state = read(item.source.resource);
        if (state?.status !== "ready") continue;
        pairs.push([item.key, state.revision ?? ""]);
    }
    return pairs;
}

/** The key that remounts a message's native renderer, with what it has seen so far. */
export interface RendererKeyState {
    key: string;
    generation: number;
    hasCache: boolean;
    /** The first ready revision seen per item key (the one the renderer resolved). */
    seen: ReadonlyMap<string, string>;
    version: number;
}

/**
 * The renderer's key, kept stable as items first become ready (a playing video isn't torn down
 * by an image that resolves later; native images wait for their URL anyway). It changes, so the
 * native images resolve again, on a new connection generation, when the URL cache appears (the
 * first resolves failed without it) and when an item already seen gets a different revision.
 * Returns `prev` itself when nothing changed.
 */
export function nextRendererKey(
    prev: RendererKeyState | null,
    input: { generation: number; hasCache: boolean; ready: readonly (readonly [string, string])[] },
): RendererKeyState {
    let changed =
        prev === null || prev.generation !== input.generation || (input.hasCache && !prev.hasCache);
    const before = prev?.seen ?? new Map<string, string>();
    // Copied on the first new pair: `prev` stays as it was.
    let after: Map<string, string> | null = null;
    for (const [key, revision] of input.ready) {
        const known = (after ?? before).get(key);
        if (known === revision) continue;
        if (known !== undefined) changed = true;
        after ??= new Map(before);
        after.set(key, revision);
    }
    if (prev !== null && !changed && after === null && prev.hasCache === input.hasCache) {
        return prev;
    }
    const version = prev === null ? 0 : changed ? prev.version + 1 : prev.version;
    return {
        key: `${input.generation}:${version}`,
        generation: input.generation,
        hasCache: input.hasCache,
        seen: after ?? before,
        version,
    };
}
