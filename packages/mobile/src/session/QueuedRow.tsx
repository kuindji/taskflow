import { memo, useState, type ReactElement } from "react";
import { Pressable, StyleSheet, View } from "react-native";

import { sameQueuedRow, type FeedRow } from "../lib/feed-rows";
import { useTheme } from "../theme/useTheme";
import { AppText } from "../ui/AppText";
import { RADIUS } from "../ui/tokens";
import { TYPE } from "../ui/type";
import { MessageSender } from "./MessageSender";
import { useSessionActions } from "./SessionContexts";

export const QueuedRow = memo(
    function QueuedRow(props: { row: Extract<FeedRow, { kind: "queued" }> }): ReactElement {
        const theme = useTheme();
        const actions = useSessionActions();
        const [busy, setBusy] = useState(false);
        const { row } = props;
        const attachmentCount = row.attachments?.length ?? 0;

        const runAction = async (fn: () => Promise<void>) => {
            if (busy) return;
            setBusy(true);
            try {
                await fn();
            } finally {
                setBusy(false);
            }
        };

        return (
            <View
                style={styles.wrap}
                accessibilityLabel={
                    row.pending ? "Queued message, saving" : "Queued message, not sent"
                }>
                {row.sender ? <MessageSender sender={row.sender} /> : null}
                <View
                    style={[
                        styles.bubble,
                        {
                            borderColor: row.uncertain ? theme.warning : theme.border,
                        },
                    ]}>
                    {row.uncertain ? (
                        <AppText weight="medium" style={[styles.badge, { color: theme.warning }]}>
                            Delivery unconfirmed
                        </AppText>
                    ) : null}
                    {attachmentCount > 0 ? (
                        <AppText style={[styles.meta, { color: theme.mutedForeground }]}>
                            {attachmentCount === 1
                                ? "1 attached image"
                                : `${attachmentCount} attached images`}
                        </AppText>
                    ) : null}
                    {row.text.trim().length > 0 ? (
                        <AppText style={[styles.text, { color: theme.mutedForeground }]}>
                            {row.text}
                        </AppText>
                    ) : null}
                </View>
                {!row.readOnly ? (
                    <View style={styles.actions}>
                        {row.pending ? (
                            <AppText style={[styles.actionText, { color: theme.mutedForeground }]}>
                                Saving…
                            </AppText>
                        ) : (
                            <>
                                {row.held ? (
                                    <AppText
                                        style={[
                                            styles.actionText,
                                            { color: theme.mutedForeground },
                                        ]}>
                                        Paused
                                    </AppText>
                                ) : null}
                                {row.canSendNow && row.promptId ? (
                                    <Pressable
                                        accessibilityRole="button"
                                        accessibilityLabel="Send queued message now"
                                        disabled={busy}
                                        onPress={() => {
                                            const id = row.promptId;
                                            if (!id) return;
                                            void runAction(() => actions.promoteQueuedPrompt(id));
                                        }}
                                        style={({ pressed }) => [
                                            styles.actionBtn,
                                            (busy || pressed) && styles.dim,
                                        ]}>
                                        <AppText
                                            weight="medium"
                                            style={[styles.actionText, { color: theme.accent }]}>
                                            Send now
                                        </AppText>
                                    </Pressable>
                                ) : null}
                                {row.promptId ? (
                                    <Pressable
                                        accessibilityRole="button"
                                        accessibilityLabel="Remove queued message"
                                        disabled={busy}
                                        onPress={() => {
                                            const id = row.promptId;
                                            if (!id) return;
                                            void runAction(() => actions.removeQueuedPrompt(id));
                                        }}
                                        style={({ pressed }) => [
                                            styles.actionBtn,
                                            (busy || pressed) && styles.dim,
                                        ]}>
                                        <AppText
                                            style={[
                                                styles.actionText,
                                                { color: theme.mutedForeground },
                                            ]}>
                                            Remove
                                        </AppText>
                                    </Pressable>
                                ) : null}
                            </>
                        )}
                    </View>
                ) : null}
            </View>
        );
    },
    (a, b) => sameQueuedRow(a.row, b.row),
);

const styles = StyleSheet.create({
    wrap: {
        alignItems: "flex-end",
        paddingHorizontal: 16,
        marginVertical: 4,
        gap: 4,
    },
    bubble: {
        maxWidth: "85%",
        borderWidth: 1,
        borderStyle: "dashed",
        borderRadius: RADIUS.lg,
        paddingHorizontal: 14,
        paddingVertical: 9,
        gap: 4,
    },
    badge: {
        fontSize: TYPE.xs,
    },
    meta: {
        fontSize: TYPE.xs,
    },
    text: {
        fontSize: TYPE.body,
        lineHeight: 22,
    },
    actions: {
        flexDirection: "row",
        alignItems: "center",
        gap: 12,
        paddingHorizontal: 4,
    },
    actionBtn: {
        minHeight: 28,
        justifyContent: "center",
        paddingHorizontal: 4,
    },
    actionText: {
        fontSize: TYPE.xs,
    },
    dim: {
        opacity: 0.45,
    },
});
