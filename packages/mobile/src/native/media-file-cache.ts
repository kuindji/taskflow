/**
 * The phone's local copies of chat media: every image is fetched by JS into the app cache
 * (≤ 50 MiB, enforced while receiving) and shown through a bounded native thumbnail. The chat
 * fetches small copies; the viewer, Save and Share fetch the original. Either way,
 * signed URLs never reach the markdown renderer or expo-image. Pure core: native file and
 * network access come in as `MediaFileCacheDeps` (production wiring: `media-file-store.ts`).
 */
import type { MediaItem, MediaUrlCache, MediaUrlState } from "@taskflow/session-ui/core";
import { MEDIA_PREVIEW_PARAM, MEDIA_PREVIEW_SIZES } from "@taskflow/shared";

import { MAX_SVG_BYTES } from "../lib/svg-sanitize";
import type { makeThumbnail } from "./media-thumbnail";

const MAX_DOWNLOAD_BYTES = 50 * 1024 * 1024;
const DEFAULT_BUDGET_BYTES = 500 * 1024 * 1024;
const THUMBNAIL_MAX_PIXEL = 2048;
const THUMBNAIL_BUDGET = { maxPixels: 100e6, maxFrames: 200 };
const SVG_MIME = "image/svg+xml";

export type DownloadResult =
    | { ok: true; mimeType: string | null; sizeBytes: number }
    | { ok: false; reason: "too-large" | "failed" };

/** A response body being received. */
interface DownloadSource {
    /** From `Content-Length`; null when absent. Never trusted as the limit, only as an early refusal. */
    contentLength: number | null;
    mimeType: string | null;
    /** The next chunk, or null at the end. */
    read(): Promise<Uint8Array | null>;
    /** Stops receiving (aborts the request). */
    cancel(): void;
}

/** The destination file, opened only once the body starts arriving. */
interface DownloadSink {
    write(bytes: Uint8Array): Promise<void>;
    close(): void;
    /** Deletes the partial file. */
    remove(): void;
}

/**
 * Streams `source` into a sink, refusing before opening it when `Content-Length` is over
 * `maxBytes` and aborting (and deleting the partial file) as soon as the received bytes pass it.
 * An `image/svg+xml` response is held to the SVG cap (1 MiB) whatever the item looked like.
 */
export async function receiveDownload(
    source: DownloadSource,
    openSink: () => DownloadSink,
    itemMaxBytes: number,
): Promise<DownloadResult> {
    const maxBytes =
        source.mimeType === SVG_MIME ? Math.min(itemMaxBytes, MAX_SVG_BYTES) : itemMaxBytes;
    if (source.contentLength !== null && source.contentLength > maxBytes) {
        source.cancel();
        return { ok: false, reason: "too-large" };
    }
    let sink: DownloadSink | null = null;
    let sinkClosed = false;
    const closeSink = (): void => {
        if (!sink || sinkClosed) return;
        sinkClosed = true;
        sink.close();
    };
    const discard = (): void => {
        try {
            source.cancel();
        } catch {
            // Ignore cancel errors during cleanup.
        }
        try {
            closeSink();
        } catch {
            // Ignore close errors so the partial file is still removed.
        }
        try {
            sink?.remove();
        } catch {
            // Ignore remove errors during cleanup.
        }
    };
    let received = 0;
    try {
        sink = openSink();
        for (let chunk = await source.read(); chunk !== null; chunk = await source.read()) {
            received += chunk.byteLength;
            if (received > maxBytes) {
                discard();
                return { ok: false, reason: "too-large" };
            }
            await sink.write(chunk);
        }
        closeSink();
    } catch {
        discard();
        return { ok: false, reason: "failed" };
    }
    return { ok: true, mimeType: source.mimeType, sizeBytes: received };
}

export interface MediaFileCacheDeps {
    /** `<Paths.cache>/media` as a URI, without a trailing slash. */
    rootUri: string;
    /** Fetches `url` into `destUri`; the response must be OK. See `receiveDownload`. */
    download(url: string, destUri: string, maxBytes: number): Promise<DownloadResult>;
    thumbnail: typeof makeThumbnail;
    /** Byte size of an existing file. */
    fileSize(uri: string): number;
    ensureDirectory(uri: string): void;
    /** Both ignore a missing target. */
    deleteFile(uri: string): void;
    deleteDirectory(uri: string): void;
    now(): number;
    /** Keeps a file the app made (a composer draft) until the returned release runs. */
    holdLocalFile(uri: string): () => void;
}

type MediaFileFailure =
    | "no-machine"
    | "machine-changed"
    | "unavailable"
    | "too-large"
    | "failed"
    | "unreadable"
    | "svg";

/** Why a local file could not be made; `too-large` media still offers Share/Save. */
export class MediaFileError extends Error {
    readonly reason: MediaFileFailure;

    constructor(reason: MediaFileFailure, detail?: string) {
        super(`Media ${reason}${detail ? `: ${detail}` : ""}`);
        this.name = "MediaFileError";
        this.reason = reason;
    }
}

interface MediaFileRequest {
    sessionId: string;
    item: MediaItem;
    /** The session's URL cache (`useSessionMedia().cache`); null when media is unsupported. */
    cache: Pick<MediaUrlCache, "get" | "whenReady"> | null;
}

/** Keeps the file from eviction until `release` is called (idempotent). */
interface Lease {
    release(): void;
}

interface LocalOriginal extends Lease {
    /** A `file://` URI. */
    uri: string;
    mimeType: string | null;
}

interface LocalThumbnail extends Lease {
    /** A `file://` URI, the long side ≤ 2048 px. */
    uri: string;
    width: number;
    height: number;
}

export interface MediaFileCache {
    /**
     * The connected machine, or `null` when no machine is active (revoked or removed).
     * Switching deletes the previous machine's folder and forgets its files; the first call
     * of the process also clears what an earlier run left behind.
     */
    setMachine(machineId: string | null): void;
    /**
     * The item's bytes as a local file, leased to the caller (call `release` when it is no
     * longer shown or read). Resource items use the URL the session cache already keeps fresh
     * (no extra mint); direct items download their URI; local items return as they are, held
     * (`holdLocalFile`) so a discarded draft's file outlives the lease.
     * Concurrent calls for one file share a download; a new revision is a new file. SVG items
     * (and `image/svg+xml` responses) are capped at 1 MiB, the rest at 50 MiB. Rejects with a
     * `MediaFileError`.
     */
    localOriginalFor(request: MediaFileRequest): Promise<LocalOriginal>;
    /**
     * A bounded thumbnail (made once per file and size), leased. Resource items download a small
     * copy unless the original is here already. SVG rejects with `svg`.
     */
    localThumbnailFor(
        request: MediaFileRequest & { size?: keyof typeof MEDIA_PREVIEW_SIZES },
    ): Promise<LocalThumbnail>;
}

interface Entry {
    uri: string;
    sizeBytes: number;
    lastUsed: number;
    pins: number;
    mimeType: string | null;
    width: number;
    height: number;
}

interface Original extends LocalOriginal {
    /** The index key of the original; null for local items, which the cache doesn't own. */
    fileKey: string | null;
}

/**
 * A file being made. Its entry is created holding one pin of its own, dropped only once every
 * waiter has pinned it: eviction can't remove it between its creation and the callers' leases.
 */
interface Flight {
    promise: Promise<Entry>;
    waiters: number;
}

interface MintedUrl {
    url: string;
    revision?: string;
}

const FNV_OFFSET = 0xcbf29ce484222325n;
const FNV_PRIME = 0x100000001b3n;
const MASK_64 = 0xffffffffffffffffn;

/** FNV-1a 64 over UTF-16 code units: short, stable file names (not a security boundary). */
function fnv1a64(text: string): string {
    let hash = FNV_OFFSET;
    for (let i = 0; i < text.length; i++) {
        hash ^= BigInt(text.charCodeAt(i));
        hash = (hash * FNV_PRIME) & MASK_64;
    }
    return hash.toString(16).padStart(16, "0");
}

function extensionOf(name: string): string {
    return /\.[A-Za-z0-9]{1,5}$/.exec(name)?.[0].toLowerCase() ?? "";
}

function readyRevision(state: MediaUrlState): string | null {
    return state.status === "ready" ? (state.revision ?? "") : null;
}

export function createMediaFileCache(
    deps: MediaFileCacheDeps,
    options?: { budgetBytes?: number },
): MediaFileCache {
    const budget = options?.budgetBytes ?? DEFAULT_BUDGET_BYTES;
    const entries = new Map<string, Entry>();
    const byUri = new Map<string, Entry>();
    /** URL resolutions by `(session, item)`; files being made by file key. */
    const resolving = new Map<string, Promise<MintedUrl>>();
    const flights = new Map<string, Flight>();
    let machineDir: string | null = null;
    let machineId: string | null = null;
    let rootCleared = false;
    let generation = 0;

    function totalBytes(): number {
        let total = 0;
        for (const entry of entries.values()) total += entry.sizeBytes;
        return total;
    }

    /** Least recently used unpinned files go first until the budget holds. */
    function evict(): void {
        let total = totalBytes();
        if (total <= budget) return;
        const candidates = [...entries]
            .filter(([, entry]) => entry.pins === 0)
            .sort((a, b) => a[1].lastUsed - b[1].lastUsed);
        for (const [key, entry] of candidates) {
            if (total <= budget) break;
            entries.delete(key);
            byUri.delete(entry.uri);
            deps.deleteFile(entry.uri);
            total -= entry.sizeBytes;
        }
    }

    /** Indexes a new file holding its flight's pin (see `Flight`). */
    function addEntry(key: string, fields: Omit<Entry, "lastUsed" | "pins">): Entry {
        const entry: Entry = { ...fields, lastUsed: deps.now(), pins: 1 };
        entries.set(key, entry);
        byUri.set(entry.uri, entry);
        evict();
        return entry;
    }

    function pin(entry: Entry): () => void {
        entry.pins++;
        let released = false;
        return () => {
            if (released) return;
            released = true;
            entry.pins--;
            if (byUri.get(entry.uri) === entry) evict();
        };
    }

    /** Deletes a file a failed or stale job wrote, unless the index owns that path. */
    function discard(uri: string): void {
        if (!byUri.has(uri)) deps.deleteFile(uri);
    }

    /** Throws when the machine changed while `gen` was in flight, discarding `orphan` first. */
    function checkGeneration(gen: number, orphan?: string): void {
        if (gen === generation) return;
        if (orphan !== undefined) discard(orphan);
        throw new MediaFileError("machine-changed");
    }

    /** A file name carrying its generation: a stale job can only ever touch its own files. */
    function fileUri(prefix: string, key: string, gen: number): string {
        if (machineDir === null) throw new MediaFileError("no-machine");
        deps.ensureDirectory(machineDir);
        return `${machineDir}/${prefix}${gen}-${fnv1a64(key)}`;
    }

    /** The entry of `key` with a lease of the caller's own: known at once, or the shared flight. */
    async function leaseEntry(
        key: string,
        make: () => Promise<Entry>,
    ): Promise<{ entry: Entry; release: () => void }> {
        let flight = flights.get(key);
        if (!flight) {
            const known = entries.get(key);
            if (known) {
                known.lastUsed = deps.now();
                return { entry: known, release: pin(known) };
            }
            flight = { promise: make(), waiters: 0 };
            flights.set(key, flight);
        }
        const current = flight;
        const leave = (): boolean => {
            current.waiters--;
            if (current.waiters > 0) return false;
            if (flights.get(key) === current) flights.delete(key);
            return true;
        };
        current.waiters++;
        let entry: Entry;
        try {
            entry = await current.promise;
        } catch (error) {
            leave();
            throw error;
        }
        const release = pin(entry);
        if (leave()) {
            // The last waiter holds its own pin now: drop the flight's.
            entry.pins--;
            if (byUri.get(entry.uri) === entry) evict();
        }
        return { entry, release };
    }

    function coalesce<T>(pending: Map<string, Promise<T>>, key: string, run: () => Promise<T>) {
        const existing = pending.get(key);
        if (existing) return existing;
        const promise = run().finally(() => {
            if (pending.get(key) === promise) pending.delete(key);
        });
        pending.set(key, promise);
        return promise;
    }

    async function download(
        fileKey: string,
        url: string,
        item: MediaItem,
        gen: number,
    ): Promise<Entry> {
        const uri = fileUri("o", fileKey, gen) + extensionOf(item.name);
        const maxBytes = item.isSvg ? MAX_SVG_BYTES : MAX_DOWNLOAD_BYTES;
        const result = await deps.download(url, uri, maxBytes);
        if (!result.ok) {
            discard(uri);
            throw new MediaFileError(result.reason);
        }
        checkGeneration(gen, uri);
        return addEntry(fileKey, {
            uri,
            sizeBytes: result.sizeBytes,
            mimeType: result.mimeType,
            width: 0,
            height: 0,
        });
    }

    async function leaseOriginal(fileKey: string, make: () => Promise<Entry>): Promise<Original> {
        const { entry, release } = await leaseEntry(fileKey, make);
        return { uri: entry.uri, mimeType: entry.mimeType, fileKey, release };
    }

    async function resolveUrl(
        cache: NonNullable<MediaFileRequest["cache"]>,
        sessionId: string,
        resource: Parameters<MediaUrlCache["whenReady"]>[1],
    ): Promise<MintedUrl> {
        try {
            return await cache.whenReady(sessionId, resource);
        } catch (error) {
            throw new MediaFileError(
                "unavailable",
                error instanceof Error ? error.message : undefined,
            );
        }
    }

    /** `preview`: a small copy of a resource will do; the original still serves if it is here. */
    async function originalFor(request: MediaFileRequest, preview?: number): Promise<Original> {
        const { sessionId, item, cache } = request;
        const source = item.source;
        if (source.kind === "local") {
            return {
                uri: source.uri,
                mimeType: null,
                fileKey: null,
                release: deps.holdLocalFile(source.uri),
            };
        }
        if (machineDir === null) throw new MediaFileError("no-machine");
        const gen = generation;

        if (source.kind === "direct") {
            const fileKey = JSON.stringify(["direct", source.uri]);
            return leaseOriginal(fileKey, () => download(fileKey, source.uri, item, gen));
        }

        if (cache === null) throw new MediaFileError("unavailable");
        const resource = source.resource;
        const keyFor = (revision: string) => {
            const original = JSON.stringify([sessionId, item.key, revision]);
            if (preview === undefined || entries.has(original)) return original;
            return JSON.stringify([sessionId, item.key, revision, preview]);
        };
        // The revision the URL cache already holds: its file (or the download making it) needs
        // no request at all.
        const wanted = readyRevision(cache.get(sessionId, resource));
        if (wanted !== null) {
            const fileKey = keyFor(wanted);
            if (entries.has(fileKey) || flights.has(fileKey)) {
                // Checked just now, synchronously: `leaseEntry` finds one and never makes a file.
                const unreachable = () => Promise.reject(new MediaFileError("failed"));
                return leaseOriginal(fileKey, unreachable);
            }
        }
        const resolve = () => resolveUrl(cache, sessionId, resource);
        let minted = await coalesce(resolving, JSON.stringify([sessionId, item.key]), resolve);
        // A resolution that began before `wanted` was minted: ask again for the current one.
        if (wanted !== null && (minted.revision ?? "") !== wanted) minted = await resolve();
        checkGeneration(gen);
        const fileKey = keyFor(minted.revision ?? "");
        const { url } = minted;
        const wantedUrl =
            preview === undefined
                ? url
                : `${url}${url.includes("?") ? "&" : "?"}${MEDIA_PREVIEW_PARAM}=${preview}`;
        return leaseOriginal(fileKey, () => download(fileKey, wantedUrl, item, gen));
    }

    async function thumbnailFor(
        request: Parameters<MediaFileCache["localThumbnailFor"]>[0],
    ): Promise<LocalThumbnail> {
        if (request.item.isSvg) throw new MediaFileError("svg");
        const gen = generation;
        // Held until the thumbnail exists: the original must outlive the native read.
        const original = await originalFor(request, MEDIA_PREVIEW_SIZES[request.size ?? "chat"]);
        try {
            checkGeneration(gen);
            if (original.mimeType === SVG_MIME) throw new MediaFileError("svg");
            const thumbKey = JSON.stringify(["thumbnail", original.fileKey ?? original.uri]);
            const { entry, release } = await leaseEntry(thumbKey, async () => {
                const result = await deps.thumbnail(
                    original.uri,
                    fileUri("t", thumbKey, gen),
                    THUMBNAIL_MAX_PIXEL,
                    THUMBNAIL_BUDGET,
                );
                if ("error" in result) throw new MediaFileError(result.error);
                checkGeneration(gen, result.uri);
                return addEntry(thumbKey, {
                    uri: result.uri,
                    sizeBytes: deps.fileSize(result.uri),
                    mimeType: null,
                    width: result.width,
                    height: result.height,
                });
            });
            return { uri: entry.uri, width: entry.width, height: entry.height, release };
        } finally {
            original.release();
        }
    }

    return {
        setMachine(id) {
            if (id === machineId) return;
            if (!rootCleared) {
                // Nothing from an earlier run is indexed: start clean.
                deps.deleteDirectory(deps.rootUri);
                rootCleared = true;
            } else if (machineDir !== null) {
                deps.deleteDirectory(machineDir);
            }
            entries.clear();
            byUri.clear();
            resolving.clear();
            flights.clear();
            generation++;
            machineId = id;
            machineDir = id === null ? null : `${deps.rootUri}/${fnv1a64(id)}`;
        },

        async localOriginalFor(request) {
            const { uri, mimeType, release } = await originalFor(request);
            return { uri, mimeType, release };
        },

        localThumbnailFor: thumbnailFor,
    };
}
