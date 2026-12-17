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
 * A collapsed row with the preview and "+N more". It follows the desktop's auto-open (open while it
 * runs, closed once an answer follows) until the owner toggles it; then their choice sticks.
 */
export const WorkGroup = memo(
    function WorkGroup(props: { row: Extract<FeedRow, { kind: "work" }> }): ReactElement {
        const theme = useTheme();
        const { row } = props;
        const { sessionKey } = useSessionActions();
        const manual = useSessionUi(sessionKey, (ui) => ui.workOpen[row.id]);
        const open = manual ?? row.autoExpanded;
        const more = row.count - 1;
        return (
            <View style={[styles.wrap, { borderLeftColor: theme.border }]}>
                <Pressable
                    accessibilityRole="button"
                    accessibilityState={{ expanded: open }}
                    accessibilityLabel={`Work log, ${row.count} ${row.count === 1 ? "step" : "steps"}`}
                    onPress={() => sessionUi.setWorkOpen(sessionKey, row.id, !open)}
                    style={styles.toggle}>
                    <ChevronIcon color={theme.mutedForeground} rotated={open} />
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
        a.row.id === b.row.id &&
        a.row.preview === b.row.preview &&
        a.row.count === b.row.count &&
        a.row.autoExpanded === b.row.autoExpanded,
);

const styles = StyleSheet.create({
    wrap: { marginLeft: 20, marginRight: 16, paddingLeft: 12, borderLeftWidth: 2 },
    toggle: { flexDirection: "row", alignItems: "center", gap: 8, minHeight: 44 },
    preview: { flex: 1, minWidth: 0, fontSize: TYPE.caption },
    more: { fontSize: TYPE.caption },
    items: { paddingBottom: 6 },
});
