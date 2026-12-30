import {
    launchSession,
    newLaunchId,
    useMobileStore,
    type LaunchRequest,
    type LaunchTarget,
} from "@taskflow/mobile-core";
import { AGENT_DISPLAY_NAMES, supportsSdkMode, type AgentType } from "@taskflow/shared";
import { useEffect, useMemo, useRef, useState, type ReactElement } from "react";
import { Modal, Pressable, ScrollView, StyleSheet, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

import { useConnection } from "../connection/useConnection";
import { errorMessage } from "../lib/composer-state";
import { launchIdFor, type FailedLaunch } from "../lib/launch-retry";
import { getStartableAgents, partitionNewSessionAgents } from "../lib/new-session-agents";
import { findWorkspace, workspaceOwner, type WorkspaceModel } from "../lib/sidebar-model";
import type { MobileTheme } from "../lib/theme-build";
import { actionLaunch, workspaceActions, type RunnableAction } from "../lib/workspace-actions";
import { workspaceTarget } from "../navigation/workspace-target";
import { useTheme } from "../theme/useTheme";
import { AppText } from "../ui/AppText";
import { Button } from "../ui/Button";
import { BOTTOM_SKIRT_HEIGHT } from "../ui/Chrome";
import { DropdownHost } from "../ui/Dropdown";
import { PenIcon } from "../ui/PenIcon";
import { agentPenIconName } from "../ui/pen-icon-names";
import { SheetFooter, SheetHeader } from "../ui/SheetChrome";
import { RADIUS, SPACING } from "../ui/tokens";
import { TYPE } from "../ui/type";
import { WorkspacePicker, type WorkspaceChoices } from "./WorkspacePicker";

type Choice = AgentType | "shell";
type OpenAs = "chat" | "terminal";

const CHOICE_LABELS: Record<Choice, string> = { ...AGENT_DISPLAY_NAMES, shell: "Shell" };
const OPEN_AS_LABELS: Record<OpenAs, string> = { chat: "Chat", terminal: "Terminal" };

function launchTarget(choice: Choice | null, openAs: OpenAs): LaunchTarget | null {
    if (choice === null) return null;
    if (choice === "shell") return { kind: "shell" };
    return openAs === "chat" && supportsSdkMode(choice)
        ? { kind: "chat", agentType: choice }
        : { kind: "terminal", agentType: choice };
}

function startLabel(target: LaunchTarget | null): string {
    switch (target?.kind) {
        case "chat":
            return `Start ${AGENT_DISPLAY_NAMES[target.agentType]} session`;
        case "terminal":
            return `Start ${AGENT_DISPLAY_NAMES[target.agentType]} terminal`;
        case "shell":
            return "Start shell";
        case undefined:
            return "Start session";
    }
}

function choiceColor(choice: Choice, theme: MobileTheme): string {
    if (choice === "shell") return theme.mutedForeground;
    return choice === "claude" ? theme.agentClaudeText : theme.agentCodexText;
}

/** Page sheet that starts a chat, a terminal, a shell or an action in a workspace. */
export function NewSessionSheet(props: {
    /** The workspace to start in; the sheet is open while it is set. */
    workspace: WorkspaceModel | null;
    /** Lets the owner choose another workspace, for an agent only. Without it, it is fixed. */
    picker?: WorkspaceChoices;
    onClose: () => void;
    onCreated: (sessionId: string) => void;
}): ReactElement {
    const theme = useTheme();
    const { transport, terminalsSupported } = useConnection();
    const agents = useMobileStore((s) => s.agents);
    const settings = useMobileStore((s) => s.settings);
    const savedActions = useMobileStore((s) => s.actions);
    const refreshActions = useMobileStore((s) => s.refreshActions);
    const installed = useMemo(
        () => getStartableAgents(agents, terminalsSupported),
        [agents, terminalsSupported],
    );
    const { primary, more, defaultAgent, fallbackAgent } = useMemo(
        () => partitionNewSessionAgents(installed, settings),
        [installed, settings],
    );

    const { picker } = props;
    const chosenId = props.workspace?.id ?? null;
    /** Looked up again, so it follows a worktree that becomes ready. */
    const workspace = picker
        ? (findWorkspace(picker.sections, picker.master, chosenId)?.workspace ?? null)
        : props.workspace;
    const canStart = workspace !== null && (!picker || workspace.canStart);
    const offersShell = terminalsSupported && !picker;

    const projectId = props.workspace?.projectId ?? null;
    const actions = useMemo(
        () => workspaceActions(savedActions, projectId, installed),
        [savedActions, projectId, installed],
    );

    /** What the owner tapped. Until then, or once it is gone, the default is selected. */
    const [picked, setPicked] = useState<Choice | null>(null);
    const [openAs, setOpenAs] = useState<OpenAs>("chat");
    const [isExpanded, setIsExpanded] = useState(false);
    const isPickedHidden = picked !== null && picked !== "shell" && more.includes(picked);
    // Without a shell to fall back on, the only agents there are aren't folded away.
    const onlyMore = picker !== undefined && primary.length === 0;
    const showMore = onlyMore || isExpanded || isPickedHidden;
    const choices: Choice[] = [
        ...primary,
        ...(offersShell ? (["shell"] as const) : []),
        ...(showMore ? more : []),
    ];
    const defaultChoice = defaultAgent ?? (offersShell ? "shell" : showMore ? fallbackAgent : null);
    const choice = picked !== null && choices.includes(picked) ? picked : defaultChoice;
    const target = launchTarget(choice, openAs);

    const [actionsCurrent, setActionsCurrent] = useState(false);
    const [creating, setCreating] = useState(false);
    /** The action being started, for its row; null while something else is. */
    const [startingAction, setStartingAction] = useState<string | null>(null);
    /** What "Try again" repeats when an action failed; null when it was something else. */
    const [failedAction, setFailedAction] = useState<{
        id: string;
        request: LaunchRequest;
    } | null>(null);
    const onCreatedRef = useRef(props.onCreated);
    useEffect(() => {
        onCreatedRef.current = props.onCreated;
    }, [props.onCreated]);
    const [error, setError] = useState<string | null>(null);
    const lastFailed = useRef<FailedLaunch | null>(null);
    const wasOpen = useRef(false);
    const open = props.workspace !== null;

    // A fresh open starts from the default.
    useEffect(() => {
        const opened = open && !wasOpen.current;
        wasOpen.current = open;
        if (!opened) return;
        setCreating(false);
        setFailedAction(null);
        setPicked(null);
        setOpenAs("chat");
        setIsExpanded(false);
        setError(null);
        lastFailed.current = null;
    }, [open]);

    // The machine doesn't announce changed actions, so each opening asks again. Until it has
    // answered, a listed action may be gone or have another prompt.
    useEffect(() => {
        setActionsCurrent(false);
        if (!open || !transport) return;
        let left = false;
        void refreshActions(transport).then((answered) => {
            if (!left) setActionsCurrent(answered);
        });
        return () => {
            left = true;
        };
    }, [open, transport, refreshActions]);

    // A launch in flight, or a failed one whose retry reuses its launch id, isn't dropped by an
    // alert tap (see `workspaceTarget`).
    const busy = open && (creating || error !== null);
    useEffect(() => {
        workspaceTarget.setSheetBusy("new-session", busy);
        return () => workspaceTarget.setSheetBusy("new-session", false);
    }, [busy]);

    const launch = async (request: LaunchRequest, actionId: string | null) => {
        if (!transport || creating) return;
        const launchId = launchIdFor(request, lastFailed.current, newLaunchId);
        setCreating(true);
        setStartingAction(actionId);
        setError(null);
        try {
            const sessionId = await launchSession(transport, {
                ...request,
                launchId,
                terminalColors: theme.terminal,
            });
            lastFailed.current = null;
            // The layout may have changed while the launch ran: call the latest callback.
            onCreatedRef.current(sessionId);
            props.onClose();
        } catch (failure) {
            lastFailed.current = { request, launchId };
            setFailedAction(actionId === null ? null : { id: actionId, request });
            setError(errorMessage(failure));
        } finally {
            setCreating(false);
            setStartingAction(null);
        }
    };

    const start = () => {
        if (failedAction) {
            void launch(failedAction.request, failedAction.id);
            return;
        }
        if (!workspace || target === null) return;
        void launch({ owner: workspaceOwner(workspace), target }, null);
    };

    const startAction = (action: RunnableAction) => {
        if (!workspace) return;
        setFailedAction(null);
        void launch({ owner: workspaceOwner(workspace), ...actionLaunch(action) }, action.id);
    };

    const changeWorkspace = (next: WorkspaceModel) => {
        // "Try again" would still mean the workspace before.
        setFailedAction(null);
        setError(null);
        picker?.onChange(next);
    };

    /** "Try again" would still mean the action. */
    const forgetFailedAction = () => {
        if (!failedAction) return;
        setFailedAction(null);
        setError(null);
    };

    const choose = (type: Choice) => {
        setPicked(type);
        forgetFailedAction();
    };

    const changeOpenAs = (value: OpenAs) => {
        setOpenAs(value);
        forgetFailedAction();
    };

    const toggleMore = () => {
        if (showMore && isPickedHidden) setPicked(null);
        setIsExpanded(!showMore);
    };

    const ctaLabel =
        creating && (startingAction === null || failedAction !== null)
            ? "Starting…"
            : error
              ? "Try again"
              : startLabel(target);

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
                <DropdownHost style={styles.flex}>
                    <SheetHeader
                        title={picker ? "New chat" : "New session"}
                        onClose={props.onClose}
                        closeDisabled={creating}
                    />
                    <ScrollView
                        style={styles.flex}
                        contentContainerStyle={styles.body}
                        showsVerticalScrollIndicator={false}>
                        {picker && props.workspace ? (
                            <WorkspacePicker
                                workspace={props.workspace}
                                sections={picker.sections}
                                master={picker.master}
                                onChange={changeWorkspace}
                                disabled={creating}
                            />
                        ) : (
                            <View style={[styles.workspaceBanner, { backgroundColor: theme.card }]}>
                                <View
                                    style={[
                                        styles.bannerIconWell,
                                        { backgroundColor: theme.secondary },
                                    ]}>
                                    <PenIcon
                                        name={
                                            props.workspace?.kind === "master"
                                                ? "monitor"
                                                : "git-branch"
                                        }
                                        color={theme.accent}
                                        size={16}
                                    />
                                </View>
                                <View style={styles.bannerCopy}>
                                    <AppText
                                        style={[
                                            styles.bannerKicker,
                                            { color: theme.mutedForeground },
                                        ]}>
                                        Workspace
                                    </AppText>
                                    <AppText
                                        weight="medium"
                                        numberOfLines={1}
                                        style={[
                                            styles.bannerTitle,
                                            { color: theme.cardForeground },
                                        ]}>
                                        {props.workspace?.title ?? ""}
                                    </AppText>
                                </View>
                            </View>
                        )}

                        <AppText
                            weight="semibold"
                            style={[styles.label, { color: theme.mutedForeground }]}>
                            What to start
                        </AppText>
                        {installed.length === 0 ? (
                            <EmptyNote text="No agent is installed on this machine." />
                        ) : primary.length === 0 && !showMore ? (
                            <EmptyNote text="No toolbar agents enabled on desktop." />
                        ) : null}
                        {choices.length > 0 ? (
                            <View
                                accessibilityRole="radiogroup"
                                accessibilityLabel="What to start"
                                style={styles.grid}>
                                {choices.map((type) => (
                                    <ChoiceTile
                                        key={type}
                                        choice={type}
                                        active={type === choice}
                                        disabled={creating}
                                        onPress={() => choose(type)}
                                    />
                                ))}
                            </View>
                        ) : null}
                        {more.length > 0 && !onlyMore ? (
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
                        {terminalsSupported && choice !== null && choice !== "shell" ? (
                            <OpenAsSwitch
                                value={target?.kind === "chat" ? "chat" : "terminal"}
                                canChat={supportsSdkMode(choice)}
                                disabled={creating}
                                onChange={changeOpenAs}
                            />
                        ) : null}

                        {actions.length > 0 ? (
                            <>
                                <AppText
                                    weight="semibold"
                                    style={[styles.label, { color: theme.mutedForeground }]}>
                                    Actions
                                </AppText>
                                <View style={styles.actions}>
                                    {actions.map((action) => (
                                        <ActionRow
                                            key={action.id}
                                            action={action}
                                            starting={startingAction === action.id}
                                            disabled={creating || !actionsCurrent || !canStart}
                                            onPress={() => startAction(action)}
                                        />
                                    ))}
                                </View>
                            </>
                        ) : null}
                    </ScrollView>
                    <SheetFooter>
                        {error ? (
                            <View
                                accessibilityRole="alert"
                                style={[
                                    styles.errorCard,
                                    { backgroundColor: theme.destructiveTint },
                                ]}>
                                <PenIcon name="warning" color={theme.ansiRed} size={15} />
                                <AppText
                                    style={[
                                        styles.errorText,
                                        { color: theme.destructiveTintForeground },
                                    ]}>
                                    {failedAction?.request.label
                                        ? `${failedAction.request.label}: ${error}`
                                        : error}
                                </AppText>
                            </View>
                        ) : null}
                        <Button
                            label={ctaLabel}
                            variant="primary"
                            disabled={
                                creating ||
                                !canStart ||
                                (target === null && failedAction === null) ||
                                !transport
                            }
                            onPress={start}
                        />
                    </SheetFooter>
                </DropdownHost>
            </SafeAreaView>
        </Modal>
    );
}

function ActionRow(props: {
    action: RunnableAction;
    starting: boolean;
    disabled: boolean;
    onPress: () => void;
}): ReactElement {
    const theme = useTheme();
    const { action, starting, disabled } = props;
    return (
        <Pressable
            accessibilityRole="button"
            accessibilityLabel={`Run ${action.name} with ${AGENT_DISPLAY_NAMES[action.sessionType]}`}
            accessibilityState={{ disabled, busy: starting }}
            disabled={disabled}
            onPress={props.onPress}
            style={({ pressed }) => [
                styles.action,
                { backgroundColor: theme.card },
                (pressed || disabled) && styles.dimmed,
            ]}>
            <PenIcon
                name={agentPenIconName(action.sessionType)}
                color={choiceColor(action.sessionType, theme)}
                size={18}
            />
            <View style={styles.bannerCopy}>
                <AppText
                    weight="medium"
                    numberOfLines={1}
                    style={[styles.tileLabel, { color: theme.cardForeground }]}>
                    {action.name}
                </AppText>
                <AppText
                    numberOfLines={1}
                    style={[styles.bannerKicker, { color: theme.mutedForeground }]}>
                    {starting ? "Starting…" : action.prompt}
                </AppText>
            </View>
        </Pressable>
    );
}

function EmptyNote(props: { text: string }): ReactElement {
    const theme = useTheme();
    return (
        <View style={[styles.emptyCard, { backgroundColor: theme.card }]}>
            <AppText style={[styles.hint, { color: theme.mutedForeground }]}>{props.text}</AppText>
        </View>
    );
}

function ChoiceTile(props: {
    choice: Choice;
    active: boolean;
    disabled: boolean;
    onPress: () => void;
}): ReactElement {
    const theme = useTheme();
    const { choice, active, disabled } = props;
    return (
        <Pressable
            accessibilityRole="radio"
            accessibilityState={{ checked: active, disabled }}
            disabled={disabled}
            onPress={props.onPress}
            style={({ pressed }) => [
                styles.tile,
                { backgroundColor: active ? theme.selectedOnCard : theme.card },
                (pressed || disabled) && styles.dimmed,
            ]}>
            <View style={styles.tileTop}>
                <PenIcon
                    name={agentPenIconName(choice)}
                    color={active ? theme.accent : choiceColor(choice, theme)}
                    size={20}
                />
                {active ? <PenIcon name="check" color={theme.accent} size={14} /> : null}
            </View>
            <AppText
                weight={active ? "semibold" : "medium"}
                numberOfLines={1}
                style={[
                    styles.tileLabel,
                    { color: active ? theme.selectedForeground : theme.cardForeground },
                ]}>
                {CHOICE_LABELS[choice]}
            </AppText>
        </Pressable>
    );
}

/** An agent as a chat, or as its own app in a terminal. */
function OpenAsSwitch(props: {
    value: OpenAs;
    canChat: boolean;
    disabled: boolean;
    onChange: (value: OpenAs) => void;
}): ReactElement {
    const theme = useTheme();
    return (
        <View
            accessibilityRole="radiogroup"
            accessibilityLabel="Open as"
            style={[styles.switch, { backgroundColor: theme.card }]}>
            {(["chat", "terminal"] as const).map((value) => {
                const active = value === props.value;
                const disabled = props.disabled || (value === "chat" && !props.canChat);
                return (
                    <Pressable
                        key={value}
                        accessibilityRole="radio"
                        accessibilityState={{ checked: active, disabled }}
                        disabled={disabled}
                        onPress={() => props.onChange(value)}
                        style={({ pressed }) => [
                            styles.segment,
                            active && { backgroundColor: theme.selectedOnCard },
                            (pressed || disabled) && styles.dimmed,
                        ]}>
                        <AppText
                            weight={active ? "semibold" : "medium"}
                            style={[
                                styles.moreLabel,
                                { color: active ? theme.selectedForeground : theme.cardForeground },
                            ]}>
                            {OPEN_AS_LABELS[value]}
                        </AppText>
                    </Pressable>
                );
            })}
        </View>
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
    actions: { gap: 8 },
    action: {
        minHeight: 58,
        paddingHorizontal: 14,
        paddingVertical: 10,
        borderRadius: RADIUS.md,
        flexDirection: "row",
        alignItems: "center",
        gap: 12,
    },
    switch: { flexDirection: "row", padding: 4, gap: 4, borderRadius: RADIUS.pill },
    segment: {
        flex: 1,
        minHeight: 40,
        alignItems: "center",
        justifyContent: "center",
        borderRadius: RADIUS.pill,
    },
    errorCard: {
        flexDirection: "row",
        alignItems: "center",
        gap: 10,
        padding: 14,
        marginBottom: SPACING.sm,
        borderRadius: RADIUS.md,
    },
    errorText: { flex: 1, fontSize: TYPE.caption, lineHeight: 18 },
    dimmed: { opacity: 0.6 },
});
