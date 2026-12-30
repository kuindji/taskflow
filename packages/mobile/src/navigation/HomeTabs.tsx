import type { ReactElement, ReactNode } from "react";
import { Platform, StyleSheet, View } from "react-native";

import type { HomeTab } from "../lib/home-tabs";
import type { HomeView } from "../lib/home-view";
import { pendingForeground } from "../lib/theme-build";
import { NativeTabBar } from "../native/tab-bar";
import { useTheme } from "../theme/useTheme";
import { BottomEdgeFade } from "../ui/Chrome";
import { useTabBarClearance } from "./tab-bar-clearance";

const TABS: readonly { id: HomeTab; label: string }[] = [
    { id: "projects", label: "Projects" },
    { id: "attention", label: "Attention" },
    { id: "limits", label: "Limits" },
    { id: "settings", label: "Settings" },
];

/** Taller than the bar, which sizes itself from the bottom up. */
const BAR_HOST_HEIGHT = 128;

/**
 * The main tabs, filling the sidebar column on two panes and the screen on one. Every screen stays
 * mounted, so a tab keeps its scroll position and state while another one shows.
 */
export function HomeTabs(props: {
    selected: HomeTab;
    onSelect: (tab: HomeTab) => void;
    /** A tab without a screen isn't in the bar. */
    screens: Partial<Record<HomeTab, ReactNode>>;
    badges?: Partial<Record<HomeTab, number>>;
    /** What the first tab lists. */
    view: HomeView | null;
}): ReactElement {
    const theme = useTheme();
    const tabBarClearance = useTabBarClearance();
    const tabs = TABS.filter(({ id }) => props.screens[id] !== undefined).map((tab) =>
        tab.id === "projects" && props.view === "chats" ? { ...tab, label: "Chats" } : tab,
    );
    return (
        <View style={styles.fill}>
            {tabs.map(({ id }) => {
                const active = id === props.selected;
                return (
                    <View
                        key={id}
                        // Not `display: "none"`, which collapses a list and loses its position.
                        style={[StyleSheet.absoluteFill, active ? null : styles.inactive]}
                        pointerEvents={active ? "auto" : "none"}
                        accessibilityElementsHidden={!active}>
                        {props.screens[id]}
                    </View>
                );
            })}
            {Platform.OS !== "ios" || Platform.isPad ? (
                <BottomEdgeFade barHeight={tabBarClearance} />
            ) : null}
            <View pointerEvents="box-none" style={styles.bar}>
                <NativeTabBar
                    tabs={tabs}
                    badges={props.badges}
                    badgeColor={theme.warning}
                    badgeTextColor={pendingForeground(theme)}
                    selectedTab={props.selected}
                    tint={theme.accent}
                    dark={!theme.isLight}
                    onSelect={props.onSelect}
                    style={styles.fill}
                />
            </View>
        </View>
    );
}

const styles = StyleSheet.create({
    fill: { flex: 1 },
    inactive: { opacity: 0 },
    bar: {
        position: "absolute",
        left: 0,
        right: 0,
        bottom: 0,
        height: BAR_HOST_HEIGHT,
    },
});
