import { useMobileStore } from "@taskflow/mobile-core";
import type { ReactElement } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

import { UnreachableNotice } from "../connection/UnreachableNotice";
import { useConnection } from "../connection/useConnection";
import type { SavedMachine } from "../lib/machines";
import { useTheme } from "../theme/useTheme";
import { TextButton } from "../ui/Button";
import { TYPE } from "../ui/type";

/**
 * The connected machine's head and its projects. Section 5 replaces the list with the sidebar;
 * the head (machine switcher and connection line) stays.
 */
export function HomeScreen(props: { machine: SavedMachine; onMachines: () => void }): ReactElement {
    const theme = useTheme();
    const { state, controller } = useConnection();
    const projects = useMobileStore((s) => s.projects);
    const loadError = useMobileStore((s) => s.loadError);
    const online = state.kind === "connected";
    const line =
        state.kind === "connected"
            ? state.updateSuggested
                ? "Connected over Tailscale · an app update is available"
                : "Connected over Tailscale"
            : state.kind === "unreachable"
              ? "Can't reach this machine"
              : "Connecting…";

    return (
        <SafeAreaView style={[styles.screen, { backgroundColor: theme.background }]}>
            <View style={styles.head}>
                <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="Switch machine"
                    onPress={props.onMachines}
                    style={styles.name}>
                    <Text numberOfLines={1} style={[styles.title, { color: theme.foreground }]}>
                        {props.machine.label}
                    </Text>
                    <View style={styles.lineRow}>
                        <View
                            style={[
                                styles.dot,
                                { backgroundColor: online ? theme.success : theme.destructive },
                            ]}
                        />
                        <Text style={[styles.line, { color: theme.mutedForeground }]}>{line}</Text>
                    </View>
                </Pressable>
                <TextButton label="Machines" onPress={props.onMachines} />
            </View>
            {state.kind === "unreachable" ? (
                <UnreachableNotice
                    label={props.machine.label}
                    retrying={state.retrying}
                    onRetry={() => controller.retry()}
                />
            ) : null}
            <ScrollView style={state.kind === "unreachable" ? styles.offline : undefined}>
                {loadError ? (
                    <Text style={[styles.row, { color: theme.destructive }]}>{loadError}</Text>
                ) : null}
                {projects.map((project) => (
                    <Text key={project.id} style={[styles.row, { color: theme.foreground }]}>
                        {project.name}
                    </Text>
                ))}
            </ScrollView>
        </SafeAreaView>
    );
}

const styles = StyleSheet.create({
    screen: { flex: 1 },
    head: {
        flexDirection: "row",
        alignItems: "flex-end",
        gap: 10,
        paddingHorizontal: 20,
        paddingTop: 12,
        paddingBottom: 10,
    },
    name: { flex: 1, minWidth: 0 },
    title: { fontSize: TYPE.large, fontWeight: "800", lineHeight: 33 },
    lineRow: { flexDirection: "row", alignItems: "center", gap: 6, marginTop: 4 },
    dot: { width: 8, height: 8, borderRadius: 4 },
    line: { fontSize: TYPE.caption },
    offline: { opacity: 0.45 },
    row: { paddingHorizontal: 20, paddingVertical: 10, fontSize: TYPE.body },
});
