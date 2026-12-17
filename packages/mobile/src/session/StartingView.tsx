import type { ReactElement } from "react";
import { StyleSheet, Text, View } from "react-native";

import { StatusDot } from "../sidebar/StatusDot";
import { useTheme } from "../theme/useTheme";
import { TYPE } from "../ui/type";

/** The dot and "Starting <agent>…", and nothing else. */
export function StartingView(props: { text: string }): ReactElement {
    const theme = useTheme();
    return (
        <View style={styles.center} accessibilityLiveRegion="polite">
            <StatusDot status="initializing" />
            <Text style={[styles.text, { color: theme.mutedForeground }]}>{props.text}</Text>
        </View>
    );
}

const styles = StyleSheet.create({
    center: { flex: 1, alignItems: "center", justifyContent: "center", gap: 12 },
    text: { fontSize: TYPE.second },
});
