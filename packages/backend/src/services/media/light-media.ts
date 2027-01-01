import { isSendableImageMime, sniffImageMime } from "@taskflow/shared";
import { read } from "fs";
import { promisify } from "util";
import type { OpenedMedia } from "./open-media-file";

const readFd = promisify(read);

const WEBP_QUALITY = 80;
/** Larger files are sent as they are. */
const MAX_SOURCE_BYTES = 40 * 1024 * 1024;
const CACHE_BYTES = 64 * 1024 * 1024;
const MAX_ACTIVE = 4;
const MAX_WAITING = 512;
/** An animated PNG names itself before its first image data. */
const APNG_SCAN_BYTES = 4096;

/** The part of `Bun.Image` used here; the installed `bun-types` predates it. */
interface BunImage {
    resize(
        width: number,
        height: number,
        options: { fit: "inside"; withoutEnlargement: boolean },
    ): BunImage;
    webp(options: { quality: number }): BunImage;
    bytes(): Promise<Uint8Array<ArrayBuffer>>;
}
type BunWithImage = typeof Bun & { Image?: new (bytes: Uint8Array) => BunImage };

export interface LightBytes {
    bytes: Uint8Array;
    mimeType: string;
}

/** A base64 run inside a stored file, in bytes. */
export interface MediaPart {
    offset: number;
    length: number;
}

/**
 * The image as WebP when that is smaller, at its own size or within `maxPixel`. Null for what is
 * better sent untouched: animations, other formats, and images Bun can't read.
 */
async function shrinkImage(bytes: Uint8Array, maxPixel?: number): Promise<LightBytes | null> {
    const { Image } = Bun as BunWithImage;
    const mimeType = sniffImageMime(bytes);
    if (!Image || (mimeType !== "image/png" && mimeType !== "image/jpeg")) return null;
    if (
        mimeType === "image/png" &&
        Buffer.from(bytes.buffer, bytes.byteOffset, Math.min(bytes.length, APNG_SCAN_BYTES))
            .toString("latin1")
            .includes("acTL")
    ) {
        return null;
    }
    try {
        const image = new Image(bytes);
        const sized =
            maxPixel === undefined
                ? image
                : image.resize(maxPixel, maxPixel, { fit: "inside", withoutEnlargement: true });
        const webp = await sized.webp({ quality: WEBP_QUALITY }).bytes();
        return webp.byteLength < bytes.byteLength ? { bytes: webp, mimeType: "image/webp" } : null;
    } catch {
        return null;
    }
}

/** Reads `length` bytes from `offset`; short when the file shrank. */
export async function readMedia(
    media: OpenedMedia,
    offset = 0,
    length = media.size,
): Promise<Buffer> {
    const buffer = Buffer.alloc(length);
    let filled = 0;
    while (filled < length) {
        const { bytesRead } = await readFd(
            media.fd,
            buffer,
            filled,
            length - filled,
            offset + filled,
        );
        if (bytesRead === 0) break;
        filled += bytesRead;
    }
    return buffer.subarray(0, filled);
}

export interface LightMedia {
    /**
     * Runs `job` in one of a few slots; the rest wait, since a page asks for all its images at
     * once. Null when too many wait already.
     */
    run<T>(job: () => Promise<T>): Promise<T> | null;
    /** A small copy of an image file; its own bytes when no smaller one can be made. */
    preview(media: OpenedMedia, mimeType: string, maxPixel: number): Promise<LightBytes | null>;
    /** The decoded media of a page; images as WebP of the same pixel size. */
    part(media: OpenedMedia, mimeType: string, part: MediaPart): Promise<LightBytes>;
}

/** Smaller versions of media for a phone's link, with the latest ones kept in memory. */
export function createLightMedia(): LightMedia {
    const cache = new Map<string, LightBytes>();
    const making = new Map<string, Promise<LightBytes>>();
    const waiting: Array<() => void> = [];
    let cachedBytes = 0;
    let active = 0;

    const remember = (key: string, made: LightBytes): void => {
        if (made.bytes.byteLength > CACHE_BYTES / 2) return;
        cache.set(key, made);
        cachedBytes += made.bytes.byteLength;
        for (const [oldest, { bytes }] of cache) {
            if (cachedBytes <= CACHE_BYTES) break;
            cache.delete(oldest);
            cachedBytes -= bytes.byteLength;
        }
    };

    const cached = (key: string, make: () => Promise<LightBytes>): Promise<LightBytes> => {
        const known = cache.get(key);
        if (known) {
            cache.delete(key);
            cache.set(key, known);
            return Promise.resolve(known);
        }
        const pending = making.get(key);
        if (pending) return pending;
        const promise = make()
            .then((made) => {
                remember(key, made);
                return made;
            })
            .finally(() => making.delete(key));
        making.set(key, promise);
        return promise;
    };

    const identity = ({ dev, ino, size, mtimeMs }: OpenedMedia): string =>
        `${dev}:${ino}:${size}:${mtimeMs}`;

    return {
        run(job) {
            if (active >= MAX_ACTIVE && waiting.length >= MAX_WAITING) return null;
            const turn =
                active < MAX_ACTIVE
                    ? Promise.resolve()
                    : new Promise<void>((resolve) => waiting.push(resolve));
            // A waiting job takes over the slot of the one that ends.
            if (active < MAX_ACTIVE) active += 1;
            return turn.then(job).finally(() => {
                const next = waiting.shift();
                if (next) next();
                else active -= 1;
            });
        },

        async preview(media, mimeType, maxPixel) {
            if (!isSendableImageMime(mimeType) || media.size > MAX_SOURCE_BYTES) return null;
            return cached(`${identity(media)}:${maxPixel}`, async () => {
                const bytes = await readMedia(media);
                return (await shrinkImage(bytes, maxPixel)) ?? { bytes, mimeType };
            });
        },

        part(media, mimeType, { offset, length }) {
            return cached(`${identity(media)}:${offset}+${length}`, async () => {
                const encoded = await readMedia(media, offset, length);
                const bytes = Buffer.from(encoded.toString("latin1"), "base64");
                return (await shrinkImage(bytes)) ?? { bytes, mimeType };
            });
        },
    };
}
