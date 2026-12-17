import type { ReactElement } from "react";
import { Pressable, StyleSheet, Text, type StyleProp, type ViewStyle } from "react-native";

import { useTheme } from "../theme/useTheme";
import { TYPE } from "./type";

export type ButtonVariant = "default" | "primary" | "danger" | "ghost";

export function Button(props: {
    label: string;
    onPress: () => void;
    variant?: ButtonVariant;
    disabled?: boolean;
    style?: StyleProp<ViewStyle>;
}): ReactElement {
    const theme = useTheme();
    const variant = props.variant ?? "default";
    const fill =
        variant === "primary"
            ? {
                  backgroundColor: theme.accent,
                  borderColor: theme.accent,
                  color: theme.accentForeground,
              }
            : variant === "danger"
              ? {
                    backgroundColor: theme.destructive,
                    borderColor: theme.destructive,
                    color: theme.destructiveForeground,
                }
              : variant === "ghost"
                ? {
                      backgroundColor: "transparent",
                      borderColor: theme.hairline,
                      color: theme.foreground,
                  }
                : {
                      backgroundColor: theme.card,
                      borderColor: theme.hairline,
                      color: theme.cardForeground,
                  };
    return (
        <Pressable
            accessibilityRole="button"
            accessibilityLabel={props.label}
            accessibilityState={{ disabled: props.disabled === true }}
            disabled={props.disabled}
            onPress={props.onPress}
            style={({ pressed }) => [
                styles.button,
                { backgroundColor: fill.backgroundColor, borderColor: fill.borderColor },
                (pressed || props.disabled) && styles.dimmed,
                props.style,
            ]}>
            <Text style={[styles.label, { color: fill.color }]}>{props.label}</Text>
        </Pressable>
    );
}

/** A borderless text button, as in the preview's navbar ("Back", "Edit"). */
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
            disabled={props.disabled}
            onPress={props.onPress}
            hitSlop={8}
            style={({ pressed }) => [styles.textButton, pressed && styles.dimmed]}>
            <Text style={[styles.textLabel, { color: theme.accent }]}>{props.label}</Text>
        </Pressable>
    );
}

const styles = StyleSheet.create({
    button: {
        minHeight: 44,
        paddingHorizontal: 16,
        borderRadius: 12,
        borderWidth: StyleSheet.hairlineWidth,
        alignItems: "center",
        justifyContent: "center",
    },
    label: { fontSize: TYPE.second, fontWeight: "600" },
    dimmed: { opacity: 0.55 },
    textButton: { minHeight: 44, justifyContent: "center" },
    textLabel: { fontSize: TYPE.body },
});
