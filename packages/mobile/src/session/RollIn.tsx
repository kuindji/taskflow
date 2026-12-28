import { useLayoutEffect, useMemo, useState, type ReactElement, type ReactNode } from "react";
import { Animated, Easing, StyleSheet } from "react-native";

import { useReduceMotion } from "../native/use-reduce-motion";

const ROLL_MS = 260;

/** Lets its content come down into place each time `count` goes up. */
export function RollIn({ count, children }: { count: number; children: ReactNode }): ReactElement {
    const reduceMotion = useReduceMotion();
    const [progress] = useState(() => new Animated.Value(1));
    // Once the new content is there: an animation started before its render can get lost in it.
    useLayoutEffect(() => {
        if (count === 0 || reduceMotion) return undefined;
        progress.setValue(0);
        const animation = Animated.timing(progress, {
            toValue: 1,
            duration: ROLL_MS,
            easing: Easing.bezier(0.22, 1, 0.36, 1),
            useNativeDriver: true,
        });
        animation.start();
        return () => {
            animation.stop();
            // Never left halfway, where the text couldn't be read.
            progress.setValue(1);
        };
    }, [count, progress, reduceMotion]);
    const moving = useMemo(
        () => ({
            opacity: progress,
            transform: [
                { translateY: progress.interpolate({ inputRange: [0, 1], outputRange: [-14, 0] }) },
            ],
        }),
        [progress],
    );
    return <Animated.View style={[styles.fill, moving]}>{children}</Animated.View>;
}

const styles = StyleSheet.create({ fill: { flex: 1 } });
