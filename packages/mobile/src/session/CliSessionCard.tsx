import type { ReactElement } from "react";
import { StyleSheet, Text, View } from "react-native";

import { cliActivityLabel, type PillModel } from "../lib/sidebar-model";
import { useTheme } from "../theme/useTheme";
import { TYPE } from "../ui/type";

/** A CLI session: this app can only show where it runs and its status. */
export function CliSessionCard(props: {
    pill: PillModel;
    machineLabel: string;
    workspaceTitle: string;
}): ReactElement {
    const theme = useTheme();
    const { pill, machineLabel } = props;
    const status = cliActivityLabel(pill);
    return (
        <View style={styles.center}>
            <Text style={[styles.heading, { color: theme.foreground }]}>
                Running in a terminal on {machineLabel}
            </Text>
            <Text style={[styles.body, { color: theme.mutedForeground }]}>
                {pill.type} runs in a terminal tab on {machineLabel}, so this app can only show its
                status. Open {props.workspaceTitle} on the Mac to type into it.
            </Text>
            <Text
                style={[
                    styles.status,
                    { color: status.tone === "warning" ? theme.warning : theme.mutedForeground },
                ]}>
                {status.text}
            </Text>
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
