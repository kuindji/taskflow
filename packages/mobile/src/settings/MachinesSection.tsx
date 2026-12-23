import type { ReactElement } from "react";
import { Alert, Pressable, StyleSheet, View } from "react-native";

import { useConnection } from "../connection/useConnection";
import type { SavedMachine } from "../lib/machines";
import { StatusDot } from "../sidebar/StatusDot";
import { useTheme } from "../theme/useTheme";
import { AppText } from "../ui/AppText";
import { Button } from "../ui/Button";
import { ListSection } from "../ui/ListSection";
import { PenIcon } from "../ui/PenIcon";
import { SPACING } from "../ui/tokens";
import { TYPE } from "../ui/type";

function pairedNote(machine: SavedMachine): string {
    if (machine.token === null) return "Removed this device";
    const date = new Date(machine.pairedAt);
    return Number.isNaN(date.getTime()) ? "Paired" : `Paired ${date.toLocaleDateString()}`;
}

/** Saved machines: tap one to switch, Edit → Remove to forget it (and sign this device out). */
export function MachinesSection(props: {
    editing: boolean;
    onPair: () => void;
    /** Also called for the machine that is already current. */
    onSwitched: () => void;
}): ReactElement {
    const { editing } = props;
    const theme = useTheme();
    const { state, controller, machines } = useConnection();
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
        <View>
            {machines.length > 0 ? (
                <ListSection
                    title="Paired machines"
                    footer="Taskflow connects to one machine at a time over Tailscale. Switching closes the current connection."
                    dividerInset={66}>
                    {machines.map((machine) => {
                        const current = machine.id === currentId;
                        const connected = current && state.kind === "connected";
                        return (
                            <View key={machine.id} style={styles.item}>
                                <Pressable
                                    accessibilityRole="button"
                                    accessibilityLabel={`Switch to ${machine.label}`}
                                    accessibilityState={{ selected: current }}
                                    disabled={editing}
                                    onPress={() => {
                                        void controller.switchTo(machine.id);
                                        props.onSwitched();
                                    }}
                                    style={({ pressed }) => [
                                        styles.itemMain,
                                        pressed && !editing && styles.pressed,
                                    ]}>
                                    <View
                                        style={[
                                            styles.avatar,
                                            { backgroundColor: theme.secondary },
                                        ]}>
                                        <PenIcon
                                            name="monitor"
                                            color={current ? theme.accent : theme.mutedForeground}
                                            size={18}
                                        />
                                    </View>
                                    <View style={styles.itemText}>
                                        <AppText
                                            weight={current ? "semibold" : "medium"}
                                            numberOfLines={1}
                                            style={[styles.name, { color: theme.cardForeground }]}>
                                            {machine.label}
                                        </AppText>
                                        {connected ? (
                                            <View style={styles.statusRow}>
                                                <StatusDot status="working" size={7} />
                                                <AppText
                                                    weight="medium"
                                                    numberOfLines={1}
                                                    style={[
                                                        styles.noteText,
                                                        { color: theme.success },
                                                    ]}>
                                                    Connected
                                                </AppText>
                                            </View>
                                        ) : (
                                            <AppText
                                                numberOfLines={1}
                                                style={[
                                                    styles.note,
                                                    { color: theme.mutedForeground },
                                                ]}>
                                                {pairedNote(machine)}
                                            </AppText>
                                        )}
                                    </View>
                                    {current && !editing ? (
                                        <PenIcon name="check" color={theme.accent} size={18} />
                                    ) : null}
                                </Pressable>
                                {editing ? (
                                    <Button
                                        variant="danger"
                                        size="sm"
                                        label="Remove"
                                        onPress={() => confirmRemove(machine)}
                                    />
                                ) : null}
                            </View>
                        );
                    })}
                </ListSection>
            ) : null}
            <Button
                variant="primary"
                icon="qr"
                label="Pair a machine"
                onPress={props.onPair}
                style={styles.pairButton}
            />
        </View>
    );
}

const styles = StyleSheet.create({
    item: {
        flexDirection: "row",
        alignItems: "center",
        paddingRight: SPACING.md,
    },
    itemMain: {
        flex: 1,
        flexDirection: "row",
        alignItems: "center",
        gap: 12,
        minHeight: 64,
        paddingVertical: 10,
        paddingLeft: SPACING.md,
    },
    pressed: { opacity: 0.65 },
    avatar: {
        width: 38,
        height: 38,
        borderRadius: 12,
        alignItems: "center",
        justifyContent: "center",
    },
    itemText: { flex: 1, minWidth: 0 },
    name: { fontSize: TYPE.md, lineHeight: 22 },
    statusRow: {
        flexDirection: "row",
        alignItems: "center",
        gap: 6,
        marginTop: 2,
    },
    note: { fontSize: TYPE.caption, lineHeight: 18, marginTop: 2 },
    noteText: { fontSize: TYPE.caption, lineHeight: 18 },
    pairButton: { marginTop: SPACING.md },
});
