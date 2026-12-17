import { useMemo, useState, type ReactElement } from "react";
import { FlatList, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

import licensesJson from "../generated/licenses.json";
import { FONT_CODE } from "../theme/ThemeProvider";
import { useTheme } from "../theme/useTheme";
import { NavBar } from "../ui/NavBar";
import { TYPE } from "../ui/type";
import type { LicenseEntry, LicenseFile } from "./license-entry";

const licenses: LicenseFile = licensesJson;

const keyOf = (entry: LicenseEntry) => `${entry.name}@${entry.version}`;

/** One entry's license text, in the code face. `entryKey` is `name@version`. */
export function LicenseScreen(props: { entryKey: string; onBack: () => void }): ReactElement {
    const theme = useTheme();
    const entry = licenses.entries.find((e) => keyOf(e) === props.entryKey);
    if (!entry) {
        return (
            <SafeAreaView style={[styles.screen, { backgroundColor: theme.background }]}>
                <NavBar title="License" onBack={props.onBack} />
            </SafeAreaView>
        );
    }
    const text = entry.text === null ? null : licenses.texts[entry.text];
    return (
        <SafeAreaView style={[styles.screen, { backgroundColor: theme.background }]}>
            <NavBar title={entry.name} onBack={props.onBack} />
            <ScrollView contentContainerStyle={styles.textPad}>
                <Text style={[styles.meta, { color: theme.mutedForeground }]}>
                    {entry.version} · {entry.license}
                </Text>
                <Text selectable style={[styles.code, { color: theme.foreground }]}>
                    {text ??
                        `This package ships no license file. Its package.json says ${entry.license}.`}
                </Text>
            </ScrollView>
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

    const shown = useMemo(() => {
        const q = query.trim().toLowerCase();
        if (!q) return licenses.entries;
        return licenses.entries.filter(
            (entry) =>
                entry.name.toLowerCase().includes(q) || entry.license.toLowerCase().includes(q),
        );
    }, [query]);

    return (
        <SafeAreaView style={[styles.screen, { backgroundColor: theme.background }]}>
            <NavBar title="Open source licenses" onBack={props.onBack} />
            <TextInput
                accessibilityLabel="Search licenses"
                placeholder="Search"
                placeholderTextColor={theme.mutedForeground}
                autoCapitalize="none"
                autoCorrect={false}
                clearButtonMode="while-editing"
                value={query}
                onChangeText={setQuery}
                style={[
                    styles.search,
                    {
                        color: theme.foreground,
                        backgroundColor: theme.card,
                        borderColor: theme.hairline,
                    },
                ]}
            />
            <FlatList
                data={shown}
                keyExtractor={keyOf}
                keyboardShouldPersistTaps="handled"
                keyboardDismissMode="on-drag"
                initialNumToRender={20}
                ItemSeparatorComponent={() => (
                    <View style={[styles.separator, { backgroundColor: theme.hairline }]} />
                )}
                ListEmptyComponent={
                    <Text style={[styles.empty, { color: theme.mutedForeground }]}>
                        Nothing matches “{query.trim()}”.
                    </Text>
                }
                renderItem={({ item }) => (
                    <Pressable
                        accessibilityRole="button"
                        accessibilityLabel={`${item.name} ${item.version}, ${item.license}`}
                        onPress={() => props.onOpen(keyOf(item))}
                        style={styles.row}>
                        <View style={styles.rowText}>
                            <Text
                                numberOfLines={1}
                                style={[styles.name, { color: theme.foreground }]}>
                                {item.name}
                            </Text>
                            <Text style={[styles.meta, { color: theme.mutedForeground }]}>
                                {item.version}
                            </Text>
                        </View>
                        <Text style={[styles.meta, { color: theme.mutedForeground }]}>
                            {item.license}
                        </Text>
                    </Pressable>
                )}
            />
        </SafeAreaView>
    );
}

const styles = StyleSheet.create({
    screen: { flex: 1 },
    search: {
        marginHorizontal: 16,
        marginBottom: 8,
        paddingHorizontal: 12,
        paddingVertical: 9,
        borderRadius: 10,
        borderWidth: StyleSheet.hairlineWidth,
        fontSize: TYPE.body,
    },
    row: {
        flexDirection: "row",
        alignItems: "center",
        gap: 12,
        minHeight: 52,
        paddingHorizontal: 20,
        paddingVertical: 8,
    },
    rowText: { flex: 1, minWidth: 0 },
    name: { fontSize: TYPE.body },
    meta: { fontSize: TYPE.caption, marginTop: 2 },
    separator: { height: StyleSheet.hairlineWidth, marginLeft: 20 },
    empty: { padding: 20, fontSize: TYPE.second },
    textPad: { paddingHorizontal: 16, paddingBottom: 32 },
    code: { fontFamily: FONT_CODE, fontSize: 12, lineHeight: 17, marginTop: 12 },
});
