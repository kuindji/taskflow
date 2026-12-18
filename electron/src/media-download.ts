import type { AttachedBackend } from "./attached-backends";

/** `/api/media/<token>/<name>`: a minted read URL; `upload/<token>` is the upload route. */
const MEDIA_READ_PATH = /^\/api\/media\/(?!upload\/)[^/]+\/[^/]+$/;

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
        MEDIA_READ_PATH.test(url.pathname) &&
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
