// Ported from t3code (MIT): apps/mobile/src/lib/filePreviewGallery.ts, markdownImageSources.ts
// and features/threads/messageImageGallery.ts at 9fee7d719e (gallery order, de-duplication by
// key, the tapped item inserted first when missing).
import {
    classifyMarkdownMediaSource,
    decodeUriPath,
    fileMediaMimeType,
    mediaKindFromPath,
    mediaKindFromUrl,
    mediaMimeType,
    mediaResourceKey,
    type SdkImageAttachment,
    type SdkMediaResource,
    type SdkOutputImage,
} from "@taskflow/shared";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import { unified } from "unified";

type MediaItemKind = "image" | "video" | "audio";

export type MediaItem = {
    /** Equal for the same resource across messages and sessions of one chat view. */
    key: string;
    name: string;
    kind: MediaItemKind;
    source:
        | { kind: "direct"; uri: string }
        | { kind: "resource"; resource: SdkMediaResource }
        /** A private display URI (drafts, picker results, workspace previews), never a shareable link. */
        | { kind: "local"; uri: string };
    isSvg: boolean;
    /** The file path of a `file` resource. */
    path?: string;
};

/**
 * Items are keyed without a session: `mediaResourceKey` with this fixed placeholder, so the same
 * resource always gets the same key. Direct and local keys start with their kind, which no
 * resource key does.
 */
const ITEM_KEY_SESSION = "";
const SVG_MIME = "image/svg+xml";

const markdownParser = unified().use(remarkParse).use(remarkGfm);

interface MarkdownNode {
    type: string;
    url?: string;
    identifier?: string;
    children?: MarkdownNode[];
}

function basename(path: string): string {
    return path.split(/[\\/]/).at(-1) ?? "";
}

function kindFromMime(mimeType: string): MediaItemKind {
    if (mimeType.startsWith("audio/")) return "audio";
    if (mimeType.startsWith("video/")) return "video";
    return "image";
}

function resourceItem(
    resource: SdkMediaResource,
    name: string,
    kind: MediaItemKind,
    mimeType: string | null,
): MediaItem {
    const item: MediaItem = {
        key: mediaResourceKey(ITEM_KEY_SESSION, resource),
        name,
        kind,
        source: { kind: "resource", resource },
        isSvg: mimeType === SVG_MIME,
    };
    if (resource.kind === "file") item.path = resource.path;
    return item;
}

function fileItem(path: string, kind: MediaItemKind, name?: string): MediaItem {
    return resourceItem(
        { kind: "file", path },
        name ?? basename(path),
        kind,
        fileMediaMimeType(path),
    );
}

/** The decoded last path segment of a URL, without query or fragment. */
function urlName(uri: string): string {
    if (/^data:/i.test(uri)) return "";
    const withoutAuthority = uri.replace(/^[a-z][a-z0-9+.-]*:\/\/[^/?#]*/i, "");
    return basename(decodeUriPath(withoutAuthority.split(/[?#]/, 1)[0] ?? ""));
}

/**
 * The one item factory for markdown images, links to media, direct URLs and file paths. The
 * extension decides the kind; `opts.kind` is used when it names none (image embeds pass
 * `"image"`), and without either a destination yields null. Blocked sources yield null.
 */
export function mediaItemFromDestination(
    dest: string,
    opts?: { name?: string; kind?: MediaItemKind },
): MediaItem | null {
    const source = classifyMarkdownMediaSource(dest);
    switch (source.kind) {
        case "blocked":
            return null;
        case "file": {
            const kind = mediaKindFromPath(source.path) ?? opts?.kind;
            return kind ? fileItem(source.path, kind, opts?.name) : null;
        }
        case "direct": {
            const mimeType = mediaMimeType(source.uri);
            // A `data:` URI only renders as the media type it declares.
            if (mimeType === null && /^data:/i.test(source.uri)) return null;
            const kind = mediaKindFromUrl(source.uri) ?? opts?.kind;
            if (!kind) return null;
            return {
                key: JSON.stringify(["direct", source.uri]),
                name: opts?.name ?? (urlName(source.uri) || kind),
                kind,
                source: { kind: "direct", uri: source.uri },
                isSvg: mimeType === SVG_MIME,
            };
        }
    }
}

/** A viewed or generated file path, read literally (no decoding); null when it is not media. */
export function mediaItemFromFilePath(path: string): MediaItem | null {
    const kind = mediaKindFromPath(path);
    return kind ? fileItem(path, kind) : null;
}

/** A private display URI, excluded from Open original and Copy URL. */
export function localMediaItem(uri: string, name: string, mimeType: string): MediaItem {
    return {
        key: JSON.stringify(["local", uri]),
        name,
        kind: kindFromMime(mimeType),
        source: { kind: "local", uri },
        isSvg: mimeType === SVG_MIME,
    };
}

/**
 * Image destinations in document order, raw as authored, including reference-style images
 * resolved through their definitions. Images in code are not images.
 */
export function markdownImageSources(markdown: string, includeFileLinks = false): string[] {
    if (!markdown.includes(includeFileLinks ? "[" : "![")) return [];
    const root: MarkdownNode = markdownParser.parse(markdown);
    const definitions = new Map<string, string>();
    const collectDefinitions = (node: MarkdownNode) => {
        if (node.type === "definition" && node.identifier !== undefined && node.url !== undefined) {
            // The first definition of a label wins (CommonMark).
            if (!definitions.has(node.identifier)) definitions.set(node.identifier, node.url);
        }
        node.children?.forEach(collectDefinitions);
    };
    collectDefinitions(root);

    const sources = new Set<string>();
    const visit = (node: MarkdownNode) => {
        if (includeFileLinks && (node.type === "link" || node.type === "linkReference")) {
            // A link alone shouldn't cause a request to an external site.
            const dest = node.url ?? definitions.get(node.identifier ?? "");
            if (dest && classifyMarkdownMediaSource(dest).kind === "file") sources.add(dest);
        }
        if (node.type === "image" && node.url !== undefined) sources.add(node.url);
        if (node.type === "imageReference" && node.identifier !== undefined) {
            const url = definitions.get(node.identifier);
            if (url !== undefined) sources.add(url);
        }
        node.children?.forEach(visit);
    };
    visit(root);
    return [...sources];
}

function outputImageName(image: SdkOutputImage): string {
    const subtype = image.mimeType.split("/")[1]?.replace(/\+.*$/, "");
    return `image-${image.index + 1}${subtype ? `.${subtype}` : ""}`;
}

/**
 * A message's media in display order: attachments, markdown images, viewed paths, tool output
 * images, then generated images; de-duplicated by key.
 */
export function messageMediaItems(input: {
    markdown?: string;
    includeFileLinks?: boolean;
    attachments?: SdkImageAttachment[];
    viewedPaths?: string[];
    outputImages?: { itemId: string; images: SdkOutputImage[] }[];
    generatedImages?: { path: string }[];
}): MediaItem[] {
    const candidates: (MediaItem | null)[] = [];
    for (const attachment of input.attachments ?? []) {
        candidates.push(
            resourceItem(
                { kind: "attachment", attachmentId: attachment.id },
                attachment.name,
                kindFromMime(attachment.mimeType),
                attachment.mimeType,
            ),
        );
    }
    for (const dest of markdownImageSources(input.markdown ?? "", input.includeFileLinks)) {
        // As the renderers do: a file embed without a media extension shows as a file link.
        const source = classifyMarkdownMediaSource(dest);
        if (source.kind === "file" && mediaKindFromPath(source.path) === null) continue;
        candidates.push(mediaItemFromDestination(dest, { kind: "image" }));
    }
    for (const path of input.viewedPaths ?? []) {
        candidates.push(mediaItemFromFilePath(path));
    }
    for (const output of input.outputImages ?? []) {
        for (const image of output.images) {
            candidates.push(
                resourceItem(
                    { kind: "tool-output", itemId: output.itemId, index: image.index },
                    outputImageName(image),
                    kindFromMime(image.mimeType),
                    image.mimeType,
                ),
            );
        }
    }
    for (const generated of input.generatedImages ?? []) {
        candidates.push(mediaItemFromFilePath(generated.path));
    }

    const seen = new Set<string>();
    const items: MediaItem[] = [];
    for (const item of candidates) {
        if (item === null || seen.has(item.key)) continue;
        seen.add(item.key);
        items.push(item);
    }
    return items;
}

/** The gallery a tapped item opens in; a tapped item missing from `items` goes first. */
export function galleryAt(
    items: MediaItem[],
    tapped: MediaItem,
): { items: MediaItem[]; index: number } {
    const index = items.findIndex((item) => item.key === tapped.key);
    if (index >= 0) return { items, index };
    return { items: [tapped, ...items], index: 0 };
}
