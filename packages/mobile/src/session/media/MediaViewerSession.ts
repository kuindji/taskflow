// Ported from t3code (MIT): apps/mobile/src/components/ui/FilePreviewSession.tsx and
// FilePreviewModal.tsx at 9fee7d719e (gallery frozen at opening, progressive gallery with later
// URLs through updateFile, failed pages settle as null, leases held until the viewer closes, a
// second tap on the open item does not reopen it).
import type { MediaItem, MediaUrlCache, SessionMedia } from "@taskflow/session-ui/core";

import { pagerCall, viewerSourceId, viewerTarget, type ViewerTarget } from "../../lib/viewer-items";
import type { MediaFileCache } from "../../native/media-file-cache";
import type * as MediaViewerNative from "../../native/media-viewer";

const SVG_MIME = "image/svg+xml";
/** The long side of an SVG raster for the pager. */
const SVG_RASTER_MAX_PIXEL = 2048;

/** A file kept until `release` (idempotent). */
interface LeasedFile {
    uri: string;
    release(): void;
}

export interface MediaViewerDeps {
    native: Pick<
        typeof MediaViewerNative,
        "presentFiles" | "updateFile" | "presentVideo" | "dismissFile" | "isFilePreviewFinished"
    > & { watchImagePages?: typeof MediaViewerNative.watchImagePages };
    localOriginalFor: MediaFileCache["localOriginalFor"];
    /**
     * Sanitises the SVG at `svgUri` and draws it as a PNG whose long side is ≤ `maxPixel`. The
     * result is deleted on `release`. Rejects when the SVG is unreadable.
     */
    rasteriseSvg(svgUri: string, maxPixel: number): Promise<LeasedFile>;
    /** A `PresentationSource` with this id is mounted (see `mountPresentationSource`). */
    isSourceMounted(sourceId: string): boolean;
    /** Keeps a file the app made (a composer draft) until the returned release runs. */
    holdLocalFile(uri: string): () => void;
    /** A presentation that could not open (or a video whose URL could not be minted). */
    onError?(error: unknown): void;
}

/** The chat the items belong to: `useSessionMedia()`'s `sessionId` and `cache`. */
interface ViewerContext {
    sessionId: string;
    cache: Pick<MediaUrlCache, "get" | "whenReady" | "mintFresh"> | null;
}

type ViewerOptions = Parameters<SessionMedia["openViewer"]>[2];

export interface MediaViewerSession {
    /**
     * Opens `items[index]`: images in the native pager (the gallery's images only), a video in
     * the native player. An audio item opens nothing here; the caller shows its sheet.
     */
    open(
        context: ViewerContext,
        items: MediaItem[],
        index: number,
        opts?: ViewerOptions,
    ): ViewerTarget | null;
    /** `closeViewer`: closes the viewer only if it was opened with this exact `items` array. */
    close(items: MediaItem[]): void;
    /** Closes whatever viewer is open. */
    dismiss(): void;
}

interface Presentation {
    id: string;
    /** The array `open` was called with, for `close`. */
    items: MediaItem[];
    selectedKey: string;
    /** Settles once the native presentation has closed and let go of its files. */
    settled: Promise<void>;
}

let nextViewerId = 0;

function isSvgFile(uri: string): boolean {
    return /\.svg$/i.test(uri.split(/[?#]/, 1)[0] ?? "");
}

export function createMediaViewerSession(deps: MediaViewerDeps): MediaViewerSession {
    const { native } = deps;
    let current: Presentation | null = null;
    /**
     * A video still waiting for its URL (or for the previous viewer to close). Any later open,
     * `dismiss`, or `close` with its items replaces it, and it then never presents.
     */
    let pendingVideo: { items: MediaItem[] } | null = null;

    /**
     * Makes a presentation current until its promise settles. `hold` keeps a lease until then, or
     * releases it at once (returning false) once the viewer has closed.
     */
    function track(id: string, items: MediaItem[], selectedKey: string, presenting: Promise<void>) {
        const leases: LeasedFile[] = [];
        let open = true;
        const settled = presenting.then(
            () => undefined,
            (error: unknown) => deps.onError?.(error),
        );
        const presentation: Presentation = { id, items, selectedKey, settled };
        current = presentation;
        void settled.then(() => {
            open = false;
            if (current === presentation) current = null;
            for (const lease of leases.splice(0)) lease.release();
        });
        return {
            settled,
            hold(file: LeasedFile) {
                if (!open) {
                    file.release();
                    return false;
                }
                leases.push(file);
                return true;
            },
            isOpen: () => open,
        };
    }

    /**
     * The files for an image's page: the one the pager shows (the original, or a raster of an SVG)
     * and, for a raster, the original Share sends. Each lease goes to `hold` as soon as it exists.
     */
    async function pageFile(
        context: ViewerContext,
        item: MediaItem,
        hold: (file: LeasedFile) => boolean,
    ): Promise<{ shown: LeasedFile; share?: LeasedFile } | null> {
        const original = await deps.localOriginalFor({ ...context, item });
        if (!hold(original)) return null;
        const svg = item.isSvg || original.mimeType === SVG_MIME;
        // The viewer redraws a mounted SVG thumbnail itself; it knows SVG by the extension.
        if (!svg || (isSvgFile(original.uri) && deps.isSourceMounted(viewerSourceId(item)))) {
            return { shown: original };
        }
        const raster = await deps.rasteriseSvg(original.uri, SVG_RASTER_MAX_PIXEL);
        if (!hold(raster)) return null;
        return { shown: raster, share: original };
    }

    function openPager(
        context: ViewerContext,
        items: MediaItem[],
        target: Extract<ViewerTarget, { kind: "pager" }>,
    ): void {
        const pager = target.items;
        const selected = pager[target.index];
        if (selected === undefined) return;
        // The same image tapped again while its viewer is still open (or closing): no new one.
        if (
            current !== null &&
            current.selectedKey === selected.key &&
            !native.isFilePreviewFinished(current.id)
        ) {
            return;
        }
        const id = `media-viewer-${++nextViewerId}`;
        const call = pagerCall(pager);
        // Presenting replaces an open viewer; that one's leases go when its promise settles.
        const presentation = track(
            id,
            items,
            selected.key,
            native.presentFiles(call.uris, call.names, target.index, call.sourceIds, id),
        );
        // Native already has the local draft URLs. Hold them even before the user swipes there.
        for (const uri of call.uris) {
            if (uri !== null) presentation.hold({ uri, release: deps.holdLocalFile(uri) });
        }
        const requested = new Set<number>();
        function request(index: number) {
            const item = pager[index];
            if (!item || call.uris[index] !== null || requested.has(index)) return;
            requested.add(index);
            pageFile(context, item, presentation.hold).then(
                (files) => {
                    if (files === null) return;
                    void native
                        .updateFile(id, index, files.shown.uri, files.share?.uri)
                        .catch(() => undefined);
                },
                () => {
                    if (presentation.isOpen())
                        void native.updateFile(id, index, null).catch(() => undefined);
                },
            );
        }
        function show(index: number) {
            if (current?.id !== id) return;
            request(index);
            request(index - 1);
            request(index + 1);
        }
        const stop = native.watchImagePages?.(id, show);
        show(target.index);
        if (stop) void presentation.settled.then(stop);
        else pager.forEach((_, index) => request(index));
    }

    async function videoUrl(context: ViewerContext, item: MediaItem): Promise<string> {
        const source = item.source;
        if (source.kind !== "resource") return source.uri;
        if (context.cache === null) throw new Error("Media is not available for this chat.");
        const minted = await context.cache.mintFresh(context.sessionId, source.resource);
        return minted.url;
    }

    async function openVideo(
        context: ViewerContext,
        items: MediaItem[],
        item: MediaItem,
        fragment: string,
    ): Promise<void> {
        const request = { items };
        pendingVideo = request;
        // The player can't open over the pager: close it first.
        const previous = current;
        if (previous !== null) {
            void native.dismissFile(previous.id).catch(() => undefined);
            await previous.settled;
        }
        if (pendingVideo !== request) return;
        const url = (await videoUrl(context, item)) + fragment;
        if (pendingVideo !== request) return;
        pendingVideo = null;
        const id = `media-viewer-${++nextViewerId}`;
        track(id, items, item.key, native.presentVideo(url, item.name, viewerSourceId(item), id));
    }

    return {
        open(context, items, index, opts) {
            // Frozen at opening (the pager's own array): later changes to `items` don't reach it.
            const target = viewerTarget(items, index);
            if (target === null) return null;
            // Whatever opens now (an audio sheet too) supersedes a video still on its way.
            pendingVideo = null;
            if (target.kind === "pager") openPager(context, items, target);
            if (target.kind === "video") {
                openVideo(context, items, target.item, opts?.fragment ?? "").catch(
                    (error: unknown) => deps.onError?.(error),
                );
            }
            return target;
        },

        close(items) {
            if (pendingVideo !== null && pendingVideo.items === items) pendingVideo = null;
            if (current !== null && current.items === items) {
                void native.dismissFile(current.id).catch(() => undefined);
            }
        },

        dismiss() {
            pendingVideo = null;
            if (current !== null) void native.dismissFile(current.id).catch(() => undefined);
        },
    };
}
