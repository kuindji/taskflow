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

import { markdownImageItem } from "../../lib/markdown-image-source";
import {
    mediaRevisionDigest,
    rendererOwnsImage,
    routeImagePress,
    routeLinkPress,
    type MediaPressRoute,
} from "../../lib/markdown-media-route";
import { mediaFileCache } from "../../native/media-file-store";
import { useMobileMedia } from "./mobile-media";

interface MessageMediaWiring {
    /** Remounts the renderer on a new socket or a changed file, so native images resolve again. */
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

function resourceKeys(items: readonly MediaItem[]): string {
    return items
        .filter((item) => item.source.kind === "resource")
        .map((item) => item.key)
        .join("\n");
}

/**
 * The media of one Markdown message (and its generated images, which follow the text in its
 * gallery): its ordered items, retained in the session's URL cache while mounted; native images resolved to pinned local thumbnails (never the Markdown URL);
 * image and link taps routed to this message's gallery, the audio sheet or the browser.
 */
export function useMessageMarkdownMedia(
    markdown: string,
    generatedImages?: SdkAssistantMessageItem["generatedImages"],
): MessageMediaWiring {
    const media = useSessionMedia();
    const { generation } = useMobileMedia();
    const sessionId = media?.sessionId ?? "";
    const cache = media?.cache ?? null;
    const items = useMemo(
        () => messageMediaItems({ markdown, generatedImages }),
        [markdown, generatedImages],
    );

    // Keyed by the resource keys, not the array: streaming chunks don't re-retain.
    const keys = resourceKeys(items);
    const [resources, setResources] = useState({ keys, items });
    if (resources.keys !== keys) setResources({ keys, items });

    useEffect(() => {
        if (!cache) return undefined;
        const releases = resources.items.flatMap((item) =>
            item.source.kind === "resource" ? [cache.retain(sessionId, item.source.resource)] : [],
        );
        return () => releases.forEach((release) => release());
    }, [cache, sessionId, resources]);

    const readDigest = useCallback(
        () =>
            cache
                ? mediaRevisionDigest(resources.items, (resource) => cache.get(sessionId, resource))
                : "",
        [cache, sessionId, resources],
    );
    const digest = useSyncExternalStore(
        cache ? cache.subscribe : noSubscription,
        readDigest,
        readDigest,
    );

    // The renderer's callbacks are stable; they read the latest media and items from here.
    const latest = useRef<{ media: SessionMedia | null; items: MediaItem[] }>({ media, items });
    useLayoutEffect(() => {
        latest.current = { media, items };
    });

    // Native thumbnails stay pinned while the message is mounted.
    const pins = useRef(new Map<string, () => void>());
    const mounted = useRef(false);
    useEffect(() => {
        mounted.current = true;
        const held = pins.current;
        return () => {
            mounted.current = false;
            held.forEach((release) => release());
            held.clear();
        };
    }, []);

    const resolveImageSource = useCallback(
        async (image: MarkdownImageOccurrence): Promise<MarkdownImageSource> => {
            // An empty `uri` keeps the placeholder without the renderer's error log; `undefined`
            // would make it fetch the Markdown URL itself.
            if (rendererOwnsImage(image.placement)) return NO_NATIVE_SOURCE;
            const current = latest.current.media;
            const item = markdownImageItem(image.url);
            if (!current || !item || item.kind !== "image" || item.isSvg) return NO_NATIVE_SOURCE;
            const files = mediaFileCache();
            let thumbnail: { uri: string };
            try {
                thumbnail = await files.localThumbnailFor({
                    sessionId: current.sessionId,
                    item,
                    cache: current.cache,
                });
            } catch {
                return NO_NATIVE_SOURCE;
            }
            if (mounted.current && !pins.current.has(thumbnail.uri)) {
                pins.current.set(thumbnail.uri, files.pin(thumbnail.uri));
            }
            return { uri: thumbnail.uri };
        },
        [],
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
        rendererKey: `${generation}:${digest}`,
        messageMedia,
        resolveImageSource,
        onImagePress,
        onLinkPress,
        audioItem,
        closeAudio,
    };
}
