// Ported from t3code (MIT): apps/mobile/src/components/ComposerAttachmentStrip.tsx at 9fee7d719e (horizontal strip of square thumbnails, remove button on the corner, upload state and retry on the thumbnail).
import { localMediaItem, useSessionMedia, type AttachmentDraft } from "@taskflow/session-ui/core";
import { Image } from "expo-image";
import { useMemo, type ReactElement } from "react";
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, View } from "react-native";

import { useTheme } from "../../theme/useTheme";
import { PenIcon } from "../../ui/PenIcon";
import { PresentationSource } from "./NativePresentationSource";

const SIZE = 56;
const THUMB_RADIUS = 12;

/**
 * The composer's image drafts: tap opens the viewer, Pen close removes, a failed upload retries.
 * While `locked` (a send is in flight) remove and retry are disabled; the viewer still opens.
 */
export function ComposerAttachments(props: {
    drafts: AttachmentDraft[];
    locked: boolean;
    onRemove(localId: string): void;
    onRetry(localId: string): void;
}): ReactElement | null {
    const { drafts, locked, onRemove, onRetry } = props;
    const theme = useTheme();
    const media = useSessionMedia();
    // Drafts are local files: they open as local items, never through the Markdown classifier.
    const cells = useMemo(
        () =>
            drafts.map((draft) => ({
                draft,
                item: localMediaItem(draft.previewUri, draft.name, draft.mimeType),
            })),
        [drafts],
    );
    const items = useMemo(() => cells.map((cell) => cell.item), [cells]);
    if (drafts.length === 0) return null;

    return (
        <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            keyboardShouldPersistTaps="always"
            style={styles.strip}
            contentContainerStyle={styles.row}>
            {cells.map(({ draft, item }, index) => (
                <View key={draft.localId} style={styles.cell}>
                    <Pressable
                        accessibilityRole="imagebutton"
                        accessibilityLabel={`Open ${draft.name}`}
                        onPress={() => media?.openViewer(items, index)}>
                        <PresentationSource item={item}>
                            <Image
                                source={{ uri: draft.previewUri }}
                                contentFit="cover"
                                style={[
                                    styles.thumb,
                                    {
                                        backgroundColor:
                                            draft.state === "failed"
                                                ? theme.destructiveTint
                                                : theme.muted,
                                    },
                                ]}
                            />
                        </PresentationSource>
                    </Pressable>
                    {draft.state === "uploading" ? (
                        <View pointerEvents="none" style={styles.uploading}>
                            <ActivityIndicator color="#ffffff" />
                        </View>
                    ) : null}
                    {draft.state === "failed" ? (
                        <Pressable
                            accessibilityRole="button"
                            accessibilityLabel={`Retry ${draft.name}`}
                            {...(draft.error ? { accessibilityHint: draft.error } : {})}
                            accessibilityState={{ disabled: locked }}
                            disabled={locked}
                            hitSlop={6}
                            onPress={() => onRetry(draft.localId)}
                            style={[
                                styles.retry,
                                { backgroundColor: theme.destructive },
                                locked && styles.dim,
                            ]}>
                            <PenIcon
                                name="restart"
                                color={theme.destructiveForeground}
                                size={12}
                            />
                        </Pressable>
                    ) : null}
                    <Pressable
                        accessibilityRole="button"
                        accessibilityLabel={`Remove ${draft.name}`}
                        accessibilityState={{ disabled: locked }}
                        disabled={locked}
                        hitSlop={8}
                        onPress={() => onRemove(draft.localId)}
                        style={[
                            styles.remove,
                            { backgroundColor: theme.foreground },
                            locked && styles.dim,
                        ]}>
                        <PenIcon name="close" color={theme.background} size={11} />
                    </Pressable>
                </View>
            ))}
        </ScrollView>
    );
}

const styles = StyleSheet.create({
    strip: { flexGrow: 0, marginBottom: 6 },
    row: { gap: 10, paddingTop: 6, paddingRight: 6 },
    cell: { width: SIZE, height: SIZE },
    thumb: {
        width: SIZE,
        height: SIZE,
        borderRadius: THUMB_RADIUS,
        overflow: "hidden",
    },
    uploading: {
        ...StyleSheet.absoluteFill,
        borderRadius: THUMB_RADIUS,
        alignItems: "center",
        justifyContent: "center",
        backgroundColor: "rgba(0,0,0,0.35)",
    },
    retry: {
        position: "absolute",
        left: 4,
        bottom: 4,
        width: 22,
        height: 22,
        borderRadius: 11,
        alignItems: "center",
        justifyContent: "center",
    },
    remove: {
        position: "absolute",
        top: -5,
        right: -5,
        width: 20,
        height: 20,
        borderRadius: 10,
        alignItems: "center",
        justifyContent: "center",
    },
    dim: { opacity: 0.5 },
});
