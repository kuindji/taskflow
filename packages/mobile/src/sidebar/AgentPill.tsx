import { contrastRatio } from "@taskflow/shared";
import type { ReactElement } from "react";
import { StyleSheet, Text, View } from "react-native";

import { sessionRowLabel, type PillModel } from "../lib/sidebar-model";
import type { MobileTheme } from "../lib/theme-build";
import { useTheme } from "../theme/useTheme";
import { StatusDot } from "./StatusDot";

function pendingForeground(theme: MobileTheme): string {
    return contrastRatio(theme.background, theme.warning) >=
        contrastRatio(theme.foreground, theme.warning)
        ? theme.background
        : theme.foreground;
}

/** Warning-filled pending request count badge, reused by AgentPill and iPad TabBar. */
export function PendingCountBadge(props: { count: number }): ReactElement | null {
    const theme = useTheme();
    if (props.count <= 0) return null;
    return (
        <View style={[styles.pending, { backgroundColor: theme.warning }]}>
            <Text style={[styles.pendingText, { color: pendingForeground(theme) }]}>
                {props.count}
            </Text>
        </View>
    );
}

/** Agent pill mirroring desktop `SessionBadge`: 1 pt border, dot, lowercase type, SDK tag, count. */
export function AgentPill(props: { pill: PillModel }): ReactElement {
    const theme = useTheme();
    const { pill } = props;
    const statusText = sessionRowLabel(pill).text;

    return (
        <View
            accessible
            accessibilityLabel={`${pill.type}, ${statusText}`}
            style={[styles.pill, { borderColor: theme.border }]}>
            <StatusDot status={pill.status} interrupted={pill.state === "interrupted"} />
            <Text numberOfLines={1} style={[styles.type, { color: theme.foreground }]}>
                {pill.type}
            </Text>
            {pill.mode === "sdk" ? (
                <View style={[styles.sdkTag, { backgroundColor: theme.secondary }]}>
                    <Text style={[styles.sdkText, { color: theme.secondaryForeground }]}>SDK</Text>
                </View>
            ) : null}
            <PendingCountBadge count={pill.pending} />
        </View>
    );
}

const styles = StyleSheet.create({
    pill: {
        flexDirection: "row",
        alignItems: "center",
        gap: 5,
        height: 22,
        paddingHorizontal: 7,
        borderRadius: 5,
        borderWidth: 1,
    },
    type: { fontSize: 12, fontWeight: "500" },
    sdkTag: {
        paddingHorizontal: 3,
        borderRadius: 3,
        height: 13,
        justifyContent: "center",
    },
    sdkText: { fontSize: 9, fontWeight: "700", lineHeight: 11 },
    pending: {
        paddingHorizontal: 4,
        borderRadius: 6,
        minWidth: 15,
        height: 14,
        alignItems: "center",
        justifyContent: "center",
    },
    pendingText: { fontSize: 9, fontWeight: "700", lineHeight: 11 },
});
