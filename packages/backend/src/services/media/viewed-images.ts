import {
    fileMediaMimeType,
    isSendableImageMime,
    MEDIA_LIMITS,
    sniffImageMime,
} from "@taskflow/shared";
import { createHash } from "crypto";
import { lstatSync, read } from "fs";
import { realpath } from "fs/promises";
import { isAbsolute } from "path";
import { promisify } from "util";
import { MediaError, requestedFilePath, type MediaAccessDeps } from "./media-access";
import { IMAGE_EXTENSIONS, type MediaStore } from "./media-store";
import { isForbidden, openMediaFile, type OpenedMedia } from "./open-media-file";
import { removeStoredFile, writeStoredBytes } from "./stored-bytes";

const readFd = promisify(read);

interface ViewedImagesDeps {
    store: MediaStore;
    forbiddenRoots: string[];
    sessionContext: MediaAccessDeps["sessionContext"];
}

export interface ViewedImages {
    /**
     * Copies an image the agent has just read into the session's store, in place of the copy from
     * an earlier read of the same path. Anything that can't be kept (not a raster image, gone
     * already, too large, off limits, over budget) is skipped.
     */
    keep(sessionId: string, path: string): Promise<void>;
    /** `MediaAccessDeps.viewedImage`: the kept copy of an absolute path, if any. */
    lookup: NonNullable<MediaAccessDeps["viewedImage"]>;
}

function storedStem(absolutePath: string): string {
    return `view-${createHash("sha256").update(absolutePath).digest("hex").slice(0, 32)}`;
}

async function readAll(media: OpenedMedia): Promise<Buffer> {
    const buffer = Buffer.alloc(media.size);
    let filled = 0;
    while (filled < buffer.length) {
        const { bytesRead } = await readFd(
            media.fd,
            buffer,
            filled,
            buffer.length - filled,
            filled,
        );
        if (bytesRead === 0) break;
        filled += bytesRead;
    }
    return buffer.subarray(0, filled);
}

/**
 * The chat shows the images an agent viewed from their own files, and agents clean up their
 * screenshots. A copy per path keeps them visible for as long as the chat is.
 */
export function createViewedImages(deps: ViewedImagesDeps): ViewedImages {
    const { store } = deps;

    /** The stored files of a path (one, unless a delete failed) with their sizes. */
    const storedFiles = (sessionId: string, stem: string) =>
        Object.entries(IMAGE_EXTENSIONS).flatMap(([mimeType, extension]) => {
            const name = `${stem}.${extension}`;
            const file = store.path(sessionId, "tool", name);
            const info = lstatSync(file, { throwIfNoEntry: false });
            return info?.isFile() ? [{ name, file, mimeType, size: info.size }] : [];
        });

    const resolvePath = async (sessionId: string, path: string): Promise<string | null> => {
        const cwd = isAbsolute(path) ? null : ((await deps.sessionContext(sessionId))?.cwd ?? null);
        try {
            return requestedFilePath(path, cwd);
        } catch (error) {
            if (error instanceof MediaError) return null;
            throw error;
        }
    };

    const readImage = async (path: string): Promise<Buffer | null> => {
        const canonical = await realpath(path).catch(() => null);
        if (canonical === null || (await isForbidden(canonical, deps.forbiddenRoots))) return null;
        const media = await openMediaFile(canonical, { canonical }, deps.forbiddenRoots);
        if (media === null) return null;
        try {
            return media.size > MEDIA_LIMITS.maxImageBytes ? null : await readAll(media);
        } finally {
            await media.close();
        }
    };

    return {
        async keep(sessionId, path) {
            const namedMime = fileMediaMimeType(path);
            if (namedMime === null || !isSendableImageMime(namedMime)) return;
            const requested = await resolvePath(sessionId, path);
            const bytes = requested && (await readImage(requested));
            if (!requested || !bytes) return;
            const mimeType = sniffImageMime(bytes);
            if (mimeType === null) return;

            // No await from here on, so two reads of one path can't interleave.
            const stem = storedStem(requested);
            const extension = IMAGE_EXTENSIONS[mimeType];
            const previous = storedFiles(sessionId, stem);
            const isStored = writeStoredBytes(store, sessionId, "tool", stem, extension, bytes);
            for (const { name, file, size } of previous) {
                const isReplaced = name === `${stem}.${extension}`;
                if (isStored && !isReplaced) removeStoredFile(file);
                // A failed write can take the file it was replacing with it.
                if ((isStored && isReplaced) || !lstatSync(file, { throwIfNoEntry: false })) {
                    store.releaseCommitted(sessionId, size);
                }
            }
        },

        async lookup(sessionId, absolutePath) {
            const [stored] = storedFiles(sessionId, storedStem(absolutePath));
            return stored ? { name: stored.name, mimeType: stored.mimeType } : null;
        },
    };
}
