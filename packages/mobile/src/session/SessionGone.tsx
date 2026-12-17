import { useEffect, type ReactElement } from "react";
import { StyleSheet, Text, View } from "react-native";

import { useTheme } from "../theme/useTheme";
import { TYPE } from "../ui/type";

const POP_AFTER_MS = 1500;

/** "This session has ended." On the iPhone `onGone` pops back after 1.5 s; on two panes it is omitted. */
export function SessionGone(props: { onGone?: () => void }): ReactElement {
    const theme = useTheme();
    const { onGone } = props;
    useEffect(() => {
        if (!onGone) return undefined;
        const timer = setTimeout(onGone, POP_AFTER_MS);
        return () => clearTimeout(timer);
    }, [onGone]);
    return (
        <View style={styles.center}>
            <Text style={[styles.text, { color: theme.mutedForeground }]}>
                This session has ended.
            </Text>
        </View>
    );
}

const styles = StyleSheet.create({
    center: { flex: 1, alignItems: "center", justifyContent: "center", padding: 24 },
    text: { fontSize: TYPE.second },
});
