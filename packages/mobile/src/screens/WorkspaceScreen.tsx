import { useEffect, useMemo, useState, type SyntheticEvent } from "react";
import {
    MSG,
    supportsSdkMode,
    type SdkAgentType,
    type SessionRef,
    type SessionResumeResponse,
    type SessionStatus,
    type Task,
} from "@taskflow/shared";
import { SdkSessionView, type SdkConfigOption, type SdkTransport } from "@taskflow/session-ui";
import type { MobileConnectionStatus } from "../lib/mobile-client";
import { buildComposerConfigOptions, fetchAgentModels } from "../lib/agent-options";
import { getFailedWorktreeRecovery, getWorktreeState } from "@taskflow/shared";
import { useMobileStore } from "../store/mobile-store";
import { NewSessionSheet } from "../components/NewSessionSheet";
import { MobileGitSheet } from "../components/MobileGitSheet";
import { BottomSheet } from "../components/BottomSheet";
import { MOBILE_BACKEND_ID } from "../lib/sdk-session-cache";

export interface WorkspaceScreenProps {
    transport: SdkTransport;
    connectionStatus?: MobileConnectionStatus;
    target: { kind: "task"; id: string } | { kind: "project"; id: string };
    initialSessionId?: string;
    onBack: () => void;
}

function sessionDotClass(status: SessionStatus | undefined, state: SessionRef["state"]): string {
    if (state === "interrupted") return "bg-warning/70";
    if (status === "attention") return "bg-warning";
    if (status === "working") return "bg-accent animate-pulse";
    if (status === "initializing") return "bg-muted-foreground animate-pulse";
    return "bg-success/80";
}

export function WorkspaceScreen({
    transport,
    connectionStatus = "connected",
    target,
    initialSessionId,
    onBack,
}: WorkspaceScreenProps) {
    const projects = useMobileStore((s) => s.projects);
    const tasks = useMobileStore((s) => s.tasks);
    const archivedTasks = useMobileStore((s) => s.archivedTasks);
    const agents = useMobileStore((s) => s.agents);
    const settings = useMobileStore((s) => s.settings);
    const sessionStatuses = useMobileStore((s) => s.sessionStatuses);
    const pendingCountsBySession = useMobileStore((s) => s.pendingCountsBySession);
    const loadArchivedTasks = useMobileStore((s) => s.loadArchivedTasks);
    const upsertTask = useMobileStore((s) => s.upsertTask);

    const task = target.kind === "task" ? tasks.find((item) => item.id === target.id) : undefined;
    const project =
        target.kind === "project"
            ? projects.find((item) => item.id === target.id)
            : task
              ? projects.find((item) => item.id === task.projectId)
              : undefined;

    const sessions = useMemo(
        () => (target.kind === "task" ? (task?.sessions ?? []) : (project?.sessions ?? [])),
        [target.kind, task?.sessions, project?.sessions],
    );
    const sdkSessions = useMemo(
        () => sessions.filter((session) => session.mode === "sdk"),
        [sessions],
    );
    const cliSessions = useMemo(
        () => sessions.filter((session) => session.mode !== "sdk"),
        [sessions],
    );

    const [selectedSessionId, setSelectedSessionId] = useState<string | null>(
        initialSessionId ?? null,
    );
    const [newSessionOpen, setNewSessionOpen] = useState(false);
    const [gitSheetOpen, setGitSheetOpen] = useState(false);
    const [overflowOpen, setOverflowOpen] = useState(false);
    const [renameOpen, setRenameOpen] = useState(false);
    const [renameDraft, setRenameDraft] = useState("");
    const [actionError, setActionError] = useState<string | null>(null);
    const [busyAction, setBusyAction] = useState<string | null>(null);
    const [modelsByKey, setModelsByKey] = useState<Record<string, SdkConfigOption[]>>({});

    // Load archived tasks once connected when viewing a task workspace so failed
    // archived subtasks are detected for recovery even after a page refresh.
    useEffect(() => {
        if (target.kind === "task" && connectionStatus === "connected") {
            void loadArchivedTasks(transport);
        }
    }, [target.kind, target.id, connectionStatus, transport, loadArchivedTasks]);

    const activeSdkSession = useMemo(() => {
        if (selectedSessionId) {
            const match = sdkSessions.find((s) => s.id === selectedSessionId);
            if (match) return match;
        }
        return sdkSessions[0] ?? null;
    }, [sdkSessions, selectedSessionId]);

    const activeAgentType: SdkAgentType | undefined =
        activeSdkSession && supportsSdkMode(activeSdkSession.type)
            ? activeSdkSession.type
            : undefined;

    const activeCodexAccount =
        activeAgentType === "codex" && activeSdkSession?.agentOptions?.type === "codex"
            ? activeSdkSession.agentOptions.account
            : undefined;
    const modelCacheKey = activeAgentType
        ? `${activeAgentType}:${project?.id ?? ""}:${activeCodexAccount ?? ""}`
        : null;

    useEffect(() => {
        if (
            !activeAgentType ||
            !modelCacheKey ||
            connectionStatus !== "connected" ||
            modelsByKey[modelCacheKey]
        ) {
            return;
        }
        let cancelled = false;
        void fetchAgentModels(transport, activeAgentType, {
            projectId: project?.id,
            ...(activeCodexAccount ? { account: activeCodexAccount } : {}),
        }).then((res) => {
            if (cancelled || !res.ok) return;
            setModelsByKey((prev) => ({ ...prev, [modelCacheKey]: res.models }));
        });
        return () => {
            cancelled = true;
        };
    }, [
        activeAgentType,
        activeCodexAccount,
        connectionStatus,
        modelCacheKey,
        modelsByKey,
        transport,
        project?.id,
    ]);

    const composerConfigOptions = useMemo(
        () =>
            buildComposerConfigOptions(
                activeAgentType,
                modelCacheKey ? (modelsByKey[modelCacheKey] ?? []) : [],
            ),
        [activeAgentType, modelCacheKey, modelsByKey],
    );

    const worktreeState = task ? getWorktreeState(task.worktree) : "disabled";
    const worktreeBlocked = worktreeState === "pending" || worktreeState === "failed";
    const failedWorktreeRecovery = useMemo(
        () => (task ? getFailedWorktreeRecovery(task, tasks, archivedTasks) : null),
        [task, tasks, archivedTasks],
    );

    // Only fall back to project.path when the task worktree is explicitly disabled;
    // never target the main checkout while a task worktree is pending or failed.
    const workspacePath = task
        ? worktreeState === "disabled"
            ? (project?.path ?? "")
            : worktreeState === "ready"
              ? (task.worktree.path ?? "")
              : ""
        : (project?.path ?? "");
    const title = task
        ? task.title.trim() || task.description.trim() || "Task"
        : (project?.name ?? "Project");
    const branchLabel = task?.worktree.branch ?? null;

    const handleDisableFailedWorktree = async () => {
        if (!failedWorktreeRecovery) return;
        setBusyAction("disable-worktree");
        setActionError(null);
        try {
            const updated = await transport.sendRequest<Task>(MSG.TASK_DISABLE_FAILED_WORKTREE, {
                taskId: failedWorktreeRecovery.rootTaskId,
            });
            upsertTask(updated);
            await loadArchivedTasks(transport);
        } catch (err) {
            setActionError(
                err instanceof Error ? err.message : "Failed to switch to main checkout",
            );
        } finally {
            setBusyAction(null);
        }
    };

    const handleResumeSession = async (sessionId: string) => {
        setBusyAction("resume");
        setActionError(null);
        try {
            await transport.sendRequest<SessionResumeResponse>(MSG.SESSION_RESUME, { sessionId });
            setSelectedSessionId(sessionId);
        } catch (err) {
            setActionError(err instanceof Error ? err.message : "Failed to resume session");
        } finally {
            setBusyAction(null);
        }
    };

    const handleCloseSession = async (sessionId: string) => {
        setBusyAction("close");
        setActionError(null);
        setOverflowOpen(false);
        try {
            await transport.sendRequest(MSG.SESSION_CLOSE, { sessionId });
            if (selectedSessionId === sessionId) {
                setSelectedSessionId(null);
            }
        } catch (err) {
            setActionError(err instanceof Error ? err.message : "Failed to close session");
        } finally {
            setBusyAction(null);
        }
    };

    const handleRenameSubmit = async (event: SyntheticEvent<HTMLFormElement>) => {
        event.preventDefault();
        if (!activeSdkSession) return;
        const nextLabel = renameDraft.trim();
        if (!nextLabel) return;
        setBusyAction("rename");
        setActionError(null);
        try {
            await transport.sendRequest(MSG.SESSION_RENAME, {
                sessionId: activeSdkSession.id,
                label: nextLabel,
            });
            setRenameOpen(false);
        } catch (err) {
            setActionError(err instanceof Error ? err.message : "Failed to rename session");
        } finally {
            setBusyAction(null);
        }
    };

    return (
        <div className="bg-background text-foreground flex h-dvh min-h-0 flex-col">
            <header className="border-border/80 bg-background/95 safe-top sticky top-0 z-20 shrink-0 border-b backdrop-blur">
                <div className="flex items-center justify-between gap-2 px-3 py-2.5">
                    <div className="flex min-w-0 items-center gap-2">
                        <button
                            type="button"
                            onClick={onBack}
                            aria-label="Back to Home"
                            className="border-border bg-card text-foreground inline-flex min-h-[40px] min-w-[40px] shrink-0 items-center justify-center rounded-xl border text-base">
                            ←
                        </button>
                        <div className="min-w-0">
                            <h1 className="text-foreground truncate text-sm font-semibold">
                                {title}
                            </h1>
                            <div className="flex items-center gap-1.5 text-[11px]">
                                {project && target.kind === "task" ? (
                                    <span className="text-muted-foreground truncate">
                                        {project.name}
                                    </span>
                                ) : null}
                                {branchLabel ? (
                                    <span className="border-border bg-card text-secondary-foreground py-0.2 max-w-[140px] truncate rounded border px-1.5 font-mono text-[10px]">
                                        {branchLabel}
                                    </span>
                                ) : null}
                            </div>
                        </div>
                    </div>

                    <div className="flex shrink-0 items-center gap-1.5">
                        {workspacePath ? (
                            <button
                                type="button"
                                onClick={() => setGitSheetOpen(true)}
                                className="border-border bg-card text-foreground hover:bg-secondary min-h-[40px] rounded-xl border px-3 text-xs font-semibold">
                                Changes
                            </button>
                        ) : null}
                        <button
                            type="button"
                            disabled={worktreeBlocked}
                            onClick={() => setNewSessionOpen(true)}
                            title={
                                worktreeBlocked
                                    ? "Wait for worktree setup or recover failed worktree first"
                                    : "Start a new SDK session"
                            }
                            className="bg-accent text-accent-foreground hover:bg-accent/90 min-h-[40px] rounded-xl px-3 text-xs font-semibold disabled:cursor-not-allowed disabled:opacity-50">
                            + New
                        </button>
                    </div>
                </div>

                {sdkSessions.length > 0 || cliSessions.length > 0 ? (
                    <div className="no-scrollbar flex items-center gap-1.5 overflow-x-auto px-3 pb-2.5">
                        {sdkSessions.map((session) => {
                            const selected = activeSdkSession?.id === session.id;
                            const pending = pendingCountsBySession[session.id] ?? 0;
                            const status = sessionStatuses[session.id];
                            return (
                                <div key={session.id} className="flex shrink-0 items-center gap-1">
                                    <button
                                        type="button"
                                        onClick={() => {
                                            setSelectedSessionId(session.id);
                                            setOverflowOpen(false);
                                        }}
                                        className={`inline-flex min-h-[36px] items-center gap-1.5 rounded-full border px-3 text-xs font-medium transition-colors ${
                                            selected
                                                ? "border-accent bg-accent/20 text-accent"
                                                : "border-border bg-card text-secondary-foreground"
                                        }`}>
                                        <span
                                            aria-hidden="true"
                                            className={`h-2 w-2 rounded-full ${sessionDotClass(status, session.state)}`}
                                        />
                                        <span className="max-w-[130px] truncate">
                                            {session.label}
                                        </span>
                                        {pending > 0 ? (
                                            <span className="bg-warning text-warning-foreground rounded-full px-1.5 text-[10px] font-bold">
                                                {pending}
                                            </span>
                                        ) : null}
                                    </button>
                                    {selected ? (
                                        <div className="relative">
                                            <button
                                                type="button"
                                                aria-label="Session options"
                                                aria-expanded={overflowOpen}
                                                onClick={() => setOverflowOpen((prev) => !prev)}
                                                className="border-border bg-card text-secondary-foreground inline-flex h-9 w-9 items-center justify-center rounded-full border text-sm">
                                                ⋯
                                            </button>
                                            {overflowOpen ? (
                                                <div className="border-border bg-popover text-popover-foreground fixed right-3 z-40 mt-1.5 w-44 rounded-xl border p-1.5 shadow-xl">
                                                    <button
                                                        type="button"
                                                        onClick={() => {
                                                            setOverflowOpen(false);
                                                            setRenameDraft(session.label);
                                                            setRenameOpen(true);
                                                        }}
                                                        className="hover:bg-secondary flex min-h-[40px] w-full items-center rounded-lg px-3 text-left text-sm">
                                                        Rename
                                                    </button>
                                                    <button
                                                        type="button"
                                                        disabled={busyAction === "close"}
                                                        onClick={() =>
                                                            void handleCloseSession(session.id)
                                                        }
                                                        className="text-destructive hover:bg-destructive/10 flex min-h-[40px] w-full items-center rounded-lg px-3 text-left text-sm font-medium">
                                                        Close Session
                                                    </button>
                                                </div>
                                            ) : null}
                                        </div>
                                    ) : null}
                                </div>
                            );
                        })}

                        {cliSessions.map((session) => (
                            <span
                                key={session.id}
                                data-testid={`cli-readonly-chip-${session.id}`}
                                title="Desktop terminal session (read-only on mobile)"
                                className="border-border/60 bg-muted/60 text-muted-foreground inline-flex min-h-[32px] shrink-0 items-center gap-1.5 rounded-full border px-2.5 text-[11px]">
                                <span
                                    aria-hidden="true"
                                    className={`h-1.5 w-1.5 rounded-full ${sessionDotClass(sessionStatuses[session.id], session.state)}`}
                                />
                                <span className="font-mono text-[10px] uppercase">CLI</span>
                                <span className="max-w-[110px] truncate">{session.label}</span>
                            </span>
                        ))}
                    </div>
                ) : null}
            </header>

            {failedWorktreeRecovery ? (
                <div
                    role="alert"
                    data-testid="workspace-worktree-recovery-banner"
                    className="border-destructive/45 bg-destructive/10 mx-3 mt-2.5 flex flex-col gap-2 rounded-xl border px-3.5 py-3 text-xs">
                    <div className="text-destructive font-semibold">
                        {failedWorktreeRecovery.kind === "root-failed"
                            ? "Worktree setup failed"
                            : "Subtask worktree still needs cleanup"}
                    </div>
                    <p className="text-foreground/90 leading-relaxed break-words">
                        {failedWorktreeRecovery.error}
                    </p>
                    <button
                        type="button"
                        disabled={busyAction === "disable-worktree"}
                        onClick={() => void handleDisableFailedWorktree()}
                        className="bg-accent text-accent-foreground min-h-[42px] self-start rounded-xl px-3.5 py-2 text-xs font-semibold disabled:opacity-50">
                        {busyAction === "disable-worktree"
                            ? "Updating…"
                            : failedWorktreeRecovery.kind === "root-failed"
                              ? "Use Main Checkout"
                              : "Finish Worktree Cleanup"}
                    </button>
                </div>
            ) : worktreeState === "pending" ? (
                <div
                    role="status"
                    data-testid="workspace-worktree-pending-banner"
                    className="border-info/40 bg-info/10 text-info mx-3 mt-2.5 flex items-center gap-2.5 rounded-xl border px-3.5 py-2.5 text-xs">
                    <span
                        aria-hidden="true"
                        className="border-info h-3.5 w-3.5 shrink-0 animate-spin rounded-full border-2 border-t-transparent"
                    />
                    <span>Preparing worktree… New sessions unlock once setup completes.</span>
                </div>
            ) : null}

            {actionError ? (
                <div
                    role="alert"
                    className="border-destructive/40 bg-destructive/10 text-destructive mx-3 mt-2.5 flex items-center justify-between gap-2 rounded-xl border px-3.5 py-2 text-xs">
                    <span className="min-w-0 break-words">{actionError}</span>
                    <button
                        type="button"
                        onClick={() => setActionError(null)}
                        className="shrink-0 font-semibold underline">
                        Dismiss
                    </button>
                </div>
            ) : null}

            <div className="flex min-h-0 flex-1 flex-col">
                {activeSdkSession ? (
                    <>
                        {activeSdkSession.state === "interrupted" ? (
                            <div
                                data-testid="interrupted-session-banner"
                                className="border-warning/40 bg-warning/10 mx-3 mt-2.5 flex flex-col gap-2.5 rounded-2xl border p-3.5">
                                <div className="flex flex-col gap-1">
                                    <h2 className="text-warning text-sm font-semibold">
                                        Session interrupted
                                    </h2>
                                    <p className="text-muted-foreground text-xs leading-relaxed">
                                        {activeSdkSession.label} stopped when the backend restarted.
                                        Resume to continue this conversation, or close it.
                                    </p>
                                </div>
                                <div className="flex gap-2">
                                    <button
                                        type="button"
                                        disabled={busyAction !== null}
                                        onClick={() =>
                                            void handleResumeSession(activeSdkSession.id)
                                        }
                                        className="bg-accent text-accent-foreground min-h-[44px] flex-1 rounded-xl px-4 py-2 text-sm font-semibold disabled:opacity-50">
                                        {busyAction === "resume" ? "Resuming…" : "Resume Session"}
                                    </button>
                                    <button
                                        type="button"
                                        disabled={busyAction !== null}
                                        onClick={() => void handleCloseSession(activeSdkSession.id)}
                                        className="border-border bg-background text-destructive min-h-[44px] flex-1 rounded-xl border px-4 py-2 text-sm font-medium disabled:opacity-50">
                                        Close
                                    </button>
                                </div>
                            </div>
                        ) : null}
                        {/* One view across interrupted -> live keeps the transcript up while it resumes. */}
                        <SdkSessionView
                            backendId={MOBILE_BACKEND_ID}
                            sessionId={activeSdkSession.id}
                            transport={transport}
                            agentType={activeAgentType}
                            workspaceRoot={workspacePath || undefined}
                            configOptions={composerConfigOptions}
                            readOnly={activeSdkSession.state === "interrupted"}
                            className="safe-bottom"
                        />
                    </>
                ) : (
                    <div className="flex flex-1 flex-col items-center justify-center gap-3 px-6 text-center">
                        <p className="text-foreground text-sm font-medium">
                            No active SDK sessions
                        </p>
                        <p className="text-muted-foreground max-w-xs text-xs leading-relaxed">
                            {cliSessions.length > 0
                                ? "Desktop terminal sessions appear above as read-only chips. Start an SDK session to chat from your phone."
                                : "Start an SDK session to converse with Claude, Codex, OpenCode, Kimi, or Antigravity."}
                        </p>
                        <button
                            type="button"
                            disabled={worktreeBlocked}
                            onClick={() => setNewSessionOpen(true)}
                            className="bg-accent text-accent-foreground mt-1 min-h-[44px] rounded-xl px-5 py-2.5 text-sm font-semibold disabled:opacity-50">
                            Start SDK Session
                        </button>
                    </div>
                )}
            </div>

            <NewSessionSheet
                open={newSessionOpen}
                onClose={() => setNewSessionOpen(false)}
                transport={transport}
                connectionStatus={connectionStatus}
                task={task}
                projectId={target.kind === "project" ? target.id : undefined}
                agents={agents}
                settings={settings}
                onSessionCreated={(sessionId) => setSelectedSessionId(sessionId)}
            />

            {workspacePath ? (
                <MobileGitSheet
                    open={gitSheetOpen}
                    onClose={() => setGitSheetOpen(false)}
                    transport={transport}
                    repoPath={workspacePath}
                />
            ) : null}

            <BottomSheet
                open={renameOpen}
                onClose={() => setRenameOpen(false)}
                title="Rename Session">
                <form
                    onSubmit={(event) => void handleRenameSubmit(event)}
                    className="flex flex-col gap-3 pb-2">
                    <input
                        type="text"
                        value={renameDraft}
                        onChange={(event) => setRenameDraft(event.target.value)}
                        placeholder="Session label"
                        aria-label="Session label"
                        className="border-border bg-background text-foreground min-h-[44px] w-full rounded-xl border px-3.5 py-2 text-base"
                    />
                    <button
                        type="submit"
                        disabled={busyAction === "rename" || renameDraft.trim().length === 0}
                        className="bg-accent text-accent-foreground min-h-[44px] w-full rounded-xl px-4 py-2 text-sm font-semibold disabled:opacity-50">
                        {busyAction === "rename" ? "Saving…" : "Save Name"}
                    </button>
                </form>
            </BottomSheet>
        </div>
    );
}
