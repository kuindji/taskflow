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

/** How far scrolled content runs on below the top edge of a `BottomDock`, as under a header. */
export const BOTTOM_DOCK_OVERLAP = 28;
/** Height of the fade at a `BottomDock`'s top edge: content scrolls clear of it at the end. */
export const BOTTOM_SKIRT_HEIGHT = BOTTOM_DOCK_OVERLAP + 28;
/** How far a floating header fades out below its measured height. */
export const HEADER_FADE_TAIL = 22;
/** The fade's opacity from the solid side out; a header and a bottom edge share its shape. */
const FADE_STOPS = [
    { at: 0, opacity: 1 },
    { at: 0.5, opacity: 0.82 },
    { at: 1, opacity: 0 },
] as const;
/** The part of a header's scrim that is solid. */
const HEADER_SOLID = 0.56;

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
                            {FADE_STOPS.map(({ at, opacity }) => (
                                <Stop
                                    key={at}
                                    offset={HEADER_SOLID + at * (1 - HEADER_SOLID)}
                                    stopColor={theme.background}
                                    stopOpacity={opacity}
                                />
                            ))}
                        </LinearGradient>
                    </Defs>
                    <Rect x="0" y="0" width="100%" height="100%" fill={`url(#${gradientId})`} />
                </Svg>
            </View>
            {children}
        </View>
    );
}

/** The header's fade upside down: clear at its top, the background colour at its bottom. */
function BottomFade({ style }: { style: StyleProp<ViewStyle> }): ReactElement {
    const theme = useTheme();
    const gradientId = `bf-${sanitizeSvgId(useId())}`;

    return (
        <View pointerEvents="none" style={[styles.bottomFade, style]}>
            <Svg width="100%" height="100%" preserveAspectRatio="none">
                <Defs>
                    <LinearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
                        {[...FADE_STOPS].reverse().map(({ at, opacity }) => (
                            <Stop
                                key={at}
                                offset={1 - at}
                                stopColor={theme.background}
                                stopOpacity={opacity}
                            />
                        ))}
                    </LinearGradient>
                </Defs>
                <Rect x="0" y="0" width="100%" height="100%" fill={`url(#${gradientId})`} />
            </Svg>
        </View>
    );
}

interface BottomDockProps {
    style?: StyleProp<ViewStyle>;
    children: ReactNode;
}

/**
 * In-flow chrome below a scroll view (the composer, a sheet's buttons). The scroll view runs on
 * `BOTTOM_DOCK_OVERLAP` under it and fades out there, so it has no visible edge.
 */
export function BottomDock({ style, children }: BottomDockProps): ReactElement {
    const theme = useTheme();
    return (
        <View style={[styles.bottomDock, style]}>
            <View
                pointerEvents="none"
                style={[styles.bottomDockFill, { backgroundColor: theme.background }]}
            />
            <BottomFade style={styles.bottomDockFade} />
            {children}
        </View>
    );
}

/**
 * Fades content out behind the main tab bar, from just above the bar (`barHeight` includes the
 * bottom safe area) as a header's scrim does from just below it.
 */
export function BottomEdgeFade({ barHeight }: { barHeight: number }): ReactElement {
    const theme = useTheme();
    const solid = Math.max(0, barHeight + HEADER_FADE_TAIL - BOTTOM_SKIRT_HEIGHT);
    return (
        <View
            pointerEvents="none"
            style={[styles.bottomEdge, { height: solid, backgroundColor: theme.background }]}>
            <BottomFade style={styles.bottomEdgeFade} />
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
    bottomFade: {
        position: "absolute",
        left: 0,
        right: 0,
        height: BOTTOM_SKIRT_HEIGHT,
    },
    bottomEdgeFade: { bottom: "100%" },
    bottomDock: { marginTop: -BOTTOM_DOCK_OVERLAP, zIndex: 2 },
    bottomDockFill: {
        position: "absolute",
        left: 0,
        right: 0,
        top: BOTTOM_DOCK_OVERLAP,
        bottom: 0,
    },
    bottomDockFade: { top: BOTTOM_DOCK_OVERLAP - BOTTOM_SKIRT_HEIGHT },
});
