import type { ComponentRef, ReactElement, ReactNode, Ref } from "react";
import {
    StyleSheet,
    TextInput,
    View,
    type StyleProp,
    type TextInputProps,
    type TextStyle,
    type ViewStyle,
} from "react-native";

import { FONT_CODE, FONT_SANS } from "../theme/ThemeProvider";
import { useTheme } from "../theme/useTheme";
import { AppText } from "./AppText";
import { CONTROL_HEIGHT } from "./tokens";
import { TYPE } from "./type";

export type FieldProps = {
    label: string;
    /** For a label that is already on the screen; it still names the input. */
    hideLabel?: boolean;
    /** Over the right end of the input, which needs the padding for it. */
    accessory?: ReactNode;
    ref?: Ref<ComponentRef<typeof TextInput>>;
    code?: boolean;
    containerStyle?: StyleProp<ViewStyle>;
    inputStyle?: StyleProp<TextStyle>;
} & Omit<TextInputProps, "style">;

/** Borderless BearingKind labelled input; `code` switches to JetBrains Mono. */
export function Field({
    label,
    hideLabel = false,
    accessory,
    code = false,
    containerStyle,
    inputStyle,
    ...input
}: FieldProps): ReactElement {
    const theme = useTheme();
    return (
        <View style={[styles.field, containerStyle]}>
            {hideLabel ? null : (
                <AppText weight="semibold" style={[styles.label, { color: theme.mutedForeground }]}>
                    {label}
                </AppText>
            )}
            <View>
                <TextInput
                    accessibilityLabel={label}
                    autoCorrect={false}
                    spellCheck={false}
                    placeholderTextColor={theme.secondaryMutedForeground}
                    {...input}
                    style={[
                        styles.input,
                        {
                            color: theme.secondaryForeground,
                            backgroundColor: theme.secondary,
                            fontFamily: code ? FONT_CODE : FONT_SANS.regular,
                        },
                        inputStyle,
                    ]}
                />
                {accessory ? <View style={styles.accessory}>{accessory}</View> : null}
            </View>
        </View>
    );
}

const styles = StyleSheet.create({
    field: {
        marginBottom: 14,
    },
    label: {
        fontSize: TYPE.caption,
        marginBottom: 6,
    },
    input: {
        minHeight: CONTROL_HEIGHT.md,
        paddingHorizontal: 15,
        paddingVertical: 10,
        borderRadius: 14,
        borderWidth: 0,
        fontSize: TYPE.md,
    },
    accessory: { position: "absolute", top: 0, bottom: 0, right: 0, justifyContent: "center" },
});
