import { useEffect, useState, type ReactElement } from "react";
import { AccessibilityInfo, Animated, StyleSheet } from "react-native";

import type { PillStatus } from "../lib/sidebar-model";
import { useTheme } from "../theme/useTheme";

/**
 * 8 pt status dot mirroring desktop `StatusDot`:
 * - working: `success`
 * - input (an SDK request waits for an answer): `info`, steady
 * - attention: `warning`, pulsing
 * - initializing: `mutedForeground`, pulsing
 * - idle: hollow `border` ring (`destructive` ring when interrupted)
 */
export function StatusDot(props: {
    status: PillStatus;
    interrupted?: boolean;
    size?: number;
}): ReactElement {
    const theme = useTheme();
    const size = props.size ?? 8;
    const [opacity] = useState(() => new Animated.Value(1));
    const [reduceMotion, setReduceMotion] = useState(false);

    useEffect(() => {
        let active = true;
        void AccessibilityInfo.isReduceMotionEnabled().then((enabled) => {
            if (active) setReduceMotion(enabled);
        });
        const sub = AccessibilityInfo.addEventListener("reduceMotionChanged", setReduceMotion);
        return () => {
            active = false;
            sub.remove();
        };
    }, []);

    const pulses =
        !reduceMotion && (props.status === "attention" || props.status === "initializing");

    useEffect(() => {
        if (!pulses) {
            opacity.setValue(1);
            return;
        }
        const loop = Animated.loop(
            Animated.sequence([
                Animated.timing(opacity, {
                    toValue: 0.45,
                    duration: 1000,
                    useNativeDriver: true,
                }),
                Animated.timing(opacity, {
                    toValue: 1,
                    duration: 1000,
                    useNativeDriver: true,
                }),
            ]),
        );
        loop.start();
        return () => {
            loop.stop();
            opacity.setValue(1);
        };
    }, [pulses, opacity]);

    const colorStyle =
        props.status === "working"
            ? { backgroundColor: theme.success }
            : props.status === "input"
              ? { backgroundColor: theme.info }
              : props.status === "attention"
                ? { backgroundColor: theme.warning }
                : props.status === "initializing"
                  ? { backgroundColor: theme.mutedForeground }
                  : {
                        backgroundColor: "transparent",
                        borderWidth: 1.5,
                        borderColor: props.interrupted ? theme.destructive : theme.border,
                    };

    return (
        <Animated.View
            style={[
                styles.dot,
                { width: size, height: size, borderRadius: size / 2, opacity },
                colorStyle,
            ]}
        />
    );
}

const styles = StyleSheet.create({
    dot: { flexShrink: 0 },
});
