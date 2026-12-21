// Ported from t3code (MIT): apps/mobile/src/features/threads/ThreadFeed.tsx at 9fee7d719e (UserMessageMedia: a lone image in its own shape; several in one 320-wide rounded collage split by hairlines, three as one tall image beside two stacked).
import type { SdkImageAttachment } from "@taskflow/shared";
import {
    collageCellFrame,
    galleryAt,
    loneImageFrameSize,
    messageMediaItems,
    useSdkSessionStore,
    useSessionMedia,
    type MediaItem,
} from "@taskflow/session-ui/core";
import { memo, useMemo, type ReactElement } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";

import { sameUserRow, type FeedRow } from "../lib/feed-rows";
import { useTheme } from "../theme/useTheme";
import { TYPE } from "../ui/type";
import { ChatImage } from "./media/ChatImage";
import { MessageMediaContext } from "./media/MessageMediaContext";
import { useSessionActions } from "./SessionContexts";

const COLLAGE_GAP = 1;

function attachmentSize(
    attachments: readonly SdkImageAttachment[],
    item: MediaItem,
): { width: number; height: number } | null {
    const resource = item.source.kind === "resource" ? item.source.resource : null;
    const attachment =
        resource?.kind === "attachment"
            ? attachments.find((candidate) => candidate.id === resource.attachmentId)
            : undefined;
    return attachment?.width !== undefined && attachment.height !== undefined
        ? { width: attachment.width, height: attachment.height }
        : null;
}

function UserMessageMedia(props: {
    attachments: SdkImageAttachment[];
    images: MediaItem[];
}): ReactElement | null {
    const theme = useTheme();
    const { attachments, images } = props;
    const count = images.length;
    if (count === 0) return null;
    if (count === 1) {
        const [image] = images;
        if (!image) return null;
        const known = attachmentSize(attachments, image);
        return (
            <ChatImage
                item={image}
                frame={(natural) => loneImageFrameSize(known ?? natural)}
                fit="cover"
            />
        );
    }
    const cell = (index: number) => {
        const image = images[index];
        return image ? (
            <ChatImage
                key={image.key}
                item={image}
                frame={collageCellFrame(count, index)}
                fit="cover"
            />
        ) : null;
    };
    const rows: ReactElement[] = [];
    if (count === 3) {
        rows.push(
            <View key="three" style={styles.collageRow}>
                {cell(0)}
                <View style={styles.collageColumn}>
                    {cell(1)}
                    {cell(2)}
                </View>
            </View>,
        );
    } else {
        for (let index = 0; index < count; index += 2) {
            rows.push(
                <View key={images[index]?.key ?? index} style={styles.collageRow}>
                    {cell(index)}
                    {index + 1 < count ? cell(index + 1) : null}
                </View>,
            );
        }
    }
    return <View style={[styles.collage, { backgroundColor: theme.border }]}>{rows}</View>;
}

/**
 * The owner's message: attached images above a `secondary` block, right-aligned at most 85% wide.
 * A message with only images shows no empty bubble. Image taps page through this message's own
 * attachments.
 */
export const UserTurn = memo(
    function UserTurn(props: { row: Extract<FeedRow, { kind: "user" }> }): ReactElement {
        const theme = useTheme();
        const actions = useSessionActions();
        const session = useSessionMedia();
        const { row } = props;
        const loading = useSdkSessionStore(
            (state) => state.sessions[actions.sessionKey]?.itemDetailLoading[`${row.id}:text`],
        );
        const { attachments } = row;
        const images = useMemo(() => messageMediaItems({ attachments }), [attachments]);
        const openViewer = session?.openViewer;
        const messageMedia = useMemo(
            () => ({
                openItem: (item: MediaItem) => {
                    const gallery = galleryAt(images, item);
                    openViewer?.(gallery.items, gallery.index);
                },
            }),
            [images, openViewer],
        );
        const hasText = row.text.trim() !== "" || row.truncated;
        return (
            <View style={styles.wrap}>
                {attachments && images.length > 0 ? (
                    <MessageMediaContext.Provider value={messageMedia}>
                        <UserMessageMedia attachments={attachments} images={images} />
                    </MessageMediaContext.Provider>
                ) : null}
                {hasText ? (
                    <View
                        style={[
                            styles.bubble,
                            {
                                backgroundColor: theme.userBubble,
                                borderColor: theme.userBubbleBorder,
                            },
                        ]}>
                        <Text
                            selectable
                            style={[styles.text, { color: theme.userBubbleForeground }]}>
                            {row.text}
                        </Text>
                        {row.truncated ? (
                            <Pressable
                                accessibilityRole="button"
                                disabled={loading}
                                onPress={() => void actions.loadDetail(row.id, "text")}
                                style={styles.load}>
                                <Text style={[styles.loadLabel, { color: theme.accent }]}>
                                    {loading ? "Loading…" : "Load full message"}
                                </Text>
                            </Pressable>
                        ) : null}
                    </View>
                ) : null}
            </View>
        );
    },
    (a, b) => sameUserRow(a.row, b.row),
);

const styles = StyleSheet.create({
    wrap: { paddingHorizontal: 16, paddingVertical: 6, alignItems: "flex-end", gap: 6 },
    bubble: {
        maxWidth: "85%",
        borderRadius: 18,
        borderBottomRightRadius: 6,
        borderWidth: StyleSheet.hairlineWidth,
        paddingHorizontal: 14,
        paddingVertical: 10,
    },
    text: { fontSize: TYPE.body, lineHeight: 23 },
    load: { minHeight: 44, justifyContent: "center" },
    loadLabel: { fontSize: TYPE.caption, fontWeight: "600" },
    collage: { borderRadius: 18, overflow: "hidden", gap: COLLAGE_GAP },
    collageRow: { flexDirection: "row", gap: COLLAGE_GAP },
    collageColumn: { gap: COLLAGE_GAP },
});
