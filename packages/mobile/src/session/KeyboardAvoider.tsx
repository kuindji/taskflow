import { useEffect, useMemo, useRef, useState, type ReactElement, type ReactNode } from "react";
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
import { AvailableHeightContext } from "./available-height";

const SHOW_EVENT = Platform.OS === "ios" ? "keyboardWillChangeFrame" : "keyboardDidShow";

/**
 * Keeps its content above the keyboard. `KeyboardAvoidingView` compares its parent-relative frame
 * with the keyboard's screen position, which misses the navigation bar above this screen; this
 * measures the container in window coordinates instead, so it works under any header or in a pane.
 */
export function KeyboardAvoider(props: { children: ReactNode }): ReactElement {
    const containerRef = useRef<HostInstance | null>(null);
    const [inset, setInset] = useState(0);
    const [height, setHeight] = useState<number | null>(null);
    const available = useMemo(
        () => (height === null ? null : { full: height, free: height - inset }),
        [height, inset],
    );

    useEffect(() => {
        let current = 0;
        let seq = 0;
        const apply = (next: number) => {
            current = next;
            setInset(next);
        };
        const show = Keyboard.addListener(SHOW_EVENT, (event) => {
            // iOS reports a zero-origin frame during cross-fade transitions; it is not a keyboard.
            if (event.endCoordinates.screenY === 0) return;
            const token = ++seq;
            containerRef.current?.measureInWindow((x, y, width, height) => {
                if (token !== seq) return;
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
                // This animates whatever commit comes next. Without a change here that would be
                // somebody else's, such as the one that opens another chat.
                if (next === current) return;
                // Updates only: animating removed views too crashes the app when the screen
                // around them goes away first.
                LayoutAnimation.configureNext({
                    duration: event.duration > 0 ? event.duration : 250,
                    update: { type: "keyboard" },
                });
                apply(next);
            });
        });
        const hide = Keyboard.addListener("keyboardDidHide", () => {
            seq += 1;
            apply(0);
        });
        return () => {
            seq += 1;
            show.remove();
            hide.remove();
        };
    }, []);

    return (
        <View
            ref={containerRef}
            onLayout={(event) => setHeight(event.nativeEvent.layout.height)}
            style={styles.fill}>
            <View style={[styles.fill, { paddingBottom: inset }]}>
                <AvailableHeightContext.Provider value={available}>
                    {props.children}
                </AvailableHeightContext.Provider>
            </View>
        </View>
    );
}

const styles = StyleSheet.create({ fill: { flex: 1 } });
