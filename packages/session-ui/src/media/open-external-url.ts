import type { MediaHostCallbacks } from "./media-context";

/** Opens a web URL through the host, or in a new tab without an opener. */
export function openExternalUrl(host: MediaHostCallbacks, url: string): void {
    if (host.onOpenExternalUrl) host.onOpenExternalUrl(url);
    else window.open(url, "_blank", "noopener,noreferrer");
}
