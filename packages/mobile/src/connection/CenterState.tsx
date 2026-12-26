import type { ReactElement, ReactNode } from "react";
import { ScrollView, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { useTabBarClearance } from "../navigation/tab-bar-clearance";
import { useTheme } from "../theme/useTheme";
import { AppText } from "../ui/AppText";
import { PageBackdrop } from "../ui/PageBackdrop";
import { PenIcon } from "../ui/PenIcon";
import type { MobilePenIconName } from "../ui/pen-icons.generated";
import { SPACING } from "../ui/tokens";
import { TYPE } from "../ui/type";

/**
 * Centred state screen inside the Projects tab: optional icon badge, Rubik heading, muted body,
 * stacked pill buttons. Scrolls when the column is too short for it.
 */
export function CenterState(props: {
    title: string;
    body: string;
    icon?: MobilePenIconName;
    tone?: "default" | "danger";
    children: ReactNode;
}): ReactElement {
    const theme = useTheme();
    const insets = useSafeAreaInsets();
    const tabBarClearance = useTabBarClearance();
    const isDanger = props.tone === "danger";
    const badgeFill = isDanger ? theme.destructiveTint : theme.card;
    const iconColor = isDanger ? theme.destructiveTintForeground : theme.accent;

    return (
        <View style={[styles.screen, { backgroundColor: theme.background }]}>
            <PageBackdrop />
            <ScrollView
                alwaysBounceVertical={false}
                contentContainerStyle={[
                    styles.body,
                    {
                        paddingTop: insets.top + SPACING.md,
                        paddingBottom: tabBarClearance + SPACING.md,
                    },
                ]}>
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
            </ScrollView>
        </View>
    );
}

const styles = StyleSheet.create({
    screen: { flex: 1 },
    body: {
        flexGrow: 1,
        alignItems: "center",
        justifyContent: "center",
        paddingHorizontal: 28,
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
