// Ported from t3code (MIT): apps/mobile/src/state/mediaActions.ts and lib/saveToMediaLibrary.ts
// at 9fee7d719e (action set per item, Photos-compatible image types, a local file held until
// Save or Share completes).
import type { MediaItem } from "@taskflow/session-ui/core";
import { fileMediaMimeType, mediaMimeType, mediaReadOrigin } from "@taskflow/shared";

import { viewerSourceId } from "../../lib/viewer-items";
import { MediaFileError, type MediaFileCache } from "../../native/media-file-cache";
import type * as MediaViewerNative from "../../native/media-viewer";

type MediaActionId = "save-to-photos" | "share" | "copy-path" | "copy-link";

interface MediaAction {
    id: MediaActionId;
    /** The action sheet button. */
    title: string;
}

export interface MediaActionDeps {
    localOriginalFor: MediaFileCache["localOriginalFor"];
    saveToMediaLibrary: typeof MediaViewerNative.saveToMediaLibrary;
    shareFileFromSource: typeof MediaViewerNative.shareFileFromSource;
    copyText(text: string): Promise<unknown>;
}

/** The chat the item belongs to (`useSessionMedia()`'s `sessionId` and `cache`). */
type ActionContext = Omit<Parameters<MediaFileCache["localOriginalFor"]>[0], "item">;

interface MediaActions {
    /** `mediaActionsFor`, with items a Save or Share found too large restricted. */
    actionsFor(item: MediaItem): MediaAction[];
    /**
     * Runs an action. Save and Share lease the original from the file cache until they complete;
     * a `too-large` rejection (a `MediaFileError`) leaves the item with only its copy actions.
     */
    run(id: MediaActionId, context: ActionContext, item: MediaItem): Promise<void>;
    /** Clears remembered `too-large` marks (e.g. on machine switch or disconnect reset). */
    reset(): void;
}

const TITLES: Record<MediaActionId, string> = {
    "save-to-photos": "Save to Photos",
    share: "Share",
    "copy-path": "Copy path",
    "copy-link": "Copy link",
};

/** Image types Photos takes. */
const LIBRARY_IMAGE_MIME_TYPE = /^image\/(png|jpeg|gif|webp|heic|heif)$/;

function baseMimeType(mimeType: string): string {
    return mimeType.split(";", 1)[0]?.trim().toLowerCase() ?? "";
}

/** The item's type from its path, URL or name. */
function itemMimeType(item: MediaItem): string | null {
    if (item.path !== undefined) return fileMediaMimeType(item.path);
    if (item.source.kind === "direct") return mediaMimeType(item.source.uri);
    return fileMediaMimeType(item.name);
}

function canSaveToPhotos(mimeType: string | null): mimeType is string {
    return mimeType !== null && LIBRARY_IMAGE_MIME_TYPE.test(baseMimeType(mimeType));
}

/**
 * A direct item's web URL (`//` destinations are already `https:`); not `data:` URIs, nor the
 * signed URLs of an HTML page's media, which are this phone's and expire.
 */
function webLink(item: MediaItem): string | null {
    const source = item.source;
    if (source.kind !== "direct" || !/^https?:/i.test(source.uri)) return null;
    return mediaReadOrigin(source.uri) === null ? source.uri : null;
}

/**
 * The long-press sheet's actions for `item`, in order. A `tooLarge` item (over 50 MiB: refused by
 * the file cache) can't be saved or shared from the phone, so it keeps only its copy actions.
 */
export function mediaActionsFor(item: MediaItem, tooLarge: boolean): MediaAction[] {
    const ids: MediaActionId[] = [];
    if (!tooLarge) {
        if (item.kind === "image" && !item.isSvg && canSaveToPhotos(itemMimeType(item))) {
            ids.push("save-to-photos");
        }
        ids.push("share");
    }
    if (item.path !== undefined) ids.push("copy-path");
    if (webLink(item) !== null) ids.push("copy-link");
    return ids.map((id) => ({ id, title: TITLES[id] }));
}

export function createMediaActions(deps: MediaActionDeps): MediaActions {
    /** Items the cache refused as over 50 MiB: they can't be saved or shared from the phone. */
    const tooLarge = new Set<string>();

    async function withOriginal(
        context: ActionContext,
        item: MediaItem,
        act: (file: { uri: string; mimeType: string | null }) => Promise<void>,
    ): Promise<void> {
        let original: Awaited<ReturnType<MediaActionDeps["localOriginalFor"]>>;
        try {
            original = await deps.localOriginalFor({ ...context, item });
        } catch (error) {
            if (error instanceof MediaFileError && error.reason === "too-large") {
                tooLarge.add(item.key);
            }
            throw error;
        }
        try {
            await act(original);
        } finally {
            original.release();
        }
    }

    return {
        actionsFor(item) {
            return mediaActionsFor(item, tooLarge.has(item.key));
        },

        reset() {
            tooLarge.clear();
        },

        async run(id, context, item) {
            switch (id) {
                case "save-to-photos":
                    return withOriginal(context, item, async (file) => {
                        const mimeType = canSaveToPhotos(file.mimeType)
                            ? file.mimeType
                            : itemMimeType(item);
                        if (!canSaveToPhotos(mimeType)) {
                            throw new Error("Photos can't take this kind of file.");
                        }
                        await deps.saveToMediaLibrary(file.uri, baseMimeType(mimeType), item.name);
                    });
                case "share":
                    return withOriginal(context, item, (file) =>
                        deps.shareFileFromSource(file.uri, item.name, viewerSourceId(item)),
                    );
                case "copy-path":
                    if (item.path !== undefined) await deps.copyText(item.path);
                    return;
                case "copy-link": {
                    const link = webLink(item);
                    if (link !== null) await deps.copyText(link);
                    return;
                }
            }
        },
    };
}
