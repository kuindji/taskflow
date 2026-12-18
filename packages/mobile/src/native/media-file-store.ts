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

function mimeTypeOf(contentType: string | null): string | null {
    const mime = contentType?.split(";", 1)[0]?.trim().toLowerCase();
    return mime ? mime : null;
}

/** A `data:` URI's bytes, decoded locally (it is already in memory): same contract as a download. */
function receiveDataUri(url: string, destUri: string, maxBytes: number): Promise<DownloadResult> {
    const match = /^data:([^,]*),([\s\S]*)$/i.exec(url);
    if (match === null) return Promise.resolve({ ok: false, reason: "failed" });
    const meta = match[1] ?? "";
    const payload = match[2] ?? "";
    const base64 = /;base64$/i.test(meta);
    let decoded: Uint8Array | null = null;
    const decode = (): Uint8Array => {
        if (base64) return Uint8Array.from(atob(payload), (char) => char.charCodeAt(0));
        return new TextEncoder().encode(decodeURIComponent(payload));
    };
    return receiveDownload(
        {
            // Decoding allocates the whole body: refuse an oversized one from its length first.
            contentLength: base64 ? Math.floor((payload.length * 3) / 4) : payload.length,
            mimeType: mimeTypeOf(meta),
            read: async () => {
                if (decoded !== null) return null;
                decoded = decode();
                return decoded;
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
 * The one media file cache of the app. Call `setMachine(machineId)` whenever the connected
 * machine is known (before the first `local*For`), then use `localOriginalFor`,
 * `localThumbnailFor` and `pin` from components.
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
