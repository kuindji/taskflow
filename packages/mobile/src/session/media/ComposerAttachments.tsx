// Ported from t3code (MIT): apps/mobile/src/components/ComposerAttachmentStrip.tsx at 9fee7d719e (horizontal strip of square thumbnails, remove button on the corner, upload state and retry on the thumbnail).
import { localMediaItem, useSessionMedia, type AttachmentDraft } from "@taskflow/session-ui/core";
import { Image } from "expo-image";
import { useMemo, type ReactElement } from "react";
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";

import { useTheme } from "../../theme/useTheme";
import { PresentationSource } from "./NativePresentationSource";

const SIZE = 56;
const RADIUS = 10;

/**
 * The composer's image drafts: tap opens the viewer, × removes, a failed upload retries. While
 * `locked` (a send is in flight) remove and retry are disabled; the viewer still opens.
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
                                        backgroundColor: theme.muted,
                                        borderColor:
                                            draft.state === "failed"
                                                ? theme.destructive
                                                : theme.hairline,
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
                            <Text
                                style={[styles.retryGlyph, { color: theme.destructiveForeground }]}>
                                ↻
                            </Text>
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
                            { backgroundColor: theme.foreground, borderColor: theme.card },
                            locked && styles.dim,
                        ]}>
                        <Text style={[styles.removeGlyph, { color: theme.background }]}>×</Text>
                    </Pressable>
                </View>
            ))}
        </ScrollView>
    );
}

const styles = StyleSheet.create({
    strip: { flexGrow: 0, marginBottom: 8 },
    row: { gap: 10, paddingTop: 6, paddingRight: 6 },
    cell: { width: SIZE, height: SIZE },
    thumb: {
        width: SIZE,
        height: SIZE,
        borderRadius: RADIUS,
        borderWidth: StyleSheet.hairlineWidth,
        overflow: "hidden",
    },
    uploading: {
        ...StyleSheet.absoluteFill,
        borderRadius: RADIUS,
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
    retryGlyph: { fontSize: 14, fontWeight: "700", lineHeight: 16 },
    remove: {
        position: "absolute",
        top: -6,
        right: -6,
        width: 20,
        height: 20,
        borderRadius: 10,
        borderWidth: 1.5,
        alignItems: "center",
        justifyContent: "center",
    },
    removeGlyph: { fontSize: 14, fontWeight: "700", lineHeight: 16 },
    dim: { opacity: 0.5 },
});
