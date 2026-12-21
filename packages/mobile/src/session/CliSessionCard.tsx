import type { ReactElement } from "react";
import { StyleSheet, View } from "react-native";

import { cliCardText, type PillModel } from "../lib/sidebar-model";
import { StatusDot } from "../sidebar/StatusDot";
import { useTheme } from "../theme/useTheme";
import { AppText } from "../ui/AppText";
import { PenIcon } from "../ui/PenIcon";
import { RADIUS } from "../ui/tokens";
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
            <View style={[styles.badge, { backgroundColor: theme.card }]}>
                <PenIcon name="terminal" color={theme.accent} size={28} />
            </View>
            <AppText weight="semibold" style={[styles.heading, { color: theme.foreground }]}>
                {heading}
            </AppText>
            <AppText style={[styles.body, { color: theme.mutedForeground }]}>{body}</AppText>
            {status ? (
                <View style={[styles.statusPill, { backgroundColor: theme.agentShellFill }]}>
                    <StatusDot
                        status={props.pill.status}
                        interrupted={props.pill.state === "interrupted"}
                        size={8}
                    />
                    <AppText
                        weight="semibold"
                        style={[styles.status, { color: theme.agentShellText }]}>
                        {status.text}
                    </AppText>
                </View>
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
        gap: 12,
    },
    badge: {
        width: 64,
        height: 64,
        borderRadius: 22,
        alignItems: "center",
        justifyContent: "center",
        marginBottom: 4,
    },
    heading: {
        fontSize: 22,
        lineHeight: 28,
        textAlign: "center",
    },
    body: {
        fontSize: TYPE.second,
        lineHeight: 22,
        textAlign: "center",
        maxWidth: 420,
    },
    statusPill: {
        marginTop: 4,
        flexDirection: "row",
        alignItems: "center",
        gap: 7,
        paddingHorizontal: 14,
        paddingVertical: 7,
        borderRadius: RADIUS.pill,
    },
    status: {
        fontSize: TYPE.sm,
        lineHeight: 18,
    },
});
