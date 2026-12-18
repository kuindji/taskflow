/**
 * The app-wide media file cache, wired to expo-file-system and `expo/fetch`. The logic lives in
 * `media-file-cache.ts`; this file only adapts the native APIs to its dependencies.
 */
import { fetch } from "expo/fetch";
import { Directory, File, Paths } from "expo-file-system";

import {
    createMediaFileCache,
    receiveDownload,
    type DownloadResult,
    type MediaFileCache,
} from "./media-file-cache";
import { decodeDataUri, mimeTypeOf } from "../lib/data-uri";
import { makeThumbnail } from "./media-thumbnail";

function fileSink(destUri: string) {
    return () => {
        const file = new File(destUri);
        file.create({ intermediates: true, overwrite: true });
        const handle = file.open();
        return {
            write: (bytes: Uint8Array) => handle.writeBytes(bytes),
            close: () => handle.close(),
            remove: () => deleteFile(destUri),
        };
    };
}

/** A `data:` URI's bytes, decoded locally (capped while decoding): same contract as a download. */
function receiveDataUri(url: string, destUri: string, maxBytes: number): Promise<DownloadResult> {
    const decoded = decodeDataUri(url, maxBytes);
    if (decoded === null) return Promise.resolve({ ok: false, reason: "failed" });
    if (decoded === "too-large") return Promise.resolve({ ok: false, reason: "too-large" });
    let sent = false;
    return receiveDownload(
        {
            contentLength: decoded.bytes.byteLength,
            mimeType: decoded.mimeType,
            read: async () => {
                if (sent) return null;
                sent = true;
                return decoded.bytes;
            },
            cancel: () => {},
        },
        fileSink(destUri),
        maxBytes,
    );
}

async function download(url: string, destUri: string, maxBytes: number): Promise<DownloadResult> {
    if (/^data:/i.test(url)) return receiveDataUri(url, destUri, maxBytes);
    const controller = new AbortController();
    let response: Awaited<ReturnType<typeof fetch>>;
    try {
        response = await fetch(url, { signal: controller.signal });
    } catch {
        return { ok: false, reason: "failed" };
    }
    const body = response.body;
    if (!response.ok || body === null) {
        controller.abort();
        return { ok: false, reason: "failed" };
    }
    const length = Number(response.headers.get("content-length") ?? Number.NaN);
    const reader = body.getReader();
    return receiveDownload(
        {
            contentLength: Number.isFinite(length) ? length : null,
            mimeType: mimeTypeOf(response.headers.get("content-type")),
            read: async () => {
                const chunk = await reader.read();
                return chunk.done ? null : chunk.value;
            },
            cancel: () => controller.abort(),
        },
        fileSink(destUri),
        maxBytes,
    );
}

function deleteFile(uri: string): void {
    try {
        const file = new File(uri);
        if (file.exists) file.delete();
    } catch {
        // Already gone or unreachable: nothing to free.
    }
}

function deleteDirectory(uri: string): void {
    try {
        const directory = new Directory(uri);
        if (directory.exists) directory.delete();
    } catch {
        // Already gone or unreachable: nothing to free.
    }
}

let instance: MediaFileCache | null = null;

/**
 * The one media file cache of the app. `setMachine(machineId)` follows the connection (App) and
 * runs before a chat mounts (MediaProvider); components then use `localOriginalFor` and
 * `localThumbnailFor`, releasing each returned lease when the file is no longer shown or read.
 */
export function mediaFileCache(): MediaFileCache {
    instance ??= createMediaFileCache({
        rootUri: new Directory(Paths.cache, "media").uri.replace(/\/+$/, ""),
        download,
        thumbnail: makeThumbnail,
        fileSize: (uri) => {
            try {
                return new File(uri).size;
            } catch {
                return 0;
            }
        },
        ensureDirectory: (uri) => {
            new Directory(uri).create({ intermediates: true, idempotent: true });
        },
        deleteFile,
        deleteDirectory,
        now: Date.now,
    });
    return instance;
}
