// Ported from t3code (MIT): apps/web/src/components/media/mediaContent.ts at 9fee7d719e (readMediaPng: fetch the bytes, keep a PNG as is, refuse above 64 MP, draw anything else to a canvas and encode PNG), with a streamed byte cap and dimensions read from the header before decoding.
import {
    fileMediaMimeType,
    isSendableImageMime,
    mediaMimeType,
    readImageSize,
    sniffImageMime,
} from "@taskflow/shared";
import type { MediaItem } from "./media-items";

const COPY_MAX_BYTES = 50 * 1024 * 1024;
const COPY_MAX_PIXELS = 64_000_000;

type ImageSize = NonNullable<ReturnType<typeof readImageSize>>;

interface ReadImageDeps {
    fetch?: (url: string) => Promise<Response>;
    /** Decodes `source` (already checked to be `size`) and encodes it as PNG. */
    encodePng?: (source: Blob, size: ImageSize) => Promise<Blob>;
}

/** The fetch itself failed (no response): for a third-party URL, almost always CORS. */
export class MediaFetchBlockedError extends Error {
    constructor(options?: ErrorOptions) {
        super("The image could not be fetched", options);
        this.name = "MediaFetchBlockedError";
    }
}

/**
 * Whether an image is a format `readImageAsPng` reads (png, jpeg, gif, webp). Attachments and
 * tool output images are always one of these; files and URLs go by their extension.
 */
export function imageCopyFormatSupported(item: MediaItem): boolean {
    if (item.kind !== "image") return false;
    const source = item.source;
    let mime: string | null;
    if (source.kind === "resource") {
        if (source.resource.kind !== "file") return true;
        mime = fileMediaMimeType(source.resource.path);
    } else {
        mime = mediaMimeType(source.uri);
    }
    return mime !== null && isSendableImageMime(mime);
}

/** The whole body, refusing it as soon as it passes `maxBytes`, whatever `Content-Length` says. */
async function readCappedBytes(
    response: Response,
    maxBytes: number,
): Promise<Uint8Array<ArrayBuffer>> {
    if (!response.body) return new Uint8Array(0);
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    try {
        for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            total += value.byteLength;
            if (total > maxBytes) {
                await reader.cancel().catch(() => {});
                throw new Error("The image is larger than 50 MiB. Try saving it instead.");
            }
            chunks.push(value);
        }
    } finally {
        reader.releaseLock();
    }
    const bytes = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
        bytes.set(chunk, offset);
        offset += chunk.byteLength;
    }
    return bytes;
}

async function encodePngInCanvas(source: Blob, size: ImageSize): Promise<Blob> {
    const bitmap = await createImageBitmap(source);
    try {
        const canvas = document.createElement("canvas");
        canvas.width = size.width;
        canvas.height = size.height;
        const context = canvas.getContext("2d");
        if (!context) throw new Error("Image copying is unavailable in this browser.");
        context.drawImage(bitmap, 0, 0, size.width, size.height);
        return await new Promise<Blob>((resolve, reject) => {
            canvas.toBlob(
                (png) =>
                    png
                        ? resolve(png)
                        : reject(new Error("The image could not be converted to PNG.")),
                "image/png",
            );
        });
    } finally {
        bitmap.close();
    }
}

/**
 * The image at `url` as a PNG blob for the clipboard: at most 50 MiB fetched, png, jpeg, gif or
 * webp by its bytes, at most 64 MP by its header (checked before anything decodes it). A PNG is
 * returned as it came; the others are decoded and re-encoded.
 */
export async function readImageAsPng(url: string, deps: ReadImageDeps = {}): Promise<Blob> {
    const fetchImpl = deps.fetch ?? ((target: string) => fetch(target));
    let response: Response;
    try {
        response = await fetchImpl(url);
    } catch (cause) {
        throw new MediaFetchBlockedError({ cause });
    }
    if (!response.ok) throw new Error(`The image could not be fetched (HTTP ${response.status}).`);
    const bytes = await readCappedBytes(response, COPY_MAX_BYTES);
    const mime = sniffImageMime(bytes);
    if (mime === null) throw new Error("Copy isn't available for this format.");
    const size = readImageSize(bytes);
    if (!size) throw new Error("The image has no usable dimensions.");
    if (size.width * size.height > COPY_MAX_PIXELS) {
        throw new Error("The image is too large to copy. Try saving it instead.");
    }
    const blob = new Blob([bytes], { type: mime });
    if (mime === "image/png") return blob;
    return (deps.encodePng ?? encodePngInCanvas)(blob, size);
}
