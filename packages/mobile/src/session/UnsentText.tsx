import { useSdkSessionStore } from "@taskflow/session-ui/core";
import type { ReactElement } from "react";
import { ScrollView, StyleSheet, View } from "react-native";

import { useTheme } from "../theme/useTheme";
import { AppText } from "../ui/AppText";
import { Button } from "../ui/Button";
import { RADIUS } from "../ui/tokens";
import { TYPE } from "../ui/type";
import { useCopy } from "./use-copy";

const MAX_LINES = 6;
const LINE_HEIGHT = 21;
const PADDING = 10;

/** The unsent answer of a chat that has no input to show it in. */
export function UnsentText({ sessionKey }: { sessionKey: string }): ReactElement | null {
    const theme = useTheme();
    const text = useSdkSessionStore((s) => s.draftsBySession[sessionKey] ?? "");
    const { copied, copy } = useCopy(text);
    if (text.trim() === "") return null;
    return (
        <View style={styles.wrap}>
            <View style={styles.head}>
                <AppText weight="medium" style={[styles.title, { color: theme.cardForeground }]}>
                    Unsent answer
                </AppText>
                <Button
                    size="sm"
                    variant="ghost"
                    label={copied ? "Copied" : "Copy"}
                    onPress={copy}
                />
                <Button
                    size="sm"
                    variant="ghost"
                    label="Clear"
                    onPress={() => useSdkSessionStore.getState().setDraft(sessionKey, "")}
                />
            </View>
            <ScrollView
                style={[styles.box, { backgroundColor: theme.subtleSurface }]}
                contentContainerStyle={styles.boxContent}>
                <AppText selectable style={[styles.text, { color: theme.cardForeground }]}>
                    {text}
                </AppText>
            </ScrollView>
        </View>
    );
}

const styles = StyleSheet.create({
    wrap: { gap: 4 },
    head: { flexDirection: "row", alignItems: "center" },
    title: { flex: 1, fontSize: TYPE.second, lineHeight: LINE_HEIGHT },
    box: {
        flexGrow: 0,
        maxHeight: MAX_LINES * LINE_HEIGHT + 2 * PADDING,
        borderRadius: RADIUS.sm,
    },
    boxContent: { padding: PADDING },
    text: { fontSize: TYPE.second, lineHeight: LINE_HEIGHT },
});
