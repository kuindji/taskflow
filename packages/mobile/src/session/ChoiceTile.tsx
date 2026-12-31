import type { ReactElement, ReactNode } from "react";
import { Pressable, StyleSheet, View } from "react-native";

import { useTheme } from "../theme/useTheme";
import { AppText } from "../ui/AppText";
import { PenIcon } from "../ui/PenIcon";
import type { MobilePenIconName } from "../ui/pen-icons.generated";
import { RADIUS } from "../ui/tokens";
import { TYPE } from "../ui/type";

/** The tiles in two columns. */
export function ChoiceGrid(props: { label: string; children: ReactNode }): ReactElement {
    return (
        <View accessibilityRole="radiogroup" accessibilityLabel={props.label} style={styles.grid}>
            {props.children}
        </View>
    );
}

/** One of the things to start, as a radio button. */
export function ChoiceTile(props: {
    label: string;
    icon: MobilePenIconName;
    iconColor: string;
    active: boolean;
    disabled: boolean;
    /** A single line, for a sheet with more to fill in. */
    compact?: boolean;
    onPress: () => void;
}): ReactElement {
    const theme = useTheme();
    const { active, disabled, compact = false } = props;
    const icon = (
        <PenIcon
            name={props.icon}
            color={active ? theme.accent : props.iconColor}
            size={compact ? 18 : 20}
        />
    );
    const check = active ? <PenIcon name="check" color={theme.accent} size={14} /> : null;
    const label = (
        <AppText
            weight={active ? "semibold" : "medium"}
            numberOfLines={1}
            style={[
                styles.tileLabel,
                compact && styles.compactLabel,
                { color: active ? theme.selectedForeground : theme.cardForeground },
            ]}>
            {props.label}
        </AppText>
    );
    return (
        <Pressable
            accessibilityRole="radio"
            accessibilityState={{ checked: active, disabled }}
            disabled={disabled}
            onPress={props.onPress}
            style={({ pressed }) => [
                styles.tile,
                compact ? styles.compactTile : styles.tallTile,
                { backgroundColor: active ? theme.selectedOnCard : theme.card },
                (pressed || disabled) && styles.dimmed,
            ]}>
            {compact ? (
                <>
                    {icon}
                    {label}
                    {check}
                </>
            ) : (
                <>
                    <View style={styles.tileTop}>
                        {icon}
                        {check}
                    </View>
                    {label}
                </>
            )}
        </Pressable>
    );
}

/** Shows or hides the agents that aren't in the desktop's toolbar. */
export function MoreAgentsToggle(props: {
    count: number;
    expanded: boolean;
    disabled: boolean;
    onPress: () => void;
}): ReactElement {
    const theme = useTheme();
    const { expanded, disabled } = props;
    return (
        <Pressable
            accessibilityRole="button"
            accessibilityState={{ expanded, disabled }}
            disabled={disabled}
            onPress={props.onPress}
            style={({ pressed }) => [
                styles.moreToggle,
                { backgroundColor: theme.secondary },
                (pressed || disabled) && styles.dimmed,
            ]}>
            <AppText
                weight="medium"
                style={[styles.moreLabel, { color: theme.secondaryForeground }]}>
                {expanded ? "Show fewer agents" : `More agents (${props.count})`}
            </AppText>
            <PenIcon
                name="chevron"
                turn={expanded ? "up" : "down"}
                color={theme.secondaryMutedForeground}
                size={13}
            />
        </Pressable>
    );
}

const styles = StyleSheet.create({
    grid: { flexDirection: "row", flexWrap: "wrap", gap: 10 },
    tile: { width: "48%", flexGrow: 1, borderRadius: 16 },
    tallTile: {
        minHeight: 86,
        padding: 16,
        justifyContent: "space-between",
        gap: 12,
    },
    compactTile: {
        minHeight: 48,
        paddingHorizontal: 14,
        flexDirection: "row",
        alignItems: "center",
        gap: 10,
    },
    tileTop: {
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "space-between",
    },
    tileLabel: { fontSize: TYPE.second, lineHeight: 20 },
    compactLabel: { flex: 1 },
    moreToggle: {
        minHeight: 42,
        paddingHorizontal: 14,
        borderRadius: RADIUS.md,
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "space-between",
    },
    moreLabel: { fontSize: TYPE.caption, lineHeight: 18 },
    dimmed: { opacity: 0.6 },
});
