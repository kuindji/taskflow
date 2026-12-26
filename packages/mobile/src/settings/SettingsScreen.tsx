import { useIsFocused } from "@react-navigation/native";
import { useMobileStore } from "@taskflow/mobile-core";
import type { PhoneAlertSettings } from "@taskflow/shared";
import { useEffect, useState, useSyncExternalStore, type ReactElement } from "react";
import { Linking, Pressable, ScrollView, StyleSheet, Switch, View } from "react-native";

import { alertSettings } from "../alerts/alert-settings-store";
import { useConnection } from "../connection/useConnection";
import { pushStatusLine } from "../lib/push-sync";
import { hasChatSetToNotify } from "../lib/session-lookup";
import { useTabBarClearance } from "../navigation/tab-bar-clearance";
import { usePush } from "../push/usePush";
import { useTheme } from "../theme/useTheme";
import { AppText } from "../ui/AppText";
import { Button } from "../ui/Button";
import { GradientEdgeHeader } from "../ui/Chrome";
import { GlassPillButton } from "../ui/GlassSurface";
import { ListSection } from "../ui/ListSection";
import { PageBackdrop } from "../ui/PageBackdrop";
import { PenIcon } from "../ui/PenIcon";
import { SPACING, TAB_COLUMN, TAB_HEADER } from "../ui/tokens";
import { TYPE } from "../ui/type";
import { MachinesSection } from "./MachinesSection";

interface AlertSwitch {
    setting: keyof PhoneAlertSettings;
    label: string;
}

const MAIN_SWITCH: AlertSwitch = { setting: "enabled", label: "Show notifications" };
const KIND_SWITCHES: readonly AlertSwitch[] = [
    { setting: "requests", label: "Permissions and questions" },
    { setting: "finished", label: "Finished or waiting for you" },
];

/** The Settings tab: machines, notifications, then about. */
export function SettingsScreen(props: {
    selected: boolean;
    onPair: () => void;
    onSwitched: () => void;
    onLicenses: () => void;
}): ReactElement {
    const theme = useTheme();
    const { machines, state } = useConnection();
    const alerts = useSyncExternalStore(alertSettings.subscribe, alertSettings.get);
    const someChatNotifies = useMobileStore(hasChatSetToNotify);
    // Without either, the kinds change nothing.
    const switches =
        alerts.enabled || someChatNotifies ? [MAIN_SWITCH, ...KIND_SWITCHES] : [MAIN_SWITCH];
    const { status, sync } = usePush();
    const statusLine = pushStatusLine(
        status,
        "machine" in state ? state.machine.label : "your computer",
    );
    const shown = useIsFocused() && props.selected;
    // A push key may have been added on the machine since.
    useEffect(() => {
        if (shown) sync();
    }, [shown, sync]);
    const [editing, setEditing] = useState(false);
    const [headerHeight, setHeaderHeight] = useState(0);
    const tabBarClearance = useTabBarClearance();

    return (
        <View style={[styles.screen, { backgroundColor: theme.background }]}>
            <PageBackdrop />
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
                        footer="Tells you when a chat needs you. You can set one chat differently in its session options. Saved on this device."
                        style={styles.section}>
                        {switches.map(({ setting, label }) => (
                            <View key={setting} style={styles.row}>
                                <AppText
                                    weight="medium"
                                    style={[styles.rowLabel, { color: theme.cardForeground }]}>
                                    {label}
                                </AppText>
                                <Switch
                                    accessibilityLabel={label}
                                    value={alerts[setting]}
                                    onValueChange={(on) => alertSettings.set({ [setting]: on })}
                                    trackColor={{ false: theme.muted, true: theme.success }}
                                    style={styles.switch}
                                />
                            </View>
                        ))}
                        {statusLine === null ? null : (
                            <View style={styles.status}>
                                <AppText
                                    style={[
                                        styles.statusText,
                                        { color: theme.cardMutedForeground },
                                    ]}>
                                    {statusLine}
                                </AppText>
                                {status === "denied" ? (
                                    <Button
                                        variant="secondary"
                                        size="sm"
                                        label="Open iOS Settings"
                                        onPress={() => void Linking.openSettings()}
                                        style={styles.statusButton}
                                    />
                                ) : null}
                            </View>
                        )}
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
    status: { padding: SPACING.md, gap: 12 },
    statusText: { fontSize: TYPE.sm, lineHeight: 18 },
    statusButton: { alignSelf: "flex-start" },
    // The native default is `flex-start`.
    switch: { alignSelf: "center" },
});
