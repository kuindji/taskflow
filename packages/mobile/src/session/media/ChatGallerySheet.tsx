import { galleryAt, useSessionMedia, type MediaItem } from "@taskflow/session-ui/core";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { FlatList, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useConnection } from "../../connection/useConnection";
import { workspaceTarget } from "../../navigation/workspace-target";
import { useTheme } from "../../theme/useTheme";
import { AppText } from "../../ui/AppText";
import { SheetHeader } from "../../ui/SheetChrome";
import { SPACING } from "../../ui/tokens";
import { TYPE } from "../../ui/type";
import { GalleryContext, type GalleryEntry } from "./chat-gallery-context";
import { ChatImage } from "./ChatImage";
import { MediaProvider } from "./MediaProvider";
import { MessageMediaContext } from "./MessageMediaContext";

/** Keep the grid under UIKit's image pager. Dismissing a nested native modal can leave
 * its presenting controller on screen when the chat goes away. */
export function ChatGalleryHost({ children }: { children: ReactNode }) {
    const [entry, setEntry] = useState<GalleryEntry | null>(null);
    const { transport } = useConnection();
    // A notification for this same chat only changes request focus, without blurring the route.
    useEffect(() => {
        if (entry) return workspaceTarget.subscribe(() => setEntry(null));
    }, [entry]);
    return (
        <GalleryContext value={setEntry}>
            {children}
            {entry && entry.transport === transport ? (
                <ChatGallerySheet
                    key={entry.sessionKey}
                    {...entry}
                    onClose={() => setEntry(null)}
                />
            ) : null}
        </GalleryContext>
    );
}

function ChatGallerySheet({
    sessionId,
    transport,
    images,
    onClose,
}: GalleryEntry & { onClose: () => void }) {
    const theme = useTheme();
    const insets = useSafeAreaInsets();
    return (
        <View
            accessibilityViewIsModal
            onAccessibilityEscape={onClose}
            style={[
                StyleSheet.absoluteFill,
                {
                    backgroundColor: theme.background,
                    paddingTop: insets.top,
                    paddingBottom: insets.bottom,
                    paddingLeft: insets.left,
                    paddingRight: insets.right,
                },
            ]}>
            <SheetHeader title="Chat gallery" onClose={onClose} />
            {/* The header sits outside the feed's media context. Both providers share its cache. */}
            <MediaProvider sessionId={sessionId} transport={transport}>
                <GalleryGrid images={images} />
            </MediaProvider>
        </View>
    );
}

function GalleryGrid({ images }: { images: MediaItem[] }) {
    const theme = useTheme();
    const [width, setWidth] = useState(0);
    const columns = Math.max(2, Math.floor(width / 180));
    const size = Math.floor((width - 2 * SPACING.md - (columns - 1) * SPACING.sm) / columns);
    const media = useSessionMedia();
    const dismissViewer = useRef<(() => void) | null>(null);
    useEffect(() => () => dismissViewer.current?.(), []);
    const value = useMemo(
        () => ({
            openItem(item: MediaItem) {
                if (!media) return;
                const gallery = galleryAt(images, item);
                dismissViewer.current = () => media.closeViewer(gallery.items);
                media.openViewer(gallery.items, gallery.index);
            },
        }),
        [images, media],
    );
    return (
        <View style={styles.fill} onLayout={(event) => setWidth(event.nativeEvent.layout.width)}>
            <MessageMediaContext value={value}>
                {size > 0 && (
                    <FlatList
                        key={columns}
                        data={images}
                        numColumns={columns}
                        keyExtractor={(item) => item.key}
                        columnWrapperStyle={styles.row}
                        contentContainerStyle={styles.grid}
                        renderItem={({ item }) => (
                            <View style={{ width: size }}>
                                <ChatImage item={item} frame={{ width: size, height: size }} />
                                <AppText
                                    numberOfLines={1}
                                    style={[styles.name, { color: theme.mutedForeground }]}>
                                    {item.name}
                                </AppText>
                            </View>
                        )}
                    />
                )}
            </MessageMediaContext>
        </View>
    );
}

const styles = StyleSheet.create({
    fill: { flex: 1 },
    row: { gap: SPACING.sm },
    grid: { paddingHorizontal: SPACING.md, paddingVertical: SPACING.sm, gap: SPACING.md },
    name: { fontSize: TYPE.caption, marginTop: SPACING.xs },
});
