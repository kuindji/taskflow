/**
 * The app-wide local file holds, wired to expo-file-system. The logic lives in
 * `local-file-holds.ts`.
 */
import { File } from "expo-file-system";

import { createLocalFileHolds, type LocalFileHolds } from "./local-file-holds";

/** Deletes a file on the phone; a missing or unreachable one is ignored. */
export function deleteLocalFile(uri: string): void {
    try {
        const file = new File(uri);
        if (file.exists) file.delete();
    } catch {
        // Already gone or unreachable: nothing to free.
    }
}

let instance: LocalFileHolds | null = null;

/** Drafts `discard` their files; the viewer, Share and Save `hold` them while they read. */
export function localFileHolds(): LocalFileHolds {
    instance ??= createLocalFileHolds({ deleteFile: deleteLocalFile });
    return instance;
}
