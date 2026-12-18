// Ported from t3code (MIT): apps/mobile/src/lib/composerImageFit.ts at 9fee7d719e (`renderPhotoLoop`:
// manipulate, resize, render, then save as JPEG or PNG, releasing the native image refs).
import { ATTACHMENT_JPEG_QUALITY } from "@taskflow/session-ui/core";
import { File } from "expo-file-system";
import { ImageManipulator, SaveFormat } from "expo-image-manipulator";

import type { ComposerImageDeps } from "../lib/composer-images";

/** `prepareComposerImage`'s native side: expo-image-manipulator and expo-file-system. */
export const composerImageDeps: ComposerImageDeps = {
    async render(uri, size, format) {
        const context = ImageManipulator.manipulate(uri);
        if (size !== null) context.resize(size);
        const image = await context.renderAsync();
        try {
            const saved = await image.saveAsync({
                format: format === "png" ? SaveFormat.PNG : SaveFormat.JPEG,
                compress: format === "png" ? undefined : ATTACHMENT_JPEG_QUALITY,
            });
            return { uri: saved.uri, width: saved.width, height: saved.height };
        } finally {
            image.release();
            context.release();
        }
    },
    fileSize(uri) {
        try {
            return new File(uri).size;
        } catch {
            return 0;
        }
    },
};
