// Ported from t3code (MIT): apps/mobile/src/features/threads/ThreadFeed.tsx at 9fee7d719e (UserMessageMedia: a lone image in its own shape; several in one 320-wide rounded collage split by hairlines, three as one tall image beside two stacked).
import type { SdkImageAttachment } from "@taskflow/shared";
import {
    collageCellFrame,
    galleryAt,
    loneImageFrameSize,
    messageMediaItems,
    steerLabel,
    useSdkSessionStore,
    useSessionMedia,
    type MediaItem,
} from "@taskflow/session-ui/core";
import { memo, useMemo, type ReactElement } from "react";
import { Pressable, StyleSheet, View } from "react-native";

import { sameUserRow, type FeedRow } from "../lib/feed-rows";
import { useTheme } from "../theme/useTheme";
import { AppText } from "../ui/AppText";
import { TYPE } from "../ui/type";
import { ChatImage } from "./media/ChatImage";
import { MessageMediaContext } from "./media/MessageMediaContext";
import { MessageSender } from "./MessageSender";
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
    return <View style={[styles.collage, { backgroundColor: theme.background }]}>{rows}</View>;
}

/**
 * The owner's message: attached images above a `secondary` block, right-aligned at most 85% wide.
 * One from another agent has its name on top and a neutral bubble.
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
        const { attachments, sender } = row;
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
        const steer = steerLabel(row.steer);
        return (
            <View style={styles.wrap}>
                {sender ? <MessageSender sender={sender} /> : null}
                {attachments && images.length > 0 ? (
                    <MessageMediaContext.Provider value={messageMedia}>
                        <UserMessageMedia attachments={attachments} images={images} />
                    </MessageMediaContext.Provider>
                ) : null}
                {hasText ? (
                    <View
                        style={[
                            styles.bubble,
                            sender
                                ? [
                                      styles.agentBubble,
                                      { backgroundColor: theme.card, borderColor: theme.border },
                                  ]
                                : { backgroundColor: theme.userBubble },
                        ]}>
                        <AppText
                            selectable
                            style={[
                                styles.text,
                                {
                                    color: sender
                                        ? theme.cardForeground
                                        : theme.userBubbleForeground,
                                },
                            ]}>
                            {row.text}
                        </AppText>
                        {row.truncated ? (
                            <Pressable
                                accessibilityRole="button"
                                disabled={loading}
                                onPress={() => void actions.loadDetail(row.id, "text")}
                                style={styles.load}>
                                <AppText
                                    weight="semibold"
                                    style={[styles.loadLabel, { color: theme.accent }]}>
                                    {loading ? "Loading…" : "Load full message"}
                                </AppText>
                            </Pressable>
                        ) : null}
                    </View>
                ) : null}
                {steer ? (
                    <AppText style={[styles.steer, { color: theme.mutedForeground }]}>
                        {steer}
                    </AppText>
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
        borderRadius: 20,
        borderBottomRightRadius: 6,
        paddingHorizontal: 15,
        paddingVertical: 10,
    },
    // The border is inside the padding, so both bubbles are the same size.
    agentBubble: { borderWidth: 1, paddingHorizontal: 14, paddingVertical: 9 },
    text: { fontSize: TYPE.second, lineHeight: 22 },
    steer: { paddingHorizontal: 4, fontSize: TYPE.caption, lineHeight: 18 },
    load: { minHeight: 44, justifyContent: "center" },
    loadLabel: { fontSize: TYPE.caption },
    collage: { borderRadius: 18, overflow: "hidden", gap: COLLAGE_GAP },
    collageRow: { flexDirection: "row", gap: COLLAGE_GAP },
    collageColumn: { gap: COLLAGE_GAP },
});
