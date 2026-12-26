import { LegendList } from "@legendapp/list/react-native";
import { useMobileStore } from "@taskflow/mobile-core";
import type { Task } from "@taskflow/shared";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactElement } from "react";
import { RefreshControl, StyleSheet, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

import { useConnection } from "../connection/useConnection";
import { buildArchivedList } from "../lib/sidebar-model";
import { useTheme } from "../theme/useTheme";
import { AppText } from "../ui/AppText";
import { Button } from "../ui/Button";
import { NavBar } from "../ui/NavBar";
import { PageBackdrop } from "../ui/PageBackdrop";
import { PenIcon } from "../ui/PenIcon";
import { RADIUS, SPACING } from "../ui/tokens";
import { TYPE } from "../ui/type";

interface ArchivedItem {
    projectName: string;
    task: Task;
}

function formatArchivedDate(value: string | null): string | null {
    if (!value) return null;
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? null : date.toLocaleDateString();
}

/** Read-only list of top-level archived tasks; loads when ready and refreshes on reconnect. */
export function ArchivedScreen(props: { onBack: () => void }): ReactElement {
    const theme = useTheme();
    const { state, transport, refreshArchived } = useConnection();
    const projects = useMobileStore((s) => s.projects);
    const archivedTasks = useMobileStore((s) => s.archivedTasks);
    const [loading, setLoading] = useState(false);
    const [loadFailed, setLoadFailed] = useState(false);
    const [headerHeight, setHeaderHeight] = useState(0);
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
            const ok = await refreshArchived();
            if (seq !== requestSeqRef.current) return;
            setLoadFailed(!ok);
        } finally {
            if (seq === requestSeqRef.current) setLoading(false);
        }
    }, [transport, refreshArchived]);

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

    const items = useMemo<ArchivedItem[]>(
        () => buildArchivedList(archivedTasks, projects),
        [archivedTasks, projects],
    );

    const renderItem = useCallback(
        ({ item: { projectName, task } }: { item: ArchivedItem }): ReactElement => {
            const title = task.title.trim() || task.description.trim() || "Untitled";
            const desc =
                task.title.trim() && task.description.trim() !== title
                    ? task.description.trim()
                    : "";
            const archivedOn = formatArchivedDate(task.archivedAt);
            return (
                <View style={[styles.card, { backgroundColor: theme.card }]}>
                    <View style={styles.metaRow}>
                        <AppText
                            weight="semibold"
                            numberOfLines={1}
                            style={[styles.project, { color: theme.accent }]}>
                            {projectName}
                        </AppText>
                        {archivedOn ? (
                            <AppText style={[styles.date, { color: theme.mutedForeground }]}>
                                {archivedOn}
                            </AppText>
                        ) : null}
                    </View>
                    <AppText
                        weight="semibold"
                        style={[styles.title, { color: theme.cardForeground }]}>
                        {title}
                    </AppText>
                    {desc ? (
                        <AppText
                            numberOfLines={2}
                            style={[styles.desc, { color: theme.mutedForeground }]}>
                            {desc}
                        </AppText>
                    ) : null}
                    {task.worktree.branch ? (
                        <View style={[styles.branchPill, { backgroundColor: theme.gitBadgeFill }]}>
                            <PenIcon
                                name="git-branch"
                                color={theme.mutedForeground}
                                size={12}
                            />
                            <AppText
                                mono
                                numberOfLines={1}
                                style={[styles.branch, { color: theme.mutedForeground }]}>
                                {task.worktree.branch}
                            </AppText>
                        </View>
                    ) : null}
                </View>
            );
        },
        [theme],
    );

    return (
        <SafeAreaView
            edges={["left", "right"]}
            style={[styles.screen, { backgroundColor: theme.background }]}>
            <PageBackdrop />
            <View style={styles.screen}>
                <LegendList
                data={items}
                keyExtractor={(item) => item.task.id}
                renderItem={renderItem}
                estimatedItemSize={108}
                contentContainerStyle={[styles.content, { paddingTop: headerHeight + 8 }]}
                scrollIndicatorInsets={{ top: headerHeight }}
                refreshControl={
                    <RefreshControl
                        refreshing={loading}
                        onRefresh={() => void refresh()}
                        tintColor={theme.mutedForeground}
                        progressViewOffset={headerHeight}
                    />
                }
                ListHeaderComponent={
                    loadFailed && items.length > 0 ? (
                        <View
                            accessibilityRole="alert"
                            style={[styles.errorStrip, { backgroundColor: theme.destructiveTint }]}>
                            <View style={styles.errorHead}>
                                <PenIcon
                                    name="warning"
                                    color={theme.destructiveTintForeground}
                                    size={16}
                                />
                                <AppText
                                    weight="medium"
                                    style={[
                                        styles.errorText,
                                        { color: theme.destructiveTintForeground },
                                    ]}>
                                    Couldn't refresh archived tasks.
                                </AppText>
                            </View>
                            <Button
                                variant="subtle"
                                size="sm"
                                icon="restart"
                                label="Try again"
                                disabled={loading || !transport}
                                onPress={() => void refresh()}
                                style={styles.retryBtn}
                            />
                        </View>
                    ) : null
                }
                ListEmptyComponent={
                    loadFailed && !loading ? (
                        <View style={styles.emptyWrap}>
                            <AppText
                                weight="medium"
                                style={[styles.empty, { color: theme.foreground }]}>
                                Couldn't load archived tasks.
                            </AppText>
                            <Button
                                variant="secondary"
                                icon="restart"
                                label="Try again"
                                disabled={!transport}
                                onPress={() => void refresh()}
                            />
                        </View>
                    ) : (
                        <View style={styles.emptyWrap}>
                            <AppText style={[styles.empty, { color: theme.mutedForeground }]}>
                                {loading || waitingForConnection
                                    ? "Loading archived tasks…"
                                    : "No archived tasks."}
                            </AppText>
                        </View>
                    )
                }
            />
                <NavBar
                    floating
                    onMeasuredHeight={setHeaderHeight}
                    title="Archived"
                    onBack={props.onBack}
                />
            </View>
        </SafeAreaView>
    );
}

const styles = StyleSheet.create({
    screen: { flex: 1 },
    content: {
        paddingHorizontal: SPACING.md,
        paddingBottom: SPACING.xl,
    },
    emptyWrap: {
        alignItems: "center",
        gap: 14,
        marginTop: 48,
    },
    empty: {
        fontSize: TYPE.second,
        lineHeight: 22,
        textAlign: "center",
    },
    errorStrip: {
        padding: 14,
        marginBottom: 12,
        borderRadius: RADIUS.md,
        gap: 10,
    },
    errorHead: {
        flexDirection: "row",
        alignItems: "center",
        gap: 8,
    },
    errorText: {
        flex: 1,
        fontSize: TYPE.sm,
        lineHeight: 20,
    },
    retryBtn: { alignSelf: "flex-start" },
    card: {
        padding: 16,
        marginBottom: 10,
        borderRadius: RADIUS.md,
        gap: 5,
    },
    metaRow: {
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "space-between",
        gap: 8,
    },
    project: { fontSize: TYPE.caption, lineHeight: 18, flexShrink: 1 },
    date: { fontSize: TYPE.xs, lineHeight: 16 },
    title: { fontSize: TYPE.second, lineHeight: 21 },
    desc: { fontSize: TYPE.caption, lineHeight: 19 },
    branchPill: {
        alignSelf: "flex-start",
        flexDirection: "row",
        alignItems: "center",
        gap: 5,
        marginTop: 3,
        paddingHorizontal: 10,
        paddingVertical: 4,
        borderRadius: RADIUS.pill,
        maxWidth: "100%",
    },
    branch: { fontSize: 11, lineHeight: 15, flexShrink: 1 },
});
