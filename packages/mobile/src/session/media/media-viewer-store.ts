/**
 * The app's full-screen media viewer, wired to the native module, the media file cache and the
 * SVG rasteriser. The logic lives in `MediaViewerSession.ts`.
 */
import { Alert } from "react-native";

import { isPresentationSourceMounted } from "../../lib/viewer-items";
import { localFileHolds } from "../../native/local-file-holds-store";
import { mediaFileCache } from "../../native/media-file-store";
import {
    dismissFile,
    isFilePreviewFinished,
    presentFiles,
    presentVideo,
    updateFile,
    watchImagePages,
} from "../../native/media-viewer";
import { mediaErrorText } from "./media-error";
import { createMediaViewerSession, type MediaViewerSession } from "./MediaViewerSession";
import { registerMediaViewerDismiss } from "./media-reset";
import { svgRasteriser } from "./svg-raster-store";

let instance: MediaViewerSession | null = null;

/** One viewer for the app: opening another item replaces the open one. */
export function mediaViewerSession(): MediaViewerSession {
    if (!instance) {
        instance = createMediaViewerSession({
            native: {
                presentFiles,
                updateFile,
                presentVideo,
                dismissFile,
                isFilePreviewFinished,
                watchImagePages,
            },
            localOriginalFor: (request) => mediaFileCache().localOriginalFor(request),
            rasteriseSvg: (svgUri, maxPixel) => svgRasteriser().rasterise(svgUri, maxPixel),
            isSourceMounted: isPresentationSourceMounted,
            holdLocalFile: (uri) => localFileHolds().hold(uri),
            onError: (error) => Alert.alert("Couldn't open media", mediaErrorText(error)),
        });
        registerMediaViewerDismiss(() => instance?.dismiss());
    }
    return instance;
}
