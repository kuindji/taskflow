import { useSdkSessionStore } from "@taskflow/session-ui/core";
import { memo, type ReactElement } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";

import type { FeedRow } from "../lib/feed-rows";
import { useTheme } from "../theme/useTheme";
import { TYPE } from "../ui/type";
import { useSessionActions } from "./SessionContexts";

/** The owner's message: a `secondary` block, right-aligned at most 85% wide. */
export const UserTurn = memo(
    function UserTurn(props: { row: Extract<FeedRow, { kind: "user" }> }): ReactElement {
        const theme = useTheme();
        const actions = useSessionActions();
        const { row } = props;
        const loading = useSdkSessionStore(
            (state) => state.sessions[actions.sessionKey]?.itemDetailLoading[`${row.id}:text`],
        );
        return (
            <View style={styles.wrap}>
                <View style={[styles.bubble, { backgroundColor: theme.secondary }]}>
                    <Text selectable style={[styles.text, { color: theme.secondaryForeground }]}>
                        {row.text}
                    </Text>
                    {row.truncated ? (
                        <Pressable
                            accessibilityRole="button"
                            disabled={loading}
                            onPress={() => void actions.loadDetail(row.id, "text")}
                            style={styles.load}>
                            <Text style={[styles.loadLabel, { color: theme.accent }]}>
                                {loading ? "Loading…" : "Load full message"}
                            </Text>
                        </Pressable>
                    ) : null}
                </View>
            </View>
        );
    },
    (a, b) =>
        a.row.id === b.row.id && a.row.text === b.row.text && a.row.truncated === b.row.truncated,
);

const styles = StyleSheet.create({
    wrap: { paddingHorizontal: 16, paddingVertical: 6, alignItems: "flex-end" },
    bubble: { maxWidth: "85%", borderRadius: 18, paddingHorizontal: 14, paddingVertical: 10 },
    text: { fontSize: TYPE.body, lineHeight: 23 },
    load: { minHeight: 44, justifyContent: "center" },
    loadLabel: { fontSize: TYPE.caption, fontWeight: "600" },
});
