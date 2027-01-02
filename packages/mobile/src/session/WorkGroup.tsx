import {
    galleryAt,
    messageMediaItems,
    useSdkSessionStore,
    useSessionMedia,
    viewedImageItem,
    type MediaItem,
} from "@taskflow/session-ui/core";
import type { SdkTurnItem } from "@taskflow/shared";
import { memo, useMemo, useRef, useState, type ReactElement } from "react";
import { Pressable, StyleSheet, View } from "react-native";

import {
    parseWorkGroupMedia,
    sameWorkRow,
    workGroupMediaKey,
    type FeedRow,
} from "../lib/feed-rows";
import { useTheme } from "../theme/useTheme";
import { AppText } from "../ui/AppText";
import { PenIcon } from "../ui/PenIcon";
import { TYPE } from "../ui/type";
import { ChatImage } from "./media/ChatImage";
import { MessageMediaContext } from "./media/MessageMediaContext";
import { useSessionActions } from "./SessionContexts";
import { sessionUi, useSessionUi } from "./session-ui-store";
import { PendingImageFrame, WorkItemRow } from "./WorkItemRow";

/** Viewed-image cells are at most this wide (the desktop strip's 10rem). */
const VIEWED_MAX = 160;
const VIEWED_GAP = 8;
/** Brings the 28 pt line to a 44 pt target. */
const TOGGLE_HIT_SLOP = { top: 8, bottom: 8 };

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
 * One quiet line between the messages: the live status ("Thinking…", "Running command"), then what
 * was done ("3 reads · 1 command"). It opens only when the owner taps it, and shows the steps with the
 * notes between them; only thinking has nothing to open.
 */
export const WorkGroup = memo(
    function WorkGroup(props: { row: Extract<FeedRow, { kind: "work" }> }): ReactElement {
        const theme = useTheme();
        const { row } = props;
        const { sessionKey } = useSessionActions();
        const manual = useSessionUi(sessionKey, (ui) => ui.workOpen[row.id]);
        const session = useSessionMedia();
        const mediaCacheRef = useRef<{
            itemIds: readonly string[];
            items: (SdkTurnItem | undefined)[];
            key: string;
        } | null>(null);
        // A string, so an unrelated item update keeps the same selection without re-stringifying.
        const mediaKey = useSdkSessionStore((state) => {
            const itemsById = state.sessions[sessionKey]?.itemsById ?? {};
            const cached = mediaCacheRef.current;
            if (
                cached &&
                cached.itemIds.length === row.itemIds.length &&
                row.itemIds.every(
                    (id, idx) => id === cached.itemIds[idx] && itemsById[id] === cached.items[idx],
                )
            ) {
                return cached.key;
            }
            const nextKey = workGroupMediaKey(row.itemIds, itemsById);
            mediaCacheRef.current = {
                itemIds: row.itemIds,
                items: row.itemIds.map((id) => itemsById[id]),
                key: nextKey,
            };
            return nextKey;
        });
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
        const canOpen = row.itemIds.length > 0;
        const open = canOpen && (manual ?? false);
        return (
            <MessageMediaContext.Provider value={groupMedia}>
                <View style={styles.wrap}>
                    <Pressable
                        accessibilityRole="button"
                        accessibilityState={{ expanded: open, disabled: !canOpen }}
                        accessibilityLabel={canOpen ? `Work log, ${row.label}` : row.label}
                        disabled={!canOpen}
                        hitSlop={TOGGLE_HIT_SLOP}
                        onPress={() => sessionUi.setWorkOpen(sessionKey, row.id, !open)}
                        style={({ pressed }) => [styles.toggle, pressed && styles.pressed]}>
                        <View style={styles.marker}>
                            {canOpen ? (
                                <PenIcon
                                    name="chevron"
                                    color={theme.mutedForeground}
                                    size={10}
                                    turn={open ? "down" : undefined}
                                />
                            ) : null}
                        </View>
                        <AppText
                            numberOfLines={1}
                            style={[styles.label, { color: theme.mutedForeground }]}>
                            {row.label}
                        </AppText>
                    </Pressable>
                    {open ? (
                        <View style={[styles.items, { borderLeftColor: theme.hairline }]}>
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
    (a, b) => sameWorkRow(a.row, b.row),
);

const TOOL_IMAGE_FRAME = { width: VIEWED_MAX, height: VIEWED_MAX };

function sameToolImagesRow(
    a: Extract<FeedRow, { kind: "tool-images" }>,
    b: Extract<FeedRow, { kind: "tool-images" }>,
): boolean {
    if (a.id !== b.id || a.outputImages.length !== b.outputImages.length) return false;
    for (let i = 0; i < a.outputImages.length; i++) {
        const x = a.outputImages[i];
        const y = b.outputImages[i];
        if (x.itemId !== y.itemId || x.images.length !== y.images.length) return false;
        for (let j = 0; j < x.images.length; j++) {
            if (
                x.images[j].index !== y.images[j].index ||
                x.images[j].mimeType !== y.images[j].mimeType
            ) {
                return false;
            }
        }
    }
    return true;
}

/** Standalone tool-output images shown when work details are hidden. */
export const ToolImagesGroup = memo(
    function ToolImagesGroup(props: {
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
    },
    (a, b) => sameToolImagesRow(a.row, b.row),
);

const styles = StyleSheet.create({
    wrap: { marginLeft: 18, marginRight: 16 },
    toggle: { flexDirection: "row", alignItems: "center", minHeight: 28 },
    pressed: { opacity: 0.6 },
    marker: { width: 14 },
    label: { flex: 1, minWidth: 0, fontSize: TYPE.xs, lineHeight: 16 },
    items: { borderLeftWidth: 2, paddingLeft: 12, paddingBottom: 4 },
    viewed: { gap: VIEWED_GAP, paddingLeft: 14, paddingVertical: 4 },
    viewedRow: { flexDirection: "row", gap: VIEWED_GAP },
    toolImages: {
        flexDirection: "row",
        flexWrap: "wrap",
        gap: VIEWED_GAP,
        marginHorizontal: 16,
        marginVertical: 6,
    },
});
