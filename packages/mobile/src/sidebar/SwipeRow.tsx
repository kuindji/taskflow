import { useContext, useEffect, useState, type ReactElement, type ReactNode } from "react";
import { Animated, PanResponder, Pressable, StyleSheet, View } from "react-native";

import { claimsSwipe, settlesOpen, SWIPE_ACTION_WIDTH, type SwipeGroup } from "../lib/swipe-row";
import { useTheme } from "../theme/useTheme";
import { AppText } from "../ui/AppText";
import { PenIcon } from "../ui/PenIcon";
import { SwipeGroupContext } from "./swipe-context";

const SETTLE_MS = 160;

/** `moving` also covers the way back to `closed`. */
type SwipePhase = "closed" | "moving" | "open";

function createSwipeController(group: SwipeGroup, onPhase: (phase: SwipePhase) => void) {
    // Not on the native driver: a press on the button is measured against the laid out position.
    const x = new Animated.Value(0);
    let enabled = false;
    let open = false;
    let start = 0;
    /** How far the finger had gone when the row took the touch: `dx` starts again from there. */
    let claimedAt = 0;

    function settle(next: boolean): void {
        open = next;
        if (open) {
            group.opened(close);
            onPhase("open");
        } else {
            group.closed(close);
        }
        Animated.timing(x, {
            toValue: open ? -SWIPE_ACTION_WIDTH : 0,
            duration: SETTLE_MS,
            useNativeDriver: false,
        }).start(({ finished }) => {
            if (finished && !open) onPhase("closed");
        });
    }
    function close(): void {
        settle(false);
    }

    const { panHandlers } = PanResponder.create({
        onMoveShouldSetPanResponder: (_event, { dx, dy }) => {
            claimedAt = dx;
            return enabled && (claimsSwipe(dx, dy) || (open && claimsSwipe(-dx, dy)));
        },
        onPanResponderTerminationRequest: () => false,
        onPanResponderGrant: () => {
            start = open ? -SWIPE_ACTION_WIDTH : 0;
            x.stopAnimation();
            onPhase("moving");
        },
        onPanResponderMove: (_event, { dx }) => {
            x.setValue(Math.min(0, Math.max(-SWIPE_ACTION_WIDTH, start + dx)));
        },
        onPanResponderRelease: (_event, { dx, vx }) =>
            settle(enabled && settlesOpen(start + claimedAt + dx, vx)),
        onPanResponderTerminate: (_event, { dx }) =>
            settle(enabled && settlesOpen(start + claimedAt + dx, 0)),
    });

    return {
        x,
        panHandlers,
        close,
        touched: () => group.touchedRow(close),
        setEnabled(next: boolean) {
            enabled = next;
            if (!enabled && open) close();
        },
        dispose() {
            x.stopAnimation();
            group.closed(close);
        },
    };
}

/** A sidebar row's header: a swipe to the left reveals one button on its right. */
export function SwipeRow(props: {
    actionLabel: string;
    onAction: () => void;
    enabled: boolean;
    children: ReactNode;
}): ReactElement {
    const theme = useTheme();
    const group = useContext(SwipeGroupContext);
    const [phase, setPhase] = useState<SwipePhase>("closed");
    const [controller] = useState(() => createSwipeController(group, setPhase));

    useEffect(() => controller.setEnabled(props.enabled), [controller, props.enabled]);
    useEffect(() => () => controller.dispose(), [controller]);

    return (
        <View
            onTouchStart={controller.touched}
            // Only while something is swiped out: clipping also cuts the row's touch margins.
            style={phase === "closed" ? undefined : styles.clip}>
            <Animated.View
                style={{ transform: [{ translateX: controller.x }] }}
                {...controller.panHandlers}>
                {props.children}
                {phase === "closed" ? null : (
                    <>
                        {phase === "open" ? (
                            <Pressable
                                accessible={false}
                                onPress={controller.close}
                                style={StyleSheet.absoluteFill}
                            />
                        ) : null}
                        <Pressable
                            // VoiceOver has the action on the row itself.
                            accessible={false}
                            onPress={props.onAction}
                            style={({ pressed }) => [
                                styles.action,
                                { backgroundColor: theme.accent },
                                pressed && styles.pressed,
                            ]}>
                            <PenIcon name="chats" color={theme.accentForeground} size={15} />
                            <AppText
                                weight="semibold"
                                style={[styles.label, { color: theme.accentForeground }]}>
                                {props.actionLabel}
                            </AppText>
                        </Pressable>
                    </>
                )}
            </Animated.View>
        </View>
    );
}

const styles = StyleSheet.create({
    clip: { overflow: "hidden" },
    action: {
        position: "absolute",
        top: 2,
        bottom: 2,
        right: -SWIPE_ACTION_WIDTH,
        width: SWIPE_ACTION_WIDTH - 4,
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "center",
        gap: 6,
        borderRadius: 14,
    },
    pressed: { opacity: 0.7 },
    label: { fontSize: 13, lineHeight: 17 },
});
