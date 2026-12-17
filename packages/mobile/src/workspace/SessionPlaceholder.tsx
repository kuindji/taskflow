import type { SessionRef } from "@taskflow/shared";
import type { ReactElement } from "react";
import { StyleSheet, Text, View } from "react-native";

import { useTheme } from "../theme/useTheme";
import { TYPE } from "../ui/type";

/**
 * Placeholder session view until Section 6 builds the live SDK chat feed.
 * CLI sessions already render their final read-only copy.
 */
export function SessionPlaceholder(props: {
    label: string;
    type: SessionRef["type"];
    mode: "sdk" | "cli";
    workspaceTitle: string;
    machineLabel: string;
    statusText?: string;
}): ReactElement {
    const theme = useTheme();

    if (props.mode === "cli") {
        return (
            <View style={styles.center}>
                <Text style={[styles.heading, { color: theme.foreground }]}>
                    Running in a terminal on {props.machineLabel}
                </Text>
                <Text style={[styles.body, { color: theme.mutedForeground }]}>
                    {props.type} ({props.label}) runs in a terminal tab in {props.workspaceTitle}.
                    Open it on {props.machineLabel} to type into it.
                </Text>
            </View>
        );
    }

    return (
        <View style={styles.center}>
            <Text style={[styles.heading, { color: theme.foreground }]}>{props.label}</Text>
            <Text style={[styles.body, { color: theme.mutedForeground }]}>
                {props.type}
                {props.statusText ? ` · ${props.statusText}` : ""} in {props.workspaceTitle}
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
        gap: 8,
    },
    heading: { fontSize: TYPE.title, fontWeight: "700", textAlign: "center" },
    body: { fontSize: TYPE.second, lineHeight: 22, textAlign: "center", maxWidth: 420 },
});
