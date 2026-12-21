import type { ReactElement, ReactNode } from "react";
import { StyleSheet, View, type LayoutChangeEvent } from "react-native";

import { useTheme } from "../theme/useTheme";
import { AppText } from "./AppText";
import { GradientEdgeHeader } from "./Chrome";
import { GlassIconButton } from "./GlassSurface";
import { SPACING } from "./tokens";
import { TYPE } from "./type";

export interface NavBarProps {
    title?: string;
    subtitle?: ReactNode;
    onBack?: () => void;
    right?: ReactNode;
    /** Float inside a `GradientEdgeHeader` overlay. Defaults to `false` (in-flow). */
    floating?: boolean;
    /** Forwarded to `GradientEdgeHeader` when `floating` is `true` (default `true`). */
    topSafeArea?: boolean;
    /** Reports the measured bar height (including top safe area when `floating`). */
    onMeasuredHeight?: (height: number) => void;
}

/** BearingKind navbar: frosted Back button on the left, centred Rubik title + optional subtitle, optional right control. */
export function NavBar({
    title,
    subtitle,
    onBack,
    right,
    floating = false,
    topSafeArea = true,
    onMeasuredHeight,
}: NavBarProps): ReactElement {
    const theme = useTheme();

    const handleInlineLayout = (event: LayoutChangeEvent) => {
        if (!floating && onMeasuredHeight) {
            const next = Math.ceil(event.nativeEvent.layout.height);
            if (next > 0) onMeasuredHeight(next);
        }
    };

    const bar = (
        <View
            pointerEvents="box-none"
            onLayout={floating ? undefined : handleInlineLayout}
            style={styles.bar}>
            <View pointerEvents="box-none" style={styles.side}>
                {onBack ? (
                    <GlassIconButton
                        icon="arrow"
                        turn="mirror"
                        color={theme.accent}
                        accessibilityLabel="Back"
                        onPress={onBack}
                    />
                ) : null}
            </View>
            <View pointerEvents="none" style={styles.center}>
                <AppText
                    weight="semibold"
                    numberOfLines={1}
                    style={[styles.title, { color: theme.foreground }]}>
                    {title ?? ""}
                </AppText>
                {subtitle !== undefined && subtitle !== null ? (
                    typeof subtitle === "string" ? (
                        <AppText
                            numberOfLines={1}
                            style={[styles.subtitle, { color: theme.mutedForeground }]}>
                            {subtitle}
                        </AppText>
                    ) : (
                        <View style={styles.subtitleWrap}>{subtitle}</View>
                    )
                ) : null}
            </View>
            <View pointerEvents="box-none" style={[styles.side, styles.right]}>
                {right}
            </View>
        </View>
    );

    if (floating) {
        return (
            <GradientEdgeHeader topSafeArea={topSafeArea} onMeasuredHeight={onMeasuredHeight}>
                {bar}
            </GradientEdgeHeader>
        );
    }

    return bar;
}

const styles = StyleSheet.create({
    bar: {
        flexDirection: "row",
        alignItems: "center",
        paddingHorizontal: SPACING.md,
        paddingVertical: 6,
        minHeight: 52,
    },
    side: {
        minWidth: 72,
        alignItems: "flex-start",
        justifyContent: "center",
    },
    right: {
        alignItems: "flex-end",
    },
    center: {
        flex: 1,
        alignItems: "center",
        justifyContent: "center",
        paddingHorizontal: 6,
    },
    title: {
        textAlign: "center",
        fontSize: TYPE.body,
        lineHeight: 22,
    },
    subtitle: {
        textAlign: "center",
        fontSize: TYPE.xs,
        lineHeight: 16,
        marginTop: 1,
    },
    subtitleWrap: {
        marginTop: 2,
        alignItems: "center",
        justifyContent: "center",
    },
});
