import { useIsFocused } from "@react-navigation/native";
import { useMobileStore } from "@taskflow/mobile-core";
import { useSettledList } from "@taskflow/session-ui/core";
import { useState, type ReactElement } from "react";
import { ScrollView, StyleSheet, View } from "react-native";

import { ConnectionNotices } from "../connection/ConnectionNotices";
import { useConnection } from "../connection/useConnection";
import { useSocketUp } from "../connection/useSocketUp";
import {
    attentionPlaceholder,
    type AttentionRow as AttentionRowModel,
} from "../lib/attention-list";
import { isReady } from "../lib/usage-limits-load";
import { useForeground } from "../native/use-foreground";
import { useMinuteClock } from "../native/use-minute-clock";
import { useTabBarClearance } from "../navigation/tab-bar-clearance";
import { useTheme } from "../theme/useTheme";
import { AppText } from "../ui/AppText";
import { GradientEdgeHeader } from "../ui/Chrome";
import { ListSection } from "../ui/ListSection";
import { PageBackdrop } from "../ui/PageBackdrop";
import { SPACING, TAB_COLUMN, TAB_HEADER } from "../ui/tokens";
import { TYPE } from "../ui/type";
import { AttentionRow } from "./AttentionRow";

/** The Attention tab: every chat on the connected machine that waits on the owner. */
export function AttentionScreen(props: {
    rows: readonly AttentionRowModel[];
    selected: boolean;
    onOpen: (row: AttentionRowModel) => void;
}): ReactElement {
    const { rows, selected, onOpen } = props;
    const theme = useTheme();
    const { state, readyEpoch, transport } = useConnection();
    const ready = isReady({ readyEpoch, socketUp: useSocketUp() });
    const loaded = useMobileStore((s) => s.initialLoaded);
    const failed = useMobileStore((s) => s.loadError !== null);
    const isFocused = useIsFocused();
    const foreground = useForeground();
    const now = useMinuteClock(selected && isFocused && foreground);
    const [headerHeight, setHeaderHeight] = useState(0);
    const tabBarClearance = useTabBarClearance();
    const isSettled = useSettledList(
        rows.map((row) => `${row.sessionId}:${row.attention.approval?.requestId ?? ""}`).join(),
    );
    const placeholder =
        rows.length === 0
            ? attentionPlaceholder(
                  state.kind,
                  ready,
                  loaded,
                  failed,
                  "Nothing needs you right now.",
              )
            : null;

    return (
        <View style={[styles.screen, { backgroundColor: theme.background }]}>
            <PageBackdrop />
            <ScrollView
                contentContainerStyle={{
                    paddingTop: headerHeight + 8,
                    paddingBottom: tabBarClearance,
                }}
                scrollIndicatorInsets={{ top: headerHeight }}>
                <View style={TAB_COLUMN}>
                    <ConnectionNotices />
                    {rows.length > 0 ? (
                        <ListSection style={styles.list}>
                            {rows.map((row) => (
                                <AttentionRow
                                    key={row.sessionId}
                                    row={row}
                                    now={now}
                                    transport={ready ? transport : null}
                                    isSettled={isSettled}
                                    onPress={() => onOpen(row)}
                                />
                            ))}
                        </ListSection>
                    ) : null}
                    {placeholder !== null ? (
                        <AppText style={[styles.placeholder, { color: theme.mutedForeground }]}>
                            {placeholder}
                        </AppText>
                    ) : null}
                </View>
            </ScrollView>
            <GradientEdgeHeader onMeasuredHeight={setHeaderHeight}>
                <View style={TAB_HEADER.row}>
                    <View style={styles.titles}>
                        <AppText
                            weight="semibold"
                            accessibilityRole="header"
                            numberOfLines={1}
                            style={[TAB_HEADER.title, { color: theme.foreground }]}>
                            Attention
                        </AppText>
                        <AppText
                            numberOfLines={1}
                            style={[
                                TAB_HEADER.subtitle,
                                styles.subtitle,
                                { color: theme.mutedForeground },
                            ]}>
                            {state.kind === "connected" && !ready
                                ? "Reconnecting…"
                                : "machine" in state && state.machine.label}
                        </AppText>
                    </View>
                </View>
            </GradientEdgeHeader>
        </View>
    );
}

const styles = StyleSheet.create({
    screen: { flex: 1 },
    list: { paddingHorizontal: SPACING.md },
    placeholder: {
        paddingHorizontal: SPACING.lg,
        paddingVertical: SPACING.xl,
        fontSize: TYPE.sm,
        lineHeight: 21,
        textAlign: "center",
    },
    titles: { flex: 1, minWidth: 0 },
    subtitle: { marginTop: 3 },
});
