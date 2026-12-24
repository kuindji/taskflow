import { shortTabLabel } from "@taskflow/shared";
import type { ReactElement } from "react";
import { Pressable, ScrollView, StyleSheet, View } from "react-native";

import { tabAccessibilityLabel, type PillModel } from "../lib/sidebar-model";
import { PendingCountBadge } from "../sidebar/AgentPill";
import { StatusDot } from "../sidebar/StatusDot";
import { useTheme } from "../theme/useTheme";
import { AppText } from "../ui/AppText";
import { PenIcon } from "../ui/PenIcon";
import { agentPenIconName } from "../ui/pen-icon-names";
import { RADIUS } from "../ui/tokens";

/** Two-pane horizontal scrollable pill tab bar mirroring desktop `TabBar` / `TabItem`. */
export function TabBar(props: {
    pills: readonly PillModel[];
    activeSessionId: string | null;
    onSelectTab: (sessionId: string) => void;
    onCloseTab?: (pill: PillModel) => void;
    /** An older machine only closes chats for this app. */
    canCloseTerminals: boolean;
    onNewSession: () => void;
}): ReactElement {
    const theme = useTheme();

    return (
        <View style={styles.wrap}>
            <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                contentContainerStyle={styles.scroll}>
                {props.pills.map((pill) => {
                    const selected = pill.sessionId === props.activeSessionId;
                    const canClose =
                        props.onCloseTab !== undefined &&
                        (pill.mode === "sdk" || props.canCloseTerminals);
                    const showCloseButton = selected && canClose;
                    const labelColor = selected ? theme.cardForeground : theme.mutedForeground;
                    return (
                        <Pressable
                            key={pill.sessionId}
                            accessibilityRole="tab"
                            accessibilityLabel={tabAccessibilityLabel(pill)}
                            accessibilityState={{ selected }}
                            onPress={() => props.onSelectTab(pill.sessionId)}
                            onLongPress={canClose ? () => props.onCloseTab?.(pill) : undefined}
                            style={({ pressed }) => [
                                styles.tab,
                                showCloseButton && styles.tabWithClose,
                                selected && { backgroundColor: theme.card },
                                pressed && styles.pressed,
                            ]}>
                            <StatusDot
                                status={pill.status}
                                interrupted={pill.state === "interrupted"}
                                size={7}
                            />
                            <PenIcon
                                name={agentPenIconName(pill.type)}
                                color={labelColor}
                                size={14}
                            />
                            <AppText
                                weight={selected ? "semibold" : "medium"}
                                style={[styles.tabLabel, { color: labelColor }]}>
                                {shortTabLabel(pill.label || pill.type)}
                            </AppText>
                            <View
                                style={[
                                    styles.modeTag,
                                    {
                                        backgroundColor: selected
                                            ? theme.secondary
                                            : theme.subtleSurface,
                                    },
                                ]}>
                                <AppText
                                    weight="bold"
                                    style={[
                                        styles.modeText,
                                        {
                                            color: selected
                                                ? theme.secondaryForeground
                                                : theme.mutedForeground,
                                        },
                                    ]}>
                                    {pill.mode === "sdk" ? "SDK" : "CLI"}
                                </AppText>
                            </View>
                            <PendingCountBadge count={pill.pending} />
                            {showCloseButton ? (
                                <Pressable
                                    accessibilityRole="button"
                                    accessibilityLabel={`Close ${pill.label || pill.type}`}
                                    hitSlop={6}
                                    onPress={() => props.onCloseTab?.(pill)}
                                    style={({ pressed }) => [
                                        styles.closeTabBtn,
                                        pressed && styles.pressed,
                                    ]}>
                                    <PenIcon name="close" color={theme.mutedForeground} size={13} />
                                </Pressable>
                            ) : null}
                        </Pressable>
                    );
                })}
                <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="New session"
                    hitSlop={4}
                    onPress={props.onNewSession}
                    style={({ pressed }) => [
                        styles.addBtn,
                        { backgroundColor: theme.card },
                        pressed && styles.pressed,
                    ]}>
                    <PenIcon name="plus" color={theme.mutedForeground} size={15} />
                </Pressable>
            </ScrollView>
        </View>
    );
}

const styles = StyleSheet.create({
    wrap: { paddingBottom: 8 },
    scroll: {
        flexDirection: "row",
        alignItems: "center",
        gap: 6,
        paddingHorizontal: 16,
    },
    tab: {
        flexDirection: "row",
        alignItems: "center",
        gap: 6,
        height: 36,
        paddingHorizontal: 12,
        borderRadius: RADIUS.pill,
        backgroundColor: "transparent",
    },
    tabWithClose: {
        paddingRight: 6,
    },
    closeTabBtn: {
        width: 24,
        height: 24,
        borderRadius: 12,
        alignItems: "center",
        justifyContent: "center",
    },
    tabLabel: { fontSize: 13.5, lineHeight: 18 },
    modeTag: {
        paddingHorizontal: 5,
        height: 15,
        borderRadius: RADIUS.pill,
        justifyContent: "center",
    },
    modeText: { fontSize: 8.5, lineHeight: 11 },
    addBtn: {
        width: 36,
        height: 36,
        borderRadius: RADIUS.pill,
        alignItems: "center",
        justifyContent: "center",
    },
    pressed: { opacity: 0.6 },
});
