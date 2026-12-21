import {
    galleryAt,
    messageMediaItems,
    useSdkSessionStore,
    useSessionMedia,
    viewedImageItem,
    type MediaItem,
} from "@taskflow/session-ui/core";
import { memo, useMemo, useState, type ReactElement } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";

import { parseWorkGroupMedia, workGroupMediaKey, type FeedRow } from "../lib/feed-rows";
import { useTheme } from "../theme/useTheme";
import { ChevronIcon } from "../ui/Icons";
import { TYPE } from "../ui/type";
import { ChatImage } from "./media/ChatImage";
import { MessageMediaContext } from "./media/MessageMediaContext";
import { useSessionActions } from "./SessionContexts";
import { sessionUi, useSessionUi } from "./session-ui-store";
import { PendingImageFrame, WorkItemRow } from "./WorkItemRow";

/** Viewed-image cells are at most this wide (the desktop strip's 10rem). */
const VIEWED_MAX = 160;
const VIEWED_GAP = 8;

function ViewedCell(props: {
    path: string;
    pending: boolean;
    frame: { width: number; height: number };
}): ReactElement | null {
    const item = useMemo(() => viewedImageItem(props.path), [props.path]);
    if (!item) return null;
    return props.pending ? (
        <PendingImageFrame frame={props.frame} label={item.name} />
    ) : (
        <ChatImage item={item} frame={props.frame} />
    );
}

/**
 * The group's viewed images, each once, in exactly two columns (rows of two, so a wide iPad
 * doesn't fit a third); a pending read holds an empty frame.
 */
function ViewedImagesGrid(props: {
    rows: { path: string; pending: boolean }[][];
}): ReactElement | null {
    const [width, setWidth] = useState(0);
    const side = Math.min(VIEWED_MAX, Math.max(0, (width - VIEWED_GAP) / 2));
    const frame = useMemo(() => ({ width: side, height: side }), [side]);
    if (props.rows.length === 0) return null;
    return (
        <View onLayout={(event) => setWidth(event.nativeEvent.layout.width)} style={styles.viewed}>
            {side > 0
                ? props.rows.map((row) => (
                      <View key={row[0]?.path} style={styles.viewedRow}>
                          {row.map((entry) => (
                              <ViewedCell
                                  key={entry.path}
                                  path={entry.path}
                                  pending={entry.pending}
                                  frame={frame}
                              />
                          ))}
                      </View>
                  ))
                : null}
        </View>
    );
}

/**
 * A collapsed row with the live status ("Thinking…", "Running command") and "+N more". It opens only
 * when the owner taps it; a group with no steps yet (only thinking) has nothing to open.
 */
export const WorkGroup = memo(
    function WorkGroup(props: { row: Extract<FeedRow, { kind: "work" }> }): ReactElement {
        const theme = useTheme();
        const { row } = props;
        const { sessionKey } = useSessionActions();
        const manual = useSessionUi(sessionKey, (ui) => ui.workOpen[row.id]);
        const session = useSessionMedia();
        // A string, so an unrelated item update keeps the same selection.
        const mediaKey = useSdkSessionStore((state) =>
            workGroupMediaKey(row.itemIds, state.sessions[sessionKey]?.itemsById ?? {}),
        );
        const media = useMemo(() => parseWorkGroupMedia(mediaKey), [mediaKey]);
        const openViewer = session?.openViewer;
        // One gallery per work group: its viewed images, then its tool output.
        const groupMedia = useMemo(
            () => ({
                openItem: (item: MediaItem) => {
                    const gallery = galleryAt(media.gallery, item);
                    openViewer?.(gallery.items, gallery.index);
                },
            }),
            [media, openViewer],
        );
        const hasSteps = row.count > 0;
        const open = hasSteps && (manual ?? false);
        const more = row.count - 1;
        return (
            <MessageMediaContext.Provider value={groupMedia}>
                <View
                    style={[
                        styles.wrap,
                        { backgroundColor: theme.card, borderColor: theme.hairline },
                    ]}>
                    <Pressable
                        accessibilityRole="button"
                        accessibilityState={{ expanded: open, disabled: !hasSteps }}
                        accessibilityLabel={
                            hasSteps
                                ? `Work log, ${row.count} ${row.count === 1 ? "step" : "steps"}`
                                : row.preview
                        }
                        disabled={!hasSteps}
                        onPress={() => sessionUi.setWorkOpen(sessionKey, row.id, !open)}
                        style={styles.toggle}>
                        {hasSteps ? <ChevronIcon color={theme.accent} rotated={open} /> : null}
                        <Text
                            numberOfLines={1}
                            style={[styles.preview, { color: theme.cardForeground }]}>
                            {row.preview}
                        </Text>
                        {more > 0 ? (
                            <Text style={[styles.more, { color: theme.mutedForeground }]}>
                                +{more} more
                            </Text>
                        ) : null}
                    </Pressable>
                    {open ? (
                        <View style={[styles.items, { borderTopColor: theme.hairline }]}>
                            {row.itemIds.map((id) => (
                                <WorkItemRow key={id} itemId={id} />
                            ))}
                        </View>
                    ) : null}
                    <ViewedImagesGrid rows={media.viewedRows} />
                </View>
            </MessageMediaContext.Provider>
        );
    },
    (a, b) =>
        a.row.id === b.row.id &&
        a.row.preview === b.row.preview &&
        a.row.count === b.row.count &&
        a.row.itemIds.join("\n") === b.row.itemIds.join("\n"),
);

const TOOL_IMAGE_FRAME = { width: VIEWED_MAX, height: VIEWED_MAX };

/** Standalone tool-output images shown when work details are hidden. */
export const ToolImagesGroup = memo(function ToolImagesGroup(props: {
    row: Extract<FeedRow, { kind: "tool-images" }>;
}): ReactElement | null {
    const session = useSessionMedia();
    const openViewer = session?.openViewer;
    const items = useMemo(
        () => messageMediaItems({ outputImages: props.row.outputImages }),
        [props.row.outputImages],
    );
    const groupMedia = useMemo(
        () => ({
            openItem: (item: MediaItem) => {
                const gallery = galleryAt(items, item);
                openViewer?.(gallery.items, gallery.index);
            },
        }),
        [items, openViewer],
    );
    if (items.length === 0) return null;
    return (
        <MessageMediaContext.Provider value={groupMedia}>
            <View style={styles.toolImages}>
                {items.map((item) => (
                    <ChatImage key={item.key} item={item} frame={TOOL_IMAGE_FRAME} />
                ))}
            </View>
        </MessageMediaContext.Provider>
    );
});

const styles = StyleSheet.create({
    wrap: {
        marginHorizontal: 16,
        marginVertical: 4,
        paddingHorizontal: 12,
        borderRadius: 14,
        borderWidth: StyleSheet.hairlineWidth,
    },
    toggle: { flexDirection: "row", alignItems: "center", gap: 8, minHeight: 44 },
    preview: { flex: 1, minWidth: 0, fontSize: TYPE.caption, fontWeight: "500" },
    more: { fontSize: TYPE.caption },
    items: { borderTopWidth: StyleSheet.hairlineWidth, paddingTop: 4, paddingBottom: 6 },
    viewed: { gap: VIEWED_GAP, paddingBottom: 6 },
    viewedRow: { flexDirection: "row", gap: VIEWED_GAP },
    toolImages: {
        flexDirection: "row",
        flexWrap: "wrap",
        gap: VIEWED_GAP,
        marginHorizontal: 16,
        marginVertical: 6,
    },
});
