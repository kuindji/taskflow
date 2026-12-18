// Ported from t3code (MIT): apps/mobile/src/lib/composerImages.ts and composerImageFit.ts at
// 9fee7d719e (a type agents can't take, such as HEIC, is redrawn as JPEG; an image over the byte
// limit is redrawn smaller, a PNG as PNG unless that is still too large).
import { attachmentFileName, downscaledSize } from "@taskflow/session-ui/core";
import {
    MEDIA_LIMITS,
    fileMediaMimeType,
    isSendableImageMime,
    mediaMimeType,
    type SENDABLE_IMAGE_MIME_TYPES,
} from "@taskflow/shared";

type SendableImageMime = (typeof SENDABLE_IMAGE_MIME_TYPES)[number];

/** What the image picker returned for one asset. */
interface PickedImage {
    uri: string;
    width: number;
    height: number;
    fileName?: string | null;
    mimeType?: string;
    fileSize?: number;
}

interface RenderedImage {
    uri: string;
    width: number;
    height: number;
}

interface Candidate extends RenderedImage {
    mimeType: SendableImageMime;
    name: string;
    sizeBytes: number;
}

export interface ComposerImageDeps {
    /**
     * Draws the image at `uri` at `size` (null: its own size) into a new file, JPEG at
     * `ATTACHMENT_JPEG_QUALITY` or PNG.
     */
    render(
        uri: string,
        size: { width: number; height: number } | null,
        format: "jpeg" | "png",
    ): Promise<RenderedImage>;
    /** Byte size of an existing file. */
    fileSize(uri: string): number;
}

/**
 * A picked image ready for the drafts. `temporaries` are the other files made here (renders that
 * came out too large), for the caller to discard with the draft; the picked file is never among
 * them.
 */
type PreparedImage = {
    uri: string;
    name: string;
    mimeType: SendableImageMime;
    sizeBytes: number;
    temporaries: string[];
};

function basename(uri: string): string {
    return (uri.split(/[?#]/, 1)[0] ?? "").split("/").at(-1) ?? "";
}

/** The image the composer attaches for a picked one: a sendable type within the size limit. */
export async function prepareComposerImage(
    picked: PickedImage,
    deps: ComposerImageDeps,
): Promise<PreparedImage | { error: string; temporaries: string[] }> {
    const temporaries: string[] = [];
    const fileName = picked.fileName || null;
    const pickedMime =
        picked.mimeType?.toLowerCase() ??
        (fileName !== null ? fileMediaMimeType(fileName) : mediaMimeType(picked.uri));
    const pickedName = fileName ?? (basename(picked.uri) || "image");

    /** Redraws the picked file itself, never an earlier render, so a JPEG is encoded once. */
    const render = async (
        size: { width: number; height: number } | null,
        format: "jpeg" | "png",
    ): Promise<Candidate> => {
        const rendered = await deps.render(picked.uri, size, format);
        temporaries.push(rendered.uri);
        const mimeType = format === "png" ? "image/png" : "image/jpeg";
        return {
            ...rendered,
            mimeType,
            name: attachmentFileName(pickedName, mimeType),
            sizeBytes: deps.fileSize(rendered.uri),
        };
    };
    const tooLarge = (candidate: Candidate) =>
        candidate.sizeBytes > MEDIA_LIMITS.maxAttachmentBytes;

    const sendableMime = pickedMime !== null && isSendableImageMime(pickedMime) ? pickedMime : null;
    const pickedBytes = picked.fileSize ?? deps.fileSize(picked.uri);
    const size = downscaledSize(picked.width, picked.height);

    let image: Candidate;
    try {
        if (pickedBytes > MEDIA_LIMITS.maxAttachmentBytes) {
            // Decided on the pick: an oversized one is drawn small even when converting it.
            image = await render(size, sendableMime === "image/png" ? "png" : "jpeg");
        } else if (sendableMime !== null) {
            image = {
                uri: picked.uri,
                width: picked.width,
                height: picked.height,
                mimeType: sendableMime,
                name: pickedName,
                sizeBytes: pickedBytes,
            };
        } else {
            image = await render(null, "jpeg");
            if (tooLarge(image)) image = await render(size, "jpeg");
        }
        if (tooLarge(image) && image.mimeType === "image/png") {
            image = await render(size, "jpeg");
        }
    } catch {
        // The renders made so far go back to the caller to discard.
        return { error: `Couldn't read ${pickedName}`, temporaries };
    }

    if (tooLarge(image)) return { error: "Images must be 3.75 MB or smaller", temporaries };
    const { uri, name, mimeType, sizeBytes } = image;
    return {
        uri,
        name,
        mimeType,
        sizeBytes,
        temporaries: temporaries.filter((temporary) => temporary !== uri),
    };
}
