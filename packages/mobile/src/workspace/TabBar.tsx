import type { ReactElement } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";

import { tabAccessibilityLabel, type PillModel } from "../lib/sidebar-model";
import { PendingCountBadge } from "../sidebar/AgentPill";
import { StatusDot } from "../sidebar/StatusDot";
import { useTheme } from "../theme/useTheme";
import { PlusIcon } from "../ui/Icons";

/** Two-pane horizontal scrollable tab bar mirroring desktop `TabBar` / `TabItem`. */
export function TabBar(props: {
    pills: readonly PillModel[];
    activeSessionId: string | null;
    onSelectTab: (sessionId: string) => void;
    onNewSession: () => void;
}): ReactElement {
    const theme = useTheme();

    return (
        <View style={[styles.wrap, { borderBottomColor: theme.hairline }]}>
            <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                contentContainerStyle={styles.scroll}>
                {props.pills.map((pill) => {
                    const selected = pill.sessionId === props.activeSessionId;
                    return (
                        <Pressable
                            key={pill.sessionId}
                            accessibilityRole="tab"
                            accessibilityLabel={tabAccessibilityLabel(pill)}
                            accessibilityState={{ selected }}
                            onPress={() => props.onSelectTab(pill.sessionId)}
                            style={[styles.tab, selected && { backgroundColor: theme.secondary }]}>
                            <StatusDot
                                status={pill.status}
                                interrupted={pill.state === "interrupted"}
                            />
                            <Text
                                style={[
                                    styles.tabType,
                                    {
                                        color: selected
                                            ? theme.secondaryForeground
                                            : theme.mutedForeground,
                                    },
                                ]}>
                                {pill.type}
                            </Text>
                            <View
                                style={[
                                    styles.modeTag,
                                    {
                                        borderColor: theme.border,
                                        backgroundColor: theme.muted,
                                    },
                                ]}>
                                <Text style={[styles.modeText, { color: theme.mutedForeground }]}>
                                    {pill.mode === "sdk" ? "SDK" : "CLI"}
                                </Text>
                            </View>
                            <PendingCountBadge count={pill.pending} />
                        </Pressable>
                    );
                })}
                <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="New session"
                    onPress={props.onNewSession}
                    style={({ pressed }) => [styles.addBtn, pressed && styles.pressed]}>
                    <PlusIcon color={theme.accent} size={16} />
                </Pressable>
            </ScrollView>
        </View>
    );
}

const styles = StyleSheet.create({
    wrap: { borderBottomWidth: StyleSheet.hairlineWidth },
    scroll: {
        flexDirection: "row",
        alignItems: "center",
        gap: 4,
        paddingHorizontal: 16,
        paddingBottom: 8,
    },
    tab: {
        flexDirection: "row",
        alignItems: "center",
        gap: 6,
        minHeight: 36,
        paddingHorizontal: 12,
        borderRadius: 9,
    },
    tabType: { fontSize: 14, fontWeight: "500" },
    modeTag: {
        paddingHorizontal: 4,
        paddingVertical: 1,
        borderRadius: 4,
        borderWidth: StyleSheet.hairlineWidth,
    },
    modeText: { fontSize: 10, fontWeight: "500", lineHeight: 13 },
    addBtn: {
        minWidth: 36,
        minHeight: 36,
        borderRadius: 9,
        alignItems: "center",
        justifyContent: "center",
    },
    pressed: { opacity: 0.6 },
});
