// Ported from t3code (MIT): apps/web/src/lib/imageCompression.ts at 9fee7d719e (the long-side cap
// and the JPEG quality an oversized attachment is redrawn at). DOM-free: mobile shares it.

const MAX_LONG_SIDE = 2048;

/** The quality a redrawn attachment is encoded at as JPEG. */
export const ATTACHMENT_JPEG_QUALITY = 0.9;

/** The size an image is drawn at: the long side at most 2048 px, never upscaled. */
export function downscaledSize(width: number, height: number): { width: number; height: number } {
    const scale = Math.min(1, MAX_LONG_SIDE / Math.max(width, height));
    return {
        width: Math.max(1, Math.round(width * scale)),
        height: Math.max(1, Math.round(height * scale)),
    };
}

/** `name` with the extension of the type it was re-encoded as ("image" when it has no name). */
export function attachmentFileName(name: string, mimeType: "image/png" | "image/jpeg"): string {
    const extension = mimeType === "image/png" ? ".png" : ".jpg";
    const dot = name.lastIndexOf(".");
    const base = dot > 0 ? name.slice(0, dot) : name || "image";
    return base + extension;
}
