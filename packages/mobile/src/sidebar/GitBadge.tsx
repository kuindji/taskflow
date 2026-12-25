import type { ReactElement } from "react";
import { StyleSheet, View } from "react-native";

import { projectGitBadgeMode, type GitBadgeModel } from "../lib/sidebar-model";
import { useTheme } from "../theme/useTheme";
import { AppText } from "../ui/AppText";
import { PenIcon } from "../ui/PenIcon";
import { RADIUS } from "../ui/tokens";

/**
 * Compact borderless git badge for project rows (`variant="project"`, 4 explicit states)
 * and task cards (`variant="task"`, with leading git-branch icon, and the branch's name when
 * `showBranch`).
 */
export function GitBadge(props: {
    git: GitBadgeModel;
    variant?: "task" | "project";
    showBranch?: boolean;
}): ReactElement | null {
    const theme = useTheme();
    const { git, variant = "task", showBranch = false } = props;

    if (variant === "project") {
        const mode = projectGitBadgeMode(git);
        if (mode === "hidden") return null;

        const parts: string[] = [];
        if (git.branch) parts.push(`branch ${git.branch}`);
        if (git.behind > 0) parts.push(`${git.behind} behind`);
        if (mode === "diff" || mode === "combined") {
            parts.push(`+${git.additions} -${git.deletions}`);
        }

        if (mode === "behind") {
            return (
                <View
                    accessible
                    accessibilityLabel={parts.join(", ")}
                    style={[styles.badge, { backgroundColor: theme.behindPillFill }]}>
                    <AppText mono style={[styles.code, { color: theme.behindPillText }]}>
                        ↓{git.behind}
                    </AppText>
                </View>
            );
        }

        return (
            <View
                accessible
                accessibilityLabel={parts.join(", ")}
                style={[styles.badge, { backgroundColor: theme.gitBadgeFill }]}>
                {mode === "combined" ? (
                    <AppText mono style={[styles.code, { color: theme.gitBehindText }]}>
                        ↓{git.behind}
                    </AppText>
                ) : null}
                <AppText mono style={[styles.code, { color: theme.gitAddText }]}>
                    +{git.additions}
                </AppText>
                <AppText mono style={[styles.code, { color: theme.gitDelText }]}>
                    -{git.deletions}
                </AppText>
            </View>
        );
    }

    if (git.failed) {
        return (
            <View
                accessible
                accessibilityLabel="Worktree setup failed"
                style={[styles.badge, { backgroundColor: theme.destructiveTint }]}>
                <PenIcon name="git-branch" color={theme.ansiRed} size={11} />
                <AppText mono style={[styles.code, { color: theme.ansiRed }]}>
                    setup failed
                </AppText>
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
            style={[styles.badge, { backgroundColor: theme.gitBadgeFill }]}>
            <PenIcon name="git-branch" color={theme.mutedForeground} size={11} />
            {showBranch && git.branch ? (
                <AppText
                    mono
                    numberOfLines={1}
                    style={[styles.code, styles.branch, { color: theme.mutedForeground }]}>
                    {git.branch}
                </AppText>
            ) : null}
            {git.behind > 0 ? (
                <AppText mono style={[styles.code, { color: theme.gitBehindText }]}>
                    ↓{git.behind}
                </AppText>
            ) : null}
            {hasDiff ? (
                <>
                    <AppText mono style={[styles.code, { color: theme.gitAddText }]}>
                        +{git.additions}
                    </AppText>
                    <AppText mono style={[styles.code, { color: theme.gitDelText }]}>
                        -{git.deletions}
                    </AppText>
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
        height: 21,
        maxWidth: "100%",
        paddingHorizontal: 7,
        borderRadius: RADIUS.pill,
    },
    code: {
        fontSize: 9.5,
        lineHeight: 13,
    },
    branch: { flexShrink: 1 },
});
