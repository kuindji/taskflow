import { useId, useRef, type ReactElement, type ReactNode } from "react";
import {
    StyleSheet,
    View,
    type LayoutChangeEvent,
    type StyleProp,
    type ViewStyle,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import Svg, { Defs, LinearGradient, RadialGradient, Rect, Stop } from "react-native-svg";

import { useTheme } from "../theme/useTheme";

/** Height of the upward gradient fade painted directly above in-flow bottom docks. */
export const BOTTOM_SKIRT_HEIGHT = 28;
/** How far a floating header fades out below its measured height. */
export const HEADER_FADE_TAIL = 22;

function sanitizeSvgId(raw: string): string {
    return raw.replace(/[^a-zA-Z0-9_-]/g, "");
}

export interface GradientEdgeHeaderProps {
    /** Include the top safe-area inset above header children (default `true`). */
    topSafeArea?: boolean;
    /** Reports the rendered header height (including top safe area, excluding the fade tail). */
    onMeasuredHeight?: (height: number) => void;
    style?: StyleProp<ViewStyle>;
    children: ReactNode;
}

/**
 * Floating top chrome overlay backed by a multi-stop canvas gradient scrim that
 * extends `22 pt` below the header so scrolled content fades out smoothly.
 */
export function GradientEdgeHeader({
    topSafeArea = true,
    onMeasuredHeight,
    style,
    children,
}: GradientEdgeHeaderProps): ReactElement {
    const theme = useTheme();
    const insets = useSafeAreaInsets();
    const gradientId = `gh-${sanitizeSvgId(useId())}`;
    const lastReportedRef = useRef(-1);

    const handleLayout = (event: LayoutChangeEvent) => {
        const next = Math.ceil(event.nativeEvent.layout.height);
        if (next > 0 && next !== lastReportedRef.current) {
            lastReportedRef.current = next;
            onMeasuredHeight?.(next);
        }
    };

    return (
        <View
            pointerEvents="box-none"
            onLayout={handleLayout}
            style={[styles.headerOverlay, { paddingTop: topSafeArea ? insets.top : 0 }, style]}>
            <View pointerEvents="none" style={styles.headerGradient}>
                <Svg width="100%" height="100%" preserveAspectRatio="none">
                    <Defs>
                        <LinearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
                            <Stop offset="0%" stopColor={theme.background} stopOpacity={1} />
                            <Stop offset="56%" stopColor={theme.background} stopOpacity={1} />
                            <Stop offset="78%" stopColor={theme.background} stopOpacity={0.82} />
                            <Stop offset="100%" stopColor={theme.background} stopOpacity={0} />
                        </LinearGradient>
                    </Defs>
                    <Rect x="0" y="0" width="100%" height="100%" fill={`url(#${gradientId})`} />
                </Svg>
            </View>
            {children}
        </View>
    );
}

export interface BottomGradientSkirtProps {
    style?: StyleProp<ViewStyle>;
}

/**
 * `28 pt` upward canvas gradient positioned directly above an in-flow bottom dock
 * (`bottom: "100%"`), fading scroll content cleanly without overlaying keyboard-adjusted docks.
 */
export function BottomGradientSkirt({ style }: BottomGradientSkirtProps): ReactElement {
    const theme = useTheme();
    const gradientId = `bs-${sanitizeSvgId(useId())}`;

    return (
        <View pointerEvents="none" style={[styles.bottomSkirt, style]}>
            <Svg width="100%" height="100%" preserveAspectRatio="none">
                <Defs>
                    <LinearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
                        <Stop offset="0%" stopColor={theme.background} stopOpacity={0} />
                        <Stop offset="55%" stopColor={theme.background} stopOpacity={0.94} />
                        <Stop offset="100%" stopColor={theme.background} stopOpacity={1} />
                    </LinearGradient>
                </Defs>
                <Rect x="0" y="0" width="100%" height="100%" fill={`url(#${gradientId})`} />
            </Svg>
        </View>
    );
}

/**
 * Fades content out behind the main tab bar: the background colour in the bottom safe area, and
 * the skirt above it. Low enough that content still shows through the bar's glass.
 */
export function BottomEdgeFade(): ReactElement {
    const theme = useTheme();
    const insets = useSafeAreaInsets();
    return (
        <View
            pointerEvents="none"
            style={[
                styles.bottomEdge,
                { height: insets.bottom, backgroundColor: theme.background },
            ]}>
            <BottomGradientSkirt />
        </View>
    );
}

export interface AmbientGlowProps {
    style?: StyleProp<ViewStyle>;
}

/**
 * Full-bleed decorative radial glow layer (`theme.accent` bottom-right,
 * `theme.success` bottom-left; halved opacity on light themes).
 */
export function AmbientGlow({ style }: AmbientGlowProps): ReactElement {
    const theme = useTheme();
    const rawId = sanitizeSvgId(useId());
    const accentId = `ag-a-${rawId}`;
    const successId = `ag-s-${rawId}`;
    const accentPeak = theme.isLight ? 0.055 : 0.11;
    const successPeak = theme.isLight ? 0.035 : 0.07;

    return (
        <View pointerEvents="none" style={[StyleSheet.absoluteFill, style]}>
            <Svg width="100%" height="100%" preserveAspectRatio="none">
                <Defs>
                    <RadialGradient id={accentId} cx="88%" cy="90%" rx="65%" ry="42%">
                        <Stop offset="0%" stopColor={theme.accent} stopOpacity={accentPeak} />
                        <Stop
                            offset="50%"
                            stopColor={theme.accent}
                            stopOpacity={accentPeak * 0.35}
                        />
                        <Stop offset="100%" stopColor={theme.accent} stopOpacity={0} />
                    </RadialGradient>
                    <RadialGradient id={successId} cx="12%" cy="94%" rx="55%" ry="36%">
                        <Stop offset="0%" stopColor={theme.success} stopOpacity={successPeak} />
                        <Stop
                            offset="50%"
                            stopColor={theme.success}
                            stopOpacity={successPeak * 0.35}
                        />
                        <Stop offset="100%" stopColor={theme.success} stopOpacity={0} />
                    </RadialGradient>
                </Defs>
                <Rect x="0" y="0" width="100%" height="100%" fill={`url(#${accentId})`} />
                <Rect x="0" y="0" width="100%" height="100%" fill={`url(#${successId})`} />
            </Svg>
        </View>
    );
}

const styles = StyleSheet.create({
    headerOverlay: {
        position: "absolute",
        top: 0,
        left: 0,
        right: 0,
        zIndex: 10,
    },
    headerGradient: {
        position: "absolute",
        top: 0,
        left: 0,
        right: 0,
        bottom: -HEADER_FADE_TAIL,
    },
    bottomEdge: {
        position: "absolute",
        left: 0,
        right: 0,
        bottom: 0,
    },
    bottomSkirt: {
        position: "absolute",
        left: 0,
        right: 0,
        bottom: "100%",
        height: BOTTOM_SKIRT_HEIGHT,
    },
});
