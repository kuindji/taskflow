import {
    createTaskLaunchFlow,
    getInstalledSdkAgents,
    useMobileStore,
    type TaskLaunchFlow,
    type TaskLaunchFlowState,
} from "@taskflow/mobile-core";
import {
    AGENT_DISPLAY_NAMES,
    branchTaskTitle,
    mixColors,
    supportsSdkMode,
    type SdkAgentType,
} from "@taskflow/shared";
import { useEffect, useMemo, useRef, useState, type ReactElement } from "react";
import {
    ActivityIndicator,
    KeyboardAvoidingView,
    Modal,
    Platform,
    Pressable,
    ScrollView,
    StyleSheet,
    Switch,
    View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

import { useConnection } from "../connection/useConnection";
import { getSelectableProjects } from "../lib/sidebar-model";
import type { MobileTheme } from "../lib/theme-build";
import { workspaceTarget } from "../navigation/workspace-target";
import { useTheme } from "../theme/useTheme";
import { AppText } from "../ui/AppText";
import { Button } from "../ui/Button";
import { BOTTOM_SKIRT_HEIGHT } from "../ui/Chrome";
import { Dropdown, DropdownHost } from "../ui/Dropdown";
import type { DropdownOption } from "../ui/dropdown-context";
import { Field } from "../ui/Field";
import { ListSection } from "../ui/ListSection";
import { PenIcon } from "../ui/PenIcon";
import { agentPenIconName } from "../ui/pen-icon-names";
import { SheetFooter, SheetHeader } from "../ui/SheetChrome";
import { RADIUS, SPACING } from "../ui/tokens";
import { TYPE } from "../ui/type";
import { BranchPicker, NEW_BRANCH_LABEL } from "./BranchPicker";
import { useProjectBranches } from "./useProjectBranches";

const NO_AGENT_VALUE = "__none__";

type AgentDropdownValue = SdkAgentType | typeof NO_AGENT_VALUE;

function projectCodeWell(name: string): string {
    const tokens = name
        .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
        .split(/[\s._\-/]+/)
        .map((part) => part.replace(/[^a-zA-Z0-9]/g, ""))
        .filter((part) => part.length > 0);
    if (tokens.length >= 2) {
        return tokens
            .slice(0, 4)
            .map((part) => part[0] ?? "")
            .join("")
            .toUpperCase();
    }
    const single = tokens[0] ?? name.replace(/[^a-zA-Z0-9]/g, "");
    if (!single) return "PRJ";
    return single.slice(0, single.length <= 4 ? single.length : 3).toUpperCase();
}

function agentAccentColor(agent: SdkAgentType, theme: MobileTheme): string {
    return agent === "claude" ? theme.agentClaudeText : theme.agentCodexText;
}

/** Page sheet for creating a task, waiting for worktree setup, and optionally launching an SDK agent. */
export function NewTaskSheet(props: {
    open: boolean;
    defaultProjectId?: string;
    onClose: () => void;
    onOpened: (taskId: string, sessionId?: string) => void;
}): ReactElement {
    const theme = useTheme();
    const { transport } = useConnection();
    const projects = useMobileStore((s) => s.projects);
    const tasks = useMobileStore((s) => s.tasks);
    const changeStats = useMobileStore((s) => s.changeStats);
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
    const [pickedBranch, setPickedBranch] = useState<string | null>(null);
    const [pickingBranch, setPickingBranch] = useState(false);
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
            setPickedBranch(null);
            setPickingBranch(false);
            setSelectedAgent(defaultAgent);
            return;
        }
        if (flowState.phase !== "idle") return;
        if (projectId && !selectableProjects.some((p) => p.id === projectId)) {
            setProjectId("");
            setProjectUnavailable(true);
            setPickedBranch(null);
            setPickingBranch(false);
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

    // Own one TaskLaunchFlow per open session + transport.
    useEffect(() => {
        if (!props.open || !transport) {
            flowRef.current?.cancel();
            flowRef.current = null;
            setFlowState({ phase: "idle" });
            return;
        }
        const flow = createTaskLaunchFlow({
            transport,
            upsertTask,
            onOpened: (taskId, sessionId) => {
                onOpenedRef.current(taskId, sessionId);
                onCloseRef.current();
            },
        });
        flowRef.current = flow;
        setFlowState(flow.getState());
        const unsub = flow.subscribe(setFlowState);
        return () => {
            unsub();
            flow.cancel();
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

    const branches = useProjectBranches(transport, props.open && projectId ? projectId : null);
    // Always sent when picked: without it the machine would make a new branch.
    const branch = worktree ? pickedBranch : null;
    const hasBranchRow = worktree && (branch !== null || branches.result?.isGitRepo === true);
    const hasContent = title.trim() !== "" || description.trim() !== "" || branch !== null;

    const handleCreate = () => {
        if (!flowRef.current || !projectId || !hasContent) return;
        void flowRef.current.start({
            projectId,
            title,
            description,
            worktree,
            branch,
            agentType: selectedAgent,
        });
    };

    // Any phase past idle is a submission an alert tap must not drop (see `workspaceTarget`).
    const busy = props.open && flowState.phase !== "idle";
    useEffect(() => {
        workspaceTarget.setSheetBusy("new-task", busy);
        return () => workspaceTarget.setSheetBusy("new-task", false);
    }, [busy]);

    const projectOptions = useMemo<DropdownOption[]>(
        () =>
            selectableProjects.map((project) => {
                const branch = changeStats[project.id]?.branch;
                return {
                    value: project.id,
                    label: project.name,
                    codeWell: projectCodeWell(project.name),
                    meta: branch ? `(${branch})` : undefined,
                };
            }),
        [selectableProjects, changeStats],
    );

    const agentOptions = useMemo<DropdownOption<AgentDropdownValue>[]>(() => {
        const list: DropdownOption<AgentDropdownValue>[] = installedSdkAgents.map((agent) => ({
            value: agent,
            label: AGENT_DISPLAY_NAMES[agent],
            icon: agentPenIconName(agent),
            iconColor: agentAccentColor(agent, theme),
            meta: "SDK",
        }));
        list.push({
            value: NO_AGENT_VALUE,
            label: "No agent",
            icon: "close",
            iconColor: theme.mutedForeground,
            dividerBefore: installedSdkAgents.length > 0,
        });
        return list;
    }, [installedSdkAgents, theme]);

    const inputsLocked = flowState.phase !== "idle";
    const showForm =
        flowState.phase === "idle" ||
        flowState.phase === "creating" ||
        flowState.phase === "create-failed";
    const canSubmit = !inputsLocked && transport !== null && projectId.length > 0 && hasContent;
    const dangerWell = mixColors(theme.background, theme.destructiveTint, 0.45);
    const successTint = mixColors(theme.success, theme.background, 0.14);

    return (
        <Modal
            visible={props.open}
            animationType="slide"
            presentationStyle="pageSheet"
            onRequestClose={handleClose}>
            <SafeAreaView style={[styles.sheet, { backgroundColor: theme.background }]}>
                {pickingBranch ? (
                    <>
                        <SheetHeader title="Branch" onBack={() => setPickingBranch(false)} />
                        <BranchPicker
                            branches={branches}
                            value={pickedBranch}
                            onPick={(name) => {
                                setPickedBranch(name);
                                setPickingBranch(false);
                            }}
                        />
                    </>
                ) : (
                    <DropdownHost style={styles.flex}>
                        <SheetHeader title="New task" onClose={handleClose} />

                        <KeyboardAvoidingView
                            style={styles.flex}
                            behavior={Platform.OS === "ios" ? "padding" : undefined}>
                            <ScrollView
                                contentContainerStyle={styles.body}
                                keyboardShouldPersistTaps="handled"
                                showsVerticalScrollIndicator={false}>
                                {showForm ? (
                                    <>
                                        <View style={styles.section}>
                                            {selectableProjects.length === 0 ? (
                                                <View>
                                                    <AppText
                                                        weight="semibold"
                                                        style={[
                                                            styles.label,
                                                            { color: theme.mutedForeground },
                                                        ]}>
                                                        Project
                                                    </AppText>
                                                    <AppText
                                                        style={[
                                                            styles.hint,
                                                            { color: theme.mutedForeground },
                                                        ]}>
                                                        No projects available.
                                                    </AppText>
                                                </View>
                                            ) : (
                                                <Dropdown
                                                    label="Project"
                                                    placeholder="Select a project"
                                                    value={projectId || null}
                                                    options={projectOptions}
                                                    disabled={inputsLocked}
                                                    onSelect={(nextId) => {
                                                        if (nextId !== projectId)
                                                            setPickedBranch(null);
                                                        setProjectId(nextId);
                                                        setProjectUnavailable(false);
                                                    }}
                                                    style={styles.dropdownReset}
                                                />
                                            )}
                                            {projectUnavailable ? (
                                                <AppText
                                                    style={[
                                                        styles.projectWarning,
                                                        { color: theme.destructive },
                                                    ]}>
                                                    Selected project is no longer available. Choose
                                                    a project.
                                                </AppText>
                                            ) : null}
                                        </View>

                                        <Field
                                            label="Title (optional)"
                                            value={title}
                                            onChangeText={setTitle}
                                            editable={!inputsLocked}
                                            placeholder={
                                                branch
                                                    ? branchTaskTitle(branch)
                                                    : "Short task title"
                                            }
                                            returnKeyType="next"
                                        />

                                        <Field
                                            label={
                                                branch ? "Description (optional)" : "Description"
                                            }
                                            value={description}
                                            onChangeText={setDescription}
                                            editable={!inputsLocked}
                                            autoCorrect
                                            spellCheck
                                            multiline
                                            numberOfLines={3}
                                            textAlignVertical="top"
                                            placeholder="What should the agent work on?"
                                            inputStyle={[
                                                styles.textarea,
                                                inputsLocked && styles.dimmed,
                                            ]}
                                        />

                                        <ListSection style={styles.worktreeSection}>
                                            <View style={styles.toggleRow}>
                                                <View
                                                    style={[
                                                        styles.toggleIconWell,
                                                        { backgroundColor: theme.secondary },
                                                    ]}>
                                                    <PenIcon
                                                        name="git-branch"
                                                        color={theme.accent}
                                                        size={16}
                                                    />
                                                </View>
                                                <View style={styles.toggleCopy}>
                                                    <AppText
                                                        weight="medium"
                                                        style={[
                                                            styles.toggleTitle,
                                                            { color: theme.cardForeground },
                                                        ]}>
                                                        Worktree
                                                    </AppText>
                                                    <AppText
                                                        style={[
                                                            styles.toggleSub,
                                                            { color: theme.mutedForeground },
                                                        ]}>
                                                        Dedicated branch and folder
                                                    </AppText>
                                                </View>
                                                <Switch
                                                    accessibilityLabel="Worktree"
                                                    value={worktree}
                                                    disabled={inputsLocked}
                                                    onValueChange={setWorktree}
                                                    trackColor={{
                                                        false: theme.muted,
                                                        true: theme.success,
                                                    }}
                                                />
                                            </View>
                                            {hasBranchRow ? (
                                                <Pressable
                                                    accessibilityRole="button"
                                                    accessibilityLabel={`Branch: ${branch ?? NEW_BRANCH_LABEL}`}
                                                    disabled={inputsLocked}
                                                    onPress={() => setPickingBranch(true)}
                                                    style={({ pressed }) => [
                                                        styles.branchRow,
                                                        pressed && {
                                                            backgroundColor: theme.selectedOnCard,
                                                        },
                                                        inputsLocked && styles.dimmed,
                                                    ]}>
                                                    <AppText
                                                        weight="medium"
                                                        style={[
                                                            styles.toggleTitle,
                                                            { color: theme.cardForeground },
                                                        ]}>
                                                        Branch
                                                    </AppText>
                                                    <AppText
                                                        numberOfLines={1}
                                                        ellipsizeMode="middle"
                                                        style={[
                                                            styles.branchName,
                                                            { color: theme.mutedForeground },
                                                        ]}>
                                                        {branch ?? NEW_BRANCH_LABEL}
                                                    </AppText>
                                                    <PenIcon
                                                        name="chevron"
                                                        color={theme.mutedForeground}
                                                        size={14}
                                                    />
                                                </Pressable>
                                            ) : null}
                                        </ListSection>

                                        <Dropdown<AgentDropdownValue>
                                            label="Agent"
                                            placeholder="Choose an agent"
                                            value={selectedAgent ?? NO_AGENT_VALUE}
                                            options={agentOptions}
                                            disabled={inputsLocked}
                                            onSelect={(next) =>
                                                setSelectedAgent(
                                                    next === NO_AGENT_VALUE ? null : next,
                                                )
                                            }
                                        />
                                    </>
                                ) : flowState.phase === "waiting-worktree" ? (
                                    <View
                                        style={[
                                            styles.statusCard,
                                            { backgroundColor: theme.card },
                                        ]}>
                                        <View style={styles.spinnerRow}>
                                            <ActivityIndicator color={theme.accent} />
                                            <AppText
                                                weight="semibold"
                                                style={[
                                                    styles.statusTitle,
                                                    { color: theme.cardForeground },
                                                ]}>
                                                Preparing worktree before starting{" "}
                                                {AGENT_DISPLAY_NAMES[flowState.agentType]}…
                                            </AppText>
                                        </View>
                                        <AppText
                                            style={[
                                                styles.statusBody,
                                                { color: theme.mutedForeground },
                                            ]}>
                                            Waiting for git worktree setup and project init to
                                            finish.
                                        </AppText>
                                        <Button
                                            variant="subtle"
                                            label="Open task without waiting"
                                            onPress={() => handleOpenNow(flowState.task.id)}
                                        />
                                    </View>
                                ) : flowState.phase === "launching-session" ? (
                                    <View
                                        style={[
                                            styles.statusCard,
                                            { backgroundColor: theme.card },
                                        ]}>
                                        <View style={styles.spinnerRow}>
                                            <ActivityIndicator color={theme.accent} />
                                            <AppText
                                                weight="semibold"
                                                style={[
                                                    styles.statusTitle,
                                                    { color: theme.cardForeground },
                                                ]}>
                                                Starting {AGENT_DISPLAY_NAMES[flowState.agentType]}…
                                            </AppText>
                                        </View>
                                    </View>
                                ) : flowState.phase === "worktree-failed" ||
                                  flowState.phase === "disabling-worktree" ? (
                                    <View
                                        accessibilityRole="alert"
                                        style={[
                                            styles.statusCard,
                                            { backgroundColor: theme.destructiveTint },
                                        ]}>
                                        <View style={styles.kickerRow}>
                                            <PenIcon
                                                name="warning"
                                                color={theme.ansiRed}
                                                size={16}
                                            />
                                            <AppText
                                                weight="semibold"
                                                style={[
                                                    styles.statusTitle,
                                                    { color: theme.destructiveTintForeground },
                                                ]}>
                                                Worktree setup failed
                                            </AppText>
                                        </View>
                                        <View
                                            style={[
                                                styles.errorWell,
                                                { backgroundColor: dangerWell },
                                            ]}>
                                            <AppText
                                                mono
                                                style={[
                                                    styles.codeError,
                                                    { color: theme.destructiveTintForeground },
                                                ]}>
                                                {flowState.phase === "worktree-failed"
                                                    ? flowState.error
                                                    : (flowState.task.worktree.setupError ??
                                                      "Worktree setup failed.")}
                                            </AppText>
                                        </View>
                                        {flowState.phase === "worktree-failed" &&
                                        flowState.actionError ? (
                                            <AppText
                                                style={[
                                                    styles.inlineError,
                                                    { color: theme.destructiveTintForeground },
                                                ]}>
                                                {flowState.actionError}
                                            </AppText>
                                        ) : null}
                                        <AppText
                                            style={[
                                                styles.statusBody,
                                                { color: theme.destructiveTintForeground },
                                            ]}>
                                            Auto-start was cancelled so the agent does not run in an
                                            unintended directory.
                                        </AppText>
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
                                            variant="subtle"
                                            label="Open task"
                                            onPress={() => handleOpenNow(flowState.task.id)}
                                        />
                                    </View>
                                ) : flowState.phase === "main-checkout-ready" ? (
                                    <View
                                        style={[
                                            styles.statusCard,
                                            { backgroundColor: successTint },
                                        ]}>
                                        <View style={styles.kickerRow}>
                                            <PenIcon
                                                name="check"
                                                color={theme.ansiGreen}
                                                size={16}
                                            />
                                            <AppText
                                                weight="semibold"
                                                style={[
                                                    styles.statusTitle,
                                                    { color: theme.ansiGreen },
                                                ]}>
                                                Worktree disabled for this task
                                            </AppText>
                                        </View>
                                        <AppText
                                            style={[
                                                styles.statusBody,
                                                { color: theme.foreground },
                                            ]}>
                                            Sessions will now run in the project's main checkout.
                                            Tap below to start{" "}
                                            {AGENT_DISPLAY_NAMES[flowState.agentType]}.
                                        </AppText>
                                        <Button
                                            variant="primary"
                                            label={`Start ${AGENT_DISPLAY_NAMES[flowState.agentType]} in main checkout`}
                                            onPress={() =>
                                                void flowRef.current?.startInMainCheckout()
                                            }
                                        />
                                        <Button
                                            variant="subtle"
                                            label="Open task without starting"
                                            onPress={() => handleOpenNow(flowState.task.id)}
                                        />
                                    </View>
                                ) : flowState.phase === "task-unavailable" ? (
                                    <View
                                        accessibilityRole="alert"
                                        style={[
                                            styles.statusCard,
                                            { backgroundColor: theme.card },
                                        ]}>
                                        <View style={styles.kickerRow}>
                                            <PenIcon
                                                name="warning"
                                                color={theme.mutedForeground}
                                                size={16}
                                            />
                                            <AppText
                                                weight="semibold"
                                                style={[
                                                    styles.statusTitle,
                                                    { color: theme.cardForeground },
                                                ]}>
                                                Task is no longer active
                                            </AppText>
                                        </View>
                                        <AppText
                                            style={[
                                                styles.statusBody,
                                                { color: theme.mutedForeground },
                                            ]}>
                                            {flowState.error}
                                        </AppText>
                                        <Button
                                            variant="primary"
                                            label="Close"
                                            onPress={handleClose}
                                        />
                                    </View>
                                ) : (
                                    <View
                                        accessibilityRole="alert"
                                        style={[
                                            styles.statusCard,
                                            { backgroundColor: theme.destructiveTint },
                                        ]}>
                                        <View style={styles.kickerRow}>
                                            <PenIcon
                                                name="warning"
                                                color={theme.ansiRed}
                                                size={16}
                                            />
                                            <AppText
                                                weight="semibold"
                                                style={[
                                                    styles.statusTitle,
                                                    { color: theme.destructiveTintForeground },
                                                ]}>
                                                Task created, but SDK session failed to start
                                            </AppText>
                                        </View>
                                        <View
                                            style={[
                                                styles.errorWell,
                                                { backgroundColor: dangerWell },
                                            ]}>
                                            <AppText
                                                mono
                                                style={[
                                                    styles.codeError,
                                                    { color: theme.destructiveTintForeground },
                                                ]}>
                                                {flowState.error}
                                            </AppText>
                                        </View>
                                        <Button
                                            variant="primary"
                                            label={`Retry ${AGENT_DISPLAY_NAMES[flowState.agentType]} session`}
                                            onPress={() => void flowRef.current?.retryLaunch()}
                                        />
                                        <Button
                                            variant="subtle"
                                            label="Open task"
                                            onPress={() => handleOpenNow(flowState.task.id)}
                                        />
                                    </View>
                                )}
                            </ScrollView>

                            {showForm ? (
                                <SheetFooter>
                                    {flowState.phase === "create-failed" ? (
                                        <View style={styles.failedFooter}>
                                            <AppText
                                                weight="medium"
                                                style={[
                                                    styles.failedText,
                                                    { color: theme.destructive },
                                                ]}>
                                                Couldn't confirm the task was created.
                                            </AppText>
                                            <AppText
                                                style={[
                                                    styles.failedReason,
                                                    { color: theme.mutedForeground },
                                                ]}>
                                                {flowState.error}
                                            </AppText>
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
                                </SheetFooter>
                            ) : null}
                        </KeyboardAvoidingView>
                    </DropdownHost>
                )}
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
    },
    section: { marginBottom: 14 },
    dropdownReset: { marginBottom: 0 },
    label: { fontSize: TYPE.caption, marginBottom: 6 },
    projectWarning: { fontSize: TYPE.caption, marginTop: 6 },
    hint: { fontSize: TYPE.second },
    textarea: {
        minHeight: 96,
        paddingTop: 12,
        paddingBottom: 12,
    },
    worktreeSection: {
        marginBottom: 16,
    },
    toggleRow: {
        flexDirection: "row",
        alignItems: "center",
        gap: 12,
        minHeight: 60,
        paddingHorizontal: 14,
        paddingVertical: 10,
    },
    toggleIconWell: {
        width: 34,
        height: 34,
        borderRadius: 10,
        alignItems: "center",
        justifyContent: "center",
    },
    toggleCopy: { flex: 1, minWidth: 0 },
    toggleTitle: { fontSize: TYPE.second, lineHeight: 20 },
    toggleSub: { fontSize: TYPE.xs, lineHeight: 16, marginTop: 2 },
    branchRow: {
        flexDirection: "row",
        alignItems: "center",
        gap: 12,
        minHeight: 48,
        paddingHorizontal: 14,
        paddingVertical: 10,
    },
    branchName: { flex: 1, minWidth: 0, textAlign: "right", fontSize: TYPE.second, lineHeight: 20 },
    dimmed: { opacity: 0.5 },
    statusCard: {
        padding: 16,
        borderRadius: RADIUS.md,
        gap: 12,
    },
    kickerRow: {
        flexDirection: "row",
        alignItems: "center",
        gap: 8,
    },
    spinnerRow: { flexDirection: "row", alignItems: "center", gap: 10 },
    statusTitle: { fontSize: TYPE.second, lineHeight: 21, flex: 1 },
    statusBody: { fontSize: TYPE.caption, lineHeight: 19 },
    errorWell: {
        borderRadius: 12,
        paddingHorizontal: 12,
        paddingVertical: 10,
    },
    codeError: { fontSize: 12, lineHeight: 18 },
    inlineError: { fontSize: TYPE.caption, lineHeight: 18 },
    failedFooter: { gap: 10 },
    failedText: { fontSize: TYPE.second, textAlign: "center" },
    failedReason: { fontSize: TYPE.caption, lineHeight: 18, textAlign: "center" },
});
