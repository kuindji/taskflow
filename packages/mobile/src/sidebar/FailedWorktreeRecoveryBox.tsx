import { useMobileStore } from "@taskflow/mobile-core";
import { MSG, type FailedWorktreeRecovery, type Task } from "@taskflow/shared";
import { useEffect, useRef, useState, type ReactElement } from "react";
import { StyleSheet, Text, View } from "react-native";

import { useConnection } from "../connection/useConnection";
import { FONT_CODE } from "../theme/ThemeProvider";
import { useTheme } from "../theme/useTheme";
import { Button } from "../ui/Button";
import { TYPE } from "../ui/type";

/**
 * Recovery banner for a failed worktree (root or archived subtask), shared by iPhone
 * `ExpandedWorkspace` and iPad `WorkspacePane`.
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

    return (
        <View
            accessibilityRole="alert"
            style={[
                styles.box,
                { backgroundColor: theme.destructiveTint, borderColor: theme.destructive },
            ]}>
            <Text style={[styles.title, { color: theme.foreground }]}>Worktree setup failed.</Text>
            <Text style={[styles.error, { color: theme.foreground }]}>{props.recovery.error}</Text>
            {actionError ? (
                <Text style={[styles.inlineError, { color: theme.destructive }]}>
                    {actionError}
                </Text>
            ) : null}
            <Button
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
        padding: 12,
        borderRadius: 14,
        borderWidth: StyleSheet.hairlineWidth,
        gap: 6,
    },
    title: { fontSize: TYPE.second, fontWeight: "600" },
    error: { fontFamily: FONT_CODE, fontSize: 12, lineHeight: 17 },
    inlineError: { fontSize: TYPE.caption, lineHeight: 18 },
    button: { marginTop: 4, alignSelf: "flex-start" },
});
