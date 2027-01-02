import { useEffect, useRef, type ReactElement } from "react";
import { StyleSheet, View } from "react-native";

import { useTheme } from "../theme/useTheme";
import { AppText } from "../ui/AppText";
import { TYPE } from "../ui/type";

const POP_AFTER_MS = 1500;

/** "This session has ended." After 1.5 s `onGone` leaves the screen. */
export function SessionGone(props: { onGone?: () => void; topInset?: number }): ReactElement {
    const theme = useTheme();
    const { onGone } = props;
    const topInset = props.topInset ?? 0;
    const onGoneRef = useRef(onGone);
    useEffect(() => {
        onGoneRef.current = onGone;
    }, [onGone]);
    const hasOnGone = Boolean(onGone);
    useEffect(() => {
        if (!hasOnGone) return undefined;
        const timer = setTimeout(() => onGoneRef.current?.(), POP_AFTER_MS);
        return () => clearTimeout(timer);
    }, [hasOnGone]);
    return (
        <View style={[styles.center, topInset > 0 && { paddingTop: topInset + 24 }]}>
            <AppText style={[styles.text, { color: theme.mutedForeground }]}>
                This session has ended.
            </AppText>
        </View>
    );
}

const styles = StyleSheet.create({
    center: { flex: 1, alignItems: "center", justifyContent: "center", padding: 24 },
    text: { fontSize: TYPE.second, lineHeight: 22 },
});
