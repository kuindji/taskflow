import {
    createContext,
    useCallback,
    useContext,
    useEffect,
    useState,
    useSyncExternalStore,
} from "react";
import { mediaResourceKey, type SdkMediaResource } from "@taskflow/shared";
import type { SdkSessionHostCallbacks } from "../types";
import type { MediaItem } from "./media-items";
import type { MediaUrlCache, MediaUrlState } from "./media-url-cache";

export interface SessionMedia {
    sessionId: string;
    /** Null until the provider's effect creates it. */
    cache: MediaUrlCache | null;
    /** The backend takes image uploads with prompts. */
    attachmentsSupported: boolean;
    /**
     * Opens the media viewer on `items[index]`. `fragment` (a link's `#t=…` or an SVG's `#…`,
     * with its `#`) is appended to that item's URL.
     */
    openViewer(items: MediaItem[], index: number, opts?: MediaViewerOptions): void;
    /**
     * Closes the viewer if it still shows the `items` array passed to `openViewer` (the same
     * array), e.g. before the URLs those items hold are revoked.
     */
    closeViewer(items: MediaItem[]): void;
    /** The host's callbacks the media actions use; absent ones hide their actions. */
    host: MediaHostCallbacks;
}

export type MediaHostCallbacks = Pick<
    SdkSessionHostCallbacks,
    "onOpenFile" | "onDownloadMedia" | "onOpenExternalUrl"
>;

export interface MediaViewerOptions {
    fragment?: string;
}

export const SessionMediaContext = createContext<SessionMedia | null>(null);

const UNSUPPORTED: MediaUrlState = { status: "unavailable", url: null, reason: "unsupported" };
const LOADING: MediaUrlState = { status: "loading", url: null };
const noSubscription = () => () => {};

/** Opens a web URL through the host, or in a new tab without an opener. */
export function openExternalUrl(host: MediaHostCallbacks, url: string): void {
    if (host.onOpenExternalUrl) host.onOpenExternalUrl(url);
    else window.open(url, "_blank", "noopener,noreferrer");
}

/** The chat's media; null outside a provider. */
export function useSessionMedia(): SessionMedia | null {
    return useContext(SessionMediaContext);
}

/**
 * A minted resource's URL, kept fresh while the caller is mounted. Null for a null resource;
 * "unsupported" outside a provider.
 */
export function useMediaUrl(resource: SdkMediaResource | null): MediaUrlState | null {
    const media = useSessionMedia();
    const cache = media?.cache ?? null;
    const outsideProvider = media === null;
    const sessionId = media?.sessionId ?? "";
    const key = resource ? mediaResourceKey(sessionId, resource) : null;
    // The resource object changes identity every render; its key does not.
    const [stableResource, setStableResource] = useState(resource);
    const [stableKey, setStableKey] = useState(key);
    if (stableKey !== key) {
        setStableKey(key);
        setStableResource(resource);
    }

    useEffect(() => {
        if (!cache || !stableResource) return undefined;
        return cache.retain(sessionId, stableResource);
    }, [cache, sessionId, stableResource]);

    const subscribe = cache ? cache.subscribe : noSubscription;
    const read = useCallback((): MediaUrlState | null => {
        if (!stableResource) return null;
        if (!cache) return outsideProvider ? UNSUPPORTED : LOADING;
        return cache.get(sessionId, stableResource);
    }, [cache, sessionId, stableResource, outsideProvider]);
    return useSyncExternalStore(subscribe, read, read);
}
