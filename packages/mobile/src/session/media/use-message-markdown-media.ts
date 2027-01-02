import {
    galleryAt,
    messageMediaItems,
    useSessionMedia,
    type MediaItem,
    type SessionMedia,
} from "@taskflow/session-ui/core";
import {
    useCallback,
    useEffect,
    useLayoutEffect,
    useMemo,
    useRef,
    useState,
    useSyncExternalStore,
} from "react";
import type { SdkAssistantMessageItem } from "@taskflow/shared";
import { Linking } from "react-native";
import type {
    ImagePressEvent,
    LinkPressEvent,
    MarkdownImageOccurrence,
    MarkdownImageSource,
} from "react-native-enriched-markdown";

import { createKeyedLeases } from "../../lib/keyed-leases";
import { markdownImageItem } from "../../lib/markdown-image-source";
import {
    nextRendererKey,
    readyRevisions,
    rendererOwnsImage,
    routeImagePress,
    routeLinkPress,
    type MediaPressRoute,
} from "../../lib/markdown-media-route";
import { mediaFileCache } from "../../native/media-file-store";
import { useMobileMedia } from "./mobile-media";

interface MessageMediaWiring {
    /**
     * Remounts the renderer so native images resolve again: on a new socket, when the URL cache
     * appears, or when a file it showed changed revision (never for an item first becoming ready).
     */
    rendererKey: string;
    messageMedia: { openItem(item: MediaItem): void };
    resolveImageSource: (image: MarkdownImageOccurrence) => Promise<MarkdownImageSource>;
    onImagePress: (event: ImagePressEvent) => void;
    onLinkPress: (event: LinkPressEvent) => void;
    /** The audio link the sheet plays, null while it is closed. */
    audioItem: MediaItem | null;
    closeAudio: () => void;
}

const noSubscription = () => () => {};
const NO_NATIVE_SOURCE: MarkdownImageSource = { uri: "" };
const EMPTY_ITEMS: MediaItem[] = [];

function resourceKeys(items: readonly MediaItem[]): string {
    if (items.length === 0) return "";
    let result = "";
    for (const item of items) {
        if (item.source.kind === "resource") {
            result = result ? `${result}\n${item.key}` : item.key;
        }
    }
    return result;
}

/**
 * The media of one Markdown message (and its generated images, which follow the text in its
 * gallery): its ordered items, retained in the session's URL cache while mounted; native images
 * resolved to leased local thumbnails (never the Markdown URL); image and link taps routed to
 * this message's gallery, the audio sheet or the browser.
 */
export function useMessageMarkdownMedia(
    markdown: string,
    generatedImages?: SdkAssistantMessageItem["generatedImages"],
): MessageMediaWiring {
    const media = useSessionMedia();
    const { generation } = useMobileMedia();
    const sessionId = media?.sessionId ?? "";
    const cache = media?.cache ?? null;
    const mayHaveMedia =
        (generatedImages !== undefined && generatedImages.length > 0) || markdown.includes("![");
    const items = useMemo(
        () => (mayHaveMedia ? messageMediaItems({ markdown, generatedImages }) : EMPTY_ITEMS),
        [mayHaveMedia, markdown, generatedImages],
    );

    // Keyed by the resource keys, not the array: streaming chunks don't re-retain.
    const keys = resourceKeys(items);
    const [resources, setResources] = useState({ keys, items });
    if (resources.keys !== keys) setResources({ keys, items });
    const hasResources = resources.keys.length > 0;

    useEffect(() => {
        if (!cache || !hasResources) return undefined;
        const releases = resources.items.flatMap((item) =>
            item.source.kind === "resource" ? [cache.retain(sessionId, item.source.resource)] : [],
        );
        return () => releases.forEach((release) => release());
    }, [cache, hasResources, sessionId, resources]);

    // The snapshot is a string, so a re-signed URL of the same revision renders nothing.
    const readDigest = useCallback(
        () =>
            cache && hasResources
                ? JSON.stringify(
                      readyRevisions(resources.items, (resource) => cache.get(sessionId, resource)),
                  )
                : "[]",
        [cache, hasResources, sessionId, resources],
    );
    const digest = useSyncExternalStore(
        cache && hasResources ? cache.subscribe : noSubscription,
        readDigest,
        readDigest,
    );
    const ready = useMemo(
        () =>
            cache && digest !== "[]"
                ? readyRevisions(resources.items, (resource) => cache.get(sessionId, resource))
                : [],
        [cache, sessionId, resources, digest],
    );
    const keyInput = { generation, hasCache: cache !== null, ready };
    const [keyState, setKeyState] = useState(() => nextRendererKey(null, keyInput));
    const nextKey = nextRendererKey(keyState, keyInput);
    if (nextKey !== keyState) setKeyState(nextKey);
    const rendererKey = nextKey.key;

    // The renderer's callbacks are stable; they read the latest media and items from here.
    const latest = useRef<{ media: SessionMedia | null; items: MediaItem[] }>({ media, items });
    useLayoutEffect(() => {
        latest.current = { media, items };
    });

    // Native thumbnails stay leased while the renderer instance that asked for them is mounted:
    // a new key (or unmount) lets go of the old instance's, and its late answers are dropped.
    // A layout effect: it runs in the commit that mounts the new renderer, before any answer.
    const [leases] = useState(createKeyedLeases);
    useLayoutEffect(() => {
        leases.setKey(rendererKey);
        return () => leases.setKey(null);
    }, [leases, rendererKey]);

    const resolveImageSource = useCallback(
        async (image: MarkdownImageOccurrence): Promise<MarkdownImageSource> => {
            // An empty `uri` keeps the placeholder without the renderer's error log; `undefined`
            // would make it fetch the Markdown URL itself.
            if (rendererOwnsImage(image.placement)) return NO_NATIVE_SOURCE;
            const current = latest.current.media;
            const item = markdownImageItem(image.url);
            if (!current || !item || item.kind !== "image" || item.isSvg) return NO_NATIVE_SOURCE;
            let thumbnail: { uri: string; release: () => void };
            try {
                thumbnail = await mediaFileCache().localThumbnailFor({
                    sessionId: current.sessionId,
                    item,
                    cache: current.cache,
                });
            } catch {
                return NO_NATIVE_SOURCE;
            }
            // Superseded (or the same file already held): released at once.
            leases.hold(rendererKey, thumbnail.uri, thumbnail.release);
            return { uri: thumbnail.uri };
        },
        [leases, rendererKey],
    );

    const [audioItem, setAudioItem] = useState<MediaItem | null>(null);
    const follow = useCallback((route: MediaPressRoute | null) => {
        if (!route) return;
        switch (route.kind) {
            case "viewer":
                latest.current.media?.openViewer(
                    route.items,
                    route.index,
                    route.fragment ? { fragment: route.fragment } : undefined,
                );
                return;
            case "audio":
                setAudioItem(route.item);
                return;
            case "file":
                latest.current.media?.host.onOpenFile?.(route.path, route.line);
                return;
            case "web":
                Linking.openURL(route.url).catch(() => {});
                return;
        }
    }, []);

    const messageMedia = useMemo(
        () => ({
            openItem: (item: MediaItem) => {
                const { items: current, media: session } = latest.current;
                const gallery = galleryAt(current, item);
                session?.openViewer(gallery.items, gallery.index);
            },
        }),
        [],
    );
    const onImagePress = useCallback(
        (event: ImagePressEvent) => follow(routeImagePress(latest.current.items, event.url)),
        [follow],
    );
    // The renderer opens nothing itself: every link tap (text, tables, quotes) arrives here.
    const onLinkPress = useCallback(
        (event: LinkPressEvent) => follow(routeLinkPress(latest.current.items, event.url)),
        [follow],
    );
    const closeAudio = useCallback(() => setAudioItem(null), []);

    return {
        rendererKey,
        messageMedia,
        resolveImageSource,
        onImagePress,
        onLinkPress,
        audioItem,
        closeAudio,
    };
}
