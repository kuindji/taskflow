import { REVEAL_CLOSE, REVEAL_OPEN } from "@taskflow/session-ui/core";
import { useEffect, useMemo, useRef, useState, type ReactElement, type ReactNode } from "react";
import { Animated, Easing, StyleSheet, View } from "react-native";

import { useReduceMotion } from "../native/use-reduce-motion";

/** Moves `progress` to 1 for open or to 0 for closed, with a reveal's timing. */
function revealAnimation(
    progress: Animated.Value,
    open: boolean,
    reduceMotion: boolean,
    useNativeDriver: boolean,
): Animated.CompositeAnimation {
    const { ms, curve } = open ? REVEAL_OPEN : REVEAL_CLOSE;
    return Animated.timing(progress, {
        toValue: open ? 1 : 0,
        duration: reduceMotion ? 0 : ms,
        easing: Easing.bezier(...curve),
        useNativeDriver,
    });
}

/** 1 for open and 0 for closed, for a transform or an opacity that moves along with a `Reveal`. */
export function useRevealProgress(open: boolean): Animated.Value {
    const reduceMotion = useReduceMotion();
    const [progress] = useState(() => new Animated.Value(open ? 1 : 0));
    useEffect(() => {
        const animation = revealAnimation(progress, open, reduceMotion, true);
        animation.start();
        return () => animation.stop();
    }, [progress, open, reduceMotion]);
    return progress;
}

/**
 * Opens and closes its content by height. Its content stays mounted, so what was typed survives,
 * but can't be reached while closed.
 */
export function Reveal({
    open,
    appear = false,
    onClosed,
    children,
}: {
    open: boolean;
    /** Animate the first render, too. */
    appear?: boolean;
    /** Closing has finished. */
    onClosed?: () => void;
    children: ReactNode;
}): ReactElement {
    const reduceMotion = useReduceMotion();
    const [progress] = useState(() => new Animated.Value(open && !appear ? 1 : 0));
    const [height, setHeight] = useState<number | null>(null);
    /** Open and at rest, the height is the content's own. */
    const [settled, setSettled] = useState(!appear);
    const [prevOpen, setPrevOpen] = useState(open);
    if (prevOpen !== open) {
        setPrevOpen(open);
        setSettled(false);
    }

    const onClosedRef = useRef(onClosed);
    useEffect(() => {
        onClosedRef.current = onClosed;
    }, [onClosed]);

    // Nothing to open to until the content has been laid out.
    const ready = !open || height !== null;
    useEffect(() => {
        if (settled || !ready) return undefined;
        const animation = revealAnimation(progress, open, reduceMotion, false);
        animation.start(({ finished }) => {
            if (!finished) return;
            setSettled(true);
            if (!open) onClosedRef.current?.();
        });
        return () => animation.stop();
    }, [progress, open, settled, ready, reduceMotion]);

    const animatedHeight = useMemo(
        () => Animated.multiply(progress, height ?? 0),
        [progress, height],
    );
    const atRest = open && settled;
    return (
        <Animated.View
            accessibilityElementsHidden={!open}
            importantForAccessibility={open ? "auto" : "no-hide-descendants"}
            pointerEvents={open ? "auto" : "none"}
            style={[
                styles.clip,
                atRest ? styles.atRest : { height: animatedHeight, opacity: progress },
            ]}>
            <View
                onLayout={(event) => setHeight(event.nativeEvent.layout.height)}
                style={atRest ? undefined : styles.moving}>
                {children}
            </View>
        </Animated.View>
    );
}

const styles = StyleSheet.create({
    clip: { overflow: "hidden" },
    atRest: { height: "auto", opacity: 1 },
    // Out of the flow, or the box's height would limit the content's own.
    moving: { position: "absolute", top: 0, left: 0, right: 0 },
});
