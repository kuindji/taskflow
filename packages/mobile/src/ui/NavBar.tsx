import type { ReactElement, ReactNode } from "react";
import { StyleSheet, Text, View } from "react-native";

import { useTheme } from "../theme/useTheme";
import { TextButton } from "./Button";
import { TYPE } from "./type";

/** The preview's navbar: Back on the left, a centred title, an optional action on the right. */
export function NavBar(props: {
    title?: string;
    onBack?: () => void;
    right?: ReactNode;
}): ReactElement {
    const theme = useTheme();
    return (
        <View style={styles.bar}>
            <View style={styles.side}>
                {props.onBack ? <TextButton label="Back" onPress={props.onBack} /> : null}
            </View>
            <Text numberOfLines={1} style={[styles.title, { color: theme.foreground }]}>
                {props.title ?? ""}
            </Text>
            <View style={[styles.side, styles.right]}>{props.right}</View>
        </View>
    );
}

const styles = StyleSheet.create({
    bar: { flexDirection: "row", alignItems: "center", paddingHorizontal: 16, minHeight: 44 },
    side: { width: 72 },
    right: { alignItems: "flex-end" },
    title: { flex: 1, textAlign: "center", fontSize: TYPE.body, fontWeight: "600" },
});
