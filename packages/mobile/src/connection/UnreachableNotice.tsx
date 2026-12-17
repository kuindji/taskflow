import type { ReactElement } from "react";
import { StyleSheet, Text, View } from "react-native";

import { deviceKind } from "../native/device-name";
import { useTheme } from "../theme/useTheme";
import { Button } from "../ui/Button";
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
            style={[
                styles.notice,
                { backgroundColor: theme.destructiveTint, borderColor: theme.destructive },
            ]}>
            <Text style={[styles.title, { color: theme.foreground }]}>
                Can't reach {props.label}
            </Text>
            <Text style={[styles.body, { color: theme.foreground }]}>
                Check that Tailscale is connected on this {deviceKind()} and that {props.label} is
                awake.
            </Text>
            <Button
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
        paddingHorizontal: 16,
        paddingVertical: 12,
        borderRadius: 16,
        borderWidth: StyleSheet.hairlineWidth,
    },
    title: { fontSize: TYPE.second, fontWeight: "600", marginBottom: 2 },
    body: { fontSize: TYPE.second, lineHeight: 21 },
    button: { marginTop: 10, alignSelf: "flex-start" },
});
