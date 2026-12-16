import { useEffect, useMemo, useRef, useState, type SyntheticEvent } from "react";
import {
    AGENT_DISPLAY_NAMES,
    MSG,
    supportsSdkMode,
    type AgentAvailability,
    type AppSettings,
    type Project,
    type SdkAgentType,
    type Task,
    type TaskListResponse,
    type WsEvent,
} from "@taskflow/shared";
import type { SdkTransport } from "@taskflow/session-ui";
import { BottomSheet } from "./BottomSheet";
import { getInstalledSdkAgents } from "../lib/agent-options";
import { launchSdkSession, newLaunchId } from "../lib/session-launch";
import { getWorktreeState } from "@taskflow/shared";
import { useMobileStore } from "../store/mobile-store";

export interface NewTaskSheetProps {
    open: boolean;
    onClose: () => void;
    transport: SdkTransport;
    projects: readonly Project[];
    agents: readonly AgentAvailability[];
    settings: AppSettings | null;
    defaultProjectId?: string;
    onTaskOpened: (taskId: string, sessionId?: string) => void;
}

type PendingFlowState =
    | { phase: "idle" }
    | { phase: "creating" }
    | { phase: "waiting-worktree"; task: Task; agentType: SdkAgentType }
    | { phase: "launching-session"; task: Task; agentType: SdkAgentType }
    | {
          phase: "session-launch-failed";
          task: Task;
          agentType: SdkAgentType;
          /** Reused by Retry so a launch that did start is not started twice. */
          launchId: string;
          error: string;
      }
    | { phase: "worktree-failed"; task: Task; agentType: SdkAgentType; error: string }
    | { phase: "disabling-worktree"; task: Task; agentType: SdkAgentType }
    | { phase: "main-checkout-ready"; task: Task; agentType: SdkAgentType };

function isTaskPayload(value: unknown): value is Task {
    return (
        typeof value === "object" &&
        value !== null &&
        typeof (value as Task).id === "string" &&
        typeof (value as Task).projectId === "string"
    );
}

export function NewTaskSheet({
    open,
    onClose,
    transport,
    projects,
    agents,
    settings,
    defaultProjectId,
    onTaskOpened,
}: NewTaskSheetProps) {
    const selectableProjects = useMemo(() => {
        const visibleProjects = projects.filter((p) => !p.hidden);
        return visibleProjects.length > 0 ? visibleProjects : projects;
    }, [projects]);
    const installedSdkAgents = useMemo(() => getInstalledSdkAgents(agents), [agents]);

    const defaultAgent: SdkAgentType =
        settings?.general.defaultAgent &&
        supportsSdkMode(settings.general.defaultAgent) &&
        installedSdkAgents.includes(settings.general.defaultAgent)
            ? settings.general.defaultAgent
            : (installedSdkAgents[0] ?? "claude");

    const [projectId, setProjectId] = useState(defaultProjectId ?? selectableProjects[0]?.id ?? "");
    const [title, setTitle] = useState("");
    const [description, setDescription] = useState("");
    const [useWorktree, setUseWorktree] = useState(true);
    const [startSession, setStartSession] = useState(true);
    const [selectedAgent, setSelectedAgent] = useState<SdkAgentType>(defaultAgent);
    const [flow, setFlow] = useState<PendingFlowState>({ phase: "idle" });
    const [formError, setFormError] = useState<string | null>(null);

    const cleanupWaitRef = useRef<(() => void) | null>(null);
    const activeRunIdRef = useRef(0);

    const stopWaiting = () => {
        cleanupWaitRef.current?.();
        cleanupWaitRef.current = null;
    };

    useEffect(() => {
        if (!open) {
            activeRunIdRef.current += 1;
            stopWaiting();
            setFlow((prev) => (prev.phase === "idle" ? prev : { phase: "idle" }));
            setUseWorktree(true);
            setFormError(null);
        }
    }, [open]);

    useEffect(() => {
        if (!open) return;
        if (!projectId || !selectableProjects.some((candidate) => candidate.id === projectId)) {
            const nextId = defaultProjectId ?? selectableProjects[0]?.id ?? "";
            if (nextId !== projectId) {
                setProjectId(nextId);
            }
        }
    }, [open, defaultProjectId, projectId, selectableProjects]);

    useEffect(() => {
        if (installedSdkAgents.length > 0 && !installedSdkAgents.includes(selectedAgent)) {
            setSelectedAgent(defaultAgent);
        }
    }, [installedSdkAgents, selectedAgent, defaultAgent]);

    useEffect(() => {
        return () => {
            activeRunIdRef.current += 1;
            stopWaiting();
        };
    }, []);

    const launchTaskSession = async (
        runId: number,
        task: Task,
        agentType: SdkAgentType,
        launchId = newLaunchId(),
    ): Promise<void> => {
        if (activeRunIdRef.current !== runId) return;
        setFlow({ phase: "launching-session", task, agentType });
        try {
            const sessionId = await launchSdkSession(transport, {
                owner: { taskId: task.id },
                agentType,
                launchId,
            });
            if (activeRunIdRef.current !== runId) return;
            setTitle("");
            setDescription("");
            setFlow({ phase: "idle" });
            onTaskOpened(task.id, sessionId);
            onClose();
        } catch (err) {
            if (activeRunIdRef.current !== runId) return;
            const message = err instanceof Error ? err.message : "Failed to start SDK session";
            setFlow({ phase: "session-launch-failed", task, agentType, launchId, error: message });
        }
    };

    const handleSubmit = async (event: SyntheticEvent<HTMLFormElement>) => {
        event.preventDefault();
        if (flow.phase !== "idle") return;
        const trimmedDescription = description.trim();
        const trimmedTitle = title.trim();
        if (!projectId) {
            setFormError("Select a project first.");
            return;
        }
        if (!trimmedDescription && !trimmedTitle) {
            setFormError("Enter a task description or title.");
            return;
        }

        const runId = ++activeRunIdRef.current;
        stopWaiting();
        setFormError(null);
        setFlow({ phase: "creating" });

        const shouldAutoStart = startSession && installedSdkAgents.length > 0;
        const agentType = selectedAgent;

        // Subscribe BEFORE calling MSG.TASK_CREATE so fast worktree updates never race.
        let targetTaskId: string | null = null;
        let settled = false;
        const bufferedUpdates: Task[] = [];
        let cleanupThisRun: () => void = () => {};

        const evaluateTask = (candidate: Task) => {
            if (activeRunIdRef.current !== runId || settled) return;
            useMobileStore.getState().upsertTask(candidate);

            if (!shouldAutoStart) {
                settled = true;
                cleanupThisRun();
                setTitle("");
                setDescription("");
                setFlow({ phase: "idle" });
                onTaskOpened(candidate.id);
                onClose();
                return;
            }

            const worktreeState = getWorktreeState(candidate.worktree);
            if (worktreeState === "disabled" || worktreeState === "ready") {
                settled = true;
                cleanupThisRun();
                void launchTaskSession(runId, candidate, agentType);
                return;
            }
            if (worktreeState === "failed") {
                settled = true;
                cleanupThisRun();
                setFlow({
                    phase: "worktree-failed",
                    task: candidate,
                    agentType,
                    error: candidate.worktree.setupError ?? "Worktree setup failed.",
                });
                return;
            }
            setFlow({ phase: "waiting-worktree", task: candidate, agentType });
        };

        const unsubEvents = transport.subscribeEvents((wsEvent: WsEvent) => {
            if (activeRunIdRef.current !== runId) return;
            if (wsEvent.type !== MSG.TASK_UPDATED || !isTaskPayload(wsEvent.payload)) return;
            const updated = wsEvent.payload;
            if (targetTaskId === null) {
                bufferedUpdates.push(updated);
                return;
            }
            if (updated.id === targetTaskId) {
                evaluateTask(updated);
            }
        });

        const unsubReconnect = transport.onReconnect?.(() => {
            if (activeRunIdRef.current !== runId || !targetTaskId) return;
            const taskIdToCheck = targetTaskId;
            void transport
                .sendRequest<TaskListResponse>(MSG.TASK_LIST, {})
                .then((res) => {
                    if (activeRunIdRef.current !== runId) return;
                    const found = (res.tasks ?? []).find((t) => t.id === taskIdToCheck);
                    if (found) evaluateTask(found);
                })
                .catch(() => {
                    // Wait for the next reconnect or TASK_UPDATED broadcast.
                });
        });

        cleanupThisRun = () => {
            unsubEvents();
            unsubReconnect?.();
            if (cleanupWaitRef.current === cleanupThisRun) {
                cleanupWaitRef.current = null;
            }
        };
        cleanupWaitRef.current = cleanupThisRun;

        try {
            // Strictly omit initCommand: backend derives it from project.defaultInitCommand.
            const createdTask = await transport.sendRequest<Task>(MSG.TASK_CREATE, {
                projectId,
                ...(trimmedTitle ? { title: trimmedTitle } : {}),
                description: trimmedDescription || trimmedTitle,
                worktree: useWorktree,
            });
            if (activeRunIdRef.current !== runId) {
                cleanupThisRun();
                return;
            }

            targetTaskId = createdTask.id;
            let latestTask = createdTask;
            for (const buffered of bufferedUpdates) {
                if (buffered.id === createdTask.id) {
                    latestTask = buffered;
                }
            }
            bufferedUpdates.length = 0;

            evaluateTask(latestTask);
        } catch (err) {
            cleanupThisRun();
            if (activeRunIdRef.current !== runId) return;
            setFormError(err instanceof Error ? err.message : "Failed to create task");
            setFlow({ phase: "idle" });
        }
    };

    const handleUseMainCheckout = async () => {
        if (flow.phase !== "worktree-failed") return;
        const { task, agentType } = flow;
        const runId = activeRunIdRef.current;
        setFormError(null);
        setFlow({ phase: "disabling-worktree", task, agentType });
        try {
            const updated = await transport.sendRequest<Task>(MSG.TASK_DISABLE_FAILED_WORKTREE, {
                taskId: task.id,
            });
            if (activeRunIdRef.current !== runId) return;
            useMobileStore.getState().upsertTask(updated);
            // Require explicit user tap before launching a session in main checkout.
            setFlow({ phase: "main-checkout-ready", task: updated, agentType });
        } catch (err) {
            if (activeRunIdRef.current !== runId) return;
            setFormError(err instanceof Error ? err.message : "Failed to disable failed worktree");
            setFlow({
                phase: "worktree-failed",
                task,
                agentType,
                error: task.worktree.setupError ?? "Worktree setup failed.",
            });
        }
    };

    const handleExplicitMainCheckoutStart = () => {
        if (flow.phase !== "main-checkout-ready") return;
        const runId = activeRunIdRef.current;
        void launchTaskSession(runId, flow.task, flow.agentType);
    };

    const handleRetrySessionLaunch = () => {
        if (flow.phase !== "session-launch-failed") return;
        void launchTaskSession(activeRunIdRef.current, flow.task, flow.agentType, flow.launchId);
    };

    const handleOpenTaskNow = (taskId: string) => {
        activeRunIdRef.current += 1;
        stopWaiting();
        setFlow({ phase: "idle" });
        onTaskOpened(taskId);
        onClose();
    };

    const isBusy =
        flow.phase === "creating" ||
        flow.phase === "waiting-worktree" ||
        flow.phase === "launching-session" ||
        flow.phase === "disabling-worktree";

    return (
        <BottomSheet
            open={open}
            onClose={onClose}
            title="New Task"
            subtitle="Create a task and optionally launch an SDK session"
            testId="new-task-sheet">
            {formError ? (
                <div
                    role="alert"
                    data-testid="new-task-error"
                    className="border-destructive/40 bg-destructive/10 text-destructive mb-3 rounded-xl border px-3.5 py-2.5 text-xs">
                    {formError}
                </div>
            ) : null}

            {flow.phase === "waiting-worktree" ? (
                <div
                    data-testid="worktree-waiting-banner"
                    className="border-border bg-secondary/60 flex flex-col gap-3 rounded-xl border p-4">
                    <div className="flex items-center gap-3 text-sm font-medium">
                        <span
                            aria-hidden="true"
                            className="border-accent h-4 w-4 shrink-0 animate-spin rounded-full border-2 border-t-transparent"
                        />
                        <span>
                            Preparing worktree before starting {AGENT_DISPLAY_NAMES[flow.agentType]}
                            …
                        </span>
                    </div>
                    <p className="text-muted-foreground text-xs leading-relaxed">
                        Waiting for git worktree setup and project init to finish.
                    </p>
                    <button
                        type="button"
                        onClick={() => handleOpenTaskNow(flow.task.id)}
                        className="border-border bg-background text-foreground min-h-[42px] rounded-xl border px-3.5 py-2 text-xs font-medium">
                        Open Task Without Waiting
                    </button>
                </div>
            ) : flow.phase === "worktree-failed" || flow.phase === "disabling-worktree" ? (
                <div
                    role="alert"
                    data-testid="new-task-worktree-failed"
                    className="border-destructive/45 bg-destructive/10 flex flex-col gap-3 rounded-xl border p-4">
                    <div className="text-destructive text-sm font-semibold">
                        Worktree setup failed
                    </div>
                    <p className="text-foreground/90 text-xs leading-relaxed break-words">
                        {flow.phase === "worktree-failed"
                            ? flow.error
                            : (flow.task.worktree.setupError ?? "Worktree setup failed.")}
                    </p>
                    <p className="text-muted-foreground text-xs">
                        Auto-start was cancelled so the agent does not run in an unintended
                        directory.
                    </p>
                    <div className="flex flex-col gap-2">
                        <button
                            type="button"
                            disabled={flow.phase === "disabling-worktree"}
                            onClick={() => void handleUseMainCheckout()}
                            className="bg-accent text-accent-foreground min-h-[44px] rounded-xl px-4 py-2.5 text-sm font-semibold disabled:opacity-50">
                            {flow.phase === "disabling-worktree"
                                ? "Switching to Main Checkout…"
                                : "Use Main Checkout"}
                        </button>
                        <button
                            type="button"
                            onClick={() => handleOpenTaskNow(flow.task.id)}
                            className="border-border bg-background text-foreground min-h-[42px] rounded-xl border px-4 py-2 text-xs font-medium">
                            Open Task
                        </button>
                    </div>
                </div>
            ) : flow.phase === "session-launch-failed" ? (
                <div
                    role="alert"
                    data-testid="new-task-session-failed"
                    className="border-destructive/45 bg-destructive/10 flex flex-col gap-3 rounded-xl border p-4">
                    <div className="text-destructive text-sm font-semibold">
                        Task created, but SDK session failed to start
                    </div>
                    <p className="text-foreground/90 text-xs leading-relaxed break-words">
                        {flow.error}
                    </p>
                    <div className="flex flex-col gap-2">
                        <button
                            type="button"
                            onClick={handleRetrySessionLaunch}
                            className="bg-accent text-accent-foreground min-h-[44px] rounded-xl px-4 py-2.5 text-sm font-semibold">
                            Retry {AGENT_DISPLAY_NAMES[flow.agentType]} Session
                        </button>
                        <button
                            type="button"
                            onClick={() => handleOpenTaskNow(flow.task.id)}
                            className="border-border bg-background text-foreground min-h-[42px] rounded-xl border px-4 py-2 text-xs font-medium">
                            Open Task
                        </button>
                    </div>
                </div>
            ) : flow.phase === "main-checkout-ready" ? (
                <div
                    data-testid="new-task-main-checkout-ready"
                    className="border-success/40 bg-success/10 flex flex-col gap-3 rounded-xl border p-4">
                    <div className="text-success text-sm font-semibold">
                        Worktree disabled for this task
                    </div>
                    <p className="text-foreground/90 text-xs leading-relaxed">
                        Sessions will now run in the project&apos;s main checkout. Tap below to
                        start {AGENT_DISPLAY_NAMES[flow.agentType]}.
                    </p>
                    <div className="flex flex-col gap-2">
                        <button
                            type="button"
                            onClick={handleExplicitMainCheckoutStart}
                            className="bg-accent text-accent-foreground min-h-[44px] rounded-xl px-4 py-2.5 text-sm font-semibold">
                            Start {AGENT_DISPLAY_NAMES[flow.agentType]} in Main Checkout
                        </button>
                        <button
                            type="button"
                            onClick={() => handleOpenTaskNow(flow.task.id)}
                            className="border-border bg-background text-foreground min-h-[42px] rounded-xl border px-4 py-2 text-xs font-medium">
                            Open Task Without Starting
                        </button>
                    </div>
                </div>
            ) : (
                <form
                    onSubmit={(event) => void handleSubmit(event)}
                    className="flex flex-col gap-4 pb-2">
                    <label className="flex flex-col gap-1.5">
                        <span className="text-secondary-foreground text-xs font-medium">
                            Project
                        </span>
                        <select
                            aria-label="Project"
                            value={projectId}
                            disabled={isBusy}
                            onChange={(event) => setProjectId(event.target.value)}
                            className="border-border bg-background text-foreground min-h-[44px] w-full rounded-xl border px-3 py-2 text-base">
                            {selectableProjects.length === 0 ? (
                                <option value="">No projects available</option>
                            ) : (
                                selectableProjects.map((project) => (
                                    <option key={project.id} value={project.id}>
                                        {project.name}
                                    </option>
                                ))
                            )}
                        </select>
                    </label>

                    <label className="flex flex-col gap-1.5">
                        <span className="text-secondary-foreground text-xs font-medium">
                            Title <span className="text-muted-foreground">(optional)</span>
                        </span>
                        <input
                            type="text"
                            value={title}
                            disabled={isBusy}
                            onChange={(event) => setTitle(event.target.value)}
                            placeholder="Short task title"
                            className="border-border bg-background text-foreground placeholder:text-muted-foreground min-h-[44px] w-full rounded-xl border px-3.5 py-2.5 text-base"
                        />
                    </label>

                    <label className="flex flex-col gap-1.5">
                        <span className="text-secondary-foreground text-xs font-medium">
                            Description
                        </span>
                        <textarea
                            rows={3}
                            value={description}
                            disabled={isBusy}
                            onChange={(event) => setDescription(event.target.value)}
                            placeholder="What should the agent work on?"
                            className="border-border bg-background text-foreground placeholder:text-muted-foreground w-full resize-none rounded-xl border px-3.5 py-2.5 text-base"
                        />
                    </label>

                    <label className="border-border bg-secondary/50 flex min-h-[48px] items-center justify-between gap-3 rounded-xl border px-3.5 py-2.5">
                        <div className="min-w-0">
                            <div className="text-foreground text-sm font-medium">
                                Create isolated git worktree
                            </div>
                            <div className="text-muted-foreground text-xs">
                                Recommended so edits stay off your main branch
                            </div>
                        </div>
                        <input
                            type="checkbox"
                            aria-label="Create isolated git worktree"
                            checked={useWorktree}
                            disabled={isBusy}
                            onChange={(event) => setUseWorktree(event.target.checked)}
                            className="accent-accent h-5 w-5 shrink-0"
                        />
                    </label>

                    <div className="border-border bg-secondary/50 flex flex-col gap-3 rounded-xl border px-3.5 py-3">
                        <label className="flex min-h-[36px] items-center justify-between gap-3">
                            <div className="min-w-0">
                                <div className="text-foreground text-sm font-medium">
                                    Start SDK session
                                </div>
                                <div className="text-muted-foreground text-xs">
                                    {installedSdkAgents.length > 0
                                        ? "Opens live chat as soon as the workspace is ready"
                                        : "No SDK-capable agents installed on desktop"}
                                </div>
                            </div>
                            <input
                                type="checkbox"
                                aria-label="Start SDK session"
                                checked={startSession && installedSdkAgents.length > 0}
                                disabled={isBusy || installedSdkAgents.length === 0}
                                onChange={(event) => setStartSession(event.target.checked)}
                                className="accent-accent h-5 w-5 shrink-0"
                            />
                        </label>

                        {startSession && installedSdkAgents.length > 0 ? (
                            <div className="flex flex-wrap gap-1.5">
                                {installedSdkAgents.map((agent) => {
                                    const active = selectedAgent === agent;
                                    return (
                                        <button
                                            key={agent}
                                            type="button"
                                            aria-pressed={active}
                                            disabled={isBusy}
                                            onClick={() => setSelectedAgent(agent)}
                                            className={`min-h-[36px] rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors ${
                                                active
                                                    ? "border-accent bg-accent/20 text-accent"
                                                    : "border-border bg-background text-secondary-foreground"
                                            }`}>
                                            {AGENT_DISPLAY_NAMES[agent]}
                                        </button>
                                    );
                                })}
                            </div>
                        ) : null}
                    </div>

                    <button
                        type="submit"
                        disabled={isBusy || !projectId || (!description.trim() && !title.trim())}
                        className="bg-accent text-accent-foreground hover:bg-accent/90 min-h-[46px] w-full rounded-xl px-4 py-2.5 text-sm font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-50">
                        {flow.phase === "creating"
                            ? "Creating Task…"
                            : flow.phase === "launching-session"
                              ? "Starting Session…"
                              : startSession && installedSdkAgents.length > 0
                                ? "Create Task & Start"
                                : "Create Task"}
                    </button>
                </form>
            )}
        </BottomSheet>
    );
}
