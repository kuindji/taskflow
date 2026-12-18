import type { ReactElement } from "react";
import { StyleSheet, Text, View, type DimensionValue } from "react-native";

import { useTheme } from "../../theme/useTheme";
import { TYPE } from "../../ui/type";

/** A media frame that can't show its media: blocked, missing, too large or failed. */
export function MediaUnavailable(props: {
    label: string;
    detail?: string;
    /** The frame to fill; a 16:9 box of the available width by default. */
    frame?: { width: DimensionValue; height?: number };
}): ReactElement {
    const theme = useTheme();
    const frame = props.frame ?? { width: "100%" };
    return (
        <View
            accessible
            accessibilityLabel={props.detail ? `${props.label}. ${props.detail}` : props.label}
            style={[
                styles.frame,
                { backgroundColor: theme.card, borderColor: theme.hairline, width: frame.width },
                frame.height === undefined ? styles.wide : { height: frame.height },
            ]}>
            <Text style={[styles.label, { color: theme.mutedForeground }]}>{props.label}</Text>
            {props.detail ? (
                <Text style={[styles.detail, { color: theme.mutedForeground }]}>
                    {props.detail}
                </Text>
            ) : null}
        </View>
    );
}

const styles = StyleSheet.create({
    frame: {
        maxWidth: 480,
        borderRadius: 10,
        borderWidth: StyleSheet.hairlineWidth,
        alignItems: "center",
        justifyContent: "center",
        paddingHorizontal: 12,
        gap: 2,
    },
    wide: { aspectRatio: 16 / 9 },
    label: { fontSize: TYPE.caption, textAlign: "center" },
    detail: { fontSize: TYPE.caption, textAlign: "center", opacity: 0.8 },
});
