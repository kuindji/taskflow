import type { ReactElement } from "react";
import { StyleSheet, Text, TextInput, View, type TextInputProps } from "react-native";

import { FONT_CODE } from "../theme/ThemeProvider";
import { useTheme } from "../theme/useTheme";
import { TYPE } from "./type";

/** A labelled input; `code` sets the mono face (addresses, codes). Text is 16 pt or more, so iOS doesn't zoom. */
export function Field(
    props: { label: string; code?: boolean } & Omit<TextInputProps, "style">,
): ReactElement {
    const theme = useTheme();
    const { label, code, ...input } = props;
    return (
        <View style={styles.field}>
            <Text style={[styles.label, { color: theme.mutedForeground }]}>{label}</Text>
            <TextInput
                accessibilityLabel={label}
                autoCorrect={false}
                spellCheck={false}
                placeholderTextColor={theme.mutedForeground}
                {...input}
                style={[
                    styles.input,
                    {
                        color: theme.foreground,
                        backgroundColor: theme.background,
                        borderColor: theme.hairline,
                    },
                    code && { fontFamily: FONT_CODE },
                ]}
            />
        </View>
    );
}

const styles = StyleSheet.create({
    field: { marginBottom: 14 },
    label: { fontSize: TYPE.caption, marginBottom: 6 },
    input: {
        minHeight: 48,
        paddingHorizontal: 14,
        borderRadius: 12,
        borderWidth: StyleSheet.hairlineWidth,
        fontSize: 16,
    },
});
