import { mixColors } from "@taskflow/shared";
import type { ReactElement } from "react";
import { Pressable, StyleSheet, Text } from "react-native";

import { sessionRowLabel, type PillModel } from "../lib/sidebar-model";
import { useTheme } from "../theme/useTheme";
import { ChevronIcon } from "../ui/Icons";
import { TYPE } from "../ui/type";
import { StatusDot } from "./StatusDot";

/** One session row inside an iPhone expanded workspace. */
export function SessionRow(props: { pill: PillModel; onPress: () => void }): ReactElement {
    const theme = useTheme();
    const { pill } = props;
    const status = sessionRowLabel(pill);
    const surface = mixColors(theme.background, theme.card, 0.55);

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
            <StatusDot status={pill.status} interrupted={pill.state === "interrupted"} />
            <Text style={[styles.who, { color: theme.foreground }]}>{pill.type}</Text>
            <Text numberOfLines={1} style={[styles.what, { color: theme.mutedForeground }]}>
                {pill.label}
            </Text>
            <Text
                style={[
                    status.tone === "warning" ? styles.need : styles.kind,
                    { color: status.tone === "warning" ? theme.warning : theme.mutedForeground },
                ]}>
                {status.text}
            </Text>
            <ChevronIcon color={theme.mutedForeground} size={7} />
        </Pressable>
    );
}

const styles = StyleSheet.create({
    row: {
        flexDirection: "row",
        alignItems: "center",
        gap: 10,
        minHeight: 48,
        paddingHorizontal: 10,
        paddingVertical: 8,
        marginBottom: 4,
        borderRadius: 10,
    },
    pressed: { opacity: 0.7 },
    who: { fontSize: TYPE.second, fontWeight: "600" },
    what: { flex: 1, minWidth: 0, fontSize: TYPE.caption },
    need: { fontSize: TYPE.caption, fontWeight: "600" },
    kind: { fontSize: 12 },
});
