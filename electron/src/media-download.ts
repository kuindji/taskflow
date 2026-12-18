import { matchMediaRoute } from "@taskflow/shared";
import type { AttachedBackend } from "./attached-backends";

interface DownloadTarget {
    downloadURL(url: string): void;
}

/** Whether `value` is a minted media read URL on one of the attached backends. */
function isMediaReadUrl(value: string, attached: AttachedBackend[]): boolean {
    let url: URL;
    try {
        url = new URL(value);
    } catch {
        return false;
    }
    return (
        (url.protocol === "http:" || url.protocol === "https:") &&
        url.username === "" &&
        url.password === "" &&
        // The backend's own matcher: the same token shape and name decoding it serves.
        matchMediaRoute("GET", url.pathname)?.kind === "read" &&
        attached.some((entry) => new URL(entry.origin).origin === url.origin)
    );
}

/**
 * Starts a streaming download of a chat media URL in `target` (the renderer that asked): only a
 * read URL on an attached backend, which answers it as an attachment.
 */
function downloadMediaUrl(
    value: unknown,
    attached: AttachedBackend[],
    target: DownloadTarget,
): boolean {
    if (typeof value !== "string" || !isMediaReadUrl(value, attached)) return false;
    target.downloadURL(value);
    return true;
}

export { downloadMediaUrl };
