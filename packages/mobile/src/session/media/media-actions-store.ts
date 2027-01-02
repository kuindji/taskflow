/**
 * The app's media actions, wired to the media file cache, the native viewer module and the
 * clipboard. The logic lives in `media-actions.ts`.
 */
import { setStringAsync } from "expo-clipboard";

import { mediaFileCache } from "../../native/media-file-store";
import { saveToMediaLibrary, shareFileFromSource } from "../../native/media-viewer";
import { createMediaActions } from "./media-actions";
import { registerMediaActionsReset } from "./media-reset";

let instance: ReturnType<typeof createMediaActions> | null = null;

/** The long-press actions of chat media (one instance: it remembers items found too large). */
export function mediaActions(): ReturnType<typeof createMediaActions> {
    if (!instance) {
        instance = createMediaActions({
            localOriginalFor: (request) => mediaFileCache().localOriginalFor(request),
            saveToMediaLibrary,
            shareFileFromSource,
            copyText: setStringAsync,
        });
        registerMediaActionsReset(() => instance?.reset());
    }
    return instance;
}
