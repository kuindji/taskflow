import { useMobileStore } from "@taskflow/mobile-core";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactElement } from "react";
import { RefreshControl, ScrollView, StyleSheet, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

import { useConnection } from "../connection/useConnection";
import { buildArchivedList } from "../lib/sidebar-model";
import { FONT_CODE } from "../theme/ThemeProvider";
import { useTheme } from "../theme/useTheme";
import { Button } from "../ui/Button";
import { NavBar } from "../ui/NavBar";
import { TYPE } from "../ui/type";

function formatArchivedDate(value: string | null): string | null {
    if (!value) return null;
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? null : date.toLocaleDateString();
}

/** Read-only list of top-level archived tasks; loads when ready and refreshes on reconnect. */
export function ArchivedScreen(props: { onBack: () => void }): ReactElement {
    const theme = useTheme();
    const { state, transport } = useConnection();
    const projects = useMobileStore((s) => s.projects);
    const archivedTasks = useMobileStore((s) => s.archivedTasks);
    const loadArchivedTasks = useMobileStore((s) => s.loadArchivedTasks);
    const [loading, setLoading] = useState(false);
    const [loadFailed, setLoadFailed] = useState(false);
    const requestSeqRef = useRef(0);

    const waitingForConnection =
        !transport || state.kind === "starting" || state.kind === "connecting";

    const refresh = useCallback(async () => {
        if (!transport) {
            setLoadFailed(true);
            return;
        }
        const seq = ++requestSeqRef.current;
        setLoading(true);
        try {
            const ok = await loadArchivedTasks(transport);
            if (seq !== requestSeqRef.current) return;
            setLoadFailed(!ok);
        } finally {
            if (seq === requestSeqRef.current) setLoading(false);
        }
    }, [transport, loadArchivedTasks]);

    useEffect(() => {
        if (waitingForConnection) {
            setLoadFailed(false);
            return;
        }
        void refresh();
        const offReconnect = transport?.onReconnect?.(() => {
            void refresh();
        });
        return () => {
            requestSeqRef.current += 1;
            offReconnect?.();
        };
    }, [waitingForConnection, state.kind, transport, refresh]);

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
                {loadFailed && items.length > 0 ? (
                    <View
                        accessibilityRole="alert"
                        style={[
                            styles.errorStrip,
                            {
                                backgroundColor: theme.destructiveTint,
                                borderColor: theme.destructive,
                            },
                        ]}>
                        <Text style={[styles.errorText, { color: theme.foreground }]}>
                            Couldn't refresh archived tasks.
                        </Text>
                        <Button
                            label="Try again"
                            disabled={loading || !transport}
                            onPress={() => void refresh()}
                            style={styles.retryBtn}
                        />
                    </View>
                ) : null}
                {items.length === 0 ? (
                    loadFailed && !loading ? (
                        <View style={styles.emptyWrap}>
                            <Text style={[styles.empty, { color: theme.foreground }]}>
                                Couldn't load archived tasks.
                            </Text>
                            <Button
                                label="Try again"
                                disabled={!transport}
                                onPress={() => void refresh()}
                                style={styles.retryBtn}
                            />
                        </View>
                    ) : (
                        <View style={styles.emptyWrap}>
                            <Text style={[styles.empty, { color: theme.mutedForeground }]}>
                                {loading || waitingForConnection
                                    ? "Loading archived tasks…"
                                    : "No archived tasks."}
                            </Text>
                        </View>
                    )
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
    emptyWrap: { alignItems: "center", gap: 12, marginTop: 48 },
    empty: {
        fontSize: TYPE.second,
        textAlign: "center",
    },
    errorStrip: {
        padding: 12,
        borderRadius: 12,
        borderWidth: StyleSheet.hairlineWidth,
        gap: 8,
    },
    errorText: { fontSize: TYPE.second, fontWeight: "500" },
    retryBtn: { alignSelf: "flex-start" },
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
