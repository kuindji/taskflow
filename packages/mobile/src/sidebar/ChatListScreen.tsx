import { LegendList } from "@legendapp/list/react-native";
import { useMobileStore } from "@taskflow/mobile-core";
import { useSettledList } from "@taskflow/session-ui/core";
import { useEffect, useMemo, useRef, useState, type ReactElement } from "react";
import { RefreshControl, StyleSheet, View } from "react-native";

import { ConnectionNotices } from "../connection/ConnectionNotices";
import { useConnection } from "../connection/useConnection";
import { useSocketUp } from "../connection/useSocketUp";
import { attentionPlaceholder } from "../lib/attention-list";
import type { ChatRow as ChatRowModel, ChatRowGroup } from "../lib/chat-list";
import { isReady } from "../lib/usage-limits-load";
import { useForeground } from "../native/use-foreground";
import { useMinuteClock } from "../native/use-minute-clock";
import { useTabBarClearance } from "../navigation/tab-bar-clearance";
import { useTheme } from "../theme/useTheme";
import { AppText } from "../ui/AppText";
import { EnsureDropdownHost } from "../ui/Dropdown";
import { PageBackdrop } from "../ui/PageBackdrop";
import { SPACING } from "../ui/tokens";
import { TYPE } from "../ui/type";
import { ChatRow } from "./ChatRow";
import { HomeHeader, type HomeHeaderProps } from "./HomeHeader";
import { useHomeRefresh } from "./useHomeRefresh";

type ChatListItem =
    | { kind: "heading"; key: string; title: string; count: number }
    | { kind: "chat"; key: string; row: ChatRowModel }
    | { kind: "empty"; key: "empty"; text: string };

/** The main screen's chat view: every open chat on the connected machine, the most urgent first. */
export function ChatListScreen(props: {
    header: HomeHeaderProps;
    groups: readonly ChatRowGroup[];
    /** The chat in the pane beside the list. */
    selectedSessionId: string | null;
    openWorkspaceId: string | null;
    /** False while another tab or screen covers it. */
    shown: boolean;
    onOpen: (row: ChatRowModel) => void;
}): ReactElement {
    const { groups, selectedSessionId, onOpen } = props;
    const theme = useTheme();
    const { state, readyEpoch, transport } = useConnection();
    const ready = isReady({ readyEpoch, socketUp: useSocketUp() });
    const loaded = useMobileStore((s) => s.initialLoaded);
    const failed = useMobileStore((s) => s.loadError !== null);
    const foreground = useForeground();
    const now = useMinuteClock(props.shown && foreground);
    const [headerHeight, setHeaderHeight] = useState(0);
    const tabBarClearance = useTabBarClearance();
    const { refreshing, refresh } = useHomeRefresh(props.openWorkspaceId);
    const isSettled = useSettledList(
        groups
            .flatMap((group) => group.rows)
            .map((row) => `${row.sessionId}:${row.pill.attention?.approval?.requestId ?? ""}`)
            .join(),
    );
    const isUnreachable = state.kind === "unreachable";
    const placeholder =
        groups.length === 0
            ? attentionPlaceholder(state.kind, ready, loaded, failed, "No open chats.")
            : null;

    const items = useMemo<ChatListItem[]>(() => {
        const list = groups.flatMap(({ id, title, rows }): ChatListItem[] => [
            { kind: "heading", key: `group:${id}`, title, count: rows.length },
            ...rows.map((row) => ({ kind: "chat" as const, key: row.sessionId, row })),
        ]);
        if (placeholder !== null) list.push({ kind: "empty", key: "empty", text: placeholder });
        return list;
    }, [groups, placeholder]);

    const extraData = useMemo(
        () => [now, selectedSessionId, ready, transport, isUnreachable, theme],
        [now, selectedSessionId, ready, transport, isUnreachable, theme],
    );
    // The list keeps a drawn row until its data or `extraData` changes, so a row can't hold `onOpen`.
    const onOpenRef = useRef(onOpen);
    useEffect(() => {
        onOpenRef.current = onOpen;
    }, [onOpen]);
    const renderItem = ({ item }: { item: ChatListItem }): ReactElement => {
        switch (item.kind) {
            case "heading":
                return (
                    <View style={styles.heading}>
                        <AppText
                            weight="semibold"
                            accessibilityRole="header"
                            style={[styles.headingText, { color: theme.mutedForeground }]}>
                            {item.title}
                        </AppText>
                        <AppText style={[styles.headingText, { color: theme.mutedForeground }]}>
                            {item.count}
                        </AppText>
                    </View>
                );
            case "chat":
                return (
                    <View style={isUnreachable ? styles.offline : undefined}>
                        <ChatRow
                            row={item.row}
                            now={now}
                            selected={item.row.sessionId === selectedSessionId}
                            transport={ready ? transport : null}
                            isSettled={isSettled}
                            onPress={() => onOpenRef.current(item.row)}
                        />
                    </View>
                );
            case "empty":
                return (
                    <AppText style={[styles.empty, { color: theme.mutedForeground }]}>
                        {item.text}
                    </AppText>
                );
        }
    };

    return (
        <EnsureDropdownHost style={[styles.screen, { backgroundColor: theme.background }]}>
            <PageBackdrop />
            {/* The list would keep its place as this padding grows, and open scrolled down. */}
            {headerHeight > 0 && (
                <LegendList
                    data={items}
                    extraData={extraData}
                    keyExtractor={(item) => item.key}
                    getItemType={(item) => item.kind}
                    renderItem={renderItem}
                    estimatedItemSize={92}
                    ListHeaderComponent={ConnectionNotices}
                    contentContainerStyle={{
                        paddingTop: headerHeight,
                        paddingBottom: tabBarClearance + SPACING.xl,
                    }}
                    showsVerticalScrollIndicator={false}
                    refreshControl={
                        <RefreshControl
                            refreshing={refreshing}
                            onRefresh={() => void refresh()}
                            progressViewOffset={headerHeight}
                            tintColor={theme.mutedForeground}
                        />
                    }
                />
            )}
            <HomeHeader {...props.header} onMeasuredHeight={setHeaderHeight} />
        </EnsureDropdownHost>
    );
}

const styles = StyleSheet.create({
    screen: { flex: 1 },
    heading: {
        flexDirection: "row",
        justifyContent: "space-between",
        paddingHorizontal: 20,
        paddingTop: 14,
        paddingBottom: 6,
    },
    headingText: { fontSize: TYPE.xs, lineHeight: 16, fontVariant: ["tabular-nums"] },
    offline: { opacity: 0.45 },
    empty: {
        paddingHorizontal: SPACING.lg,
        paddingVertical: SPACING.xl,
        fontSize: TYPE.sm,
        lineHeight: 21,
        textAlign: "center",
    },
});
