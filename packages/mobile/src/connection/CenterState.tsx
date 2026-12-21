import type { ReactElement, ReactNode } from "react";
import { StyleSheet, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

import { useTheme } from "../theme/useTheme";
import { AppText } from "../ui/AppText";
import { AmbientGlow } from "../ui/Chrome";
import { PenIcon } from "../ui/PenIcon";
import type { MobilePenIconName } from "../ui/pen-icons.generated";
import { TYPE } from "../ui/type";

/** Centred state screen: optional icon badge, Rubik heading, muted body, stacked pill buttons. */
export function CenterState(props: {
    title: string;
    body: string;
    icon?: MobilePenIconName;
    tone?: "default" | "danger";
    children: ReactNode;
}): ReactElement {
    const theme = useTheme();
    const isDanger = props.tone === "danger";
    const badgeFill = isDanger ? theme.destructiveTint : theme.card;
    const iconColor = isDanger ? theme.destructiveTintForeground : theme.accent;

    return (
        <SafeAreaView style={[styles.screen, { backgroundColor: theme.background }]}>
            <AmbientGlow />
            <View style={styles.body}>
                {props.icon ? (
                    <View style={[styles.badge, { backgroundColor: badgeFill }]}>
                        <PenIcon name={props.icon} color={iconColor} size={28} />
                    </View>
                ) : null}
                <AppText
                    weight="semibold"
                    accessibilityRole="header"
                    style={[styles.h1, { color: theme.foreground }]}>
                    {props.title}
                </AppText>
                <AppText style={[styles.p, { color: theme.mutedForeground }]}>{props.body}</AppText>
                <View style={styles.actions}>{props.children}</View>
            </View>
        </SafeAreaView>
    );
}

const styles = StyleSheet.create({
    screen: { flex: 1 },
    body: {
        flex: 1,
        alignItems: "center",
        justifyContent: "center",
        paddingHorizontal: 28,
        paddingBottom: 64,
    },
    badge: {
        width: 64,
        height: 64,
        borderRadius: 22,
        alignItems: "center",
        justifyContent: "center",
        marginBottom: 16,
    },
    h1: {
        fontSize: 22,
        lineHeight: 28,
        textAlign: "center",
        marginBottom: 8,
    },
    p: {
        fontSize: TYPE.second,
        lineHeight: 22,
        textAlign: "center",
        maxWidth: 360,
        marginBottom: 24,
    },
    actions: {
        width: "100%",
        maxWidth: 360,
        gap: 10,
    },
});
