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
import { deleteLocalFile, localFileHolds } from "./local-file-holds-store";
import { makeThumbnail } from "./media-thumbnail";

function fileSink(destUri: string) {
    return () => {
        const file = new File(destUri);
        file.create({ intermediates: true, overwrite: true });
        const handle = file.open();
        return {
            write: (bytes: Uint8Array) => handle.writeBytes(bytes),
            close: () => handle.close(),
            remove: () => deleteLocalFile(destUri),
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

const DOWNLOAD_INACTIVITY_MS = 30_000;

async function download(url: string, destUri: string, maxBytes: number): Promise<DownloadResult> {
    if (/^data:/i.test(url)) return receiveDataUri(url, destUri, maxBytes);
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | null = null;
    const clearDeadline = () => {
        if (timer !== null) {
            clearTimeout(timer);
            timer = null;
        }
    };
    const armDeadline = (onTimeout: () => void) => {
        clearDeadline();
        timer = setTimeout(() => {
            timer = null;
            onTimeout();
        }, DOWNLOAD_INACTIVITY_MS);
    };

    let response: Awaited<ReturnType<typeof fetch>>;
    try {
        armDeadline(() => controller.abort());
        response = await fetch(url, { signal: controller.signal });
    } catch {
        clearDeadline();
        return { ok: false, reason: "failed" };
    }
    const body = response.body;
    if (!response.ok || body === null) {
        clearDeadline();
        controller.abort();
        return { ok: false, reason: "failed" };
    }
    const length = Number(response.headers.get("content-length") ?? Number.NaN);
    const reader = body.getReader();
    const abortStream = () => {
        clearDeadline();
        controller.abort();
        void reader.cancel().catch(() => undefined);
    };
    try {
        return await receiveDownload(
            {
                contentLength: Number.isFinite(length) ? length : null,
                mimeType: mimeTypeOf(response.headers.get("content-type")),
                read: async () => {
                    armDeadline(abortStream);
                    try {
                        const chunk = await reader.read();
                        return chunk.done ? null : chunk.value;
                    } finally {
                        clearDeadline();
                    }
                },
                cancel: abortStream,
            },
            fileSink(destUri),
            maxBytes,
        );
    } finally {
        clearDeadline();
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
        deleteFile: deleteLocalFile,
        deleteDirectory,
        holdLocalFile: (uri) => localFileHolds().hold(uri),
        now: Date.now,
    });
    return instance;
}
