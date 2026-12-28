import { describe, expect, test } from "bun:test";
import {
    localMediaItem,
    mediaItemFromDestination,
    type MediaItem,
    type MediaUrlCache,
} from "@taskflow/session-ui/core";

import { createMediaFileCache, MediaFileError } from "../../native/media-file-cache";
import { viewerSourceId } from "../../lib/viewer-items";
import { createMediaViewerSession, type MediaViewerDeps } from "./MediaViewerSession";

interface Deferred<T> {
    promise: Promise<T>;
    resolve(value: T): void;
    reject(error: unknown): void;
}

function deferred<T>(): Deferred<T> {
    let resolve: (value: T) => void = () => {};
    let reject: (error: unknown) => void = () => {};
    const promise = new Promise<T>((res, rej) => {
        resolve = res;
        reject = rej;
    });
    return { promise, resolve, reject };
}

const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

function item(dest: string): MediaItem {
    const made = mediaItemFromDestination(dest, { kind: "image" });
    if (made === null) throw new Error(`not media: ${dest}`);
    return made;
}

type Call =
    | ["presentFiles", (string | null)[], string[], number, string[], string]
    | ["updateFile", string, number, string | null]
    | ["updateFile", string, number, string | null, string]
    | ["presentVideo", string, string, string, string]
    | ["dismissFile", string];

interface Original {
    deferred: Deferred<{ uri: string; mimeType: string | null }>;
    released: number;
}

function harness(options?: { mounted?: string[]; mint?: Promise<{ url: string }> }) {
    const calls: Call[] = [];
    const presentations = new Map<string, Deferred<undefined>>();
    const originals = new Map<string, Original>();
    const requests: string[] = [];
    const watchers = new Map<string, (index: number) => void>();
    const rasters: { svg: string; released: number }[] = [];
    const finished = new Set<string>();
    const mints: string[] = [];
    /** Holds on local files: +1 on hold, -1 on release. */
    const localHolds = new Map<string, number>();
    const cache = {
        get: () => ({ status: "loading", url: null }) as const,
        whenReady: () => Promise.reject(new Error("unused")),
        mintFresh: async (_sessionId: string, resource: unknown) => {
            mints.push(JSON.stringify(resource));
            if (options?.mint)
                return options.mint.then((value) => ({ ...value, expiresAt: Infinity }));
            return { url: "https://backend/media/clip.mp4?token=fresh", expiresAt: Infinity };
        },
    } satisfies Pick<MediaUrlCache, "get" | "whenReady" | "mintFresh">;
    const original = (key: string): Original => {
        let entry = originals.get(key);
        if (!entry) {
            entry = { deferred: deferred(), released: 0 };
            originals.set(key, entry);
        }
        return entry;
    };
    const settle = (id: string) => {
        finished.add(id);
        presentations.get(id)?.resolve(undefined);
    };
    const deps: MediaViewerDeps = {
        native: {
            watchImagePages: (id, onPage) => {
                watchers.set(id, onPage);
                return () => watchers.delete(id);
            },
            presentFiles: (uris, names, selectedIndex, sourceIds, id) => {
                calls.push(["presentFiles", uris, names, selectedIndex, sourceIds, id]);
                const presentation = deferred<undefined>();
                presentations.set(id, presentation);
                return presentation.promise;
            },
            updateFile: async (id, index, uri, shareUri) => {
                calls.push(
                    shareUri === undefined
                        ? ["updateFile", id, index, uri]
                        : ["updateFile", id, index, uri, shareUri],
                );
            },
            presentVideo: (uri, name, sourceId, id) => {
                calls.push(["presentVideo", uri, name, sourceId, id]);
                const presentation = deferred<undefined>();
                presentations.set(id, presentation);
                return presentation.promise;
            },
            dismissFile: async (id) => {
                calls.push(["dismissFile", id]);
                settle(id);
            },
            isFilePreviewFinished: (id) => finished.has(id),
        },
        localOriginalFor: async ({ item: requested }) => {
            requests.push(requested.name);
            const entry = original(requested.key);
            const file = await entry.deferred.promise;
            return {
                ...file,
                release: () => {
                    entry.released++;
                },
            };
        },
        rasteriseSvg: async (svg) => {
            const raster = { svg, released: 0 };
            rasters.push(raster);
            return {
                uri: `${svg}.png`,
                release: () => {
                    raster.released++;
                },
            };
        },
        isSourceMounted: (id) => options?.mounted?.includes(id) ?? false,
        holdLocalFile: (uri) => {
            localHolds.set(uri, (localHolds.get(uri) ?? 0) + 1);
            return () => localHolds.set(uri, (localHolds.get(uri) ?? 0) - 1);
        },
    };
    const session = createMediaViewerSession(deps);
    const context = { sessionId: "s1", cache };
    const presentedId = (): string => {
        const call = calls.find((entry) => entry[0] === "presentFiles");
        if (!call || call[0] !== "presentFiles") throw new Error("nothing presented");
        return call[5];
    };
    return {
        calls,
        deps,
        session,
        context,
        original,
        requests,
        watchers,
        rasters,
        mints,
        localHolds,
        settle,
        presentedId,
        updates: () => calls.filter((call) => call[0] === "updateFile"),
    };
}

describe("MediaViewerSession", () => {
    test("a chat loads the selected original first and only its neighbours, following swipes", async () => {
        const h = harness();
        const items = Array.from({ length: 100 }, (_, i) => item(`/repo/img${i}.png`));
        h.session.open(h.context, items, 77);
        expect(h.requests).toEqual(["img77.png", "img76.png", "img78.png"]);
        const id = h.presentedId();
        const swipe = h.watchers.get(id);
        if (!swipe) throw new Error("Missing page listener");
        swipe(78);
        swipe(77);
        expect(h.requests).toEqual(["img77.png", "img76.png", "img78.png", "img79.png"]);
        swipe(99);
        expect(h.requests.slice(4)).toEqual(["img99.png", "img98.png"]);
        h.original(items[99].key).deferred.resolve({ uri: "file:///img99.png", mimeType: null });
        await tick();
        expect(h.updates()).toEqual([["updateFile", id, 99, "file:///img99.png"]]);
        h.session.close(items);
        await tick();
        expect(h.watchers.size).toBe(0);
        swipe(0);
        expect(h.requests).toHaveLength(6);
        expect(h.original(items[99].key).released).toBe(1);
    });

    test("older native builds without page events still get every slot", () => {
        const h = harness();
        h.deps.native.watchImagePages = () => null;
        h.session.open(h.context, [item("a.png"), item("b.png"), item("c.png")], 0);
        expect(h.requests).toEqual(["a.png", "b.png", "c.png"]);
    });

    test("presents at once with null slots, then fills them from leased originals", async () => {
        const h = harness();
        const [a, b, c] = [item("/w/a.png"), item("/w/b.png"), item("/w/c.png")];
        const items = [a, b, c];
        expect(h.session.open(h.context, items, 1)).toEqual({ kind: "pager", items, index: 1 });
        expect(h.calls[0]).toEqual([
            "presentFiles",
            [null, null, null],
            ["a.png", "b.png", "c.png"],
            1,
            items.map(viewerSourceId),
            h.presentedId(),
        ]);
        h.original(c.key).deferred.resolve({ uri: "file:///c/c.png", mimeType: null });
        h.original(a.key).deferred.resolve({ uri: "file:///c/a.png", mimeType: null });
        await tick();
        const id = h.presentedId();
        expect(h.updates()).toEqual([
            ["updateFile", id, 2, "file:///c/c.png"],
            ["updateFile", id, 0, "file:///c/a.png"],
        ]);
        expect(h.original(a.key).released).toBe(0);
        expect(h.original(b.key).released).toBe(0);
    });

    test("closing releases every lease; a late resolution is released without an update", async () => {
        const h = harness();
        const [a, b] = [item("/w/a.png"), item("/w/b.png")];
        h.session.open(h.context, [a, b], 0);
        h.original(a.key).deferred.resolve({ uri: "file:///c/a.png", mimeType: null });
        await tick();
        h.settle(h.presentedId());
        await tick();
        expect(h.original(a.key).released).toBe(1);
        h.original(b.key).deferred.resolve({ uri: "file:///c/b.png", mimeType: null });
        await tick();
        expect(h.original(b.key).released).toBe(1);
        expect(h.updates()).toHaveLength(1);
    });

    test("a failed item settles its slot with null", async () => {
        const h = harness();
        const [a, b] = [item("/w/a.png"), item("/w/b.png")];
        h.session.open(h.context, [a, b], 0);
        h.original(b.key).deferred.reject(new MediaFileError("too-large"));
        await tick();
        expect(h.updates()).toEqual([["updateFile", h.presentedId(), 1, null]]);
    });

    test("a gallery of image, video and audio: the image opens a one-image pager", () => {
        const h = harness();
        const image = item("/w/a.png");
        const video = item("/w/clip.mp4");
        const audio = item("/w/song.mp3");
        const target = h.session.open(h.context, [image, video, audio], 0);
        expect(target).toEqual({ kind: "pager", items: [image], index: 0 });
        expect(h.calls[0]?.[1]).toEqual([null]);
    });

    test("a tapped video presents a freshly minted URL", async () => {
        const h = harness();
        const image = item("/w/a.png");
        const video = item("/w/clip.mp4");
        const target = h.session.open(h.context, [image, video], 1, { fragment: "#t=5" });
        expect(target).toEqual({ kind: "video", item: video });
        await tick();
        expect(h.mints).toEqual([JSON.stringify({ kind: "file", path: "/w/clip.mp4" })]);
        expect(h.calls).toEqual([
            [
                "presentVideo",
                "https://backend/media/clip.mp4?token=fresh#t=5",
                "clip.mp4",
                viewerSourceId(video),
                expect.any(String),
            ],
        ]);
    });

    test("an image tapped while a video URL is minting wins: the video never opens", async () => {
        const mint = deferred<{ url: string }>();
        const h = harness({ mint: mint.promise });
        const video = item("/w/clip.mp4");
        h.session.open(h.context, [video], 0);
        await tick();
        h.session.open(h.context, [item("/w/a.png")], 0);
        mint.resolve({ url: "https://backend/media/clip.mp4?token=late" });
        await tick();
        expect(h.calls.filter((call) => call[0] === "presentVideo")).toEqual([]);
        expect(h.calls.filter((call) => call[0] === "presentFiles")).toHaveLength(1);
    });

    test("dismiss while a video URL is minting cancels the video", async () => {
        const mint = deferred<{ url: string }>();
        const h = harness({ mint: mint.promise });
        h.session.open(h.context, [item("/w/clip.mp4")], 0);
        await tick();
        h.session.dismiss();
        mint.resolve({ url: "https://backend/media/clip.mp4?token=late" });
        await tick();
        expect(h.calls.filter((call) => call[0] === "presentVideo")).toEqual([]);
    });

    test("closeViewer with the video's items cancels its pending open; other items don't", async () => {
        const mint = deferred<{ url: string }>();
        const h = harness({ mint: mint.promise });
        const items = [item("/w/clip.mp4")];
        h.session.open(h.context, items, 0);
        await tick();
        h.session.close([...items]);
        h.session.close(items);
        mint.resolve({ url: "https://backend/media/clip.mp4?token=late" });
        await tick();
        expect(h.calls.filter((call) => call[0] === "presentVideo")).toEqual([]);
    });

    test("closeViewer with other items leaves a pending video to open", async () => {
        const mint = deferred<{ url: string }>();
        const h = harness({ mint: mint.promise });
        h.session.open(h.context, [item("/w/clip.mp4")], 0);
        await tick();
        h.session.close([item("/w/clip.mp4")]);
        mint.resolve({ url: "https://backend/media/clip.mp4?token=late" });
        await tick();
        expect(h.calls.filter((call) => call[0] === "presentVideo")).toHaveLength(1);
    });

    test("a tapped audio item is only reported", () => {
        const h = harness();
        const audio = item("/w/song.mp3");
        expect(h.session.open(h.context, [audio], 0)).toEqual({ kind: "audio", item: audio });
        expect(h.calls).toEqual([]);
    });

    test("local drafts pass their file at once and need no resolution", async () => {
        const h = harness();
        const draft = localMediaItem("file:///picker/a.jpg", "a.jpg", "image/jpeg");
        h.session.open(h.context, [draft], 0);
        await tick();
        expect(h.calls[0]?.[1]).toEqual(["file:///picker/a.jpg"]);
        expect(h.updates()).toEqual([]);
    });

    test("a local draft's file is held until the viewer closes", async () => {
        const h = harness();
        const draft = localMediaItem("file:///picker/a.jpg", "a.jpg", "image/jpeg");
        const remote = item("https://example.com/b.png");
        h.session.open(h.context, [draft, remote], 0);
        expect(h.localHolds.get("file:///picker/a.jpg")).toBe(1);
        expect(h.localHolds.size).toBe(1);
        h.settle(h.presentedId());
        await tick();
        expect(h.localHolds.get("file:///picker/a.jpg")).toBe(0);
    });

    test("an SVG without a mounted source view gets a raster; Share gets the original", async () => {
        const h = harness();
        const svg = item("/w/d.svg");
        h.session.open(h.context, [svg], 0);
        h.original(svg.key).deferred.resolve({ uri: "file:///c/d.svg", mimeType: null });
        await tick();
        expect(h.rasters.map((raster) => raster.svg)).toEqual(["file:///c/d.svg"]);
        expect(h.updates()).toEqual([
            ["updateFile", h.presentedId(), 0, "file:///c/d.svg.png", "file:///c/d.svg"],
        ]);
        // Both files stay until the viewer has closed.
        expect(h.original(svg.key).released).toBe(0);
        expect(h.rasters[0]?.released).toBe(0);
        h.settle(h.presentedId());
        await tick();
        expect(h.rasters[0]?.released).toBe(1);
        expect(h.original(svg.key).released).toBe(1);
    });

    test("a raster that finishes after the viewer closed releases both files", async () => {
        const h = harness();
        const svg = item("/w/d.svg");
        let finishRaster: () => void = () => {};
        const rasterGate = new Promise<void>((resolve) => {
            finishRaster = resolve;
        });
        const released = { raster: 0 };
        h.deps.rasteriseSvg = async (svgUri) => {
            await rasterGate;
            return {
                uri: `${svgUri}.png`,
                release: () => {
                    released.raster++;
                },
            };
        };
        h.session.open(h.context, [svg], 0);
        h.original(svg.key).deferred.resolve({ uri: "file:///c/d.svg", mimeType: null });
        await tick();
        h.settle(h.presentedId());
        await tick();
        finishRaster();
        await tick();
        expect(h.updates()).toEqual([]);
        expect(released.raster).toBe(1);
        expect(h.original(svg.key).released).toBe(1);
    });

    test("an SVG whose source view is mounted is redrawn by the viewer from the original", async () => {
        const svg = item("/w/d.svg");
        const h = harness({ mounted: [viewerSourceId(svg)] });
        h.session.open(h.context, [svg], 0);
        h.original(svg.key).deferred.resolve({ uri: "file:///c/d.svg", mimeType: null });
        await tick();
        expect(h.rasters).toEqual([]);
        expect(h.updates()).toEqual([["updateFile", h.presentedId(), 0, "file:///c/d.svg"]]);
        expect(h.original(svg.key).released).toBe(0);
    });

    test("an extensionless URL served as SVG is rasterised even when mounted", async () => {
        const qr = item("https://x/qr");
        const h = harness({ mounted: [viewerSourceId(qr)] });
        h.session.open(h.context, [qr], 0);
        h.original(qr.key).deferred.resolve({ uri: "file:///c/o1-qr", mimeType: "image/svg+xml" });
        await tick();
        expect(h.rasters.map((raster) => raster.svg)).toEqual(["file:///c/o1-qr"]);
    });

    test("closeViewer closes only the viewer showing that exact items array", async () => {
        const h = harness();
        const items = [item("/w/a.png")];
        h.session.open(h.context, items, 0);
        h.session.close([...items]);
        expect(h.calls.filter((call) => call[0] === "dismissFile")).toEqual([]);
        h.session.close(items);
        expect(h.calls.at(-1)).toEqual(["dismissFile", h.presentedId()]);
    });

    test("dismiss closes the open viewer", () => {
        const h = harness();
        h.session.open(h.context, [item("/w/a.png")], 0);
        h.session.dismiss();
        expect(h.calls.at(-1)).toEqual(["dismissFile", h.presentedId()]);
    });

    test("tapping the shown image again while its viewer is open does nothing", () => {
        const h = harness();
        const items = [item("/w/a.png")];
        h.session.open(h.context, items, 0);
        h.session.open(h.context, items, 0);
        expect(h.calls.filter((call) => call[0] === "presentFiles")).toHaveLength(1);
    });

    test("a new gallery replaces the open one, whose leases go when it settles", async () => {
        const h = harness();
        const first = item("/w/a.png");
        h.session.open(h.context, [first], 0);
        h.original(first.key).deferred.resolve({ uri: "file:///c/a.png", mimeType: null });
        await tick();
        const firstId = h.presentedId();
        h.session.open(h.context, [item("/w/b.png")], 0);
        const presents = h.calls.filter((call) => call[0] === "presentFiles");
        expect(presents).toHaveLength(2);
        expect(presents[1]?.[5]).not.toBe(firstId);
        expect(h.original(first.key).released).toBe(0);
        h.settle(firstId);
        await tick();
        expect(h.original(first.key).released).toBe(1);
    });

    test("a link-only local image resolves through the file cache", async () => {
        // `[shot](/tmp/a.png)`: a file resource no mounted renderer retains.
        const shot = mediaItemFromDestination("/tmp/a.png");
        if (shot === null) throw new Error("not media");
        const files = createMediaFileCache({
            rootUri: "file:///cache/media",
            download: async () => ({ ok: true, mimeType: "image/png", sizeBytes: 10 }),
            thumbnail: async () => ({ error: "unreadable" }),
            fileSize: () => 10,
            ensureDirectory: () => {},
            deleteFile: () => {},
            deleteDirectory: () => {},
            now: () => 0,
            holdLocalFile: () => () => {},
        });
        files.setMachine("m1");
        const asked: string[] = [];
        const urlCache = {
            get: () => ({ status: "loading", url: null }) as const,
            whenReady: async (_sessionId: string, resource: unknown) => {
                asked.push(JSON.stringify(resource));
                return { url: "https://backend/m?t=1", revision: "r1", expiresAt: Infinity };
            },
            mintFresh: () => Promise.reject(new Error("unused")),
        } satisfies Pick<MediaUrlCache, "get" | "whenReady" | "mintFresh">;
        const calls: unknown[][] = [];
        const session = createMediaViewerSession({
            native: {
                presentFiles: async (...args) => {
                    calls.push(["presentFiles", ...args]);
                    await new Promise(() => {});
                },
                updateFile: async (...args) => {
                    calls.push(["updateFile", ...args]);
                },
                presentVideo: async () => {},
                dismissFile: async () => {},
                isFilePreviewFinished: () => false,
            },
            localOriginalFor: files.localOriginalFor,
            rasteriseSvg: () => Promise.reject(new Error("unused")),
            isSourceMounted: () => false,
            holdLocalFile: () => () => {},
        });
        session.open({ sessionId: "s1", cache: urlCache }, [shot], 0);
        await tick();
        expect(asked).toEqual([JSON.stringify({ kind: "file", path: "/tmp/a.png" })]);
        const update = calls.find((call) => call[0] === "updateFile");
        expect(update?.[2]).toBe(0);
        expect(String(update?.[3])).toMatch(/^file:\/\/\/cache\/media\/.+\.png$/);
    });
});
