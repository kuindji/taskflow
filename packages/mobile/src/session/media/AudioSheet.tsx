import type { MediaItem } from "@taskflow/session-ui/core";
import type { ReactElement } from "react";
import { Modal, Pressable, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { useTheme } from "../../theme/useTheme";
import { SheetHeader } from "../../ui/SheetChrome";
import { RADIUS, SPACING } from "../../ui/tokens";
import { ChatAudio } from "./ChatAudio";

/**
 * A bottom sheet playing an audio file linked from running text. Mount it while open: closing
 * unmounts the player, which stops playback.
 */
export function AudioSheet(props: { item: MediaItem; onClose: () => void }): ReactElement {
    const theme = useTheme();
    const insets = useSafeAreaInsets();
    return (
        <Modal visible transparent animationType="slide" onRequestClose={props.onClose}>
            <View style={styles.root}>
                <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="Close audio"
                    onPress={props.onClose}
                    style={styles.backdrop}
                />
                <View
                    style={[
                        styles.sheet,
                        {
                            backgroundColor: theme.background,
                            paddingBottom: Math.max(insets.bottom, 12) + 12,
                        },
                    ]}>
                    <SheetHeader title="Audio" onClose={props.onClose} />
                    <View style={styles.body}>
                        <ChatAudio key={props.item.key} item={props.item} />
                    </View>
                </View>
            </View>
        </Modal>
    );
}

const styles = StyleSheet.create({
    root: { flex: 1, justifyContent: "flex-end" },
    backdrop: { ...StyleSheet.absoluteFill, backgroundColor: "rgba(0, 0, 0, 0.3)" },
    sheet: {
        borderTopLeftRadius: RADIUS.lg,
        borderTopRightRadius: RADIUS.lg,
    },
    body: {
        paddingHorizontal: SPACING.md,
        paddingTop: SPACING.xs,
        alignItems: "center",
    },
});
