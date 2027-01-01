// Ported from t3code (MIT): apps/mobile/src/features/threads/ThreadMarkdownImage.tsx at 9fee7d719e (measured-width frame, 16:9 placeholder until the size is known, contain fit, loading label).
import { MEDIA_PREVIEW_SIZES } from "@taskflow/shared";
import {
    fitImageBox,
    useMediaUrl,
    useSessionMedia,
    type MediaItem,
} from "@taskflow/session-ui/core";
import { Image } from "expo-image";
import { useEffect, useRef, useState, type ComponentRef, type ReactElement } from "react";
import {
    PixelRatio,
    Pressable,
    StyleSheet,
    Text,
    View,
    findNodeHandle,
    type ViewStyle,
} from "react-native";
import { SvgXml } from "react-native-svg";

import { MediaFileError, type MediaFileCache } from "../../native/media-file-cache";
import { mediaFileCache } from "../../native/media-file-store";
import { useTheme } from "../../theme/useTheme";
import { TYPE } from "../../ui/type";
import { MediaUnavailable } from "./MediaUnavailable";
import { useMessageMedia } from "./MessageMediaContext";
import { useMobileMedia } from "./mobile-media";
import { PresentationSource } from "./NativePresentationSource";
import { readSanitizedSvg } from "./svg-file";
import { useMediaActionSheet } from "./use-media-action-sheet";

interface ImageBox {
    width: number;
    height: number;
}

type Shown =
    | { kind: "bitmap"; uri: string; width: number; height: number }
    | { kind: "svg"; xml: string; width: number; height: number };

type LoadState =
    | { key: string; status: "ready"; shown: Shown }
    | { key: string; status: "failed"; tooLarge: boolean };

type FileRequest = Parameters<MediaFileCache["localThumbnailFor"]>[0];

const MAX_BOX = 480;

/** The original's sanitised SVG text, leased while shown. */
async function loadSvg(
    files: MediaFileCache,
    request: FileRequest,
): Promise<{ shown: Shown; release: () => void }> {
    const original = await files.localOriginalFor(request);
    try {
        const viewport = await readSanitizedSvg(original.uri);
        return { shown: { kind: "svg", ...viewport }, release: original.release };
    } catch (error) {
        original.release();
        throw error;
    }
}

/** A bounded thumbnail of the original, leased while shown; SVG falls back to `loadSvg`. */
async function loadImage(
    files: MediaFileCache,
    request: FileRequest,
): Promise<{ shown: Shown; release: () => void }> {
    if (request.item.isSvg) return loadSvg(files, request);
    try {
        const { release, ...thumbnail } = await files.localThumbnailFor(request);
        return { shown: { kind: "bitmap", ...thumbnail }, release };
    } catch (error) {
        // An extensionless URL that turned out to be SVG.
        if (error instanceof MediaFileError && error.reason === "svg") {
            return loadSvg(files, request);
        }
        throw error;
    }
}

/**
 * A chat image from the phone's media file cache: a bounded thumbnail (or sanitised SVG) in a
 * frame fitted to the available width, or to `frame` when given. Tapping opens the message's
 * viewer (from this thumbnail), a long press its actions (save, share, copy). A resource waits
 * for its URL; a failure or an oversized file shows a placeholder.
 */
export function ChatImage(props: {
    /** Keep it stable (memoise it): a new item object loads the image again. */
    item: MediaItem;
    alt?: string;
    /**
     * A fixed frame (thumbnail strips, collages), or one derived from the image's natural size
     * (null until it is known); fitted to the available width otherwise.
     */
    frame?: ImageBox | ((natural: ImageBox | null) => ImageBox);
    /** `cover` crops to fill the frame (collage tiles); `contain` by default. */
    fit?: "contain" | "cover";
}): ReactElement {
    const { item } = props;
    const theme = useTheme();
    const media = useSessionMedia();
    const { generation } = useMobileMedia();
    const { openItem } = useMessageMedia();
    const showActions = useMediaActionSheet();
    const pressable = useRef<ComponentRef<typeof Pressable>>(null);
    const resource = item.source.kind === "resource" ? item.source.resource : null;
    const minted = useMediaUrl(resource);
    const revision = minted?.status === "ready" ? (minted.revision ?? "") : null;
    const waiting = resource !== null && (minted === null || minted.status === "loading");
    const unavailable = resource !== null && minted?.status === "unavailable";
    const sessionId = media?.sessionId ?? "";
    const cache = media?.cache ?? null;
    const { frame } = props;
    const isSmall =
        typeof frame === "object" &&
        Math.max(frame.width, frame.height) * PixelRatio.get() <= MEDIA_PREVIEW_SIZES.thumbnail;
    const size = isSmall ? "thumbnail" : "chat";
    const loadKey = `${item.key}@${revision ?? ""}@${size}`;

    const [measuredWidth, setMeasuredWidth] = useState(0);
    const [load, setLoad] = useState<LoadState | null>(null);
    const [attempt, setAttempt] = useState(0);
    const [seenGeneration, setSeenGeneration] = useState(generation);
    const current = load?.key === loadKey ? load : null;
    // A new ready socket retries a failure (it may have failed while offline).
    if (seenGeneration !== generation) {
        setSeenGeneration(generation);
        if (current?.status === "failed") {
            setLoad(null);
            setAttempt(attempt + 1);
        }
    }

    useEffect(() => {
        if (waiting || unavailable) return undefined;
        let cancelled = false;
        let release: (() => void) | null = null;
        const files = mediaFileCache();
        loadImage(files, { sessionId, item, cache, size }).then(
            (result) => {
                if (cancelled) {
                    result.release();
                    return;
                }
                release = result.release;
                setLoad({ key: loadKey, status: "ready", shown: result.shown });
            },
            (error: unknown) => {
                if (cancelled) return;
                const tooLarge = error instanceof MediaFileError && error.reason === "too-large";
                setLoad({ key: loadKey, status: "failed", tooLarge });
            },
        );
        return () => {
            cancelled = true;
            release?.();
        };
    }, [item, loadKey, size, waiting, unavailable, sessionId, cache, attempt]);

    const shown = current?.status === "ready" ? current.shown : null;
    const natural = shown ? { width: shown.width, height: shown.height } : null;
    const box: ImageBox | null =
        typeof props.frame === "function"
            ? props.frame(natural)
            : (props.frame ??
              (measuredWidth > 0 && shown !== null
                  ? fitImageBox(natural, measuredWidth, MAX_BOX)
                  : null));
    const frameStyle: ViewStyle = box ?? styles.placeholder;
    const label = props.alt || item.name;

    let body: ReactElement;
    if (current?.status === "failed" && current.tooLarge) {
        // Over 50 MiB: no preview, but a long press still offers Copy path / Copy link.
        body = (
            <Pressable
                ref={pressable}
                accessibilityLabel={`${label}. Too large to preview`}
                accessibilityHint="Long press to copy its path or link"
                // The placeholder's default width is a percentage of this wrapper.
                style={box ? undefined : styles.stretch}
                onLongPress={() => showActions(item, findNodeHandle(pressable.current), true)}>
                <MediaUnavailable
                    label="Image unavailable"
                    detail="Too large to preview"
                    {...(box ? { frame: box } : {})}
                />
            </Pressable>
        );
    } else if (unavailable || current?.status === "failed") {
        body = <MediaUnavailable label="Image unavailable" {...(box ? { frame: box } : {})} />;
    } else if (shown === null) {
        body = (
            <View
                accessible
                accessibilityLabel={`Loading ${label}`}
                style={[styles.frame, frameStyle, { backgroundColor: theme.card }]}>
                <Text style={[styles.loading, { color: theme.mutedForeground }]}>
                    Loading image…
                </Text>
            </View>
        );
    } else {
        const failed = () => setLoad({ key: loadKey, status: "failed", tooLarge: false });
        body = (
            <PresentationSource item={item} style={frameStyle}>
                <Pressable
                    ref={pressable}
                    accessibilityRole="imagebutton"
                    accessibilityLabel={label}
                    accessibilityHint="Long press for save and share"
                    onPress={() => openItem(item)}
                    onLongPress={() => showActions(item, findNodeHandle(pressable.current))}
                    style={[styles.frame, styles.fill, { backgroundColor: theme.card }]}>
                    {shown.kind === "svg" ? (
                        <SvgXml xml={shown.xml} width="100%" height="100%" onError={failed} />
                    ) : (
                        // The file cache is the disk store: expo-image keeps decoded images in
                        // memory only, keyed by the thumbnail URI (it names the machine,
                        // generation and file).
                        <Image
                            source={{ uri: shown.uri }}
                            contentFit={props.fit ?? "contain"}
                            cachePolicy="memory"
                            accessible={false}
                            onError={failed}
                            style={styles.fill}
                        />
                    )}
                </Pressable>
            </PresentationSource>
        );
    }

    if (props.frame) return body;
    return (
        <View
            onLayout={(event) => setMeasuredWidth(event.nativeEvent.layout.width)}
            style={styles.measure}>
            {body}
        </View>
    );
}

const styles = StyleSheet.create({
    measure: { alignSelf: "stretch", alignItems: "flex-start" },
    frame: {
        borderRadius: 10,
        overflow: "hidden",
        alignItems: "center",
        justifyContent: "center",
    },
    placeholder: { width: "100%", maxWidth: MAX_BOX, aspectRatio: 16 / 9 },
    loading: { fontSize: TYPE.caption },
    fill: { width: "100%", height: "100%" },
    stretch: { alignSelf: "stretch" },
});
