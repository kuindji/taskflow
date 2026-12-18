// Ported from t3code (MIT): apps/web/src/lib/imageCompression.ts at 9fee7d719e (shrink the long side to the edge cap before encoding; a JPEG gets a white matte because it has no alpha).
import { MEDIA_LIMITS, isSendableImageMime } from "@taskflow/shared";

const MAX_LONG_SIDE = 2048;
const JPEG_QUALITY = 0.9;

type OutputMime = "image/png" | "image/jpeg";

interface RenderedImage {
    /** Whether any drawn pixel is translucent. */
    hasAlpha(): boolean;
    encode(mimeType: OutputMime, quality?: number): Promise<Blob | null>;
}

interface DecodedImage {
    width: number;
    height: number;
    /** Draws the image at `width`×`height`; null when there is no canvas to draw on. */
    render(width: number, height: number): RenderedImage | null;
    close(): void;
}

/** Decodes an image file; null when the browser can't. */
export type DecodeImage = (file: Blob) => Promise<DecodedImage | null>;

/** The size an image is drawn at: the long side at most 2048 px, never upscaled. */
export function downscaledSize(width: number, height: number): { width: number; height: number } {
    const scale = Math.min(1, MAX_LONG_SIDE / Math.max(width, height));
    return {
        width: Math.max(1, Math.round(width * scale)),
        height: Math.max(1, Math.round(height * scale)),
    };
}

function renamed(name: string, mimeType: OutputMime): string {
    const extension = mimeType === "image/png" ? ".png" : ".jpg";
    const dot = name.lastIndexOf(".");
    const base = dot > 0 ? name.slice(0, dot) : name || "image";
    return base + extension;
}

const decodeWithCanvas: DecodeImage = async (file) => {
    if (typeof createImageBitmap !== "function") return null;
    let bitmap: ImageBitmap;
    try {
        bitmap = await createImageBitmap(file);
    } catch {
        return null;
    }
    return {
        width: bitmap.width,
        height: bitmap.height,
        render(width, height) {
            const canvas = document.createElement("canvas");
            canvas.width = width;
            canvas.height = height;
            const context = canvas.getContext("2d");
            if (!context) return null;
            context.drawImage(bitmap, 0, 0, width, height);
            return {
                hasAlpha() {
                    const { data } = context.getImageData(0, 0, width, height);
                    for (let i = 3; i < data.length; i += 4) {
                        if (data[i] !== 255) return true;
                    }
                    return false;
                },
                encode(mimeType, quality) {
                    if (mimeType === "image/jpeg") {
                        context.globalCompositeOperation = "destination-over";
                        context.fillStyle = "#ffffff";
                        context.fillRect(0, 0, width, height);
                    }
                    return new Promise((resolve) => canvas.toBlob(resolve, mimeType, quality));
                },
            };
        },
        close() {
            bitmap.close();
        },
    };
};

/**
 * An image over the attachment limit, redrawn with its long side at most 2048 px: JPEG at 0.9,
 * or PNG when it is a PNG with transparency. Anything else, or an image that can't be redrawn,
 * comes back unchanged (the drafts' validation then reports it).
 */
export async function prepareAttachmentImage(
    file: File,
    decode: DecodeImage = decodeWithCanvas,
): Promise<File> {
    if (file.size <= MEDIA_LIMITS.maxAttachmentBytes || !isSendableImageMime(file.type)) {
        return file;
    }
    const image = await decode(file);
    if (!image) return file;
    try {
        const size = downscaledSize(image.width, image.height);
        const rendered = image.render(size.width, size.height);
        if (!rendered) return file;
        const mimeType: OutputMime =
            file.type === "image/png" && rendered.hasAlpha() ? "image/png" : "image/jpeg";
        const blob = await rendered.encode(
            mimeType,
            mimeType === "image/jpeg" ? JPEG_QUALITY : undefined,
        );
        if (!blob) return file;
        return new File([blob], renamed(file.name, mimeType), { type: mimeType });
    } finally {
        image.close();
    }
}
