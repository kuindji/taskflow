import type { ReactElement } from "react";
import { StyleSheet, Text, View } from "react-native";

import { cliCardText, type PillModel } from "../lib/sidebar-model";
import { useTheme } from "../theme/useTheme";
import { TYPE } from "../ui/type";

/** A CLI session: this app can only show where it runs and its state. */
export function CliSessionCard(props: {
    pill: PillModel;
    machineLabel: string;
    workspaceTitle: string;
    topInset?: number;
}): ReactElement {
    const theme = useTheme();
    const { heading, body, status } = cliCardText(
        props.pill,
        props.machineLabel,
        props.workspaceTitle,
    );
    const topInset = props.topInset ?? 0;
    return (
        <View style={[styles.center, topInset > 0 && { paddingTop: topInset }]}>
            <Text style={[styles.heading, { color: theme.foreground }]}>{heading}</Text>
            <Text style={[styles.body, { color: theme.mutedForeground }]}>{body}</Text>
            {status ? (
                <Text
                    style={[
                        styles.status,
                        {
                            color:
                                status.tone === "warning" ? theme.warning : theme.mutedForeground,
                        },
                    ]}>
                    {status.text}
                </Text>
            ) : null}
        </View>
    );
}

const styles = StyleSheet.create({
    center: {
        flex: 1,
        alignItems: "center",
        justifyContent: "center",
        paddingHorizontal: 28,
        gap: 10,
    },
    heading: { fontSize: TYPE.title, fontWeight: "700", textAlign: "center" },
    body: { fontSize: TYPE.second, lineHeight: 22, textAlign: "center", maxWidth: 420 },
    status: { fontSize: TYPE.second, fontWeight: "600" },
});
