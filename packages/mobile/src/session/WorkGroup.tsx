import { memo, type ReactElement } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";

import type { FeedRow } from "../lib/feed-rows";
import { useTheme } from "../theme/useTheme";
import { ChevronIcon } from "../ui/Icons";
import { TYPE } from "../ui/type";
import { useSessionActions } from "./SessionContexts";
import { sessionUi, useSessionUi } from "./session-ui-store";
import { WorkItemRow } from "./WorkItemRow";

/**
 * A collapsed row with the live status ("Thinking…", "Running command") and "+N more". It opens only
 * when the owner taps it; a group with no steps yet (only thinking) has nothing to open.
 */
export const WorkGroup = memo(
    function WorkGroup(props: { row: Extract<FeedRow, { kind: "work" }> }): ReactElement {
        const theme = useTheme();
        const { row } = props;
        const { sessionKey } = useSessionActions();
        const manual = useSessionUi(sessionKey, (ui) => ui.workOpen[row.id]);
        const hasSteps = row.count > 0;
        const open = hasSteps && (manual ?? false);
        const more = row.count - 1;
        return (
            <View style={[styles.wrap, { borderLeftColor: theme.border }]}>
                <Pressable
                    accessibilityRole="button"
                    accessibilityState={{ expanded: open, disabled: !hasSteps }}
                    accessibilityLabel={
                        hasSteps
                            ? `Work log, ${row.count} ${row.count === 1 ? "step" : "steps"}`
                            : row.preview
                    }
                    disabled={!hasSteps}
                    onPress={() => sessionUi.setWorkOpen(sessionKey, row.id, !open)}
                    style={styles.toggle}>
                    {hasSteps ? <ChevronIcon color={theme.mutedForeground} rotated={open} /> : null}
                    <Text
                        numberOfLines={1}
                        style={[styles.preview, { color: theme.mutedForeground }]}>
                        {row.preview}
                    </Text>
                    {more > 0 ? (
                        <Text style={[styles.more, { color: theme.mutedForeground }]}>
                            +{more} more
                        </Text>
                    ) : null}
                </Pressable>
                {open ? (
                    <View style={styles.items}>
                        {row.itemIds.map((id) => (
                            <WorkItemRow key={id} itemId={id} />
                        ))}
                    </View>
                ) : null}
            </View>
        );
    },
    (a, b) =>
        a.row.id === b.row.id && a.row.preview === b.row.preview && a.row.count === b.row.count,
);

const styles = StyleSheet.create({
    wrap: { marginLeft: 20, marginRight: 16, paddingLeft: 12, borderLeftWidth: 2 },
    toggle: { flexDirection: "row", alignItems: "center", gap: 8, minHeight: 44 },
    preview: { flex: 1, minWidth: 0, fontSize: TYPE.caption },
    more: { fontSize: TYPE.caption },
    items: { paddingBottom: 6 },
});
