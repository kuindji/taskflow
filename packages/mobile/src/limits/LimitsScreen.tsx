import { useIsFocused } from "@react-navigation/native";
import { useState, type ReactElement } from "react";
import { RefreshControl, ScrollView, StyleSheet, View } from "react-native";

import { useConnection } from "../connection/useConnection";
import { isUpdatingLimits, limitsNotice, limitsPlaceholder } from "../lib/limits-view";
import { useForeground } from "../native/use-foreground";
import { useTabBarClearance } from "../navigation/tab-bar-clearance";
import { useTheme } from "../theme/useTheme";
import { AppText } from "../ui/AppText";
import { Button } from "../ui/Button";
import { GradientEdgeHeader } from "../ui/Chrome";
import { PageBackdrop } from "../ui/PageBackdrop";
import { SPACING, TAB_COLUMN, TAB_HEADER } from "../ui/tokens";
import { TYPE } from "../ui/type";
import { useUsageLimits } from "./useUsageLimits";
import { WeeklyLimitsCard } from "./WeeklyLimitsCard";

/** The Limits tab: the connected machine's weekly limits. Pulling down refreshes them. */
export function LimitsScreen(props: { selected: boolean }): ReactElement {
    const theme = useTheme();
    const { state, controller } = useConnection();
    const foreground = useForeground();
    const active = useIsFocused() && props.selected;
    const limits = useUsageLimits(active);
    const { reload } = limits;
    const [refreshing, setRefreshing] = useState(false);
    const [headerHeight, setHeaderHeight] = useState(0);
    const tabBarClearance = useTabBarClearance();

    const refresh = async () => {
        setRefreshing(true);
        try {
            await reload();
        } finally {
            setRefreshing(false);
        }
    };

    const { text, action } = limitsPlaceholder(state.kind, limits.ready, limits);
    const retrying = state.kind === "unreachable" && state.retrying;
    const accounts = limits.accounts ?? [];

    return (
        <View style={[styles.screen, { backgroundColor: theme.background }]}>
            <PageBackdrop />
            <ScrollView
                contentContainerStyle={[
                    styles.content,
                    { paddingTop: headerHeight + 8, paddingBottom: tabBarClearance },
                ]}
                scrollIndicatorInsets={{ top: headerHeight }}
                refreshControl={
                    <RefreshControl
                        refreshing={refreshing}
                        onRefresh={() => void refresh()}
                        progressViewOffset={headerHeight}
                        tintColor={theme.mutedForeground}
                    />
                }>
                <View style={TAB_COLUMN}>
                    <WeeklyLimitsCard
                        accounts={accounts}
                        live={active && foreground}
                        updating={isUpdatingLimits(limits.ready, limits)}
                        notice={
                            accounts.length > 0
                                ? limitsNotice(state.kind, limits.ready, limits)
                                : null
                        }
                        placeholder={
                            <View style={styles.placeholder}>
                                <AppText
                                    style={[
                                        styles.placeholderText,
                                        { color: theme.cardMutedForeground },
                                    ]}>
                                    {text}
                                </AppText>
                                {action !== null ? (
                                    <Button
                                        variant="secondary"
                                        size="sm"
                                        icon="restart"
                                        label={retrying ? "Trying…" : "Try again"}
                                        disabled={retrying}
                                        onPress={() => {
                                            if (action === "reconnect") controller.retry();
                                            else void reload();
                                        }}
                                        style={styles.button}
                                    />
                                ) : null}
                            </View>
                        }
                    />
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
                            Limits
                        </AppText>
                        <AppText
                            numberOfLines={1}
                            style={[
                                TAB_HEADER.subtitle,
                                styles.subtitle,
                                { color: theme.mutedForeground },
                            ]}>
                            {state.kind === "connected" && !limits.ready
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
    content: { paddingHorizontal: SPACING.md },
    titles: { flex: 1, minWidth: 0 },
    subtitle: { marginTop: 3 },
    placeholder: { padding: SPACING.md, gap: 12 },
    placeholderText: { fontSize: TYPE.sm, lineHeight: 20 },
    button: { alignSelf: "flex-start" },
});
