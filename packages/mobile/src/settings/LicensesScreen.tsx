import { useMemo, useState, type ReactElement } from "react";
import { FlatList, Pressable, ScrollView, StyleSheet, TextInput, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

import licensesJson from "../generated/licenses.json";
import { FONT_SANS } from "../theme/ThemeProvider";
import { useTheme } from "../theme/useTheme";
import { AppText } from "../ui/AppText";
import { NavBar } from "../ui/NavBar";
import { PageBackdrop } from "../ui/PageBackdrop";
import { PenIcon } from "../ui/PenIcon";
import { CONTROL_HEIGHT, RADIUS, SPACING } from "../ui/tokens";
import { TYPE } from "../ui/type";
import type { LicenseEntry, LicenseFile } from "./license-entry";

const licenses: LicenseFile = licensesJson;

const keyOf = (entry: LicenseEntry) => `${entry.name}@${entry.version}`;

function LicenseRowSeparator(): ReactElement {
    const theme = useTheme();
    return (
        <View style={{ backgroundColor: theme.card }}>
            <View style={[styles.separator, { backgroundColor: theme.hairline }]} />
        </View>
    );
}

/** One entry's license text, in the code face. `entryKey` is `name@version`. */
export function LicenseScreen(props: { entryKey: string; onBack: () => void }): ReactElement {
    const theme = useTheme();
    const [headerHeight, setHeaderHeight] = useState(0);
    const entry = licenses.entries.find((e) => keyOf(e) === props.entryKey);
    if (!entry) {
        return (
            <SafeAreaView
                edges={["left", "right"]}
                style={[styles.screen, { backgroundColor: theme.background }]}>
                <PageBackdrop />
                <View style={styles.screen}>
                    <NavBar
                        floating
                        onMeasuredHeight={setHeaderHeight}
                        title="License"
                        onBack={props.onBack}
                    />
                </View>
            </SafeAreaView>
        );
    }
    const text = entry.text === null ? null : licenses.texts[entry.text];
    return (
        <SafeAreaView
            edges={["left", "right"]}
            style={[styles.screen, { backgroundColor: theme.background }]}>
            <PageBackdrop />
            <View style={styles.screen}>
                <ScrollView
                    contentContainerStyle={[styles.textPad, { paddingTop: headerHeight + 8 }]}
                    scrollIndicatorInsets={{ top: headerHeight }}>
                    <View style={styles.detailMeta}>
                        <AppText
                            mono
                            style={[styles.detailVersion, { color: theme.mutedForeground }]}>
                            {entry.version}
                        </AppText>
                        <View style={[styles.licensePill, { backgroundColor: theme.secondary }]}>
                            <AppText
                                weight="medium"
                                style={[
                                    styles.licensePillText,
                                    { color: theme.secondaryForeground },
                                ]}>
                                {entry.license}
                            </AppText>
                        </View>
                    </View>
                    <AppText mono selectable style={[styles.code, { color: theme.foreground }]}>
                        {text ??
                            `This package ships no license file. Its package.json says ${entry.license}.`}
                    </AppText>
                </ScrollView>
                <NavBar
                    floating
                    onMeasuredHeight={setHeaderHeight}
                    title={entry.name}
                    onBack={props.onBack}
                />
            </View>
        </SafeAreaView>
    );
}

/** The open source packages and fonts in the app, searchable; a tap shows the license text. */
export function LicensesScreen(props: {
    onBack: () => void;
    onOpen: (entryKey: string) => void;
}): ReactElement {
    const theme = useTheme();
    const [query, setQuery] = useState("");
    const [headerHeight, setHeaderHeight] = useState(0);

    const shown = useMemo(() => {
        const q = query.trim().toLowerCase();
        if (!q) return licenses.entries;
        return licenses.entries.filter(
            (entry) =>
                entry.name.toLowerCase().includes(q) || entry.license.toLowerCase().includes(q),
        );
    }, [query]);

    return (
        <SafeAreaView
            edges={["left", "right"]}
            style={[styles.screen, { backgroundColor: theme.background }]}>
            <PageBackdrop />
            <View style={styles.screen}>
                <View style={[styles.searchContainer, { paddingTop: headerHeight + 8 }]}>
                <View style={[styles.searchPill, { backgroundColor: theme.secondary }]}>
                    <PenIcon name="search" color={theme.secondaryMutedForeground} size={16} />
                    <TextInput
                        accessibilityLabel="Search licenses"
                        placeholder="Search"
                        placeholderTextColor={theme.secondaryMutedForeground}
                        autoCapitalize="none"
                        autoCorrect={false}
                        value={query}
                        onChangeText={setQuery}
                        style={[
                            styles.searchInput,
                            { color: theme.secondaryForeground, fontFamily: FONT_SANS.regular },
                        ]}
                    />
                    {query.length > 0 ? (
                        <Pressable
                            accessibilityRole="button"
                            accessibilityLabel="Clear search"
                            hitSlop={8}
                            onPress={() => setQuery("")}
                            style={({ pressed }) => [styles.clearBtn, pressed && styles.pressed]}>
                            <PenIcon name="close" color={theme.secondaryMutedForeground} size={14} />
                        </Pressable>
                    ) : null}
                </View>
            </View>
            <FlatList
                data={shown}
                keyExtractor={keyOf}
                keyboardShouldPersistTaps="handled"
                keyboardDismissMode="on-drag"
                initialNumToRender={20}
                contentContainerStyle={styles.listContent}
                ItemSeparatorComponent={LicenseRowSeparator}
                ListEmptyComponent={
                    <AppText style={[styles.empty, { color: theme.mutedForeground }]}>
                        Nothing matches “{query.trim()}”.
                    </AppText>
                }
                renderItem={({ item, index }) => {
                    const isFirst = index === 0;
                    const isLast = index === shown.length - 1;
                    return (
                        <Pressable
                            accessibilityRole="button"
                            accessibilityLabel={`${item.name} ${item.version}, ${item.license}`}
                            onPress={() => props.onOpen(keyOf(item))}
                            style={({ pressed }) => [
                                styles.row,
                                { backgroundColor: theme.card },
                                isFirst && styles.rowFirst,
                                isLast && styles.rowLast,
                                pressed && styles.pressed,
                            ]}>
                            <View style={styles.rowText}>
                                <AppText
                                    weight="medium"
                                    numberOfLines={1}
                                    style={[styles.name, { color: theme.cardForeground }]}>
                                    {item.name}
                                </AppText>
                                <AppText
                                    mono
                                    numberOfLines={1}
                                    style={[styles.version, { color: theme.mutedForeground }]}>
                                    {item.version}
                                </AppText>
                            </View>
                            <View
                                style={[
                                    styles.licensePill,
                                    { backgroundColor: theme.secondary },
                                ]}>
                                <AppText
                                    weight="medium"
                                    numberOfLines={1}
                                    style={[
                                        styles.licensePillText,
                                        { color: theme.secondaryForeground },
                                    ]}>
                                    {item.license}
                                </AppText>
                            </View>
                        </Pressable>
                    );
                }}
            />
                <NavBar
                    floating
                    onMeasuredHeight={setHeaderHeight}
                    title="Open source licenses"
                    onBack={props.onBack}
                />
            </View>
        </SafeAreaView>
    );
}

const styles = StyleSheet.create({
    screen: { flex: 1 },
    searchContainer: {
        paddingHorizontal: SPACING.md,
        paddingBottom: SPACING.sm,
    },
    searchPill: {
        height: CONTROL_HEIGHT.md,
        borderRadius: RADIUS.pill,
        paddingHorizontal: 14,
        flexDirection: "row",
        alignItems: "center",
        gap: 8,
    },
    searchInput: {
        flex: 1,
        fontSize: TYPE.md,
        paddingVertical: 0,
    },
    clearBtn: {
        width: 24,
        height: 24,
        borderRadius: 12,
        alignItems: "center",
        justifyContent: "center",
    },
    listContent: {
        paddingHorizontal: SPACING.md,
        paddingTop: SPACING.sm,
        paddingBottom: SPACING.xl,
    },
    row: {
        flexDirection: "row",
        alignItems: "center",
        gap: 12,
        minHeight: 56,
        paddingHorizontal: SPACING.md,
        paddingVertical: 10,
    },
    rowFirst: {
        borderTopLeftRadius: RADIUS.md,
        borderTopRightRadius: RADIUS.md,
    },
    rowLast: {
        borderBottomLeftRadius: RADIUS.md,
        borderBottomRightRadius: RADIUS.md,
    },
    pressed: { opacity: 0.65 },
    rowText: { flex: 1, minWidth: 0 },
    name: { fontSize: TYPE.second, lineHeight: 20 },
    version: { fontSize: TYPE.xs, lineHeight: 16, marginTop: 2 },
    licensePill: {
        borderRadius: RADIUS.pill,
        paddingHorizontal: 10,
        paddingVertical: 4,
        maxWidth: 130,
    },
    licensePillText: {
        fontSize: TYPE.xs,
        lineHeight: 16,
    },
    separator: {
        height: StyleSheet.hairlineWidth,
        marginLeft: SPACING.md,
    },
    empty: {
        padding: 20,
        fontSize: TYPE.second,
        textAlign: "center",
    },
    textPad: {
        paddingHorizontal: SPACING.md,
        paddingBottom: SPACING.xl,
    },
    detailMeta: {
        flexDirection: "row",
        alignItems: "center",
        gap: 10,
        marginBottom: 14,
    },
    detailVersion: {
        fontSize: TYPE.caption,
        lineHeight: 18,
    },
    code: {
        fontSize: 12,
        lineHeight: 17,
    },
});
