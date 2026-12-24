import type { SlashMenuRow } from "@taskflow/session-ui/core";
import { memo } from "react";
import { Pressable, ScrollView, StyleSheet, View } from "react-native";

import { useTheme } from "../theme/useTheme";
import { AppText } from "../ui/AppText";
import { CONTROL_HEIGHT } from "../ui/tokens";
import { TYPE } from "../ui/type";

const ROW_HEIGHT = CONTROL_HEIGHT.md;
const MAX_ROWS = 5;
/** The capsule's own radius while it holds more than one line. */
const MENU_RADIUS = 22;

/** The `/` menu above the composer's capsule. Tapping a row leaves the keyboard up. */
export const SlashMenu = memo(function SlashMenu(props: {
    rows: SlashMenuRow[];
    /** Nothing to list yet: one "Loading commands…" row instead of the list. */
    loading: boolean;
    onPick: (name: string) => void;
}) {
    const theme = useTheme();
    const { rows, loading, onPick } = props;
    const muted = { color: theme.cardMutedForeground };
    return (
        <View
            style={[
                styles.menu,
                {
                    backgroundColor: theme.card,
                    shadowColor: theme.isLight ? theme.foreground : theme.background,
                    shadowOpacity: theme.isLight ? 0.08 : 0.28,
                },
            ]}>
            {loading ? (
                <View accessibilityLiveRegion="polite" style={styles.row}>
                    <AppText style={[styles.name, muted]}>Loading commands…</AppText>
                </View>
            ) : (
                <ScrollView keyboardShouldPersistTaps="always" style={styles.scroll}>
                    {rows.map((row, index) => {
                        if (row.type === "heading") {
                            return (
                                <AppText
                                    key={`heading:${row.label}`}
                                    accessibilityRole="header"
                                    weight="semibold"
                                    style={[styles.heading, muted]}>
                                    {row.label}
                                </AppText>
                            );
                        }
                        const { name, argumentHint, description } = row.command;
                        return (
                            <Pressable
                                key={`${index}:${name}`}
                                accessibilityRole="button"
                                accessibilityLabel={
                                    description ? `/${name}, ${description}` : `/${name}`
                                }
                                accessibilityHint={argumentHint}
                                onPress={() => onPick(name)}
                                style={({ pressed }) => [
                                    styles.row,
                                    pressed && { backgroundColor: theme.selectedOnCard },
                                ]}>
                                <View style={styles.title}>
                                    <AppText
                                        weight="medium"
                                        numberOfLines={1}
                                        style={[styles.name, { color: theme.cardForeground }]}>
                                        /{name}
                                    </AppText>
                                    {argumentHint ? (
                                        <AppText numberOfLines={1} style={[styles.hint, muted]}>
                                            {argumentHint}
                                        </AppText>
                                    ) : null}
                                </View>
                                {description ? (
                                    <AppText numberOfLines={1} style={[styles.detail, muted]}>
                                        {description}
                                    </AppText>
                                ) : null}
                            </Pressable>
                        );
                    })}
                </ScrollView>
            )}
        </View>
    );
});

const styles = StyleSheet.create({
    // Shrinks before the capsule does when the keyboard leaves little room.
    menu: {
        flexShrink: 1,
        marginBottom: 8,
        borderRadius: MENU_RADIUS,
        shadowRadius: 10,
        shadowOffset: { width: 0, height: 3 },
    },
    // Clips the rows here: on the menu itself it would cut the shadow off.
    scroll: { flexGrow: 0, maxHeight: MAX_ROWS * ROW_HEIGHT, borderRadius: MENU_RADIUS },
    heading: {
        fontSize: TYPE.xs,
        lineHeight: 16,
        paddingHorizontal: 14,
        paddingTop: 10,
        paddingBottom: 4,
    },
    row: { minHeight: ROW_HEIGHT, justifyContent: "center", paddingHorizontal: 14 },
    title: { flexDirection: "row", alignItems: "baseline", gap: 6 },
    // The hint gives way first, however long it is.
    name: { flexShrink: 0, maxWidth: "100%", fontSize: TYPE.sm, lineHeight: 19 },
    hint: { flexShrink: 1, fontSize: TYPE.xs, lineHeight: 16 },
    detail: { fontSize: TYPE.xs, lineHeight: 16 },
});
