import type { ReactElement, ReactNode } from "react";
import { StyleSheet, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

import { useTheme } from "../theme/useTheme";
import { TYPE } from "../ui/type";

/** The preview's centred state: a heading, a paragraph and full-width buttons. */
export function CenterState(props: {
    title: string;
    body: string;
    children: ReactNode;
}): ReactElement {
    const theme = useTheme();
    return (
        <SafeAreaView style={[styles.screen, { backgroundColor: theme.background }]}>
            <View style={styles.body}>
                <Text accessibilityRole="header" style={[styles.h1, { color: theme.foreground }]}>
                    {props.title}
                </Text>
                <Text style={[styles.p, { color: theme.mutedForeground }]}>{props.body}</Text>
                <View style={styles.actions}>{props.children}</View>
            </View>
        </SafeAreaView>
    );
}

const styles = StyleSheet.create({
    screen: { flex: 1 },
    body: { flex: 1, justifyContent: "center", paddingHorizontal: 28, paddingBottom: 80 },
    h1: { fontSize: 26, fontWeight: "700", marginBottom: 8 },
    p: { fontSize: TYPE.second, lineHeight: 22, marginBottom: 22 },
    actions: { gap: 10 },
});
