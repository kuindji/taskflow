import { mixColors } from "@taskflow/shared";
import type { ReactElement } from "react";
import { Pressable, StyleSheet } from "react-native";

import { sessionRowLabel, type PillModel } from "../lib/sidebar-model";
import { useTheme } from "../theme/useTheme";
import { AppText } from "../ui/AppText";
import { PenIcon } from "../ui/PenIcon";
import { agentPenIconName } from "../ui/pen-icon-names";
import { StatusDot } from "./StatusDot";

/** One borderless session row inside an iPhone expanded workspace. */
export function SessionRow(props: { pill: PillModel; onPress: () => void }): ReactElement {
    const theme = useTheme();
    const { pill } = props;
    const status = sessionRowLabel(pill);
    const surface = mixColors(theme.card, theme.background, 0.86);

    return (
        <Pressable
            accessibilityRole="button"
            accessibilityLabel={`${pill.type} ${pill.label}, ${status.text}`}
            onPress={props.onPress}
            style={({ pressed }) => [
                styles.row,
                { backgroundColor: surface },
                pressed && styles.pressed,
            ]}>
            <StatusDot status={pill.status} interrupted={pill.state === "interrupted"} size={7} />
            <PenIcon name={agentPenIconName(pill.type)} color={theme.foreground} size={14} />
            <AppText weight="semibold" style={[styles.who, { color: theme.foreground }]}>
                {pill.type}
            </AppText>
            <AppText numberOfLines={1} style={[styles.what, { color: theme.mutedForeground }]}>
                {pill.label}
            </AppText>
            <AppText
                weight={status.tone === "warning" ? "semibold" : "regular"}
                style={[
                    styles.status,
                    { color: status.tone === "warning" ? theme.warning : theme.mutedForeground },
                ]}>
                {status.text}
            </AppText>
            <PenIcon name="chevron" color={theme.mutedForeground} size={12} />
        </Pressable>
    );
}

const styles = StyleSheet.create({
    row: {
        flexDirection: "row",
        alignItems: "center",
        gap: 8,
        minHeight: 42,
        paddingHorizontal: 10,
        paddingVertical: 8,
        marginBottom: 4,
        borderRadius: 13,
    },
    pressed: { opacity: 0.7 },
    who: { fontSize: 14, lineHeight: 18 },
    what: { flex: 1, minWidth: 0, fontSize: 12.5, lineHeight: 16 },
    status: { fontSize: 12, lineHeight: 16 },
});
