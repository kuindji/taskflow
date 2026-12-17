import { useMobileStore } from "@taskflow/mobile-core";
import { useCallback, useEffect, useMemo, useState, type ReactElement } from "react";
import { RefreshControl, ScrollView, StyleSheet, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

import { useConnection } from "../connection/useConnection";
import { buildArchivedList } from "../lib/sidebar-model";
import { FONT_CODE } from "../theme/ThemeProvider";
import { useTheme } from "../theme/useTheme";
import { NavBar } from "../ui/NavBar";
import { TYPE } from "../ui/type";

function formatArchivedDate(value: string | null): string | null {
    if (!value) return null;
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? null : date.toLocaleDateString();
}

/** Read-only list of top-level archived tasks; always refreshes on open. */
export function ArchivedScreen(props: { onBack: () => void }): ReactElement {
    const theme = useTheme();
    const { transport } = useConnection();
    const projects = useMobileStore((s) => s.projects);
    const archivedTasks = useMobileStore((s) => s.archivedTasks);
    const loadArchivedTasks = useMobileStore((s) => s.loadArchivedTasks);
    const [loading, setLoading] = useState(false);

    const refresh = useCallback(async () => {
        if (!transport) return;
        setLoading(true);
        try {
            await loadArchivedTasks(transport);
        } finally {
            setLoading(false);
        }
    }, [transport, loadArchivedTasks]);

    useEffect(() => {
        void refresh();
    }, [refresh]);

    const items = useMemo(
        () => buildArchivedList(archivedTasks, projects),
        [archivedTasks, projects],
    );

    return (
        <SafeAreaView style={[styles.screen, { backgroundColor: theme.background }]}>
            <NavBar title="Archived" onBack={props.onBack} />
            <ScrollView
                contentContainerStyle={styles.content}
                refreshControl={
                    <RefreshControl
                        refreshing={loading}
                        onRefresh={() => void refresh()}
                        tintColor={theme.mutedForeground}
                    />
                }>
                {items.length === 0 ? (
                    <Text style={[styles.empty, { color: theme.mutedForeground }]}>
                        {loading ? "Loading archived tasks…" : "No archived tasks."}
                    </Text>
                ) : (
                    items.map(({ projectName, task }) => {
                        const title = task.title.trim() || task.description.trim() || "Untitled";
                        const desc =
                            task.title.trim() && task.description.trim() !== title
                                ? task.description.trim()
                                : "";
                        const archivedOn = formatArchivedDate(task.archivedAt);
                        return (
                            <View
                                key={task.id}
                                style={[
                                    styles.card,
                                    { backgroundColor: theme.card, borderColor: theme.hairline },
                                ]}>
                                <View style={styles.metaRow}>
                                    <Text
                                        numberOfLines={1}
                                        style={[styles.project, { color: theme.mutedForeground }]}>
                                        {projectName}
                                    </Text>
                                    {archivedOn ? (
                                        <Text
                                            style={[styles.date, { color: theme.mutedForeground }]}>
                                            {archivedOn}
                                        </Text>
                                    ) : null}
                                </View>
                                <Text style={[styles.title, { color: theme.cardForeground }]}>
                                    {title}
                                </Text>
                                {desc ? (
                                    <Text
                                        numberOfLines={2}
                                        style={[styles.desc, { color: theme.mutedForeground }]}>
                                        {desc}
                                    </Text>
                                ) : null}
                                {task.worktree.branch ? (
                                    <Text
                                        numberOfLines={1}
                                        style={[styles.branch, { color: theme.mutedForeground }]}>
                                        {task.worktree.branch}
                                    </Text>
                                ) : null}
                            </View>
                        );
                    })
                )}
            </ScrollView>
        </SafeAreaView>
    );
}

const styles = StyleSheet.create({
    screen: { flex: 1 },
    content: { padding: 16, gap: 10, flexGrow: 1 },
    empty: {
        fontSize: TYPE.second,
        textAlign: "center",
        marginTop: 48,
    },
    card: {
        paddingHorizontal: 14,
        paddingVertical: 12,
        borderRadius: 12,
        borderWidth: StyleSheet.hairlineWidth,
        gap: 4,
    },
    metaRow: {
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "space-between",
        gap: 8,
    },
    project: { fontSize: TYPE.caption, fontWeight: "500", flexShrink: 1 },
    date: { fontSize: TYPE.caption },
    title: { fontSize: TYPE.second, fontWeight: "600", lineHeight: 20 },
    desc: { fontSize: TYPE.caption, lineHeight: 18 },
    branch: { fontFamily: FONT_CODE, fontSize: 11, marginTop: 2 },
});
