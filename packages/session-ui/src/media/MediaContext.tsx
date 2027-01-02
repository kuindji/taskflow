import {
    useCallback,
    useEffect,
    useLayoutEffect,
    useMemo,
    useRef,
    useState,
    type ReactNode,
} from "react";
import type { SdkSessionMedia, SdkTransport } from "../types";
import {
    SessionMediaContext,
    type MediaHostCallbacks,
    type MediaViewerOptions,
    type SessionMedia,
} from "./media-context";
import type { MediaItem } from "./media-items";
import type { MediaUrlCache } from "./media-url-cache";
import { acquireMediaUrlCache } from "./shared-media-cache";
import { MediaLightbox } from "./MediaLightbox";

interface ViewerState extends MediaViewerOptions {
    items: MediaItem[];
    index: number;
    /** A new opening remounts the viewer. */
    id: number;
}

interface HeldCache {
    cache: MediaUrlCache;
    transport: SdkTransport;
    origin: string;
    readSupported: boolean;
}

interface SdkMediaProviderProps {
    sessionId: string;
    transport: SdkTransport;
    /** Absent: the host knows nothing about media; minted media shows as unavailable. */
    media: SdkSessionMedia | undefined;
    /** Overrides the built-in lightbox (tests, hosts with their own viewer). */
    openViewer?: SessionMedia["openViewer"];
    /** Open in editor and Save in the media actions (each hidden when absent), opening web URLs and chats. */
    host?: MediaHostCallbacks;
    children: ReactNode;
}

/**
 * Holds the shared media URL cache for `(transport, origin, readSupported)`; a change of any of
 * them (a reattach at a new port, an old backend upgraded) releases it and takes another. The
 * last provider to release a cache disposes it.
 */
export function SdkMediaProvider({
    sessionId,
    transport,
    media,
    openViewer: openViewerOverride,
    host,
    children,
}: SdkMediaProviderProps) {
    const origin = media?.origin ?? "";
    const readSupported = media?.readSupported ?? false;
    const attachmentsSupported = media?.attachmentsSupported ?? false;
    const htmlRenderSupported = media?.htmlRenderSupported ?? false;
    const [held, setHeld] = useState<HeldCache | null>(null);

    // An effect, not a memo: the cache subscribes to the transport, and StrictMode's second
    // mount must get a live cache, not the one its first cleanup released.
    useEffect(() => {
        const { cache: next, release } = acquireMediaUrlCache(transport, origin, readSupported);
        const entry: HeldCache = { cache: next, transport, origin, readSupported };
        setHeld(entry);
        return () => {
            release();
            setHeld((current) => (current === entry ? null : current));
        };
    }, [transport, origin, readSupported]);

    // Until the effect swaps it, a held cache for other props (a reattach) is not shown.
    const cache =
        held &&
        held.transport === transport &&
        held.origin === origin &&
        held.readSupported === readSupported
            ? held.cache
            : null;

    const [viewer, setViewer] = useState<ViewerState | null>(null);
    const [viewerSessionId, setViewerSessionId] = useState(sessionId);
    if (viewerSessionId !== sessionId) {
        setViewerSessionId(sessionId);
        if (viewer !== null) setViewer(null);
    }
    const openLightbox = useCallback<SessionMedia["openViewer"]>((items, index, opts) => {
        setViewer((current) => ({
            items,
            index,
            fragment: opts?.fragment,
            id: (current?.id ?? 0) + 1,
        }));
    }, []);
    const closeLightbox = useCallback(() => setViewer(null), []);
    const closeViewer = useCallback<SessionMedia["closeViewer"]>((items) => {
        setViewer((current) => (current?.items === items ? null : current));
    }, []);
    const openViewer = openViewerOverride ?? openLightbox;

    const viewerOpen = viewer !== null && !openViewerOverride;
    const viewerOpenRef = useRef(viewerOpen);
    useLayoutEffect(() => {
        viewerOpenRef.current = viewerOpen;
    }, [viewerOpen]);
    const isViewerOpen = useCallback(() => viewerOpenRef.current, []);
    const onOpenFile = host?.onOpenFile;
    const findFile = host?.findFile;
    const onOpenFolder = host?.onOpenFolder;
    const onDownloadMedia = host?.onDownloadMedia;
    const onOpenUrl = host?.onOpenUrl;
    const onOpenExternalUrl = host?.onOpenExternalUrl;
    const chatOpener = host?.chatOpener;
    const value = useMemo<SessionMedia>(
        () => ({
            sessionId,
            cache,
            attachmentsSupported,
            htmlRenderSupported,
            isViewerOpen,
            openViewer,
            closeViewer,
            host: {
                onOpenFile,
                findFile,
                onOpenFolder,
                onDownloadMedia,
                onOpenUrl,
                onOpenExternalUrl,
                chatOpener,
            },
        }),
        [
            cache,
            sessionId,
            attachmentsSupported,
            htmlRenderSupported,
            isViewerOpen,
            openViewer,
            closeViewer,
            onOpenFile,
            findFile,
            onOpenFolder,
            onDownloadMedia,
            onOpenUrl,
            onOpenExternalUrl,
            chatOpener,
        ],
    );
    return (
        <SessionMediaContext.Provider value={value}>
            {children}
            {viewer && !openViewerOverride ? (
                <MediaLightbox
                    key={viewer.id}
                    items={viewer.items}
                    index={viewer.index}
                    fragment={viewer.fragment}
                    onClose={closeLightbox}
                />
            ) : null}
        </SessionMediaContext.Provider>
    );
}
