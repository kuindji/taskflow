import { contrastRatio, mixColors } from "@taskflow/shared";
import type { ReactElement } from "react";
import { StyleSheet, View } from "react-native";

import { sessionRowLabel, type PillModel } from "../lib/sidebar-model";
import type { MobileTheme } from "../lib/theme-build";
import { useTheme } from "../theme/useTheme";
import { AppText } from "../ui/AppText";
import { RADIUS } from "../ui/tokens";
import { StatusDot } from "./StatusDot";

function pendingForeground(theme: MobileTheme): string {
    return contrastRatio(theme.background, theme.warning) >=
        contrastRatio(theme.foreground, theme.warning)
        ? theme.background
        : theme.foreground;
}

function resolveAgentColors(
    theme: MobileTheme,
    pill: PillModel,
): { readonly fill: string; readonly text: string; readonly border: string } {
    if (pill.type === "claude") {
        return {
            fill: theme.agentClaudeFill,
            text: theme.agentClaudeText,
            border: theme.agentClaudeBorder,
        };
    }
    if (pill.type === "codex" || (pill.type !== "shell" && pill.mode === "sdk")) {
        return {
            fill: theme.agentCodexFill,
            text: theme.agentCodexText,
            border: theme.agentCodexBorder,
        };
    }
    return {
        fill: theme.agentShellFill,
        text: theme.agentShellText,
        border: theme.agentShellBorder,
    };
}

/** Warning-filled pending request count badge, reused by AgentPill and iPad TabBar. */
export function PendingCountBadge(props: { count: number }): ReactElement | null {
    const theme = useTheme();
    if (props.count <= 0) return null;
    return (
        <View style={[styles.pending, { backgroundColor: theme.warning }]}>
            <AppText
                weight="bold"
                style={[styles.pendingText, { color: pendingForeground(theme) }]}>
                {props.count}
            </AppText>
        </View>
    );
}

/** Desktop-colored full-pill agent badge: status dot, lowercase type, compact SDK chip, count. */
export function AgentPill(props: { pill: PillModel }): ReactElement {
    const theme = useTheme();
    const { pill } = props;
    const statusText = sessionRowLabel(pill).text;
    const colors = resolveAgentColors(theme, pill);
    const sdkFill = mixColors(theme.background, colors.fill, 0.5);

    return (
        <View
            accessible
            accessibilityLabel={`${pill.type}, ${statusText}`}
            style={[
                styles.pill,
                {
                    backgroundColor: colors.fill,
                    borderColor: colors.border,
                },
            ]}>
            <StatusDot status={pill.status} interrupted={pill.state === "interrupted"} size={7} />
            <AppText
                weight="medium"
                numberOfLines={1}
                style={[styles.type, { color: colors.text }]}>
                {pill.type}
            </AppText>
            {pill.mode === "sdk" ? (
                <View style={[styles.sdkTag, { backgroundColor: sdkFill }]}>
                    <AppText weight="bold" style={[styles.sdkText, { color: colors.text }]}>
                        SDK
                    </AppText>
                </View>
            ) : null}
            <PendingCountBadge count={pill.pending} />
        </View>
    );
}

const styles = StyleSheet.create({
    pill: {
        flexDirection: "row",
        alignItems: "center",
        gap: 5,
        height: 21,
        paddingHorizontal: 8,
        borderRadius: RADIUS.pill,
        borderWidth: StyleSheet.hairlineWidth,
    },
    type: {
        fontSize: 11.5,
        lineHeight: 14,
    },
    sdkTag: {
        paddingHorizontal: 4,
        borderRadius: RADIUS.pill,
        height: 13,
        justifyContent: "center",
    },
    sdkText: {
        fontSize: 8.5,
        lineHeight: 11,
    },
    pending: {
        paddingHorizontal: 4,
        borderRadius: RADIUS.pill,
        minWidth: 15,
        height: 14,
        alignItems: "center",
        justifyContent: "center",
    },
    pendingText: {
        fontSize: 9,
        lineHeight: 11,
    },
});
