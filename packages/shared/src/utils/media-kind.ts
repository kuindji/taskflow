// Ported from t3code (MIT): packages/shared/src/mediaPreview.ts, video.ts, image.ts and
// imageDimensions.ts at 9fee7d719e.
import { SENDABLE_IMAGE_MIME_TYPES } from "../constants";

type MediaKind = "image" | "video" | "audio";

type SendableImageMime = (typeof SENDABLE_IMAGE_MIME_TYPES)[number];

const IMAGE_MIME_TYPE_BY_EXTENSION = new Map([
    [".apng", "image/apng"],
    [".avif", "image/avif"],
    [".bmp", "image/bmp"],
    [".heic", "image/heic"],
    [".heif", "image/heif"],
    [".gif", "image/gif"],
    [".ico", "image/x-icon"],
    // Chrome on Windows saves JPEGs from the web as .jfif.
    [".jfif", "image/jpeg"],
    [".jpeg", "image/jpeg"],
    [".jpg", "image/jpeg"],
    [".png", "image/png"],
    [".svg", "image/svg+xml"],
    [".tif", "image/tiff"],
    [".tiff", "image/tiff"],
    [".webp", "image/webp"],
]);

const VIDEO_MIME_TYPE_BY_EXTENSION = new Map([
    [".avi", "video/x-msvideo"],
    [".m2t", "video/mp2t"],
    [".m2ts", "video/mp2t"],
    [".m4v", "video/mp4"],
    [".mkv", "video/x-matroska"],
    [".mov", "video/quicktime"],
    [".mp4", "video/mp4"],
    [".ogv", "video/ogg"],
    [".webm", "video/webm"],
]);

const AUDIO_MIME_TYPE_BY_EXTENSION = new Map([
    [".mp3", "audio/mpeg"],
    [".wav", "audio/wav"],
    [".ogg", "audio/ogg"],
    [".oga", "audio/ogg"],
    [".flac", "audio/flac"],
    [".aac", "audio/aac"],
    [".m4a", "audio/mp4"],
    [".opus", "audio/ogg"],
    [".aiff", "audio/aiff"],
    [".webm-audio", "audio/webm"],
    [".weba", "audio/webm"],
]);

function mimeTypeFromExtension(extension: string): string | null {
    if (!/^\.[a-z0-9-]+$/i.test(extension)) return null;
    const lower = extension.toLowerCase();
    return (
        IMAGE_MIME_TYPE_BY_EXTENSION.get(lower) ??
        VIDEO_MIME_TYPE_BY_EXTENSION.get(lower) ??
        AUDIO_MIME_TYPE_BY_EXTENSION.get(lower) ??
        null
    );
}

function mimeTypeFromBasename(basename: string): string | null {
    const extensionIndex = basename.lastIndexOf(".");
    return extensionIndex < 0 ? null : mimeTypeFromExtension(basename.slice(extensionIndex));
}

function kindOfMime(mimeType: string | null): MediaKind | null {
    if (mimeType === null) return null;
    if (mimeType.startsWith("audio/")) return "audio";
    if (mimeType.startsWith("video/")) return "video";
    return "image";
}

/**
 * The media type of an authored URL or markdown destination: reads `data:` headers, takes the
 * pathname of a URL, percent-decodes, then looks at the basename's extension.
 */
export function mediaMimeType(url: string): string | null {
    const trimmed = url.trim();
    const source =
        trimmed.startsWith("<") && trimmed.endsWith(">") ? trimmed.slice(1, -1) : trimmed;
    if (/^data:/i.test(source)) {
        const dataMimeType = /^data:((?:image|video|audio)\/[\w.+-]+)[;,]/i.exec(source)?.[1];
        return dataMimeType ? dataMimeType.toLowerCase() : null;
    }

    let sourcePath = source.split(/[?#]/, 1)[0] ?? "";
    if (/^(?:https?:|file:|\/\/)/i.test(source)) {
        try {
            sourcePath = new URL(source, "https://media.invalid").pathname;
        } catch {
            return null;
        }
    }
    return mimeTypeFromBasename(decodeUriPath(sourcePath).split(/[\\/]/).at(-1) ?? "");
}

/**
 * Percent-decodes an authored URI path. A literal `%` that starts no escape (`100%/`) stays as
 * written without stopping the escapes beside it decoding; a path that still can't decode keeps
 * its spelling.
 */
export function decodeUriPath(value: string): string {
    try {
        return decodeURIComponent(value.replace(/%(?![0-9A-Fa-f]{2})/g, "%25"));
    } catch {
        return value;
    }
}

/**
 * The media type of a literal filesystem path: the extension of the name exactly as given, with no
 * decoding and no query or fragment handling.
 */
export function fileMediaMimeType(path: string): string | null {
    return mimeTypeFromBasename(path.split(/[\\/]/).at(-1) ?? "");
}

/** Media kind of a literal filesystem path. */
export function mediaKindFromPath(path: string): MediaKind | null {
    return kindOfMime(fileMediaMimeType(path));
}

/** Media kind of an authored URL or markdown destination. */
export function mediaKindFromUrl(url: string): MediaKind | null {
    return kindOfMime(mediaMimeType(url));
}

export function isSendableImageMime(mime: string): mime is SendableImageMime {
    return (SENDABLE_IMAGE_MIME_TYPES as readonly string[]).includes(mime);
}

/** The image type the bytes' magic number names, for the types agents accept. */
export function sniffImageMime(bytes: Uint8Array): SendableImageMime | null {
    const startsWith = (signature: readonly number[], offset = 0) =>
        signature.every((byte, index) => bytes[offset + index] === byte);
    if (startsWith([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "image/png";
    if (startsWith([0xff, 0xd8, 0xff])) return "image/jpeg";
    if (
        startsWith([0x47, 0x49, 0x46, 0x38, 0x37, 0x61]) ||
        startsWith([0x47, 0x49, 0x46, 0x38, 0x39, 0x61])
    ) {
        return "image/gif";
    }
    if (startsWith([0x52, 0x49, 0x46, 0x46]) && startsWith([0x57, 0x45, 0x42, 0x50], 8)) {
        return "image/webp";
    }
    return null;
}

interface ImageSize {
    width: number;
    height: number;
}

/** Displayed size of a png, jpeg, gif or webp image from its header bytes (EXIF rotation applied). */
export function readImageSize(bytes: Uint8Array): ImageSize | null {
    const size = readPng(bytes) ?? readGif(bytes) ?? readWebp(bytes) ?? readJpeg(bytes);
    return size && size.width > 0 && size.height > 0 ? size : null;
}

const view = (bytes: Uint8Array) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

function readPng(bytes: Uint8Array): ImageSize | null {
    if (bytes.length < 24) return null;
    if (
        bytes[0] !== 0x89 ||
        bytes[1] !== 0x50 ||
        bytes[2] !== 0x4e ||
        bytes[3] !== 0x47 ||
        bytes[12] !== 0x49 ||
        bytes[13] !== 0x48 ||
        bytes[14] !== 0x44 ||
        bytes[15] !== 0x52
    ) {
        return null;
    }
    const data = view(bytes);
    const size = { width: data.getUint32(16), height: data.getUint32(20) };
    for (let offset = 8; offset + 8 <= bytes.length;) {
        const end = offset + 12 + data.getUint32(offset);
        const type = String.fromCharCode(...bytes.subarray(offset + 4, offset + 8));
        if (end > bytes.length || type === "IDAT") break;
        if (type === "eXIf") {
            if (!tiffOrientationSwapsAxes(bytes, offset + 8, end - 4)) break;
            return { width: size.height, height: size.width };
        }
        offset = end;
    }
    return size;
}

function readGif(bytes: Uint8Array): ImageSize | null {
    if (bytes.length < 10) return null;
    if (bytes[0] !== 0x47 || bytes[1] !== 0x49 || bytes[2] !== 0x46 || bytes[3] !== 0x38) {
        return null;
    }
    const data = view(bytes);
    return { width: data.getUint16(6, true), height: data.getUint16(8, true) };
}

function readWebp(bytes: Uint8Array): ImageSize | null {
    if (bytes.length < 16) return null;
    if (
        bytes[0] !== 0x52 ||
        bytes[1] !== 0x49 ||
        bytes[2] !== 0x46 ||
        bytes[3] !== 0x46 ||
        bytes[8] !== 0x57 ||
        bytes[9] !== 0x45 ||
        bytes[10] !== 0x42 ||
        bytes[11] !== 0x50
    ) {
        return null;
    }
    const data = view(bytes);
    const chunk = String.fromCharCode(...bytes.subarray(12, 16));
    switch (chunk) {
        case "VP8 ":
            if (bytes.length < 30) return null;
            return {
                width: data.getUint16(26, true) & 0x3fff,
                height: data.getUint16(28, true) & 0x3fff,
            };
        case "VP8L": {
            if (bytes.length < 25) return null;
            const packed = data.getUint32(21, true);
            return { width: (packed & 0x3fff) + 1, height: ((packed >>> 14) & 0x3fff) + 1 };
        }
        case "VP8X":
            if (bytes.length < 30) return null;
            return {
                width: (bytes[24] | (bytes[25] << 8) | (bytes[26] << 16)) + 1,
                height: (bytes[27] | (bytes[28] << 8) | (bytes[29] << 16)) + 1,
            };
        default:
            return null;
    }
}

function readJpeg(bytes: Uint8Array): ImageSize | null {
    if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
    const data = view(bytes);
    let offset = 2;
    let rotated = false;
    let frame: ImageSize | null = null;
    while (offset + 9 <= bytes.length) {
        if (bytes[offset] !== 0xff) break;
        const marker = bytes[offset + 1];
        if (marker === 0xff) {
            offset += 1;
            continue;
        }
        // Exclude arithmetic-coding and Huffman-table markers from the frame-header range.
        if (
            marker >= 0xc0 &&
            marker <= 0xcf &&
            marker !== 0xc4 &&
            marker !== 0xc8 &&
            marker !== 0xcc
        ) {
            const height = data.getUint16(offset + 5);
            const width = data.getUint16(offset + 7);
            frame ??= { width, height };
        }
        if (marker === 0xd9 || marker === 0xda) break;
        // TEM and the restart markers stand alone, with no length field.
        if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
            offset += 2;
            continue;
        }
        const length = data.getUint16(offset + 2);
        // EXIF rotation swaps the displayed axes.
        if (marker === 0xe1 && !rotated) {
            rotated = exifOrientationSwapsAxes(bytes, offset + 4, offset + 2 + length);
        }
        if (frame && rotated) return { width: frame.height, height: frame.width };
        if (length < 2) break;
        offset += 2 + length;
    }
    return frame;
}

function exifOrientationSwapsAxes(bytes: Uint8Array, start: number, end: number): boolean {
    end = Math.min(end, bytes.length);
    if (end - start < 14 || String.fromCharCode(...bytes.subarray(start, start + 4)) !== "Exif") {
        return false;
    }
    return tiffOrientationSwapsAxes(bytes, start + 6, end);
}

function tiffOrientationSwapsAxes(bytes: Uint8Array, tiff: number, end: number): boolean {
    if (end - tiff < 8) return false;
    const data = view(bytes);
    const littleEndian = bytes[tiff] === 0x49 && bytes[tiff + 1] === 0x49;
    if (!littleEndian && !(bytes[tiff] === 0x4d && bytes[tiff + 1] === 0x4d)) return false;
    const ifd = tiff + data.getUint32(tiff + 4, littleEndian);
    if (ifd + 2 > end) return false;
    const entries = data.getUint16(ifd, littleEndian);
    for (let i = 0; i < entries; i += 1) {
        const entry = ifd + 2 + i * 12;
        if (entry + 12 > end) return false;
        if (data.getUint16(entry, littleEndian) === 0x0112) {
            const orientation = data.getUint16(entry + 8, littleEndian);
            return orientation >= 5 && orientation <= 8;
        }
    }
    return false;
}
