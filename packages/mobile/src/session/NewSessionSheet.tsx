import {
    getInstalledSdkAgents,
    launchSdkSession,
    newLaunchId,
    useMobileStore,
} from "@taskflow/mobile-core";
import { supportsSdkMode, type SdkAgentType } from "@taskflow/shared";
import { useEffect, useMemo, useRef, useState, type ReactElement } from "react";
import { Modal, Pressable, StyleSheet, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

import { useConnection } from "../connection/useConnection";
import { launchIdFor, type LaunchRequest } from "../lib/launch-retry";
import type { WorkspaceModel } from "../lib/sidebar-model";
import { workspaceTarget } from "../navigation/workspace-target";
import { useTheme } from "../theme/useTheme";
import { Button, TextButton } from "../ui/Button";
import { TYPE } from "../ui/type";

function errorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

/** Page sheet that starts an SDK session in a task or project workspace. */
export function NewSessionSheet(props: {
    /** The workspace to start in; the sheet is open while it is set. */
    workspace: WorkspaceModel | null;
    onClose: () => void;
    onCreated: (sessionId: string) => void;
}): ReactElement {
    const theme = useTheme();
    const { transport } = useConnection();
    const agents = useMobileStore((s) => s.agents);
    const settings = useMobileStore((s) => s.settings);
    const installed = useMemo(() => getInstalledSdkAgents(agents), [agents]);
    const defaultAgent = useMemo<SdkAgentType | null>(() => {
        const configured = settings?.general.defaultAgent;
        if (configured && supportsSdkMode(configured) && installed.includes(configured)) {
            return configured;
        }
        return installed[0] ?? null;
    }, [settings, installed]);

    const [agent, setAgent] = useState<SdkAgentType | null>(defaultAgent);
    const [creating, setCreating] = useState(false);
    const onCreatedRef = useRef(props.onCreated);
    useEffect(() => {
        onCreatedRef.current = props.onCreated;
    }, [props.onCreated]);
    const [error, setError] = useState<string | null>(null);
    const lastFailed = useRef<{ request: string; launchId: string } | null>(null);
    const wasOpen = useRef(false);
    const open = props.workspace !== null;

    // A fresh open starts from the default agent; a failed launch from before is forgotten.
    useEffect(() => {
        const opened = open && !wasOpen.current;
        wasOpen.current = open;
        if (!opened) return;
        setAgent(defaultAgent);
        setCreating(false);
        setError(null);
        lastFailed.current = null;
    }, [open, defaultAgent]);

    // The chosen agent can stop being installed while the sheet is open.
    useEffect(() => {
        if (open && agent !== null && !installed.includes(agent)) setAgent(defaultAgent);
    }, [open, agent, installed, defaultAgent]);

    // A launch in flight, or a failed one whose retry reuses its launch id, isn't dropped by an
    // alert tap (see `workspaceTarget`).
    const busy = open && (creating || error !== null);
    useEffect(() => {
        workspaceTarget.setSheetBusy("new-session", busy);
        return () => workspaceTarget.setSheetBusy("new-session", false);
    }, [busy]);

    const create = async () => {
        const { workspace } = props;
        if (!workspace || !transport || agent === null || creating) return;
        const request: LaunchRequest = {
            owner:
                workspace.kind === "project"
                    ? { projectId: workspace.projectId }
                    : { taskId: workspace.taskId ?? workspace.id },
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

    return (
        <Modal
            visible={open}
            animationType="slide"
            presentationStyle="pageSheet"
            onRequestClose={() => {
                // A launch in flight owns the sheet: closing it would drop its launch id.
                if (!creating) props.onClose();
            }}>
            <SafeAreaView style={[styles.sheet, { backgroundColor: theme.card }]}>
                <View style={[styles.head, { borderBottomColor: theme.hairline }]}>
                    <View style={styles.headSide}>
                        <TextButton label="Cancel" onPress={props.onClose} disabled={creating} />
                    </View>
                    <Text style={[styles.headTitle, { color: theme.cardForeground }]}>
                        New session
                    </Text>
                    <View style={styles.headSide} />
                </View>
                <View style={styles.body}>
                    <Text style={[styles.hint, { color: theme.mutedForeground }]}>
                        Starts in {props.workspace?.title ?? ""}
                    </Text>
                    <Text style={[styles.label, { color: theme.mutedForeground }]}>Agent</Text>
                    {installed.length === 0 ? (
                        <Text style={[styles.hint, { color: theme.mutedForeground }]}>
                            No agent is installed on this machine.
                        </Text>
                    ) : (
                        <View style={styles.chips}>
                            {installed.map((type) => {
                                const active = type === agent;
                                return (
                                    <Pressable
                                        key={type}
                                        accessibilityRole="radio"
                                        accessibilityState={{ checked: active, disabled: creating }}
                                        disabled={creating}
                                        onPress={() => setAgent(type)}
                                        style={[
                                            styles.chip,
                                            {
                                                backgroundColor: active
                                                    ? theme.accent
                                                    : theme.background,
                                                borderColor: active ? theme.accent : theme.hairline,
                                            },
                                        ]}>
                                        <Text
                                            style={[
                                                styles.chipText,
                                                {
                                                    color: active
                                                        ? theme.accentForeground
                                                        : theme.foreground,
                                                },
                                            ]}>
                                            {type}
                                        </Text>
                                    </Pressable>
                                );
                            })}
                        </View>
                    )}
                    {error ? (
                        <Text
                            accessibilityRole="alert"
                            style={[styles.error, { color: theme.destructive }]}>
                            {error}
                        </Text>
                    ) : null}
                    <Button
                        label={creating ? "Starting…" : error ? "Try again" : "Start session"}
                        variant="primary"
                        disabled={creating || agent === null || !transport}
                        onPress={() => void create()}
                    />
                </View>
            </SafeAreaView>
        </Modal>
    );
}

const styles = StyleSheet.create({
    sheet: { flex: 1 },
    head: {
        flexDirection: "row",
        alignItems: "center",
        paddingHorizontal: 16,
        minHeight: 52,
        borderBottomWidth: StyleSheet.hairlineWidth,
    },
    headSide: { width: 72 },
    headTitle: { flex: 1, textAlign: "center", fontSize: TYPE.body, fontWeight: "600" },
    body: { padding: 16, gap: 12 },
    hint: { fontSize: TYPE.second },
    label: { fontSize: TYPE.caption },
    chips: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
    chip: {
        minHeight: 44,
        paddingHorizontal: 16,
        borderRadius: 22,
        borderWidth: 1,
        justifyContent: "center",
    },
    chipText: { fontSize: TYPE.second, fontWeight: "600" },
    error: { fontSize: TYPE.second },
});
