import { useEffect, useRef, useState, type ReactElement, type ReactNode } from "react";
import {
    Dimensions,
    Keyboard,
    LayoutAnimation,
    Platform,
    StyleSheet,
    View,
    type HostInstance,
} from "react-native";

import { keyboardOverlap } from "../lib/keyboard-overlap";

const SHOW_EVENT = Platform.OS === "ios" ? "keyboardWillChangeFrame" : "keyboardDidShow";

/**
 * Keeps its content above the keyboard. `KeyboardAvoidingView` compares its parent-relative frame
 * with the keyboard's screen position, which misses the navigation bar above this screen; this
 * measures the container in window coordinates instead, so it works under any header or in a pane.
 */
export function KeyboardAvoider(props: { children: ReactNode }): ReactElement {
    const containerRef = useRef<HostInstance | null>(null);
    const [inset, setInset] = useState(0);

    useEffect(() => {
        const show = Keyboard.addListener(SHOW_EVENT, (event) => {
            // iOS reports a zero-origin frame during cross-fade transitions; it is not a keyboard.
            if (event.endCoordinates.screenY === 0) return;
            containerRef.current?.measureInWindow((x, y, width, height) => {
                const keyboard = event.endCoordinates;
                const next = keyboardOverlap(
                    { x, y, width, height },
                    {
                        x: keyboard.screenX,
                        width: keyboard.width,
                        top: keyboard.screenY,
                        height: keyboard.height,
                    },
                    Dimensions.get("window").height,
                );
                LayoutAnimation.configureNext(
                    LayoutAnimation.create(
                        event.duration > 0 ? event.duration : 250,
                        "keyboard",
                        "opacity",
                    ),
                );
                setInset(next);
            });
        });
        const hide = Keyboard.addListener("keyboardDidHide", () => setInset(0));
        return () => {
            show.remove();
            hide.remove();
        };
    }, []);

    return (
        <View ref={containerRef} style={styles.fill}>
            <View style={[styles.fill, { paddingBottom: inset }]}>{props.children}</View>
        </View>
    );
}

const styles = StyleSheet.create({ fill: { flex: 1 } });
