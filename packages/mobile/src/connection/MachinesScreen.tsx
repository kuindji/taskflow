import { useState, type ReactElement } from "react";
import { Alert, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

import type { SavedMachine } from "../lib/machines";
import { useTheme } from "../theme/useTheme";
import { Button, TextButton } from "../ui/Button";
import { NavBar } from "../ui/NavBar";
import { TYPE } from "../ui/type";
import { useConnection } from "./useConnection";

function pairedNote(machine: SavedMachine): string {
    if (machine.token === null) return "Removed this device";
    const date = new Date(machine.pairedAt);
    return Number.isNaN(date.getTime()) ? "Paired" : `Paired ${date.toLocaleDateString()}`;
}

/** Saved machines: tap one to switch, Edit → Remove to forget it (and sign this device out). */
export function MachinesScreen(props: {
    onBack: () => void;
    onPair: () => void;
    onSwitched: () => void;
    onLicenses: () => void;
}): ReactElement {
    const theme = useTheme();
    const { state, controller, machines } = useConnection();
    const [editing, setEditing] = useState(false);
    const currentId = "machine" in state ? state.machine.id : null;

    const confirmRemove = (machine: SavedMachine) => {
        Alert.alert(
            `Remove ${machine.label}?`,
            `This device signs out of ${machine.label}. To use it again, pair it from that machine's Settings.`,
            [
                { text: "Cancel", style: "cancel" },
                {
                    text: "Remove",
                    style: "destructive",
                    onPress: () => {
                        void controller.remove(machine.id).then((result) => {
                            if (result === "save-failed") {
                                Alert.alert(
                                    `Couldn't remove ${machine.label}`,
                                    "This device couldn't update its saved machines. Unlock it and try again.",
                                );
                            } else if (result === "removed-not-signed-out") {
                                Alert.alert(
                                    `${machine.label} still lists this device`,
                                    `${machine.label} couldn't be reached to sign this device out. Remove it there in Settings, then Mobile Access.`,
                                );
                            }
                        });
                    },
                },
            ],
        );
    };

    return (
        <SafeAreaView style={[styles.screen, { backgroundColor: theme.background }]}>
            <NavBar
                title="Machines"
                onBack={props.onBack}
                right={
                    machines.length > 0 ? (
                        <TextButton
                            label={editing ? "Done" : "Edit"}
                            onPress={() => setEditing((e) => !e)}
                        />
                    ) : null
                }
            />
            <ScrollView>
                <View style={[styles.list, { backgroundColor: theme.card }]}>
                    {machines.map((machine, index) => {
                        const current = machine.id === currentId;
                        return (
                            <View
                                key={machine.id}
                                style={[
                                    styles.item,
                                    index > 0 && {
                                        borderTopWidth: StyleSheet.hairlineWidth,
                                        borderTopColor: theme.hairline,
                                    },
                                ]}>
                                <Pressable
                                    accessibilityRole="button"
                                    accessibilityLabel={`Switch to ${machine.label}`}
                                    accessibilityState={{ selected: current }}
                                    disabled={editing}
                                    onPress={() => {
                                        void controller.switchTo(machine.id);
                                        props.onSwitched();
                                    }}
                                    style={styles.itemMain}>
                                    <View
                                        style={[
                                            styles.glyph,
                                            { backgroundColor: theme.secondary },
                                        ]}>
                                        <Text
                                            style={[
                                                styles.glyphText,
                                                { color: theme.secondaryForeground },
                                            ]}>
                                            {machine.label.slice(0, 1).toUpperCase()}
                                        </Text>
                                    </View>
                                    <View style={styles.itemText}>
                                        <Text
                                            numberOfLines={1}
                                            style={[styles.name, { color: theme.cardForeground }]}>
                                            {machine.label}
                                        </Text>
                                        <Text
                                            numberOfLines={1}
                                            style={[styles.note, { color: theme.mutedForeground }]}>
                                            {current && state.kind === "connected"
                                                ? "Connected"
                                                : pairedNote(machine)}
                                        </Text>
                                    </View>
                                    {current && !editing ? (
                                        <Text style={[styles.check, { color: theme.accent }]}>
                                            ✓
                                        </Text>
                                    ) : null}
                                </Pressable>
                                {editing ? (
                                    <Button
                                        variant="danger"
                                        label="Remove"
                                        onPress={() => confirmRemove(machine)}
                                    />
                                ) : null}
                            </View>
                        );
                    })}
                </View>
                <Text style={[styles.fineprint, { color: theme.mutedForeground }]}>
                    The app connects to one machine at a time. Switching closes this connection.
                </Text>
                <View style={styles.pad}>
                    <Button variant="primary" label="Pair a machine" onPress={props.onPair} />
                </View>
                <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="Open source licenses"
                    onPress={props.onLicenses}
                    style={[styles.list, styles.linkRow, { backgroundColor: theme.card }]}>
                    <Text style={[styles.name, { color: theme.cardForeground }]}>
                        Open source licenses
                    </Text>
                    <Text style={[styles.name, { color: theme.mutedForeground }]}>›</Text>
                </Pressable>
            </ScrollView>
        </SafeAreaView>
    );
}

const styles = StyleSheet.create({
    screen: { flex: 1 },
    list: { marginHorizontal: 16, borderRadius: 16, overflow: "hidden" },
    item: { flexDirection: "row", alignItems: "center", paddingRight: 16 },
    itemMain: {
        flex: 1,
        flexDirection: "row",
        alignItems: "center",
        gap: 12,
        minHeight: 64,
        paddingVertical: 10,
        paddingLeft: 16,
    },
    glyph: {
        width: 34,
        height: 34,
        borderRadius: 10,
        alignItems: "center",
        justifyContent: "center",
    },
    glyphText: { fontWeight: "800", fontSize: 15 },
    itemText: { flex: 1, minWidth: 0 },
    name: { fontSize: TYPE.body },
    note: { fontSize: TYPE.caption, marginTop: 2 },
    check: { fontSize: TYPE.body },
    fineprint: {
        paddingHorizontal: 20,
        paddingVertical: 10,
        fontSize: TYPE.caption,
        lineHeight: 19,
    },
    pad: { paddingHorizontal: 16 },
    linkRow: {
        marginTop: 28,
        marginBottom: 24,
        minHeight: 52,
        paddingHorizontal: 16,
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "space-between",
    },
});
