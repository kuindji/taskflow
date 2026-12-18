import { describe, expect, test } from "bun:test";
import type { MediaItem, MediaUrlState } from "@taskflow/session-ui/core";
import type { SdkMediaResource } from "@taskflow/shared";

import {
    MediaFileError,
    createMediaFileCache,
    receiveDownload,
    type DownloadResult,
    type MediaFileCacheDeps,
} from "./media-file-cache";

const MiB = 1024 * 1024;
const ROOT = "file:///cache/media";

function fileItem(path: string): MediaItem {
    const resource: SdkMediaResource = { kind: "file", path };
    return {
        key: JSON.stringify(["", "file", path]),
        name: path.split("/").at(-1) ?? "",
        kind: "image",
        source: { kind: "resource", resource },
        isSvg: path.endsWith(".svg"),
        path,
    };
}

function directItem(uri: string): MediaItem {
    return {
        key: JSON.stringify(["direct", uri]),
        name: "x.png",
        kind: "image",
        source: { kind: "direct", uri },
        isSvg: false,
    };
}

/** A URL cache whose mint the test settles; `get` reflects the last settled mint. */
function fakeUrlCache() {
    let revision = "r1";
    let state: MediaUrlState = { status: "loading", url: null };
    const calls = { whenReady: 0 };
    return {
        calls,
        setRevision(next: string) {
            revision = next;
            if (state.status === "ready") state = { ...state, revision };
        },
        cache: {
            get: (): MediaUrlState => state,
            whenReady: async (_sessionId: string, resource: SdkMediaResource) => {
                calls.whenReady++;
                await Promise.resolve();
                const url = `https://host/media/${resource.kind}?rev=${revision}`;
                state = { status: "ready", url, revision, expiresAt: Infinity };
                return { url, revision };
            },
        },
    };
}

function fakeDeps(opts?: { sizeBytes?: number }) {
    const files = new Map<string, number>();
    const downloads: { url: string; dest: string; maxBytes: number }[] = [];
    const thumbnails: string[] = [];
    const deletedDirs: string[] = [];
    let clock = 0;
    const deps: MediaFileCacheDeps = {
        rootUri: ROOT,
        download: async (url, dest, maxBytes): Promise<DownloadResult> => {
            downloads.push({ url, dest, maxBytes });
            await Promise.resolve();
            const sizeBytes = opts?.sizeBytes ?? MiB;
            files.set(dest, sizeBytes);
            return { ok: true, mimeType: "image/png", sizeBytes };
        },
        thumbnail: async (fileUri, outputUri) => {
            thumbnails.push(fileUri);
            await Promise.resolve();
            if (!files.has(fileUri)) return { error: "unreadable" };
            const uri = `${outputUri}.jpg`;
            files.set(uri, MiB / 4);
            return { uri, width: 200, height: 100 };
        },
        fileSize: (uri) => files.get(uri) ?? 0,
        ensureDirectory: () => {},
        deleteFile: (uri) => {
            files.delete(uri);
        },
        deleteDirectory: (uri) => {
            deletedDirs.push(uri);
            for (const file of [...files.keys()]) {
                if (file.startsWith(`${uri}/`)) files.delete(file);
            }
        },
        now: () => ++clock,
    };
    return { deps, files, downloads, thumbnails, deletedDirs };
}

/** The message a promise rejects with; fails the test when it resolves. */
async function rejection(promise: Promise<unknown>): Promise<string> {
    try {
        await promise;
    } catch (error) {
        return error instanceof Error ? error.message : String(error);
    }
    throw new Error("expected a rejection");
}

describe("media file cache", () => {
    test("rejects before a machine is set", async () => {
        const { deps } = fakeDeps();
        const cache = createMediaFileCache(deps);
        const urls = fakeUrlCache();
        const error = await cache
            .localOriginalFor({ sessionId: "s", item: fileItem("/a.png"), cache: urls.cache })
            .catch((e: unknown) => e);
        expect(error).toBeInstanceOf(MediaFileError);
        expect((error as MediaFileError).reason).toBe("no-machine");
    });

    test("two callers, then a later render: one whenReady, one download, one thumbnail", async () => {
        const { deps, downloads, thumbnails } = fakeDeps();
        const cache = createMediaFileCache(deps);
        cache.setMachine("m1");
        const urls = fakeUrlCache();
        const request = { sessionId: "s", item: fileItem("/tmp/shot.png"), cache: urls.cache };

        // The custom block and the renderer's native resolver ask at once.
        const [block, native] = await Promise.all([
            cache.localThumbnailFor(request),
            cache.localThumbnailFor(request),
        ]);
        expect(native).toEqual(block);
        // Streaming text appended: the message renders again.
        const again = await cache.localThumbnailFor(request);
        const original = await cache.localOriginalFor(request);

        expect(again).toEqual(block);
        expect(urls.calls.whenReady).toBe(1);
        expect(downloads).toHaveLength(1);
        expect(downloads[0]?.maxBytes).toBe(50 * MiB);
        expect(downloads[0]?.dest.startsWith(`${ROOT}/`)).toBe(true);
        expect(downloads[0]?.dest.endsWith(".png")).toBe(true);
        expect(thumbnails).toEqual([original.uri]);
        expect(block).toMatchObject({ width: 200, height: 100 });
    });

    test("the same direct URL twice downloads once", async () => {
        const { deps, downloads } = fakeDeps();
        const cache = createMediaFileCache(deps);
        cache.setMachine("m1");
        const item = directItem("https://example.com/x.png");
        const a = await cache.localOriginalFor({ sessionId: "s1", item, cache: null });
        const b = await cache.localOriginalFor({ sessionId: "s2", item, cache: null });
        expect(b).toEqual(a);
        expect(downloads.map((d) => d.url)).toEqual(["https://example.com/x.png"]);
    });

    test("a local item is returned as is", async () => {
        const { deps, downloads } = fakeDeps();
        const cache = createMediaFileCache(deps);
        const item: MediaItem = {
            key: "local",
            name: "pick.jpg",
            kind: "image",
            source: { kind: "local", uri: "file:///picks/pick.jpg" },
            isSvg: false,
        };
        expect(await cache.localOriginalFor({ sessionId: "s", item, cache: null })).toEqual({
            uri: "file:///picks/pick.jpg",
            mimeType: null,
        });
        expect(downloads).toHaveLength(0);
    });

    test("a new revision gives a new file; the old one stays until evicted", async () => {
        const { deps, files } = fakeDeps({ sizeBytes: 3 * MiB });
        const cache = createMediaFileCache(deps, { budgetBytes: 7 * MiB });
        cache.setMachine("m1");
        const urls = fakeUrlCache();
        const request = { sessionId: "s", item: fileItem("/tmp/plot.png"), cache: urls.cache };

        const first = await cache.localOriginalFor(request);
        urls.setRevision("r2");
        const second = await cache.localOriginalFor(request);
        expect(second.uri).not.toBe(first.uri);
        expect(files.has(first.uri)).toBe(true);

        // A third file goes over the budget: the stale revision is the least recently used.
        await cache.localOriginalFor({ ...request, item: fileItem("/tmp/other.png") });
        expect(files.has(first.uri)).toBe(false);
        expect(files.has(second.uri)).toBe(true);
    });

    test("over the budget evicts the least recently used unpinned file, never a pinned one", async () => {
        const { deps, files } = fakeDeps({ sizeBytes: 4 * MiB });
        const cache = createMediaFileCache(deps, { budgetBytes: 10 * MiB });
        cache.setMachine("m1");
        const get = (url: string) =>
            cache.localOriginalFor({ sessionId: "s", item: directItem(url), cache: null });

        const a = await get("https://h/a.png");
        const b = await get("https://h/b.png");
        const releaseA = cache.pin(a.uri);
        await get("https://h/a.png"); // a is now the most recent; b the least.
        const c = await get("https://h/c.png");
        expect(files.has(b.uri)).toBe(false);
        expect(files.has(a.uri)).toBe(true);
        expect(files.has(c.uri)).toBe(true);

        // a is the oldest now, but pinned: d pushes c out instead... until a is released.
        const d = await get("https://h/d.png");
        expect(files.has(a.uri)).toBe(true);
        expect(files.has(c.uri)).toBe(false);
        expect(files.has(d.uri)).toBe(true);
        releaseA();
        releaseA(); // idempotent
        await get("https://h/e.png");
        expect(files.has(a.uri)).toBe(false);
    });

    test("a machine switch empties that machine's folder and forgets its files", async () => {
        const { deps, files, downloads, deletedDirs } = fakeDeps();
        const cache = createMediaFileCache(deps);
        cache.setMachine("m1");
        expect(deletedDirs).toEqual([ROOT]); // leftovers of an earlier run
        const item = directItem("https://h/a.png");
        const first = await cache.localOriginalFor({ sessionId: "s", item, cache: null });
        const machineDir = first.uri.slice(0, first.uri.lastIndexOf("/"));

        cache.setMachine("m1"); // same machine: nothing happens
        expect(files.has(first.uri)).toBe(true);

        cache.setMachine("m2");
        expect(deletedDirs).toEqual([ROOT, machineDir]);
        expect(files.size).toBe(0);
        const second = await cache.localOriginalFor({ sessionId: "s", item, cache: null });
        expect(downloads).toHaveLength(2);
        expect(second.uri.startsWith(machineDir)).toBe(false);
    });

    test("a download finishing after a machine switch is discarded", async () => {
        const { deps, files } = fakeDeps();
        const cache = createMediaFileCache(deps);
        cache.setMachine("m1");
        const pending = cache.localOriginalFor({
            sessionId: "s",
            item: directItem("https://h/a.png"),
            cache: null,
        });
        cache.setMachine("m2");
        const error = await pending.catch((e: unknown) => e);
        expect((error as MediaFileError).reason).toBe("machine-changed");
        expect(files.size).toBe(0);
    });

    test("failures reject with a named reason", async () => {
        const { deps } = fakeDeps();
        deps.download = async () => ({ ok: false, reason: "too-large" });
        const cache = createMediaFileCache(deps);
        cache.setMachine("m1");
        const item = directItem("https://h/huge.png");
        expect(await rejection(cache.localOriginalFor({ sessionId: "s", item, cache: null }))).toBe(
            "Media too-large",
        );
        expect(
            await rejection(
                cache.localOriginalFor({ sessionId: "s", item: fileItem("/a.png"), cache: null }),
            ),
        ).toBe("Media unavailable");
        expect(
            await rejection(
                cache.localThumbnailFor({ sessionId: "s", item: fileItem("/a.svg"), cache: null }),
            ),
        ).toBe("Media svg");

        const urls = fakeUrlCache();
        urls.cache.whenReady = async () => {
            throw new Error("Media not-found");
        };
        expect(
            await rejection(
                cache.localOriginalFor({
                    sessionId: "s",
                    item: fileItem("/gone.png"),
                    cache: urls.cache,
                }),
            ),
        ).toBe("Media unavailable: Media not-found");
    });

    test("an unreadable image rejects the thumbnail", async () => {
        const { deps } = fakeDeps();
        deps.thumbnail = async () => ({ error: "unreadable" });
        const cache = createMediaFileCache(deps);
        cache.setMachine("m1");
        expect(
            await rejection(
                cache.localThumbnailFor({
                    sessionId: "s",
                    item: directItem("https://h/a.png"),
                    cache: null,
                }),
            ),
        ).toBe("Media unreadable");
    });
});

function chunkSource(chunks: Uint8Array[], contentLength: number | null) {
    const state = { reads: 0, cancelled: false };
    return {
        state,
        source: {
            contentLength,
            mimeType: "image/png",
            read: async () => {
                state.reads++;
                return chunks.shift() ?? null;
            },
            cancel: () => {
                state.cancelled = true;
            },
        },
    };
}

function memorySink() {
    const state = { opened: false, bytes: 0, closed: false, removed: false };
    return {
        state,
        open: () => {
            state.opened = true;
            return {
                write: async (bytes: Uint8Array) => {
                    state.bytes += bytes.byteLength;
                },
                close: () => {
                    state.closed = true;
                },
                remove: () => {
                    state.removed = true;
                    state.bytes = 0;
                },
            };
        },
    };
}

describe("receiveDownload", () => {
    test("writes every chunk and reports the size", async () => {
        const { source } = chunkSource([new Uint8Array(10), new Uint8Array(5)], 15);
        const sink = memorySink();
        expect(await receiveDownload(source, sink.open, 50 * MiB)).toEqual({
            ok: true,
            mimeType: "image/png",
            sizeBytes: 15,
        });
        expect(sink.state).toMatchObject({ bytes: 15, closed: true, removed: false });
    });

    test("a body without Content-Length that passes 50 MiB is aborted and leaves no file", async () => {
        const chunk = new Uint8Array(8 * MiB);
        const { source, state } = chunkSource(
            Array.from({ length: 10 }, () => chunk),
            null,
        );
        const sink = memorySink();
        expect(await receiveDownload(source, sink.open, 50 * MiB)).toEqual({
            ok: false,
            reason: "too-large",
        });
        expect(state.cancelled).toBe(true);
        expect(state.reads).toBe(7); // stopped at the chunk that crossed the limit
        expect(sink.state).toMatchObject({ closed: true, removed: true, bytes: 0 });
    });

    test("an oversized Content-Length is refused before reading or opening the file", async () => {
        const { source, state } = chunkSource([new Uint8Array(1)], 51 * MiB);
        const sink = memorySink();
        expect(await receiveDownload(source, sink.open, 50 * MiB)).toEqual({
            ok: false,
            reason: "too-large",
        });
        expect(state).toEqual({ reads: 0, cancelled: true });
        expect(sink.state.opened).toBe(false);
    });

    test("a failing write removes the partial file", async () => {
        const { source, state } = chunkSource([new Uint8Array(3)], null);
        const sink = memorySink();
        const open = () => ({
            ...sink.open(),
            write: async () => {
                throw new Error("disk full");
            },
        });
        expect(await receiveDownload(source, open, 50 * MiB)).toEqual({
            ok: false,
            reason: "failed",
        });
        expect(state.cancelled).toBe(true);
        expect(sink.state.removed).toBe(true);
    });
});
