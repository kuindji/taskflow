import { mixColors } from "@taskflow/shared";
import type { ReactElement } from "react";
import { StyleSheet, Text, View } from "react-native";

import type { GitBadgeModel } from "../lib/sidebar-model";
import { FONT_CODE } from "../theme/ThemeProvider";
import { useTheme } from "../theme/useTheme";
import { BranchIcon } from "../ui/Icons";

/** Compact git badge for project rows and task cards. */
export function GitBadge(props: { git: GitBadgeModel }): ReactElement {
    const theme = useTheme();
    const { git } = props;
    const borderColor = mixColors(theme.border, theme.background, 0.6);
    const backgroundColor = mixColors(theme.muted, theme.background, 0.5);

    if (git.failed) {
        return (
            <View
                accessible
                accessibilityLabel="Worktree setup failed"
                style={[styles.badge, { borderColor, backgroundColor }]}>
                <BranchIcon color={theme.destructive} />
                <Text style={[styles.code, { color: theme.destructive }]}>setup failed</Text>
            </View>
        );
    }

    const hasDiff = git.additions > 0 || git.deletions > 0;
    const parts: string[] = [];
    if (git.branch) parts.push(`branch ${git.branch}`);
    if (git.behind > 0) parts.push(`${git.behind} behind`);
    if (hasDiff) parts.push(`+${git.additions} -${git.deletions}`);

    return (
        <View
            accessible
            accessibilityLabel={parts.length > 0 ? parts.join(", ") : "git worktree"}
            style={[styles.badge, { borderColor, backgroundColor }]}>
            <BranchIcon color={theme.mutedForeground} />
            {git.behind > 0 ? (
                <Text style={[styles.code, { color: theme.info }]}>↓{git.behind}</Text>
            ) : null}
            {hasDiff ? (
                <>
                    <Text style={[styles.code, { color: theme.success }]}>+{git.additions}</Text>
                    <Text style={[styles.code, { color: theme.destructive }]}>
                        -{git.deletions}
                    </Text>
                </>
            ) : null}
        </View>
    );
}

const styles = StyleSheet.create({
    badge: {
        flexDirection: "row",
        alignItems: "center",
        gap: 4,
        height: 22,
        paddingHorizontal: 6,
        borderRadius: 5,
        borderWidth: 1,
    },
    code: {
        fontFamily: FONT_CODE,
        fontSize: 11,
        fontWeight: "500",
    },
});
