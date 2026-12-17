import {
    createTaskLaunchFlow,
    getInstalledSdkAgents,
    useMobileStore,
    type TaskLaunchFlow,
    type TaskLaunchFlowState,
} from "@taskflow/mobile-core";
import { AGENT_DISPLAY_NAMES, supportsSdkMode, type SdkAgentType } from "@taskflow/shared";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactElement } from "react";
import {
    ActivityIndicator,
    KeyboardAvoidingView,
    Modal,
    Platform,
    Pressable,
    ScrollView,
    StyleSheet,
    Switch,
    Text,
    TextInput,
    View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

import { useConnection } from "../connection/useConnection";
import { getSelectableProjects } from "../lib/sidebar-model";
import { FONT_CODE } from "../theme/ThemeProvider";
import { useTheme } from "../theme/useTheme";
import { Button, TextButton } from "../ui/Button";
import { Field } from "../ui/Field";
import { TYPE } from "../ui/type";

/**
 * Phases after the task exists that finish on their own; the others wait for the owner, so a
 * close cancels them. "creating" isn't one: a failed create needs this sheet to retry it.
 */
const RUNNING_PHASES = new Set<TaskLaunchFlowState["phase"]>([
    "waiting-worktree",
    "launching-session",
    "disabling-worktree",
]);

/** Page sheet for creating a task, waiting for worktree setup, and optionally launching an SDK agent. */
export function NewTaskSheet(props: {
    open: boolean;
    defaultProjectId?: string;
    onClose: () => void;
    onOpened: (taskId: string, sessionId?: string) => void;
    /**
     * Set when something else (an alert tap) closes the sheet: a submitted task keeps creating
     * and launching its agent in the background, without opening it.
     */
    keepRunningOnClose?: boolean;
    /** True while `TASK_CREATE` is in flight; an alert tap leaves the sheet open then. */
    onCreatingChange?: (creating: boolean) => void;
}): ReactElement {
    const theme = useTheme();
    const { transport } = useConnection();
    const projects = useMobileStore((s) => s.projects);
    const tasks = useMobileStore((s) => s.tasks);
    const agents = useMobileStore((s) => s.agents);
    const settings = useMobileStore((s) => s.settings);
    const upsertTask = useMobileStore((s) => s.upsertTask);

    const selectableProjects = useMemo(
        () => getSelectableProjects(projects, tasks),
        [projects, tasks],
    );

    const installedSdkAgents = useMemo(() => getInstalledSdkAgents(agents), [agents]);

    const defaultAgent = useMemo<SdkAgentType | null>(() => {
        const configured = settings?.general.defaultAgent;
        if (configured && supportsSdkMode(configured) && installedSdkAgents.includes(configured)) {
            return configured;
        }
        return installedSdkAgents[0] ?? null;
    }, [settings, installedSdkAgents]);

    const initialProjectId = useMemo(() => {
        if (
            props.defaultProjectId &&
            selectableProjects.some((p) => p.id === props.defaultProjectId)
        ) {
            return props.defaultProjectId;
        }
        return selectableProjects[0]?.id ?? "";
    }, [props.defaultProjectId, selectableProjects]);

    const [projectId, setProjectId] = useState(initialProjectId);
    const [projectUnavailable, setProjectUnavailable] = useState(false);
    const [title, setTitle] = useState("");
    const [description, setDescription] = useState("");
    const [worktree, setWorktree] = useState(true);
    const [selectedAgent, setSelectedAgent] = useState<SdkAgentType | null>(defaultAgent);
    const [flowState, setFlowState] = useState<TaskLaunchFlowState>({ phase: "idle" });

    const flowRef = useRef<TaskLaunchFlow | null>(null);
    const wasOpenRef = useRef(false);
    const onOpenedRef = useRef(props.onOpened);
    const onCloseRef = useRef(props.onClose);

    useEffect(() => {
        onOpenedRef.current = props.onOpened;
        onCloseRef.current = props.onClose;
    }, [props.onOpened, props.onClose]);

    // Initialize draft fields on closed -> open without validating the previous draft;
    // while already open, clear a removed project (requiring explicit confirmation) and fall back
    // if an installed agent disappears without wiping the user's draft.
    useEffect(() => {
        const wasOpen = wasOpenRef.current;
        wasOpenRef.current = props.open;
        if (!props.open) return;
        if (!wasOpen) {
            setProjectId(initialProjectId);
            setProjectUnavailable(false);
            setTitle("");
            setDescription("");
            setWorktree(true);
            setSelectedAgent(defaultAgent);
            return;
        }
        if (flowState.phase !== "idle") return;
        if (projectId && !selectableProjects.some((p) => p.id === projectId)) {
            setProjectId("");
            setProjectUnavailable(true);
        }
        if (selectedAgent !== null && !installedSdkAgents.includes(selectedAgent)) {
            setSelectedAgent(defaultAgent);
        }
    }, [
        props.open,
        initialProjectId,
        defaultAgent,
        flowState.phase,
        projectId,
        selectableProjects,
        selectedAgent,
        installedSdkAgents,
    ]);

    // A layout effect, so the flow effect's cleanup below already sees the closing render's value.
    const keepRunningRef = useRef(false);
    useLayoutEffect(() => {
        keepRunningRef.current = props.keepRunningOnClose === true;
    }, [props.keepRunningOnClose]);

    // Own one TaskLaunchFlow per open session + transport.
    useEffect(() => {
        if (!props.open || !transport) {
            flowRef.current?.cancel();
            flowRef.current = null;
            setFlowState({ phase: "idle" });
            return;
        }
        let detached = false;
        const flow = createTaskLaunchFlow({
            transport,
            upsertTask,
            onOpened: (taskId, sessionId) => {
                if (detached) return;
                onOpenedRef.current(taskId, sessionId);
                onCloseRef.current();
            },
        });
        flowRef.current = flow;
        setFlowState(flow.getState());
        const unsub = flow.subscribe(setFlowState);
        return () => {
            unsub();
            if (keepRunningRef.current && RUNNING_PHASES.has(flow.getState().phase)) {
                detached = true;
            } else {
                flow.cancel();
            }
            if (flowRef.current === flow) flowRef.current = null;
        };
    }, [props.open, transport, upsertTask]);

    const handleClose = () => {
        flowRef.current?.cancel();
        props.onClose();
    };

    const handleOpenNow = (taskId: string) => {
        flowRef.current?.cancel();
        props.onOpened(taskId);
        props.onClose();
    };

    const handleCreate = () => {
        if (!flowRef.current || !projectId || (!title.trim() && !description.trim())) return;
        void flowRef.current.start({
            projectId,
            title,
            description,
            worktree,
            agentType: selectedAgent,
        });
    };

    const creatingNow = flowState.phase === "creating";
    const { onCreatingChange } = props;
    useEffect(() => {
        onCreatingChange?.(creatingNow);
    }, [creatingNow, onCreatingChange]);

    const inputsLocked = flowState.phase !== "idle";
    const showForm =
        flowState.phase === "idle" ||
        flowState.phase === "creating" ||
        flowState.phase === "create-failed";
    const canSubmit =
        !inputsLocked &&
        transport !== null &&
        projectId.length > 0 &&
        (title.trim().length > 0 || description.trim().length > 0);

    return (
        <Modal
            visible={props.open}
            animationType="slide"
            presentationStyle="pageSheet"
            onRequestClose={handleClose}>
            <SafeAreaView style={[styles.sheet, { backgroundColor: theme.card }]}>
                <View style={[styles.head, { borderBottomColor: theme.hairline }]}>
                    <View style={styles.headSide}>
                        <TextButton label="Cancel" onPress={handleClose} />
                    </View>
                    <Text style={[styles.headTitle, { color: theme.cardForeground }]}>
                        New task
                    </Text>
                    <View style={styles.headSide} />
                </View>

                <KeyboardAvoidingView
                    style={styles.flex}
                    behavior={Platform.OS === "ios" ? "padding" : undefined}>
                    <ScrollView
                        contentContainerStyle={styles.body}
                        keyboardShouldPersistTaps="handled">
                        {showForm ? (
                            <>
                                <View style={styles.section}>
                                    <Text style={[styles.label, { color: theme.mutedForeground }]}>
                                        Project
                                    </Text>
                                    {selectableProjects.length === 0 ? (
                                        <Text
                                            style={[styles.hint, { color: theme.mutedForeground }]}>
                                            No projects available.
                                        </Text>
                                    ) : (
                                        <View style={styles.chips}>
                                            {selectableProjects.map((project) => {
                                                const active = project.id === projectId;
                                                return (
                                                    <Pressable
                                                        key={project.id}
                                                        accessibilityRole="radio"
                                                        accessibilityState={{
                                                            checked: active,
                                                            disabled: inputsLocked,
                                                        }}
                                                        disabled={inputsLocked}
                                                        onPress={() => {
                                                            setProjectId(project.id);
                                                            setProjectUnavailable(false);
                                                        }}
                                                        style={[
                                                            styles.chip,
                                                            {
                                                                backgroundColor: active
                                                                    ? theme.accent
                                                                    : theme.background,
                                                                borderColor: active
                                                                    ? theme.accent
                                                                    : theme.hairline,
                                                            },
                                                            inputsLocked && styles.dimmed,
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
                                                            {project.name}
                                                        </Text>
                                                    </Pressable>
                                                );
                                            })}
                                        </View>
                                    )}
                                    {projectUnavailable ? (
                                        <Text
                                            style={[
                                                styles.projectWarning,
                                                { color: theme.destructive },
                                            ]}>
                                            Selected project is no longer available. Choose a
                                            project.
                                        </Text>
                                    ) : null}
                                </View>

                                <Field
                                    label="Title (optional)"
                                    value={title}
                                    onChangeText={setTitle}
                                    editable={!inputsLocked}
                                    placeholder="Short task title"
                                    returnKeyType="next"
                                />

                                <View style={styles.section}>
                                    <Text style={[styles.label, { color: theme.mutedForeground }]}>
                                        Description
                                    </Text>
                                    <TextInput
                                        accessibilityLabel="Description"
                                        value={description}
                                        onChangeText={setDescription}
                                        editable={!inputsLocked}
                                        multiline
                                        numberOfLines={3}
                                        textAlignVertical="top"
                                        placeholder="What should the agent work on?"
                                        placeholderTextColor={theme.mutedForeground}
                                        style={[
                                            styles.textarea,
                                            {
                                                color: theme.foreground,
                                                backgroundColor: theme.background,
                                                borderColor: theme.hairline,
                                            },
                                            inputsLocked && styles.dimmed,
                                        ]}
                                    />
                                </View>

                                <View
                                    style={[styles.toggleRow, { borderTopColor: theme.hairline }]}>
                                    <View style={styles.toggleCopy}>
                                        <Text
                                            style={[
                                                styles.toggleTitle,
                                                { color: theme.cardForeground },
                                            ]}>
                                            Worktree
                                        </Text>
                                        <Text
                                            style={[
                                                styles.toggleSub,
                                                { color: theme.mutedForeground },
                                            ]}>
                                            A branch and folder just for this task
                                        </Text>
                                    </View>
                                    <Switch
                                        accessibilityLabel="Worktree"
                                        value={worktree}
                                        disabled={inputsLocked}
                                        onValueChange={setWorktree}
                                        trackColor={{ false: theme.muted, true: theme.success }}
                                    />
                                </View>

                                <View
                                    style={[styles.agentBlock, { borderTopColor: theme.hairline }]}>
                                    <Text style={[styles.label, { color: theme.mutedForeground }]}>
                                        Agent
                                    </Text>
                                    <View style={styles.chips}>
                                        {installedSdkAgents.map((agent) => {
                                            const active = selectedAgent === agent;
                                            return (
                                                <Pressable
                                                    key={agent}
                                                    accessibilityRole="radio"
                                                    accessibilityState={{
                                                        checked: active,
                                                        disabled: inputsLocked,
                                                    }}
                                                    disabled={inputsLocked}
                                                    onPress={() => setSelectedAgent(agent)}
                                                    style={[
                                                        styles.chip,
                                                        {
                                                            backgroundColor: active
                                                                ? theme.accent
                                                                : theme.background,
                                                            borderColor: active
                                                                ? theme.accent
                                                                : theme.hairline,
                                                        },
                                                        inputsLocked && styles.dimmed,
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
                                                        {AGENT_DISPLAY_NAMES[agent]}
                                                    </Text>
                                                </Pressable>
                                            );
                                        })}
                                        <Pressable
                                            accessibilityRole="radio"
                                            accessibilityState={{
                                                checked: selectedAgent === null,
                                                disabled: inputsLocked,
                                            }}
                                            disabled={inputsLocked}
                                            onPress={() => setSelectedAgent(null)}
                                            style={[
                                                styles.chip,
                                                {
                                                    backgroundColor:
                                                        selectedAgent === null
                                                            ? theme.accent
                                                            : theme.background,
                                                    borderColor:
                                                        selectedAgent === null
                                                            ? theme.accent
                                                            : theme.hairline,
                                                },
                                                inputsLocked && styles.dimmed,
                                            ]}>
                                            <Text
                                                style={[
                                                    styles.chipText,
                                                    {
                                                        color:
                                                            selectedAgent === null
                                                                ? theme.accentForeground
                                                                : theme.foreground,
                                                    },
                                                ]}>
                                                No agent
                                            </Text>
                                        </Pressable>
                                    </View>
                                </View>
                            </>
                        ) : flowState.phase === "waiting-worktree" ? (
                            <View
                                style={[
                                    styles.statusCard,
                                    {
                                        backgroundColor: theme.background,
                                        borderColor: theme.hairline,
                                    },
                                ]}>
                                <View style={styles.spinnerRow}>
                                    <ActivityIndicator color={theme.accent} />
                                    <Text style={[styles.statusTitle, { color: theme.foreground }]}>
                                        Preparing worktree before starting{" "}
                                        {AGENT_DISPLAY_NAMES[flowState.agentType]}…
                                    </Text>
                                </View>
                                <Text style={[styles.statusBody, { color: theme.mutedForeground }]}>
                                    Waiting for git worktree setup and project init to finish.
                                </Text>
                                <Button
                                    label="Open task without waiting"
                                    onPress={() => handleOpenNow(flowState.task.id)}
                                />
                            </View>
                        ) : flowState.phase === "launching-session" ? (
                            <View
                                style={[
                                    styles.statusCard,
                                    {
                                        backgroundColor: theme.background,
                                        borderColor: theme.hairline,
                                    },
                                ]}>
                                <View style={styles.spinnerRow}>
                                    <ActivityIndicator color={theme.accent} />
                                    <Text style={[styles.statusTitle, { color: theme.foreground }]}>
                                        Starting {AGENT_DISPLAY_NAMES[flowState.agentType]}…
                                    </Text>
                                </View>
                            </View>
                        ) : flowState.phase === "worktree-failed" ||
                          flowState.phase === "disabling-worktree" ? (
                            <View
                                accessibilityRole="alert"
                                style={[
                                    styles.statusCard,
                                    {
                                        backgroundColor: theme.destructiveTint,
                                        borderColor: theme.destructive,
                                    },
                                ]}>
                                <Text style={[styles.statusTitle, { color: theme.foreground }]}>
                                    Worktree setup failed
                                </Text>
                                <Text style={[styles.codeError, { color: theme.foreground }]}>
                                    {flowState.phase === "worktree-failed"
                                        ? flowState.error
                                        : (flowState.task.worktree.setupError ??
                                          "Worktree setup failed.")}
                                </Text>
                                {flowState.phase === "worktree-failed" && flowState.actionError ? (
                                    <Text
                                        style={[styles.inlineError, { color: theme.destructive }]}>
                                        {flowState.actionError}
                                    </Text>
                                ) : null}
                                <Text style={[styles.statusBody, { color: theme.mutedForeground }]}>
                                    Auto-start was cancelled so the agent does not run in an
                                    unintended directory.
                                </Text>
                                <Button
                                    variant="primary"
                                    disabled={flowState.phase === "disabling-worktree"}
                                    label={
                                        flowState.phase === "disabling-worktree"
                                            ? "Switching to main checkout…"
                                            : "Use the main checkout"
                                    }
                                    onPress={() => void flowRef.current?.useMainCheckout()}
                                />
                                <Button
                                    label="Open task"
                                    onPress={() => handleOpenNow(flowState.task.id)}
                                />
                            </View>
                        ) : flowState.phase === "main-checkout-ready" ? (
                            <View
                                style={[
                                    styles.statusCard,
                                    {
                                        backgroundColor: theme.background,
                                        borderColor: theme.success,
                                    },
                                ]}>
                                <Text style={[styles.statusTitle, { color: theme.success }]}>
                                    Worktree disabled for this task
                                </Text>
                                <Text style={[styles.statusBody, { color: theme.foreground }]}>
                                    Sessions will now run in the project's main checkout. Tap below
                                    to start {AGENT_DISPLAY_NAMES[flowState.agentType]}.
                                </Text>
                                <Button
                                    variant="primary"
                                    label={`Start ${AGENT_DISPLAY_NAMES[flowState.agentType]} in main checkout`}
                                    onPress={() => void flowRef.current?.startInMainCheckout()}
                                />
                                <Button
                                    label="Open task without starting"
                                    onPress={() => handleOpenNow(flowState.task.id)}
                                />
                            </View>
                        ) : flowState.phase === "task-unavailable" ? (
                            <View
                                accessibilityRole="alert"
                                style={[
                                    styles.statusCard,
                                    {
                                        backgroundColor: theme.background,
                                        borderColor: theme.hairline,
                                    },
                                ]}>
                                <Text style={[styles.statusTitle, { color: theme.foreground }]}>
                                    Task is no longer active
                                </Text>
                                <Text style={[styles.statusBody, { color: theme.mutedForeground }]}>
                                    {flowState.error}
                                </Text>
                                <Button variant="primary" label="Close" onPress={handleClose} />
                            </View>
                        ) : (
                            <View
                                accessibilityRole="alert"
                                style={[
                                    styles.statusCard,
                                    {
                                        backgroundColor: theme.destructiveTint,
                                        borderColor: theme.destructive,
                                    },
                                ]}>
                                <Text style={[styles.statusTitle, { color: theme.foreground }]}>
                                    Task created, but SDK session failed to start
                                </Text>
                                <Text style={[styles.codeError, { color: theme.foreground }]}>
                                    {flowState.error}
                                </Text>
                                <Button
                                    variant="primary"
                                    label={`Retry ${AGENT_DISPLAY_NAMES[flowState.agentType]} session`}
                                    onPress={() => void flowRef.current?.retryLaunch()}
                                />
                                <Button
                                    label="Open task"
                                    onPress={() => handleOpenNow(flowState.task.id)}
                                />
                            </View>
                        )}
                    </ScrollView>

                    {showForm ? (
                        <View style={[styles.footer, { borderTopColor: theme.hairline }]}>
                            {flowState.phase === "create-failed" ? (
                                <View style={styles.failedFooter}>
                                    <Text style={[styles.failedText, { color: theme.destructive }]}>
                                        Couldn't confirm the task was created.
                                    </Text>
                                    <Button
                                        variant="primary"
                                        label="Try again"
                                        onPress={() => void flowRef.current?.retryCreate()}
                                    />
                                </View>
                            ) : (
                                <Button
                                    variant="primary"
                                    disabled={!canSubmit}
                                    label={
                                        flowState.phase === "creating"
                                            ? "Creating task…"
                                            : selectedAgent
                                              ? "Create task & start"
                                              : "Create task"
                                    }
                                    onPress={handleCreate}
                                />
                            )}
                        </View>
                    ) : null}
                </KeyboardAvoidingView>
            </SafeAreaView>
        </Modal>
    );
}

const styles = StyleSheet.create({
    sheet: { flex: 1 },
    flex: { flex: 1 },
    head: {
        flexDirection: "row",
        alignItems: "center",
        paddingHorizontal: 16,
        minHeight: 52,
        borderBottomWidth: StyleSheet.hairlineWidth,
    },
    headSide: { width: 72 },
    headTitle: { flex: 1, textAlign: "center", fontSize: TYPE.body, fontWeight: "600" },
    body: { padding: 16, paddingBottom: 24 },
    section: { marginBottom: 14 },
    label: { fontSize: TYPE.caption, marginBottom: 6 },
    projectWarning: { fontSize: TYPE.caption, marginTop: 6 },
    hint: { fontSize: TYPE.second },
    chips: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
    chip: {
        minHeight: 40,
        paddingHorizontal: 14,
        borderRadius: 20,
        borderWidth: StyleSheet.hairlineWidth,
        justifyContent: "center",
    },
    chipText: { fontSize: TYPE.second, fontWeight: "500" },
    textarea: {
        minHeight: 92,
        paddingHorizontal: 14,
        paddingVertical: 12,
        borderRadius: 12,
        borderWidth: StyleSheet.hairlineWidth,
        fontSize: 16,
    },
    toggleRow: {
        flexDirection: "row",
        alignItems: "center",
        gap: 12,
        minHeight: 58,
        paddingVertical: 10,
        borderTopWidth: StyleSheet.hairlineWidth,
    },
    toggleCopy: { flex: 1, minWidth: 0 },
    toggleTitle: { fontSize: TYPE.body },
    toggleSub: { fontSize: TYPE.caption, marginTop: 2 },
    agentBlock: {
        paddingTop: 12,
        borderTopWidth: StyleSheet.hairlineWidth,
    },
    dimmed: { opacity: 0.5 },
    statusCard: {
        padding: 16,
        borderRadius: 14,
        borderWidth: StyleSheet.hairlineWidth,
        gap: 10,
    },
    spinnerRow: { flexDirection: "row", alignItems: "center", gap: 10 },
    statusTitle: { fontSize: TYPE.second, fontWeight: "600", flex: 1 },
    statusBody: { fontSize: TYPE.caption, lineHeight: 19 },
    codeError: { fontFamily: FONT_CODE, fontSize: 12, lineHeight: 18 },
    inlineError: { fontSize: TYPE.caption },
    footer: {
        paddingHorizontal: 16,
        paddingVertical: 12,
        borderTopWidth: StyleSheet.hairlineWidth,
    },
    failedFooter: { gap: 10 },
    failedText: { fontSize: TYPE.second, fontWeight: "500" },
});
