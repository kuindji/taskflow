import type { ReactElement } from "react";
import { Pressable, StyleSheet, type StyleProp, type ViewStyle } from "react-native";

import type { MobileTheme } from "../lib/theme-build";
import { useTheme } from "../theme/useTheme";
import { AppText } from "./AppText";
import { PenIcon } from "./PenIcon";
import type { MobilePenIconName } from "./pen-icons.generated";
import { CONTROL_HEIGHT, RADIUS } from "./tokens";
import { TYPE } from "./type";

export type ButtonVariant =
    "default" | "primary" | "secondary" | "surface" | "subtle" | "success" | "danger" | "ghost";

export type ButtonSize = "md" | "sm";

export interface ButtonProps {
    label: string;
    onPress: () => void;
    variant?: ButtonVariant;
    size?: ButtonSize;
    icon?: MobilePenIconName;
    disabled?: boolean;
    style?: StyleProp<ViewStyle>;
}

function resolveButtonColors(
    theme: MobileTheme,
    variant: ButtonVariant,
): { readonly backgroundColor: string; readonly color: string } {
    switch (variant) {
        case "primary":
            return { backgroundColor: theme.accent, color: theme.accentForeground };
        case "secondary":
            return { backgroundColor: theme.secondary, color: theme.secondaryForeground };
        case "subtle":
            return { backgroundColor: theme.subtleSurface, color: theme.foreground };
        case "success":
            return { backgroundColor: theme.success, color: theme.successForeground };
        case "danger":
            return { backgroundColor: theme.destructive, color: theme.destructiveForeground };
        case "ghost":
            return { backgroundColor: "transparent", color: theme.accent };
        case "surface":
        case "default":
            return { backgroundColor: theme.card, color: theme.cardForeground };
    }
}

/** BearingKind borderless full-pill button with optional leading Pen icon. */
export function Button({
    label,
    onPress,
    variant = "surface",
    size = "md",
    icon,
    disabled = false,
    style,
}: ButtonProps): ReactElement {
    const theme = useTheme();
    const fill = resolveButtonColors(theme, variant);
    const isSmall = size === "sm";

    return (
        <Pressable
            accessibilityRole="button"
            accessibilityLabel={label}
            accessibilityState={{ disabled }}
            disabled={disabled}
            hitSlop={isSmall ? { top: 4, bottom: 4, left: 0, right: 0 } : undefined}
            onPress={onPress}
            style={({ pressed }) => [
                styles.button,
                isSmall ? styles.buttonSm : styles.buttonMd,
                { backgroundColor: fill.backgroundColor },
                (pressed || disabled) && styles.dimmed,
                style,
            ]}>
            {icon ? <PenIcon name={icon} color={fill.color} size={isSmall ? 14 : 16} /> : null}
            <AppText
                weight="semibold"
                numberOfLines={1}
                style={[isSmall ? styles.labelSm : styles.labelMd, { color: fill.color }]}>
                {label}
            </AppText>
        </Pressable>
    );
}

/** A borderless text button, e.g. navbar/sheet secondary actions ("Cancel", "Done", "Close"). */
export function TextButton(props: {
    label: string;
    onPress: () => void;
    disabled?: boolean;
}): ReactElement {
    const theme = useTheme();
    return (
        <Pressable
            accessibilityRole="button"
            accessibilityLabel={props.label}
            accessibilityState={{ disabled: props.disabled === true }}
            disabled={props.disabled}
            onPress={props.onPress}
            hitSlop={8}
            style={({ pressed }) => [
                styles.textButton,
                (pressed || props.disabled) && styles.dimmed,
            ]}>
            <AppText weight="medium" style={[styles.textLabel, { color: theme.accent }]}>
                {props.label}
            </AppText>
        </Pressable>
    );
}

const styles = StyleSheet.create({
    button: {
        flexDirection: "row",
        borderRadius: RADIUS.pill,
        alignItems: "center",
        justifyContent: "center",
        gap: 6,
    },
    buttonMd: {
        minHeight: CONTROL_HEIGHT.md,
        paddingHorizontal: 18,
    },
    buttonSm: {
        minHeight: CONTROL_HEIGHT.sm,
        paddingHorizontal: 14,
    },
    labelMd: {
        fontSize: TYPE.second,
    },
    labelSm: {
        fontSize: TYPE.sm,
    },
    dimmed: {
        opacity: 0.55,
    },
    textButton: {
        minHeight: CONTROL_HEIGHT.md,
        justifyContent: "center",
    },
    textLabel: {
        fontSize: TYPE.body,
    },
});
