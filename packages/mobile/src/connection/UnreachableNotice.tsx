import type { ReactElement } from "react";
import { StyleSheet, View } from "react-native";

import { deviceKind } from "../native/device-name";
import { useTheme } from "../theme/useTheme";
import { AppText } from "../ui/AppText";
import { Button } from "../ui/Button";
import { PenIcon } from "../ui/PenIcon";
import { RADIUS } from "../ui/tokens";
import { TYPE } from "../ui/type";

export function UnreachableNotice(props: {
    label: string;
    retrying: boolean;
    onRetry: () => void;
}): ReactElement {
    const theme = useTheme();
    return (
        <View
            accessibilityRole="alert"
            style={[styles.notice, { backgroundColor: theme.destructiveTint }]}>
            <View style={styles.kicker}>
                <PenIcon name="wifi-off" color={theme.destructiveTintForeground} size={16} />
                <AppText
                    weight="semibold"
                    style={[styles.title, { color: theme.destructiveTintForeground }]}>
                    Can't reach {props.label}
                </AppText>
            </View>
            <AppText style={[styles.body, { color: theme.destructiveTintForeground }]}>
                Check that Tailscale is connected on this {deviceKind()} and that {props.label} is
                awake.
            </AppText>
            <Button
                variant="subtle"
                size="sm"
                icon="restart"
                label={props.retrying ? "Trying…" : "Try again"}
                disabled={props.retrying}
                onPress={props.onRetry}
                style={styles.button}
            />
        </View>
    );
}

const styles = StyleSheet.create({
    notice: {
        marginHorizontal: 16,
        marginTop: 4,
        marginBottom: 14,
        padding: 16,
        borderRadius: RADIUS.md,
        gap: 6,
    },
    kicker: {
        flexDirection: "row",
        alignItems: "center",
        gap: 8,
    },
    title: {
        flex: 1,
        fontSize: TYPE.second,
        lineHeight: 20,
    },
    body: {
        fontSize: TYPE.sm,
        lineHeight: 20,
    },
    button: {
        marginTop: 6,
        alignSelf: "flex-start",
    },
});
