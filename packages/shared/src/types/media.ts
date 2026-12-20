/** Something in a chat a client wants to display. The backend turns it into a signed URL. */
export type SdkMediaResource =
    /** Absolute, or relative to the session cwd (`SessionRef.cwd`). */
    | { kind: "file"; path: string }
    | { kind: "tool-output"; itemId: string; index: number }
    | { kind: "attachment"; attachmentId: string }
    | { kind: "html-render"; renderId: string };

export interface MediaUrlCreatePayload {
    sessionId: string;
    resource: SdkMediaResource;
    download?: boolean;
}

export interface MediaUrlCreateResponse {
    /** Relative: `/api/media/<token>/<encoded display name>`. */
    url: string;
    /** ISO time. */
    expiresAt: string;
    /** For files: `${dev}:${ino}:${size}:${mtimeMs}`, a stable cache key. */
    revision?: string;
    width?: number;
    height?: number;
}

export interface AttachmentUploadCreatePayload {
    sessionId: string;
    name: string;
    mimeType: string;
    sizeBytes: number;
}

export interface AttachmentUploadCreateResponse {
    attachmentId: string;
    /** The URL to POST the bytes to. */
    url: string;
    expiresAt: string;
}

export interface SdkImageAttachment {
    id: string;
    name: string;
    mimeType: string;
    sizeBytes: number;
    width?: number;
    height?: number;
}

export interface SdkOutputImage {
    index: number;
    mimeType: string;
    sizeBytes: number;
}

/** A stable cache key for one resource of one session. */
export function mediaResourceKey(sessionId: string, resource: SdkMediaResource): string {
    switch (resource.kind) {
        case "html-render":
            return JSON.stringify([sessionId, resource.kind, resource.renderId]);
        case "file":
            return JSON.stringify([sessionId, resource.kind, resource.path]);
        case "tool-output":
            return JSON.stringify([sessionId, resource.kind, resource.itemId, resource.index]);
        case "attachment":
            return JSON.stringify([sessionId, resource.kind, resource.attachmentId]);
    }
}
