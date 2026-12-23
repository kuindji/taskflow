import type { ReactElement } from "react";
import { StyleSheet, View } from "react-native";

import { useTheme } from "../theme/useTheme";
import { AppText } from "../ui/AppText";
import { Button } from "../ui/Button";
import { RADIUS } from "../ui/tokens";
import { TYPE } from "../ui/type";

/** A problem or a passing state of the session on screen. */
export function Banner(props: {
    text: string;
    tone: "error" | "info";
    onDismiss?: () => void;
    onRetry?: () => void;
}): ReactElement {
    const theme = useTheme();
    const textColor = props.tone === "error" ? theme.destructiveTintForeground : theme.foreground;
    return (
        <View
            accessibilityRole="alert"
            style={[
                styles.banner,
                {
                    backgroundColor:
                        props.tone === "error" ? theme.destructiveTint : theme.infoTint,
                },
            ]}>
            <AppText style={[styles.bannerText, { color: textColor }]}>{props.text}</AppText>
            {props.onRetry ? (
                <Button size="sm" variant="subtle" label="Try again" onPress={props.onRetry} />
            ) : null}
            {props.onDismiss ? (
                <Button size="sm" label="Dismiss" variant="ghost" onPress={props.onDismiss} />
            ) : null}
        </View>
    );
}

const styles = StyleSheet.create({
    banner: {
        marginHorizontal: 12,
        marginBottom: 8,
        padding: 12,
        borderRadius: RADIUS.md,
        flexDirection: "row",
        alignItems: "center",
        gap: 10,
    },
    bannerText: { flex: 1, fontSize: TYPE.caption, lineHeight: 18 },
});
