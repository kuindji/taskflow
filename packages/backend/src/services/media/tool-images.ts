// Block shapes and limits ported from t3code (MIT): packages/shared/src/toolOutput.ts at 9fee7d719e
// (`readToolOutputImage`, `toolOutputImageBlocks`).
import { createHash } from "crypto";
import { lstatSync } from "fs";
import { lstat } from "fs/promises";
import { writeStoredBytes } from "./stored-bytes";
import type { HtmlPreviewImages } from "./html-preview-images";
import {
    fileMediaMimeType,
    isSendableImageMime,
    MEDIA_LIMITS,
    sniffImageMime,
    type SdkOutputImage,
} from "@taskflow/shared";
import type { SdkMediaSink } from "../sdk/types";
import type { MediaAccessDeps } from "./media-access";
import { IMAGE_EXTENSIONS, type MediaStore } from "./media-store";

/** Longest base64 body that can decode to at most `maxImageBytes`. */
const MAX_BASE64_LENGTH = Math.ceil(MEDIA_LIMITS.maxImageBytes / 3) * 4;

interface ToolOutputImageBlock {
    base64: string;
    mimeType: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null;
}

/** `{type:"image", source:{type:"base64", media_type, data}}` (Claude) or `{type:"image", mimeType, data}` (MCP, ACP). */
function readImageBlock(block: unknown): ToolOutputImageBlock | null {
    if (!isRecord(block) || block.type !== "image") return null;
    const source = isRecord(block.source) ? block.source : undefined;
    if (source !== undefined && source.type !== "base64") return null;
    const mimeType = source === undefined ? block.mimeType : source.media_type;
    const data = source === undefined ? block.data : source.data;
    if (typeof mimeType !== "string" || typeof data !== "string") return null;
    // Raster types only, so an agent's SVG or HTML is never stored.
    const lowered = mimeType.toLowerCase();
    if (!isSendableImageMime(lowered)) return null;
    return { base64: data, mimeType: lowered };
}

function outputBlocks(value: unknown): readonly unknown[] {
    if (Array.isArray(value)) return value;
    if (isRecord(value) && Array.isArray(value.content)) return value.content;
    return [value];
}

/** The image blocks of a tool result, in order; at most `MEDIA_LIMITS.maxOutputImages`. */
export function extractToolOutputImageBlocks(content: unknown): ToolOutputImageBlock[] {
    const blocks: ToolOutputImageBlock[] = [];
    for (const block of outputBlocks(content)) {
        const image = readImageBlock(block);
        if (!image) continue;
        blocks.push(image);
        if (blocks.length === MEDIA_LIMITS.maxOutputImages) break;
    }
    return blocks;
}

/**
 * Identity of an image block for de-duplication: the SHA-256 of its decoded bytes, so padded and
 * unpadded encodings of one image match. A body too long to fit `maxImageBytes` is never decoded
 * (the sink rejects it anyway) and is keyed by its encoded text instead.
 */
export function toolImageDigest(base64: string): string {
    if (base64.length > MAX_BASE64_LENGTH) {
        return createHash("sha256").update("encoded:").update(base64).digest("hex");
    }
    return createHash("sha256").update(Buffer.from(base64, "base64")).digest("hex");
}

function itemPrefix(itemId: string): string {
    return createHash("sha256").update(itemId).digest("hex").slice(0, 16);
}

function isValidIndex(index: number): boolean {
    return Number.isInteger(index) && index >= 0 && index < MEDIA_LIMITS.maxOutputImages;
}

function storedNames(itemId: string, index: number): string[] {
    const prefix = itemPrefix(itemId);
    return Object.values(IMAGE_EXTENSIONS).map((ext) => `${prefix}-${index}.${ext}`);
}

/** The session's tool-image writer. Synchronous: see `SdkMediaSink`. */
export function createToolImageSink(
    store: MediaStore,
    sessionId: string,
    previews?: HtmlPreviewImages,
): SdkMediaSink {
    /** Bytes stored per item, for the per-item cap: seeded from disk on first sight, then kept here. */
    const itemBytes = new Map<string, number>();

    /** Sizes of every file already stored for the item (all indices, any extension). Throws on a bad session id. */
    const storedItemBytes = (itemId: string): number => {
        let total = 0;
        for (let index = 0; index < MEDIA_LIMITS.maxOutputImages; index += 1) {
            for (const name of storedNames(itemId, index)) {
                const info = lstatSync(store.path(sessionId, "tool", name), {
                    throwIfNoEntry: false,
                });
                if (info?.isFile()) total += info.size;
            }
        }
        return total;
    };

    const storedEntry = (itemId: string, index: number): SdkOutputImage | null => {
        for (const name of storedNames(itemId, index)) {
            const info = lstatSync(store.path(sessionId, "tool", name), { throwIfNoEntry: false });
            if (!info?.isFile()) continue;
            const mimeType = fileMediaMimeType(name);
            if (mimeType === null) continue;
            return { index, mimeType, sizeBytes: info.size };
        }
        return null;
    };

    const claimHtmlPreviewImage = (itemId: string, previewId: string, expectedDigest?: string) => {
        try {
            if (!previews || storedEntry(itemId, 0)) return null;
            const used = itemBytes.get(itemId) ?? storedItemBytes(itemId);
            const claim = previews.claim(
                sessionId,
                previewId,
                `${itemPrefix(itemId)}-0.png`,
                MEDIA_LIMITS.maxToolImageBytesPerItem - used,
                expectedDigest,
            );
            if (claim) itemBytes.set(itemId, used + claim.image.sizeBytes);
            return claim;
        } catch {
            previews?.claim(sessionId, previewId, `${itemPrefix(itemId)}-0.png`, 0, expectedDigest);
            return null;
        }
    };
    return {
        claimHtmlPreviewImage,
        saveToolImage(itemId, index, base64, claimedMime, previewId) {
            if (!isValidIndex(index)) return null;
            if (claimedMime !== undefined && !isSendableImageMime(claimedMime.toLowerCase())) {
                return null;
            }
            let existing: SdkOutputImage | null;
            let usedByItem = itemBytes.get(itemId);
            try {
                existing = storedEntry(itemId, index);
                if (usedByItem === undefined) {
                    usedByItem = storedItemBytes(itemId);
                    itemBytes.set(itemId, usedByItem);
                }
            } catch {
                return null;
            }
            if (existing) return existing;
            if (base64.length === 0 || base64.length > MAX_BASE64_LENGTH) return null;

            const bytes = Buffer.from(base64, "base64");
            if (bytes.length === 0 || bytes.length > MEDIA_LIMITS.maxImageBytes) return null;
            const mimeType = sniffImageMime(bytes);
            if (mimeType === null) return null;
            if (usedByItem + bytes.length > MEDIA_LIMITS.maxToolImageBytesPerItem) return null;

            if (index === 0 && mimeType === "image/png" && previewId) {
                const digest = createHash("sha256").update(bytes).digest("hex");
                const claimed = claimHtmlPreviewImage(itemId, previewId, digest);
                if (claimed) return claimed.image;
            }

            const stem = `${itemPrefix(itemId)}-${index}`;
            if (
                !writeStoredBytes(store, sessionId, "tool", stem, IMAGE_EXTENSIONS[mimeType], bytes)
            )
                return null;
            itemBytes.set(itemId, usedByItem + bytes.length);
            return { index, mimeType, sizeBytes: bytes.length };
        },
    };
}

/** A sink that stores nothing, for drivers started without a media store. */
export const DISABLED_MEDIA_SINK: SdkMediaSink = { saveToolImage: () => null };

/** `MediaAccessDeps.toolOutputImage`: the stored file of one tool image, if any. */
export function toolOutputImageLookup(store: MediaStore): MediaAccessDeps["toolOutputImage"] {
    return async (sessionId, itemId, index) => {
        if (!isValidIndex(index)) return null;
        for (const name of storedNames(itemId, index)) {
            let path: string;
            try {
                path = store.path(sessionId, "tool", name);
            } catch {
                return null;
            }
            const info = await lstat(path).catch(() => null);
            if (!info?.isFile()) continue;
            const mimeType = fileMediaMimeType(name);
            if (mimeType !== null) return { name, mimeType };
        }
        return null;
    };
}
