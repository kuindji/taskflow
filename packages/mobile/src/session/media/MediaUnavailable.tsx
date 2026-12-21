import type { ReactElement } from "react";
import { StyleSheet, View, type DimensionValue } from "react-native";

import { useTheme } from "../../theme/useTheme";
import { AppText } from "../../ui/AppText";
import { RADIUS } from "../../ui/tokens";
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
                { backgroundColor: theme.card, width: frame.width },
                frame.height === undefined ? styles.wide : { height: frame.height },
            ]}>
            <AppText weight="medium" style={[styles.label, { color: theme.mutedForeground }]}>
                {props.label}
            </AppText>
            {props.detail ? (
                <AppText style={[styles.detail, { color: theme.mutedForeground }]}>
                    {props.detail}
                </AppText>
            ) : null}
        </View>
    );
}

const styles = StyleSheet.create({
    frame: {
        maxWidth: 480,
        borderRadius: RADIUS.md,
        alignItems: "center",
        justifyContent: "center",
        paddingHorizontal: 14,
        gap: 2,
    },
    wide: { aspectRatio: 16 / 9 },
    label: { fontSize: TYPE.caption, textAlign: "center" },
    detail: { fontSize: TYPE.caption, textAlign: "center", opacity: 0.8 },
});
