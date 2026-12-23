import type { ReactElement } from "react";
import { StyleSheet, View } from "react-native";

import { useConnection } from "../connection/useConnection";
import { TERMINALS_OUTDATED } from "../lib/session-view";
import { useTheme } from "../theme/useTheme";
import { AppText } from "../ui/AppText";
import { TYPE } from "../ui/type";
import { useTerminalFontSize } from "./terminal-font-size-store";

/** Shows a terminal once all that decides its size is known, on a machine that has terminals. */
export function TerminalGate(props: {
    topInset: number;
    topInsetReady: boolean;
    children: (fontSize: number) => ReactElement;
}): ReactElement {
    const theme = useTheme();
    const { terminalsSupported } = useConnection();
    const fontSize = useTerminalFontSize();
    if (!terminalsSupported) {
        return (
            <View style={[styles.message, { paddingTop: props.topInset }]}>
                <AppText style={[styles.messageText, { color: theme.mutedForeground }]}>
                    {TERMINALS_OUTDATED}
                </AppText>
            </View>
        );
    }
    // Measured any earlier, the terminal would get a size it doesn't keep.
    if (fontSize === null || !props.topInsetReady) return <View style={styles.fill} />;
    return props.children(fontSize);
}

const styles = StyleSheet.create({
    fill: { flex: 1 },
    message: { flex: 1, alignItems: "center", justifyContent: "center", padding: 24 },
    messageText: { fontSize: TYPE.second, lineHeight: 22, textAlign: "center" },
});
