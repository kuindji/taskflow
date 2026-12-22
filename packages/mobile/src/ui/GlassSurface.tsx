import type { ComponentRef, ReactElement, ReactNode, Ref } from "react";
import {
    Pressable,
    StyleSheet,
    View,
    type StyleProp,
    type ViewProps,
    type ViewStyle,
} from "react-native";
import { GlassView } from "expo-glass-effect";

import { useTheme } from "../theme/useTheme";
import { AppText } from "./AppText";
import {
    GlassPillGroupContext,
    resolveGlassFallback,
    useGlassState,
    useInsideGlassPillGroup,
    type GlassFallbackSurface,
} from "./glass-surface-model";
import { PenIcon, type PenIconTurn } from "./PenIcon";
import type { MobilePenIconName } from "./pen-icons.generated";
import { RADIUS } from "./tokens";
import { TYPE } from "./type";

export interface GlassSurfaceProps {
    /** `"control"` for buttons/pills (`glassFallbackFill`), `"dropdown"` for popovers (`dropdownSurface`). */
    surface?: GlassFallbackSurface;
    /** Optional override so a compound control or test pins one resolved mode. */
    glassEnabled?: boolean;
    /** Omit the subtle hairline rim on the matte fallback (e.g. borderless floating banners). */
    borderless?: boolean;
    pointerEvents?: ViewProps["pointerEvents"];
    style?: StyleProp<ViewStyle>;
    children?: ReactNode;
}

/**
 * Frosted glass surface backed by iOS 26+ Liquid Glass (`expo-glass-effect`),
 * with a matte translucent fallback on iOS 18–25 and an opaque `theme.card`
 * fallback under Reduce Transparency. Never enables `isInteractive` so nested
 * `Pressable` controls receive touches reliably.
 */
export function GlassSurface({
    surface = "control",
    glassEnabled: glassEnabledOverride,
    borderless = false,
    pointerEvents,
    style,
    children,
}: GlassSurfaceProps): ReactElement {
    const theme = useTheme();
    const state = useGlassState();
    const glassEnabled = glassEnabledOverride ?? state.glassEnabled;

    if (glassEnabled) {
        return (
            <GlassView
                colorScheme={theme.isLight ? "light" : "dark"}
                glassEffectStyle="regular"
                pointerEvents={pointerEvents}
                style={style}>
                {children}
            </GlassView>
        );
    }

    const fallback = resolveGlassFallback(theme, state.reduceTransparency, surface);
    return (
        <View
            pointerEvents={pointerEvents}
            style={[
                styles.fallback,
                !borderless && styles.fallbackBorder,
                {
                    backgroundColor: fallback.backgroundColor,
                    ...(borderless ? null : { borderColor: fallback.borderColor }),
                },
                style,
            ]}>
            {children}
        </View>
    );
}

export interface GlassIconButtonProps {
    icon: MobilePenIconName;
    onPress: () => void;
    accessibilityLabel: string;
    accessibilityExpanded?: boolean;
    buttonRef?: Ref<ComponentRef<typeof Pressable>>;
    color?: string;
    turn?: PenIconTurn;
    /** Outer circular diameter in points (default `40`). */
    size?: number;
    /** Icon glyph size in points (default `18`). */
    iconSize?: number;
    /** Render without an individual glass wrapper (automatic inside `GlassPillGroup`). */
    bare?: boolean;
    disabled?: boolean;
    style?: StyleProp<ViewStyle>;
}

/** Circular frosted-glass icon action (`40 × 40` default, padded `hitSlop` to `44 pt`). */
export function GlassIconButton({
    icon,
    onPress,
    accessibilityLabel,
    accessibilityExpanded,
    buttonRef,
    color,
    turn,
    size = 40,
    iconSize = 18,
    bare,
    disabled = false,
    style,
}: GlassIconButtonProps): ReactElement {
    const theme = useTheme();
    const insideGroup = useInsideGlassPillGroup();
    const omitSurface = bare ?? insideGroup;
    const hitSlop = Math.max(2, Math.ceil((44 - size) / 2));
    const circleStyle: ViewStyle = {
        width: size,
        height: size,
        borderRadius: size / 2,
    };
    const iconColor = color ?? theme.foreground;
    const accessibilityState =
        accessibilityExpanded === undefined
            ? { disabled }
            : { disabled, expanded: accessibilityExpanded };

    if (omitSurface) {
        return (
            <Pressable
                ref={buttonRef}
                accessibilityRole="button"
                accessibilityLabel={accessibilityLabel}
                accessibilityState={accessibilityState}
                disabled={disabled}
                hitSlop={hitSlop}
                onPress={onPress}
                style={({ pressed }) => [
                    styles.iconCenter,
                    circleStyle,
                    (pressed || disabled) && styles.dimmed,
                    style,
                ]}>
                <PenIcon name={icon} color={iconColor} size={iconSize} turn={turn} />
            </Pressable>
        );
    }

    return (
        <GlassSurface style={[circleStyle, disabled && styles.dimmed, style]}>
            <Pressable
                ref={buttonRef}
                accessibilityRole="button"
                accessibilityLabel={accessibilityLabel}
                accessibilityState={accessibilityState}
                disabled={disabled}
                hitSlop={hitSlop}
                onPress={onPress}
                style={({ pressed }) => [styles.iconCenter, styles.fill, pressed && styles.dimmed]}>
                <PenIcon name={icon} color={iconColor} size={iconSize} turn={turn} />
            </Pressable>
        </GlassSurface>
    );
}

export interface GlassPillButtonProps {
    label: string;
    onPress: () => void;
    color?: string;
    disabled?: boolean;
    style?: StyleProp<ViewStyle>;
}

/** Frosted-glass pill text action for floating and modal NavBars (e.g. "Edit", "Done", "Close"). */
export function GlassPillButton({
    label,
    onPress,
    color,
    disabled = false,
    style,
}: GlassPillButtonProps): ReactElement {
    const theme = useTheme();
    const { glassEnabled, reduceTransparency } = useGlassState();
    const fallback = resolveGlassFallback(theme, reduceTransparency, "control");
    const labelColor = color ?? (glassEnabled ? theme.chatAccent : fallback.foregroundColor);

    return (
        <GlassSurface style={[styles.pillButton, disabled && styles.dimmed, style]}>
            <Pressable
                accessibilityRole="button"
                accessibilityLabel={label}
                accessibilityState={{ disabled }}
                disabled={disabled}
                hitSlop={{ top: 4, bottom: 4, left: 4, right: 4 }}
                onPress={onPress}
                style={({ pressed }) => [
                    styles.pillButtonPress,
                    pressed && !disabled && { backgroundColor: theme.selected },
                ]}>
                {({ pressed }) => (
                    <AppText
                        weight="semibold"
                        numberOfLines={1}
                        style={[
                            styles.pillButtonLabel,
                            {
                                color: pressed && !disabled ? theme.selectedForeground : labelColor,
                            },
                        ]}>
                        {label}
                    </AppText>
                )}
            </Pressable>
        </GlassSurface>
    );
}

export interface GlassPillGroupProps {
    style?: StyleProp<ViewStyle>;
    children: ReactNode;
}

/** Shared rounded-full frosted glass capsule grouping adjacent icon actions. */
export function GlassPillGroup({ style, children }: GlassPillGroupProps): ReactElement {
    return (
        <GlassSurface style={[styles.pillGroup, style]}>
            <GlassPillGroupContext.Provider value={true}>
                <View style={styles.pillRow}>{children}</View>
            </GlassPillGroupContext.Provider>
        </GlassSurface>
    );
}

const styles = StyleSheet.create({
    fallback: {
        overflow: "hidden",
    },
    fallbackBorder: {
        borderWidth: StyleSheet.hairlineWidth,
    },
    fill: {
        width: "100%",
        height: "100%",
    },
    iconCenter: {
        alignItems: "center",
        justifyContent: "center",
    },
    dimmed: {
        opacity: 0.55,
    },
    pillButton: {
        borderRadius: RADIUS.pill,
        minHeight: 36,
        justifyContent: "center",
    },
    pillButtonPress: {
        minHeight: 36,
        paddingHorizontal: 14,
        alignItems: "center",
        justifyContent: "center",
    },
    pillButtonLabel: {
        fontSize: TYPE.sm,
        lineHeight: 18,
    },
    pillGroup: {
        borderRadius: RADIUS.pill,
        minHeight: 40,
        justifyContent: "center",
    },
    pillRow: {
        flexDirection: "row",
        alignItems: "center",
        paddingHorizontal: 2,
    },
});
