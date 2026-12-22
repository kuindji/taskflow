import { useState, type ReactElement } from "react";
import { Pressable, ScrollView, StyleSheet, View } from "react-native";

import { useConnection } from "../connection/useConnection";
import { useTabBarClearance } from "../navigation/tab-bar-clearance";
import { useTheme } from "../theme/useTheme";
import { AppText } from "../ui/AppText";
import { AmbientGlow, GradientEdgeHeader } from "../ui/Chrome";
import { GlassPillButton } from "../ui/GlassSurface";
import { ListSection } from "../ui/ListSection";
import { PenIcon } from "../ui/PenIcon";
import { SPACING, TAB_HEADER } from "../ui/tokens";
import { TYPE } from "../ui/type";
import { MachinesSection } from "./MachinesSection";

const CONTENT_MAX_WIDTH = 600;

/** The Settings tab: machines, then about. */
export function SettingsScreen(props: {
    onPair: () => void;
    onSwitched: () => void;
    onLicenses: () => void;
}): ReactElement {
    const theme = useTheme();
    const { machines } = useConnection();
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
                <View style={styles.column}>
                    <MachinesSection
                        editing={editing}
                        onPair={props.onPair}
                        onSwitched={props.onSwitched}
                    />
                    <ListSection title="About" style={styles.aboutSection}>
                        <Pressable
                            accessibilityRole="button"
                            accessibilityLabel="Open source licenses"
                            onPress={props.onLicenses}
                            style={({ pressed }) => [styles.linkRow, pressed && styles.pressed]}>
                            <PenIcon name="notes" color={theme.mutedForeground} size={18} />
                            <AppText
                                weight="medium"
                                style={[styles.linkLabel, { color: theme.cardForeground }]}>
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
    column: {
        width: "100%",
        maxWidth: CONTENT_MAX_WIDTH,
        alignSelf: "center",
    },
    pressed: { opacity: 0.65 },
    aboutSection: { marginTop: SPACING.lg },
    linkRow: {
        minHeight: 52,
        paddingHorizontal: SPACING.md,
        flexDirection: "row",
        alignItems: "center",
        gap: 12,
    },
    linkLabel: {
        flex: 1,
        fontSize: TYPE.md,
        lineHeight: 22,
    },
});
