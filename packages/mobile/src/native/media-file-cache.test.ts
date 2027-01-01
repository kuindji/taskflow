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
                return { url, revision, expiresAt: Infinity };
            },
        },
    };
}

function fakeDeps(opts?: { sizeBytes?: number }) {
    const files = new Map<string, number>();
    const downloads: { url: string; dest: string; maxBytes: number }[] = [];
    const thumbnails: string[] = [];
    const deletedDirs: string[] = [];
    /** Holds on local files, by URI. */
    const holds = new Map<string, number>();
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
        holdLocalFile: (uri) => {
            holds.set(uri, (holds.get(uri) ?? 0) + 1);
            return () => holds.set(uri, (holds.get(uri) ?? 0) - 1);
        },
    };
    return { deps, files, downloads, thumbnails, deletedDirs, holds };
}

function deferred() {
    let resolve: () => void = () => {};
    const promise = new Promise<void>((r) => {
        resolve = r;
    });
    return { promise, resolve };
}

/** Lets every pending promise chain run. */
function flush(): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, 0));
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
        expect(native.uri).toBe(block.uri);
        // Streaming text appended: the message renders again.
        const again = await cache.localThumbnailFor(request);

        expect(again.uri).toBe(block.uri);
        expect(urls.calls.whenReady).toBe(1);
        expect(downloads).toHaveLength(1);
        expect(downloads[0]?.maxBytes).toBe(50 * MiB);
        expect(downloads[0]?.dest.startsWith(`${ROOT}/`)).toBe(true);
        expect(downloads[0]?.dest.endsWith(".png")).toBe(true);
        expect(thumbnails).toEqual([downloads[0]?.dest ?? ""]);
        expect(block).toMatchObject({ width: 200, height: 100 });
    });

    test("the chat downloads small copies, each size once; the viewer the original", async () => {
        const { deps, downloads } = fakeDeps();
        const cache = createMediaFileCache(deps);
        cache.setMachine("mac");
        const request = { sessionId: "s", item: fileItem("/a.png"), cache: fakeUrlCache().cache };
        await cache.localThumbnailFor({ ...request, size: "thumbnail" });
        await cache.localThumbnailFor({ ...request, size: "thumbnail" });
        await cache.localThumbnailFor(request);
        await cache.localOriginalFor(request);
        expect(downloads.map(({ url }) => url)).toEqual([
            "https://host/media/file?rev=r1&preview=480",
            "https://host/media/file?rev=r1&preview=2048",
            "https://host/media/file?rev=r1",
        ]);
    });

    test("a thumbnail is made from the original when that is here already", async () => {
        const { deps, downloads } = fakeDeps();
        const cache = createMediaFileCache(deps);
        cache.setMachine("mac");
        const request = { sessionId: "s", item: fileItem("/a.png"), cache: fakeUrlCache().cache };
        await cache.localOriginalFor(request);
        await cache.localThumbnailFor(request);
        expect(downloads).toHaveLength(1);
    });

    test("the same direct URL twice downloads once", async () => {
        const { deps, downloads } = fakeDeps();
        const cache = createMediaFileCache(deps);
        cache.setMachine("m1");
        const item = directItem("https://example.com/x.png");
        const a = await cache.localOriginalFor({ sessionId: "s1", item, cache: null });
        const b = await cache.localOriginalFor({ sessionId: "s2", item, cache: null });
        expect(b.uri).toBe(a.uri);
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
        expect(await cache.localOriginalFor({ sessionId: "s", item, cache: null })).toMatchObject({
            uri: "file:///picks/pick.jpg",
            mimeType: null,
        });
        expect(downloads).toHaveLength(0);
    });

    test("a local original holds its file until released", async () => {
        const { deps, holds } = fakeDeps();
        const cache = createMediaFileCache(deps);
        const item: MediaItem = {
            key: "local",
            name: "pick.jpg",
            kind: "image",
            source: { kind: "local", uri: "file:///picks/pick.jpg" },
            isSvg: false,
        };
        const original = await cache.localOriginalFor({ sessionId: "s", item, cache: null });
        expect(holds.get("file:///picks/pick.jpg")).toBe(1);
        original.release();
        expect(holds.get("file:///picks/pick.jpg")).toBe(0);
    });

    test("a new revision gives a new file; the old one stays until evicted", async () => {
        const { deps, files } = fakeDeps({ sizeBytes: 3 * MiB });
        const cache = createMediaFileCache(deps, { budgetBytes: 7 * MiB });
        cache.setMachine("m1");
        const urls = fakeUrlCache();
        const request = { sessionId: "s", item: fileItem("/tmp/plot.png"), cache: urls.cache };

        const first = await cache.localOriginalFor(request);
        first.release();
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
        // Each caller lets go of its lease at once, except the one held on a.
        const get = async (url: string) => {
            const file = await cache.localOriginalFor({
                sessionId: "s",
                item: directItem(url),
                cache: null,
            });
            file.release();
            return file;
        };

        const a = await get("https://h/a.png");
        const b = await get("https://h/b.png");
        const releaseA = (
            await cache.localOriginalFor({
                sessionId: "s",
                item: directItem("https://h/a.png"),
                cache: null,
            })
        ).release; // a is now the most recent; b the least.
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

    test("a new revision arriving during the old download gets its own file", async () => {
        const { deps, downloads } = fakeDeps();
        const gate = deferred();
        const download = deps.download;
        deps.download = async (url, dest, maxBytes) => {
            if (url.endsWith("rev=r1")) await gate.promise;
            return download(url, dest, maxBytes);
        };
        const cache = createMediaFileCache(deps);
        cache.setMachine("m1");
        const urls = fakeUrlCache();
        const request = { sessionId: "s", item: fileItem("/tmp/plot.png"), cache: urls.cache };

        const first = cache.localOriginalFor(request);
        await flush(); // r1 is minted and downloading
        urls.setRevision("r2");
        const second = cache.localOriginalFor(request);
        gate.resolve();
        const [old, fresh] = await Promise.all([first, second]);

        expect(fresh.uri).not.toBe(old.uri);
        expect(downloads.map((d) => d.url.slice(-6))).toEqual(["rev=r1", "rev=r2"]);
    });

    test("a thumbnail made under budget pressure is returned alive and leased", async () => {
        const { deps, files } = fakeDeps();
        // One original (1 MiB) and one thumbnail (¼ MiB) fit; anything more evicts.
        const cache = createMediaFileCache(deps, { budgetBytes: 1.1 * MiB });
        cache.setMachine("m1");
        const gate = deferred();
        const thumbnail = deps.thumbnail;
        let calls = 0;
        deps.thumbnail = async (...args) => {
            if (calls++ === 0) await gate.promise;
            return thumbnail(...args);
        };
        const request = (url: string) => ({ sessionId: "s", item: directItem(url), cache: null });

        // x's original stays held while its native thumbnail is being made.
        const x = cache.localThumbnailFor(request("https://h/x.png"));
        await flush();
        const y = await cache.localThumbnailFor(request("https://h/y.png"));
        expect(files.has(y.uri)).toBe(true);

        gate.resolve();
        await x;
        // Leased: x's thumbnail and original don't push y's thumbnail out.
        expect(files.has(y.uri)).toBe(true);
    });

    test("a stale download finishing after A → B → A leaves the new A file alone", async () => {
        const { deps, files, downloads } = fakeDeps();
        const gate = deferred();
        const download = deps.download;
        let first = true;
        deps.download = async (url, dest, maxBytes) => {
            if (first) {
                first = false;
                await gate.promise;
            }
            return download(url, dest, maxBytes);
        };
        const cache = createMediaFileCache(deps);
        const request = { sessionId: "s", item: directItem("https://h/a.png"), cache: null };
        cache.setMachine("A");
        const slow = cache.localOriginalFor(request);
        await flush();
        cache.setMachine("B");
        cache.setMachine("A");
        const fresh = await cache.localOriginalFor(request);

        gate.resolve();
        expect(await rejection(slow)).toBe("Media machine-changed");
        expect(files.has(fresh.uri)).toBe(true);
        const again = await cache.localOriginalFor(request);
        expect(again.uri).toBe(fresh.uri);
        expect(downloads).toHaveLength(2);
    });

    test("an SVG item downloads with the 1 MiB cap", async () => {
        const { deps, downloads } = fakeDeps();
        const cache = createMediaFileCache(deps);
        cache.setMachine("m1");
        await cache.localOriginalFor({
            sessionId: "s",
            item: directItem("https://h/a.png"),
            cache: null,
        });
        const svg: MediaItem = { ...directItem("https://h/logo.svg"), isSvg: true };
        await cache.localOriginalFor({ sessionId: "s", item: svg, cache: null });
        expect(downloads.map((d) => d.maxBytes)).toEqual([50 * MiB, MiB]);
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

function chunkSource(chunks: Uint8Array[], contentLength: number | null, mimeType = "image/png") {
    const state = { reads: 0, cancelled: false };
    return {
        state,
        source: {
            contentLength,
            mimeType,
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

    test("an SVG response over 1 MiB is refused from its Content-Length", async () => {
        const { source, state } = chunkSource([new Uint8Array(1)], 2 * MiB, "image/svg+xml");
        const sink = memorySink();
        expect(await receiveDownload(source, sink.open, 50 * MiB)).toEqual({
            ok: false,
            reason: "too-large",
        });
        expect(state).toEqual({ reads: 0, cancelled: true });
        expect(sink.state.opened).toBe(false);
    });

    test("an SVG response without Content-Length is aborted past 1 MiB", async () => {
        const half = new Uint8Array(MiB / 2);
        const { source, state } = chunkSource([half, half, half, half], null, "image/svg+xml");
        const sink = memorySink();
        expect(await receiveDownload(source, sink.open, 50 * MiB)).toEqual({
            ok: false,
            reason: "too-large",
        });
        expect(state.reads).toBe(3);
        expect(sink.state).toMatchObject({ removed: true, bytes: 0 });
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
