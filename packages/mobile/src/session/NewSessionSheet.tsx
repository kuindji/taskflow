import {
    getInstalledSdkAgents,
    launchSdkSession,
    newLaunchId,
    useMobileStore,
} from "@taskflow/mobile-core";
import { AGENT_DISPLAY_NAMES, type SdkAgentType } from "@taskflow/shared";
import { useEffect, useMemo, useRef, useState, type ReactElement } from "react";
import { Modal, Pressable, ScrollView, StyleSheet, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

import { useConnection } from "../connection/useConnection";
import { launchIdFor, type LaunchRequest } from "../lib/launch-retry";
import { partitionNewSessionAgents } from "../lib/new-session-agents";
import { workspaceOwner, type WorkspaceModel } from "../lib/sidebar-model";
import { workspaceTarget } from "../navigation/workspace-target";
import { useTheme } from "../theme/useTheme";
import { AppText } from "../ui/AppText";
import { Button } from "../ui/Button";
import { BOTTOM_SKIRT_HEIGHT } from "../ui/Chrome";
import { PenIcon } from "../ui/PenIcon";
import { agentPenIconName } from "../ui/pen-icon-names";
import { SheetFooter, SheetHeader } from "../ui/SheetChrome";
import { RADIUS, SPACING } from "../ui/tokens";
import { TYPE } from "../ui/type";

function errorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

export interface InitialFailedLaunch {
    readonly request: string;
    readonly launchId: string;
    readonly agent: SdkAgentType;
    readonly error: string;
}

/** Page sheet that starts an SDK session in a task, project or master workspace. */
export function NewSessionSheet(props: {
    /** The workspace to start in; the sheet is open while it is set. */
    workspace: WorkspaceModel | null;
    /** Pre-seeded failure when a skipped single-agent quick launch failed and needs retry. */
    initialFailure?: InitialFailedLaunch | null;
    onClose: () => void;
    onCreated: (sessionId: string) => void;
}): ReactElement {
    const theme = useTheme();
    const { transport } = useConnection();
    const agents = useMobileStore((s) => s.agents);
    const settings = useMobileStore((s) => s.settings);
    const installed = useMemo(() => getInstalledSdkAgents(agents), [agents]);
    const { primary, more, defaultAgent, fallbackAgent } = useMemo(
        () => partitionNewSessionAgents(installed, settings),
        [installed, settings],
    );

    const [agent, setAgent] = useState<SdkAgentType | null>(defaultAgent);
    const [showMore, setShowMore] = useState(false);
    const [creating, setCreating] = useState(false);
    const onCreatedRef = useRef(props.onCreated);
    useEffect(() => {
        onCreatedRef.current = props.onCreated;
    }, [props.onCreated]);
    const [error, setError] = useState<string | null>(null);
    const lastFailed = useRef<{ request: string; launchId: string } | null>(null);
    const wasOpen = useRef(false);
    const open = props.workspace !== null;
    const initialFailure = props.initialFailure ?? null;

    // A fresh open starts from the default agent (or seeds a failed quick-launch for retry).
    useEffect(() => {
        const opened = open && !wasOpen.current;
        wasOpen.current = open;
        if (!opened) return;
        setCreating(false);
        if (initialFailure && installed.includes(initialFailure.agent)) {
            setAgent(initialFailure.agent);
            setShowMore(more.includes(initialFailure.agent));
            setError(initialFailure.error);
            lastFailed.current = {
                request: initialFailure.request,
                launchId: initialFailure.launchId,
            };
            return;
        }
        setAgent(defaultAgent);
        setShowMore(false);
        setError(null);
        lastFailed.current = null;
    }, [open, defaultAgent, initialFailure, installed, more]);

    // Reconcile availability and desktop toolbar changes while the sheet is open.
    useEffect(() => {
        if (!open) return;
        if (agent !== null && !installed.includes(agent)) {
            setAgent(showMore ? fallbackAgent : defaultAgent);
            return;
        }
        if (agent === null && defaultAgent !== null && !showMore) {
            setAgent(defaultAgent);
            return;
        }
        if (agent !== null && !showMore && more.includes(agent)) {
            setShowMore(true);
        }
    }, [open, agent, installed, defaultAgent, fallbackAgent, more, showMore]);

    // A launch in flight, or a failed one whose retry reuses its launch id, isn't dropped by an
    // alert tap (see `workspaceTarget`).
    const busy = open && (creating || error !== null || initialFailure !== null);
    useEffect(() => {
        workspaceTarget.setSheetBusy("new-session", busy);
        return () => workspaceTarget.setSheetBusy("new-session", false);
    }, [busy]);

    const create = async () => {
        const { workspace } = props;
        if (!workspace || !transport || agent === null || creating) return;
        const request: LaunchRequest = {
            owner: workspaceOwner(workspace),
            agentType: agent,
        };
        const launchId = launchIdFor(request, lastFailed.current, newLaunchId);
        setCreating(true);
        setError(null);
        try {
            const sessionId = await launchSdkSession(transport, { ...request, launchId });
            lastFailed.current = null;
            // The layout may have changed while the launch ran: call the latest callback.
            onCreatedRef.current(sessionId);
            props.onClose();
        } catch (failure) {
            lastFailed.current = { request: JSON.stringify(request), launchId };
            setError(errorMessage(failure));
        } finally {
            setCreating(false);
        }
    };

    const visibleAgents = showMore ? [...primary, ...more] : primary;

    const toggleMore = () => {
        if (creating) return;
        if (!showMore) {
            setShowMore(true);
            if (agent === null && fallbackAgent !== null) {
                setAgent(fallbackAgent);
            }
            return;
        }
        setShowMore(false);
        if (agent !== null && !primary.includes(agent)) {
            setAgent(defaultAgent);
        }
    };

    const ctaLabel = creating
        ? "Starting…"
        : error
          ? "Try again"
          : agent
            ? `Start ${AGENT_DISPLAY_NAMES[agent]} session`
            : "Start session";

    return (
        <Modal
            visible={open}
            animationType="slide"
            presentationStyle="pageSheet"
            onRequestClose={() => {
                // A launch in flight owns the sheet: closing it would drop its launch id.
                if (!creating) props.onClose();
            }}>
            <SafeAreaView style={[styles.sheet, { backgroundColor: theme.background }]}>
                <SheetHeader title="New session" onClose={props.onClose} closeDisabled={creating} />
                <ScrollView
                    style={styles.flex}
                    contentContainerStyle={styles.body}
                    showsVerticalScrollIndicator={false}>
                    <View style={[styles.workspaceBanner, { backgroundColor: theme.card }]}>
                        <View style={[styles.bannerIconWell, { backgroundColor: theme.secondary }]}>
                            <PenIcon
                                name={props.workspace?.kind === "master" ? "monitor" : "git-branch"}
                                color={theme.accent}
                                size={16}
                            />
                        </View>
                        <View style={styles.bannerCopy}>
                            <AppText
                                style={[styles.bannerKicker, { color: theme.mutedForeground }]}>
                                Workspace
                            </AppText>
                            <AppText
                                weight="medium"
                                numberOfLines={1}
                                style={[styles.bannerTitle, { color: theme.cardForeground }]}>
                                {props.workspace?.title ?? ""}
                            </AppText>
                        </View>
                    </View>

                    <AppText
                        weight="semibold"
                        style={[styles.label, { color: theme.mutedForeground }]}>
                        Agent
                    </AppText>
                    {installed.length === 0 ? (
                        <View style={[styles.emptyCard, { backgroundColor: theme.card }]}>
                            <AppText style={[styles.hint, { color: theme.mutedForeground }]}>
                                No agent is installed on this machine.
                            </AppText>
                        </View>
                    ) : (
                        <>
                            {visibleAgents.length === 0 ? (
                                <View style={[styles.emptyCard, { backgroundColor: theme.card }]}>
                                    <AppText
                                        style={[styles.hint, { color: theme.mutedForeground }]}>
                                        No toolbar agents enabled on desktop.
                                    </AppText>
                                </View>
                            ) : (
                                <View
                                    accessibilityRole="radiogroup"
                                    accessibilityLabel="Agent"
                                    style={styles.grid}>
                                    {visibleAgents.map((type) => {
                                        const active = type === agent;
                                        const iconColor = active
                                            ? theme.accent
                                            : type === "claude"
                                              ? theme.agentClaudeText
                                              : theme.agentCodexText;
                                        return (
                                            <Pressable
                                                key={type}
                                                accessibilityRole="radio"
                                                accessibilityState={{
                                                    checked: active,
                                                    disabled: creating,
                                                }}
                                                disabled={creating}
                                                onPress={() => setAgent(type)}
                                                style={({ pressed }) => [
                                                    styles.tile,
                                                    {
                                                        backgroundColor: active
                                                            ? theme.selected
                                                            : theme.card,
                                                    },
                                                    (pressed || creating) && styles.dimmed,
                                                ]}>
                                                <View style={styles.tileTop}>
                                                    <PenIcon
                                                        name={agentPenIconName(type)}
                                                        color={iconColor}
                                                        size={20}
                                                    />
                                                    {active ? (
                                                        <PenIcon
                                                            name="check"
                                                            color={theme.accent}
                                                            size={14}
                                                        />
                                                    ) : null}
                                                </View>
                                                <AppText
                                                    weight={active ? "semibold" : "medium"}
                                                    numberOfLines={1}
                                                    style={[
                                                        styles.tileLabel,
                                                        {
                                                            color: active
                                                                ? theme.selectedForeground
                                                                : theme.cardForeground,
                                                        },
                                                    ]}>
                                                    {AGENT_DISPLAY_NAMES[type]}
                                                </AppText>
                                            </Pressable>
                                        );
                                    })}
                                </View>
                            )}
                            {more.length > 0 ? (
                                <Pressable
                                    accessibilityRole="button"
                                    accessibilityState={{ expanded: showMore, disabled: creating }}
                                    disabled={creating}
                                    onPress={toggleMore}
                                    style={({ pressed }) => [
                                        styles.moreToggle,
                                        { backgroundColor: theme.secondary },
                                        (pressed || creating) && styles.dimmed,
                                    ]}>
                                    <AppText
                                        weight="medium"
                                        style={[
                                            styles.moreLabel,
                                            { color: theme.secondaryForeground },
                                        ]}>
                                        {showMore
                                            ? "Show fewer agents"
                                            : `More agents (${more.length})`}
                                    </AppText>
                                    <PenIcon
                                        name="chevron"
                                        turn={showMore ? "up" : "down"}
                                        color={theme.secondaryMutedForeground}
                                        size={13}
                                    />
                                </Pressable>
                            ) : null}
                        </>
                    )}

                    {error ? (
                        <View
                            accessibilityRole="alert"
                            style={[styles.errorCard, { backgroundColor: theme.destructiveTint }]}>
                            <PenIcon name="warning" color={theme.ansiRed} size={15} />
                            <AppText
                                style={[
                                    styles.errorText,
                                    { color: theme.destructiveTintForeground },
                                ]}>
                                {error}
                            </AppText>
                        </View>
                    ) : null}
                </ScrollView>
                <SheetFooter>
                    <Button
                        label={ctaLabel}
                        variant="primary"
                        disabled={creating || agent === null || !transport}
                        onPress={() => void create()}
                    />
                </SheetFooter>
            </SafeAreaView>
        </Modal>
    );
}

const styles = StyleSheet.create({
    sheet: { flex: 1 },
    flex: { flex: 1 },
    body: {
        paddingHorizontal: SPACING.md,
        paddingTop: SPACING.sm,
        paddingBottom: BOTTOM_SKIRT_HEIGHT + 20,
        gap: 14,
    },
    workspaceBanner: {
        flexDirection: "row",
        alignItems: "center",
        gap: 12,
        padding: 14,
        borderRadius: RADIUS.md,
    },
    bannerIconWell: {
        width: 34,
        height: 34,
        borderRadius: 10,
        alignItems: "center",
        justifyContent: "center",
    },
    bannerCopy: { flex: 1, minWidth: 0 },
    bannerKicker: { fontSize: TYPE.xs, lineHeight: 16 },
    bannerTitle: { fontSize: TYPE.second, lineHeight: 20, marginTop: 1 },
    label: { fontSize: TYPE.caption, paddingHorizontal: 2 },
    emptyCard: {
        padding: 16,
        borderRadius: RADIUS.md,
    },
    hint: { fontSize: TYPE.second },
    grid: {
        flexDirection: "row",
        flexWrap: "wrap",
        gap: 10,
    },
    tile: {
        width: "48%",
        flexGrow: 1,
        minHeight: 86,
        padding: 16,
        borderRadius: 16,
        justifyContent: "space-between",
        gap: 12,
    },
    tileTop: {
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "space-between",
    },
    tileLabel: { fontSize: TYPE.second, lineHeight: 20 },
    moreToggle: {
        minHeight: 42,
        paddingHorizontal: 14,
        borderRadius: RADIUS.md,
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "space-between",
    },
    moreLabel: { fontSize: TYPE.caption, lineHeight: 18 },
    errorCard: {
        flexDirection: "row",
        alignItems: "center",
        gap: 10,
        padding: 14,
        borderRadius: RADIUS.md,
    },
    errorText: { flex: 1, fontSize: TYPE.caption, lineHeight: 18 },
    dimmed: { opacity: 0.6 },
});
