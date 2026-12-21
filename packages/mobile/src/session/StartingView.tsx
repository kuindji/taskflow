import type { ReactElement } from "react";
import { StyleSheet, View } from "react-native";

import { StatusDot } from "../sidebar/StatusDot";
import { useTheme } from "../theme/useTheme";
import { AppText } from "../ui/AppText";
import { TYPE } from "../ui/type";

/** The dot and "Starting <agent>…", and nothing else. */
export function StartingView(props: { text: string; topInset?: number }): ReactElement {
    const theme = useTheme();
    const topInset = props.topInset ?? 0;
    return (
        <View
            style={[styles.center, topInset > 0 && { paddingTop: topInset }]}
            accessibilityLiveRegion="polite">
            <StatusDot status="initializing" />
            <AppText style={[styles.text, { color: theme.mutedForeground }]}>{props.text}</AppText>
        </View>
    );
}

const styles = StyleSheet.create({
    center: { flex: 1, alignItems: "center", justifyContent: "center", gap: 12 },
    text: { fontSize: TYPE.second, lineHeight: 22 },
});
