import { useEffect, useMemo, useState, type ReactElement } from "react";
import { Animated, PanResponder, Pressable, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import type { MobileAlert } from "../lib/alert-detector";
import { useTheme } from "../theme/useTheme";
import { TYPE } from "../ui/type";

const VISIBLE_MS = 5_000;
const SWIPE_DISMISS_DY = -24;
const DOT = 8;

/**
 * One alert at the top of the screen, under the safe area: a card with a warning dot (a muted
 * one for an exit). It hides after 5 s or on a swipe up; a tap opens it.
 */
export function AlertBanner(props: {
    alert: MobileAlert;
    /** Alerts this one replaced while it was showing. */
    more: number;
    onPress: () => void;
    /** Hides the banner if it still shows `alertId`. Must be stable. */
    onDismiss: (alertId: string) => void;
}): ReactElement {
    const theme = useTheme();
    const insets = useSafeAreaInsets();
    const [offset] = useState(() => new Animated.Value(-120));
    const { onDismiss } = props;
    const alertId = props.alert.id;

    // Slide in, and restart the 5 s timer, for each new alert.
    useEffect(() => {
        Animated.spring(offset, { toValue: 0, useNativeDriver: true, bounciness: 4 }).start();
        const timer = setTimeout(() => onDismiss(alertId), VISIBLE_MS);
        return () => clearTimeout(timer);
    }, [alertId, offset, onDismiss]);

    const pan = useMemo(
        () =>
            PanResponder.create({
                onMoveShouldSetPanResponder: (_e, g) =>
                    g.dy < -6 && Math.abs(g.dy) > Math.abs(g.dx),
                onPanResponderMove: (_e, g) => offset.setValue(Math.min(0, g.dy)),
                onPanResponderRelease: (_e, g) => {
                    if (g.dy < SWIPE_DISMISS_DY) {
                        Animated.timing(offset, {
                            toValue: -160,
                            duration: 160,
                            useNativeDriver: true,
                        }).start(({ finished }) => {
                            // A newer alert's spring interrupts this; it must stay.
                            if (finished) onDismiss(alertId);
                        });
                        return;
                    }
                    Animated.spring(offset, { toValue: 0, useNativeDriver: true }).start();
                },
            }),
        [offset, onDismiss, alertId],
    );

    const exited = props.alert.kind === "exited";
    return (
        <Animated.View
            pointerEvents="box-none"
            style={[styles.wrap, { top: insets.top + 6, transform: [{ translateY: offset }] }]}
            {...pan.panHandlers}>
            <Pressable
                accessibilityRole="button"
                accessibilityLabel={props.alert.text}
                accessibilityHint={exited ? "Opens the workspace" : "Opens the session"}
                onPress={props.onPress}
                style={[styles.card, { backgroundColor: theme.card, borderColor: theme.border }]}>
                <View
                    style={[
                        styles.dot,
                        { backgroundColor: exited ? theme.mutedForeground : theme.warning },
                    ]}
                />
                <Text numberOfLines={2} style={[styles.text, { color: theme.cardForeground }]}>
                    {props.alert.text}
                </Text>
                {props.more > 0 ? (
                    <Text style={[styles.more, { color: theme.mutedForeground }]}>
                        +{props.more} more
                    </Text>
                ) : null}
            </Pressable>
        </Animated.View>
    );
}

const styles = StyleSheet.create({
    wrap: {
        position: "absolute",
        left: 12,
        right: 12,
        alignItems: "center",
    },
    card: {
        width: "100%",
        maxWidth: 520,
        minHeight: 52,
        flexDirection: "row",
        alignItems: "center",
        gap: 10,
        paddingHorizontal: 16,
        paddingVertical: 12,
        borderRadius: 16,
        borderWidth: StyleSheet.hairlineWidth,
    },
    dot: { width: DOT, height: DOT, borderRadius: DOT / 2 },
    text: { flex: 1, fontSize: TYPE.second, fontWeight: "500" },
    more: { fontSize: TYPE.caption },
});
