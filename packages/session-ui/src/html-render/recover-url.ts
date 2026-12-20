import type { SdkMediaResource } from "@taskflow/shared";
import type { MediaUrlCache } from "../media/media-url-cache";
export interface FrozenHtmlRenderUrl {
    url: string;
    expiresAt: number;
    attempt: number;
}
/** A same-bucket re-mint still needs a client reload, identified by its attempt. */
export async function recoverHtmlRenderUrl(
    cache: MediaUrlCache,
    sessionId: string,
    resource: SdkMediaResource,
    current: FrozenHtmlRenderUrl | null,
): Promise<FrozenHtmlRenderUrl> {
    const next = await cache.mintFresh(sessionId, resource);
    if (current === null) return { url: next.url, expiresAt: next.expiresAt, attempt: 0 };
    if (next.url !== current.url)
        return { url: next.url, expiresAt: next.expiresAt, attempt: current.attempt };
    return { ...current, expiresAt: next.expiresAt, attempt: current.attempt + 1 };
}
