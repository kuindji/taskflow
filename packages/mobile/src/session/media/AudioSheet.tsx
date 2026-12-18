import type { MediaItem } from "@taskflow/session-ui/core";
import type { ReactElement } from "react";
import { Modal, Pressable, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { useTheme } from "../../theme/useTheme";
import { TextButton } from "../../ui/Button";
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
                            borderColor: theme.hairline,
                            paddingBottom: insets.bottom + 16,
                        },
                    ]}>
                    <View style={styles.head}>
                        <TextButton label="Close" onPress={props.onClose} />
                    </View>
                    <ChatAudio key={props.item.key} item={props.item} />
                </View>
            </View>
        </Modal>
    );
}

const styles = StyleSheet.create({
    root: { flex: 1, justifyContent: "flex-end" },
    backdrop: { ...StyleSheet.absoluteFill, backgroundColor: "rgba(0, 0, 0, 0.3)" },
    sheet: {
        borderTopLeftRadius: 16,
        borderTopRightRadius: 16,
        borderTopWidth: StyleSheet.hairlineWidth,
        paddingHorizontal: 16,
        paddingTop: 8,
        gap: 8,
        alignItems: "center",
    },
    head: { alignSelf: "stretch", alignItems: "flex-end" },
});
