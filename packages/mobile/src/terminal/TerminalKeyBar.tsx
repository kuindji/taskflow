import type { ReactElement, ReactNode } from "react";
import { Pressable, ScrollView, StyleSheet, View } from "react-native";

import { terminalKeys, type TerminalKey, type TerminalModifier } from "../lib/terminal-input";
import { useTheme } from "../theme/useTheme";
import { AppText } from "../ui/AppText";
import { PenIcon } from "../ui/PenIcon";
import { TYPE } from "../ui/type";

function BarKey(props: {
    accessibilityLabel: string;
    isLit?: boolean;
    disabled: boolean;
    onPress: () => void;
    children: ReactNode;
}): ReactElement {
    const theme = useTheme();
    return (
        <Pressable
            accessibilityRole="button"
            accessibilityLabel={props.accessibilityLabel}
            accessibilityState={{ selected: props.isLit === true, disabled: props.disabled }}
            disabled={props.disabled}
            hitSlop={{ top: 4, bottom: 4 }}
            onPress={props.onPress}
            style={({ pressed }) => [
                styles.key,
                { backgroundColor: props.isLit ? theme.accent : theme.secondary },
                (pressed || props.disabled) && styles.dimmed,
            ]}>
            {props.children}
        </Pressable>
    );
}

/** The keys an iOS keyboard doesn't have. Paste and the keyboard button stay in reach. */
export function TerminalKeyBar(props: {
    platform: string;
    /** The modifier that waits for the next key. */
    modifier: TerminalModifier | null;
    disabled: boolean;
    keyboard: "shown" | "hidden" | "hardware";
    bottomInset: number;
    onKey: (key: TerminalKey) => void;
    onPaste: () => void;
    onKeyboard: () => void;
}): ReactElement {
    const theme = useTheme();
    const { disabled, keyboard } = props;
    return (
        <View
            style={[
                styles.bar,
                {
                    backgroundColor: theme.background,
                    borderTopColor: theme.hairline,
                    paddingBottom: 7 + props.bottomInset,
                },
            ]}>
            <ScrollView
                horizontal
                keyboardShouldPersistTaps="always"
                showsHorizontalScrollIndicator={false}
                contentContainerStyle={styles.keys}
                style={styles.scroller}>
                {terminalKeys(props.platform).map((key) => {
                    const isLit = key.modifier !== undefined && key.modifier === props.modifier;
                    return (
                        <BarKey
                            key={key.id}
                            accessibilityLabel={key.accessibilityLabel}
                            isLit={isLit}
                            disabled={disabled}
                            onPress={() => props.onKey(key)}>
                            <AppText
                                mono
                                style={[
                                    styles.label,
                                    {
                                        color: isLit
                                            ? theme.accentForeground
                                            : theme.secondaryForeground,
                                    },
                                ]}>
                                {key.label}
                            </AppText>
                        </BarKey>
                    );
                })}
            </ScrollView>
            <BarKey accessibilityLabel="Paste" disabled={disabled} onPress={props.onPaste}>
                <AppText mono style={[styles.label, { color: theme.secondaryForeground }]}>
                    paste
                </AppText>
            </BarKey>
            {keyboard === "hardware" ? null : (
                <BarKey
                    accessibilityLabel={keyboard === "shown" ? "Hide keyboard" : "Show keyboard"}
                    disabled={false}
                    onPress={props.onKeyboard}>
                    <PenIcon
                        name="chevron"
                        turn={keyboard === "shown" ? "down" : "up"}
                        color={theme.secondaryForeground}
                        size={18}
                    />
                </BarKey>
            )}
        </View>
    );
}

const styles = StyleSheet.create({
    bar: {
        flexDirection: "row",
        alignItems: "center",
        gap: 6,
        paddingTop: 7,
        paddingHorizontal: 8,
        borderTopWidth: StyleSheet.hairlineWidth,
    },
    scroller: { flex: 1 },
    keys: { gap: 6 },
    key: {
        minWidth: 40,
        height: 36,
        paddingHorizontal: 10,
        borderRadius: 10,
        alignItems: "center",
        justifyContent: "center",
    },
    label: { fontSize: TYPE.sm, lineHeight: 18 },
    dimmed: { opacity: 0.55 },
});
