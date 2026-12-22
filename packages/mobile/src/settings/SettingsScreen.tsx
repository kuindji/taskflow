import { useState, useSyncExternalStore, type ReactElement } from "react";
import { Pressable, ScrollView, StyleSheet, Switch, View } from "react-native";

import { alertPreference } from "../alerts/alert-preference-store";
import { useConnection } from "../connection/useConnection";
import { useTabBarClearance } from "../navigation/tab-bar-clearance";
import { useTheme } from "../theme/useTheme";
import { AppText } from "../ui/AppText";
import { AmbientGlow, GradientEdgeHeader } from "../ui/Chrome";
import { GlassPillButton } from "../ui/GlassSurface";
import { ListSection } from "../ui/ListSection";
import { PenIcon } from "../ui/PenIcon";
import { SPACING, TAB_COLUMN, TAB_HEADER } from "../ui/tokens";
import { TYPE } from "../ui/type";
import { MachinesSection } from "./MachinesSection";

/** The Settings tab: machines, notifications, then about. */
export function SettingsScreen(props: {
    onPair: () => void;
    onSwitched: () => void;
    onLicenses: () => void;
}): ReactElement {
    const theme = useTheme();
    const { machines } = useConnection();
    const alertsEnabled = useSyncExternalStore(
        alertPreference.subscribe,
        alertPreference.isEnabled,
    );
    const [editing, setEditing] = useState(false);
    const [headerHeight, setHeaderHeight] = useState(0);
    const tabBarClearance = useTabBarClearance();

    return (
        <View style={[styles.screen, { backgroundColor: theme.background }]}>
            <AmbientGlow />
            <ScrollView
                contentContainerStyle={[
                    styles.content,
                    { paddingTop: headerHeight + 8, paddingBottom: tabBarClearance },
                ]}
                scrollIndicatorInsets={{ top: headerHeight }}>
                <View style={TAB_COLUMN}>
                    <MachinesSection
                        editing={editing}
                        onPair={props.onPair}
                        onSwitched={props.onSwitched}
                    />
                    <ListSection
                        title="Notifications"
                        footer="Shows a banner in the app when a session needs you. Saved on this device."
                        style={styles.section}>
                        <View style={styles.row}>
                            <AppText
                                weight="medium"
                                style={[styles.rowLabel, { color: theme.cardForeground }]}>
                                Show notifications
                            </AppText>
                            <Switch
                                accessibilityLabel="Show notifications"
                                value={alertsEnabled}
                                onValueChange={alertPreference.set}
                                trackColor={{ false: theme.muted, true: theme.success }}
                                style={styles.switch}
                            />
                        </View>
                    </ListSection>
                    <ListSection title="About" style={styles.section}>
                        <Pressable
                            accessibilityRole="button"
                            accessibilityLabel="Open source licenses"
                            onPress={props.onLicenses}
                            style={({ pressed }) => [styles.row, pressed && styles.pressed]}>
                            <PenIcon name="notes" color={theme.mutedForeground} size={18} />
                            <AppText
                                weight="medium"
                                style={[styles.rowLabel, { color: theme.cardForeground }]}>
                                Open source licenses
                            </AppText>
                            <PenIcon name="chevron" color={theme.mutedForeground} size={16} />
                        </Pressable>
                    </ListSection>
                </View>
            </ScrollView>
            <GradientEdgeHeader onMeasuredHeight={setHeaderHeight}>
                <View style={TAB_HEADER.row}>
                    <AppText
                        weight="semibold"
                        accessibilityRole="header"
                        numberOfLines={1}
                        adjustsFontSizeToFit
                        style={[TAB_HEADER.title, styles.title, { color: theme.foreground }]}>
                        Settings
                    </AppText>
                    {machines.length > 0 ? (
                        <GlassPillButton
                            label={editing ? "Done" : "Edit"}
                            onPress={() => setEditing((e) => !e)}
                        />
                    ) : null}
                </View>
            </GradientEdgeHeader>
        </View>
    );
}

const styles = StyleSheet.create({
    screen: { flex: 1 },
    content: { paddingHorizontal: SPACING.md },
    title: { flex: 1 },
    pressed: { opacity: 0.65 },
    section: { marginTop: SPACING.lg },
    row: {
        minHeight: 52,
        paddingHorizontal: SPACING.md,
        flexDirection: "row",
        alignItems: "center",
        gap: 12,
    },
    rowLabel: {
        flex: 1,
        fontSize: TYPE.md,
        lineHeight: 22,
    },
    // The native default is `flex-start`.
    switch: { alignSelf: "center" },
});
