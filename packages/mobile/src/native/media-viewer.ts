import { requireNativeView, requireOptionalNativeModule } from "expo";
import type { ComponentType, ReactElement } from "react";
import { View, type ViewProps } from "react-native";

/**
 * The full-screen viewer half of the `TaskflowMediaViewer` native module (ported from t3code's
 * `T3NativeControls`). Every presenting function settles once its presentation has closed;
 * `presentFiles` settling means the viewer let go of every file it was given, so leases on borrowed
 * `file://` originals can be released then. `isFilePreviewFinished` answers the same synchronously.
 * A dev client built before the module existed opens nothing: presenting settles at once (finished),
 * Share and Save reject.
 */
interface NativeMediaViewerModule {
    readonly supportsImagePageChanges?: boolean;
    addListener(
        event: "onImagePageChange",
        listener: (page: { id: string; index: number }) => void,
    ): { remove(): void };
    /** Images in the native pager; a null URI is still resolving and arrives through `updateFile`. */
    presentFiles(
        uris: (string | null)[],
        names: string[],
        selectedIndex: number,
        sourceIds: string[],
        id: string,
    ): Promise<void>;
    /**
     * Fills a slot opened with a null URI; null marks it as one that will never load. `shareUri`
     * is a local file Share sends instead of the shown one (an SVG's original behind its raster);
     * the viewer borrows it and never deletes it.
     */
    updateFile(
        id: string,
        index: number,
        uri: string | null,
        shareUri: string | null,
    ): Promise<void>;
    /** Quick Look, for PDFs and documents. */
    presentFile(uri: string, name: string, sourceId: string, id: string): Promise<void>;
    presentVideo(uri: string, name: string, sourceId: string, id: string): Promise<void>;
    dismissFile(id: string): Promise<void>;
    isFilePreviewFinished(id: string): boolean;
    /** Settles when the share sheet closes. `uri` must be a readable local file. */
    shareFileFromSource(uri: string, name: string, sourceId: string): Promise<void>;
    /** Adds a local image or video to Photos (add-only permission). */
    saveToMediaLibrary(uri: string, mimeType: string, name: string): Promise<void>;
}

interface PresentationSourceProps extends ViewProps {
    /** The source id the viewer opens from and closes into; its first child is the thumbnail. */
    identifier: string;
    children: ReactElement;
}

const native = requireOptionalNativeModule<NativeMediaViewerModule>("TaskflowMediaViewer");

const unavailable = () => Promise.reject(new Error("The media viewer is not in this build."));

/** Older builds need all slots supplied at opening because they cannot report swipes. */
export function watchImagePages(id: string, onPage: (index: number) => void) {
    if (!native?.supportsImagePageChanges) return null;
    const subscription = native.addListener("onImagePageChange", (page) => {
        if (page.id === id) onPage(page.index);
    });
    return () => subscription.remove();
}

export const presentFiles: NativeMediaViewerModule["presentFiles"] = (
    uris,
    names,
    selectedIndex,
    sourceIds,
    id,
) => (native ? native.presentFiles(uris, names, selectedIndex, sourceIds, id) : Promise.resolve());

// Passes every argument (null for no share file) so the native signature never depends on arity.
export const updateFile = (
    id: string,
    index: number,
    uri: string | null,
    shareUri?: string,
): Promise<void> =>
    native ? native.updateFile(id, index, uri, shareUri ?? null) : Promise.resolve();

export const presentFile: NativeMediaViewerModule["presentFile"] = (uri, name, sourceId, id) =>
    native ? native.presentFile(uri, name, sourceId, id) : Promise.resolve();

export const presentVideo: NativeMediaViewerModule["presentVideo"] = (uri, name, sourceId, id) =>
    native ? native.presentVideo(uri, name, sourceId, id) : Promise.resolve();

export const dismissFile: NativeMediaViewerModule["dismissFile"] = (id) =>
    native ? native.dismissFile(id) : Promise.resolve();

export const isFilePreviewFinished: NativeMediaViewerModule["isFilePreviewFinished"] = (id) =>
    native ? native.isFilePreviewFinished(id) : true;

export const shareFileFromSource: NativeMediaViewerModule["shareFileFromSource"] = (
    uri,
    name,
    sourceId,
) => (native ? native.shareFileFromSource(uri, name, sourceId) : unavailable());

export const saveToMediaLibrary: NativeMediaViewerModule["saveToMediaLibrary"] = (
    uri,
    mimeType,
    name,
) => (native ? native.saveToMediaLibrary(uri, mimeType, name) : unavailable());

/**
 * Registers its first child as the thumbnail viewers open from (pass `collapsableChildren={false}`
 * so React Native keeps that child view). A plain `View` without the native module.
 */
export const NativePresentationSource: ComponentType<PresentationSourceProps> = native
    ? requireNativeView<PresentationSourceProps>("TaskflowMediaViewer", "PresentationSource")
    : View;
