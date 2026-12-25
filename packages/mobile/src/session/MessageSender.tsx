import { useMobileStore } from "@taskflow/mobile-core";
import type { SdkMessageSender } from "@taskflow/shared";
import type { ReactElement } from "react";
import { Pressable, StyleSheet, View } from "react-native";

import { useTheme } from "../theme/useTheme";
import { AppText } from "../ui/AppText";
import { PenIcon } from "../ui/PenIcon";
import { TYPE } from "../ui/type";
import { useSessionActions } from "./SessionContexts";

/** Names the agent that wrote a message, above its bubble; opens that chat while it is open. */
export function MessageSender({ sender }: { sender: SdkMessageSender }): ReactElement {
    const theme = useTheme();
    const { chatOpener } = useSessionActions();
    // Asked again whenever the lists change: the chat may close or come back.
    const isOpen = useMobileStore(() => chatOpener(sender.sessionId) !== null);
    const name = (
        <AppText numberOfLines={1} style={[styles.name, { color: theme.mutedForeground }]}>
            {`from ${sender.label}`}
        </AppText>
    );
    if (!isOpen) return <View style={styles.line}>{name}</View>;
    return (
        <Pressable
            accessibilityRole="button"
            accessibilityLabel={`Open chat ${sender.label}`}
            hitSlop={HIT_SLOP}
            onPress={() => chatOpener(sender.sessionId)?.()}
            style={({ pressed }) => [styles.line, pressed && styles.dim]}>
            {name}
            <PenIcon name="chevron" color={theme.mutedForeground} size={10} />
        </Pressable>
    );
}

const LINE_HEIGHT = 18;
// 44 pt with the line. Mostly upwards: below is the bubble, 4 to 6 pt away.
const HIT_SLOP = { top: 44 - LINE_HEIGHT - 4, bottom: 4, left: 8, right: 8 };

const styles = StyleSheet.create({
    line: {
        maxWidth: "85%",
        flexDirection: "row",
        alignItems: "center",
        gap: 3,
        paddingHorizontal: 4,
    },
    name: { flexShrink: 1, fontSize: TYPE.caption, lineHeight: LINE_HEIGHT },
    dim: { opacity: 0.6 },
});
