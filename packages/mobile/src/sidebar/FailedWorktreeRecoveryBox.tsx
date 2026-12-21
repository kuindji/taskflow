import { useMobileStore } from "@taskflow/mobile-core";
import { mixColors, MSG, type FailedWorktreeRecovery, type Task } from "@taskflow/shared";
import { useEffect, useRef, useState, type ReactElement } from "react";
import { StyleSheet, View } from "react-native";

import { useConnection } from "../connection/useConnection";
import { useTheme } from "../theme/useTheme";
import { AppText } from "../ui/AppText";
import { Button } from "../ui/Button";
import { PenIcon } from "../ui/PenIcon";
import { RADIUS, SPACING } from "../ui/tokens";
import { TYPE } from "../ui/type";

/**
 * Borderless recovery card for a failed worktree (root or archived subtask), shared by
 * iPhone `ExpandedWorkspace` and iPad `WorkspacePane`.
 */
export function FailedWorktreeRecoveryBox(props: {
    recovery: FailedWorktreeRecovery;
}): ReactElement {
    const theme = useTheme();
    const { transport } = useConnection();
    const upsertTask = useMobileStore((s) => s.upsertTask);
    const loadArchivedTasks = useMobileStore((s) => s.loadArchivedTasks);
    const [busy, setBusy] = useState(false);
    const [needsArchiveRetry, setNeedsArchiveRetry] = useState(false);
    const [actionError, setActionError] = useState<string | null>(null);
    const mountedRef = useRef(true);

    useEffect(() => {
        mountedRef.current = true;
        return () => {
            mountedRef.current = false;
        };
    }, []);

    const handleRecover = async () => {
        if (!transport || busy) return;
        setBusy(true);
        setActionError(null);
        try {
            if (!needsArchiveRetry) {
                const updated = await transport.sendRequest<Task>(
                    MSG.TASK_DISABLE_FAILED_WORKTREE,
                    { taskId: props.recovery.rootTaskId },
                );
                upsertTask(updated);
            }
            // Archived subtask records are rewritten on disk without a broadcast; reload archived tasks.
            const archivedOk = await loadArchivedTasks(transport);
            if (!archivedOk && mountedRef.current) {
                setNeedsArchiveRetry(true);
                setActionError(
                    "Switched to the main checkout, but couldn't refresh archived tasks.",
                );
            } else if (mountedRef.current) {
                setNeedsArchiveRetry(false);
            }
        } catch (err) {
            // If the Mac already resolved an archived subtask's failure, reloading archived tasks
            // clears the stale recovery banner without leaving the user stuck on a rejection.
            await loadArchivedTasks(transport);
            if (mountedRef.current) {
                setActionError(
                    err instanceof Error && err.message
                        ? err.message
                        : "Couldn't switch to the main checkout.",
                );
            }
        } finally {
            if (mountedRef.current) setBusy(false);
        }
    };

    const buttonLabel = busy
        ? needsArchiveRetry
            ? "Refreshing…"
            : "Switching…"
        : needsArchiveRetry
          ? "Refresh archived tasks"
          : "Use the main checkout";

    const wellBackground = mixColors(theme.background, theme.destructiveTint, 0.45);

    return (
        <View
            accessibilityRole="alert"
            style={[styles.box, { backgroundColor: theme.destructiveTint }]}>
            <View style={styles.kickerRow}>
                <PenIcon name="warning" color={theme.ansiRed} size={15} />
                <AppText
                    weight="semibold"
                    style={[styles.title, { color: theme.destructiveTintForeground }]}>
                    Worktree setup failed
                </AppText>
            </View>
            <View style={[styles.errorWell, { backgroundColor: wellBackground }]}>
                <AppText mono style={[styles.error, { color: theme.destructiveTintForeground }]}>
                    {props.recovery.error}
                </AppText>
            </View>
            {actionError ? (
                <AppText style={[styles.inlineError, { color: theme.destructiveTintForeground }]}>
                    {actionError}
                </AppText>
            ) : null}
            <Button
                variant="subtle"
                size="sm"
                label={buttonLabel}
                disabled={busy || !transport}
                onPress={() => void handleRecover()}
                style={styles.button}
            />
        </View>
    );
}

const styles = StyleSheet.create({
    box: {
        padding: 14,
        borderRadius: RADIUS.md,
        gap: SPACING.sm,
    },
    kickerRow: {
        flexDirection: "row",
        alignItems: "center",
        gap: 6,
    },
    title: {
        fontSize: TYPE.sm,
        lineHeight: 19,
    },
    errorWell: {
        borderRadius: 10,
        paddingHorizontal: 10,
        paddingVertical: 8,
    },
    error: {
        fontSize: 12,
        lineHeight: 17,
    },
    inlineError: {
        fontSize: TYPE.xs,
        lineHeight: 17,
    },
    button: {
        marginTop: 2,
        alignSelf: "flex-start",
    },
});
