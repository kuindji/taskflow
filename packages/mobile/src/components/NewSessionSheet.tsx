import { useEffect, useMemo, useRef, useState, type SyntheticEvent } from "react";
import {
    AGENT_DISPLAY_NAMES,
    ANTIGRAVITY_EFFORT_LEVELS,
    ANTIGRAVITY_MODES,
    CLAUDE_EFFORT_LEVELS,
    CLAUDE_PERMISSION_MODES,
    CODEX_APPROVAL_POLICIES,
    CODEX_REASONING_EFFORTS,
    CODEX_SANDBOX_MODES,
    DEFAULT_AGENT_ACCOUNT_ID,
    INHERIT_AGENT_ACCOUNT,
    KIMI_PERMISSION_MODES,
    supportsSdkMode,
    type AgentAvailability,
    type AgentLaunchOptions,
    type AntigravityEffortLevel,
    type AntigravityMode,
    type AppSettings,
    type ClaudeEffortLevel,
    type ClaudePermissionMode,
    type CodexApprovalPolicy,
    type CodexReasoningEffort,
    type CodexSandboxMode,
    type KimiPermissionMode,
    type SdkAgentType,
    type Task,
} from "@taskflow/shared";
import type { SdkConfigOption, SdkTransport } from "@taskflow/session-ui";
import { BottomSheet } from "./BottomSheet";
import type { MobileConnectionStatus } from "../lib/mobile-client";
import {
    ANTIGRAVITY_MODE_LABELS,
    capitalizeLabel,
    CLAUDE_PERMISSION_LABELS,
    CODEX_APPROVAL_LABELS,
    CODEX_SANDBOX_LABELS,
    fetchAgentModels,
    getInstalledSdkAgents,
    KIMI_PERMISSION_LABELS,
} from "../lib/agent-options";
import { launchSdkSession, newLaunchId } from "../lib/session-launch";
import { getWorktreeState } from "@taskflow/shared";

export interface NewSessionSheetProps {
    open: boolean;
    onClose: () => void;
    transport: SdkTransport;
    connectionStatus?: MobileConnectionStatus;
    task?: Task;
    projectId?: string;
    agents: readonly AgentAvailability[];
    settings: AppSettings | null;
    onSessionCreated: (sessionId: string) => void;
}

export function NewSessionSheet({
    open,
    onClose,
    transport,
    connectionStatus = "connected",
    task,
    projectId,
    agents,
    settings,
    onSessionCreated,
}: NewSessionSheetProps) {
    const installedSdkAgents = useMemo(() => getInstalledSdkAgents(agents), [agents]);
    const defaultAgent: SdkAgentType =
        settings?.general.defaultAgent &&
        supportsSdkMode(settings.general.defaultAgent) &&
        installedSdkAgents.includes(settings.general.defaultAgent)
            ? settings.general.defaultAgent
            : (installedSdkAgents[0] ?? "claude");

    const [agentType, setAgentType] = useState<SdkAgentType>(defaultAgent);
    const [models, setModels] = useState<SdkConfigOption[]>([]);
    const [loadingModels, setLoadingModels] = useState(false);

    const [model, setModel] = useState("");
    const [effort, setEffort] = useState("");
    const [permissionMode, setPermissionMode] = useState("");
    const [sandbox, setSandbox] = useState("");
    const [autoApprove, setAutoApprove] = useState<"default" | "true" | "false">("default");
    const [account, setAccount] = useState<string>(INHERIT_AGENT_ACCOUNT);
    const [submitting, setSubmitting] = useState(false);
    const [error, setError] = useState<string | null>(null);
    /** The last failed launch; a retry of the same request reuses its launchId. */
    const uncertainRetryRef = useRef<{ request: string; launchId: string } | null>(null);
    /** Which agent/account the model list (and the chosen model) belongs to. */
    const modelListKeyRef = useRef<string | null>(null);

    const resolvedProjectId = task?.projectId ?? projectId;
    const worktreeState = task ? getWorktreeState(task.worktree) : "disabled";
    const worktreeBlocked = worktreeState === "pending" || worktreeState === "failed";

    useEffect(() => {
        if (!open) {
            setError(null);
            uncertainRetryRef.current = null;
            modelListKeyRef.current = null;
            return;
        }
        if (installedSdkAgents.length > 0 && !installedSdkAgents.includes(agentType)) {
            setAgentType(defaultAgent);
        }
    }, [open, installedSdkAgents, agentType, defaultAgent]);

    useEffect(() => {
        if (!open) return;
        setEffort("");
        setPermissionMode("");
        setSandbox("");
        setAutoApprove("default");
        setAccount(INHERIT_AGENT_ACCOUNT);
        uncertainRetryRef.current = null;
    }, [open, agentType]);

    const modelAccountParam =
        agentType === "codex" && account !== INHERIT_AGENT_ACCOUNT ? account : undefined;

    useEffect(() => {
        if (!open || installedSdkAgents.length === 0 || connectionStatus !== "connected") return;
        let cancelled = false;
        setLoadingModels(true);
        // A reconnect reloads the same list: keep the user's choice, so a retry after a lost
        // reply is the same request and reuses its launchId.
        const listKey = JSON.stringify([agentType, modelAccountParam ?? null]);
        if (modelListKeyRef.current !== listKey) {
            modelListKeyRef.current = listKey;
            setModels([]);
            setModel("");
        }

        void fetchAgentModels(transport, agentType, {
            projectId: resolvedProjectId,
            ...(modelAccountParam ? { account: modelAccountParam } : {}),
        }).then((res) => {
            if (cancelled) return;
            if (res.ok) {
                setModels(res.models);
                setModel((current) =>
                    current && !res.models.some((option) => option.value === current)
                        ? ""
                        : current,
                );
            }
            setLoadingModels(false);
        });

        return () => {
            cancelled = true;
        };
    }, [
        open,
        connectionStatus,
        agentType,
        modelAccountParam,
        transport,
        resolvedProjectId,
        installedSdkAgents.length,
    ]);

    const accounts =
        agentType === "claude"
            ? (settings?.claude.accounts ?? [])
            : agentType === "codex"
              ? (settings?.codex.accounts ?? [])
              : [];

    const buildLaunchOptions = (): AgentLaunchOptions => {
        const accountPatch = account && account !== INHERIT_AGENT_ACCOUNT ? { account } : {};
        switch (agentType) {
            case "claude":
                return {
                    type: "claude",
                    ...(model ? { model } : {}),
                    ...(effort ? { effort: effort as ClaudeEffortLevel } : {}),
                    ...(permissionMode
                        ? { permissionMode: permissionMode as ClaudePermissionMode }
                        : {}),
                    ...accountPatch,
                };
            case "codex":
                return {
                    type: "codex",
                    ...(model ? { model } : {}),
                    ...(effort ? { reasoningEffort: effort as CodexReasoningEffort } : {}),
                    ...(permissionMode
                        ? { approvalPolicy: permissionMode as CodexApprovalPolicy }
                        : {}),
                    ...(sandbox ? { sandbox: sandbox as CodexSandboxMode } : {}),
                    ...accountPatch,
                };
            case "opencode":
                return {
                    type: "opencode",
                    ...(model ? { model } : {}),
                    ...(autoApprove !== "default" ? { autoApprove: autoApprove === "true" } : {}),
                };
            case "kimi":
                return {
                    type: "kimi",
                    ...(model ? { model } : {}),
                    ...(permissionMode
                        ? { permissionMode: permissionMode as KimiPermissionMode }
                        : {}),
                };
            case "antigravity":
                return {
                    type: "antigravity",
                    ...(model ? { model } : {}),
                    ...(effort ? { effort: effort as AntigravityEffortLevel } : {}),
                    ...(permissionMode ? { mode: permissionMode as AntigravityMode } : {}),
                };
        }
    };

    const handleSubmit = async (event: SyntheticEvent<HTMLFormElement>) => {
        event.preventDefault();
        if (submitting || worktreeBlocked || installedSdkAgents.length === 0) return;

        setSubmitting(true);
        setError(null);
        const owner = task ? { taskId: task.id } : projectId ? { projectId } : null;
        if (!owner) {
            setError("No active task or project selected");
            setSubmitting(false);
            return;
        }

        const agentOptions = buildLaunchOptions();
        // Same owner, agent and options as the failed attempt: reuse its launchId so the
        // backend can hand back a session that did start. Anything else is a new launch.
        const request = JSON.stringify([owner, agentType, agentOptions]);
        const launchId =
            uncertainRetryRef.current?.request === request
                ? uncertainRetryRef.current.launchId
                : newLaunchId();

        try {
            const sessionId = await launchSdkSession(transport, {
                owner,
                agentType,
                agentOptions,
                launchId,
            });
            uncertainRetryRef.current = null;
            onSessionCreated(sessionId);
            onClose();
        } catch (err) {
            uncertainRetryRef.current = { request, launchId };
            setError(err instanceof Error ? err.message : "Failed to start session");
        } finally {
            setSubmitting(false);
        }
    };

    return (
        <BottomSheet
            open={open}
            onClose={onClose}
            title="New SDK Session"
            subtitle={task ? task.title || task.description : "Project workspace"}
            testId="new-session-sheet">
            {worktreeBlocked ? (
                <div
                    role="status"
                    data-testid="new-session-worktree-guard"
                    className="border-warning/40 bg-warning/10 text-warning mb-3 rounded-xl border px-3.5 py-2.5 text-xs leading-relaxed">
                    {worktreeState === "pending"
                        ? "Task worktree is still being prepared. Wait until worktree setup finishes before launching a session."
                        : `Worktree setup failed: ${task?.worktree.setupError ?? "Use Main Checkout to recover first."}`}
                </div>
            ) : null}

            {error ? (
                <div
                    role="alert"
                    className="border-destructive/40 bg-destructive/10 text-destructive mb-3 rounded-xl border px-3.5 py-2.5 text-xs">
                    {error}
                </div>
            ) : null}

            {installedSdkAgents.length === 0 ? (
                <div className="text-muted-foreground py-6 text-center text-sm">
                    No SDK-supported agent CLIs are installed on the desktop host.
                </div>
            ) : (
                <form
                    onSubmit={(event) => void handleSubmit(event)}
                    className="flex flex-col gap-4 pb-2">
                    <div className="flex flex-col gap-1.5">
                        <span className="text-secondary-foreground text-xs font-medium">Agent</span>
                        <div className="grid grid-cols-2 gap-2">
                            {installedSdkAgents.map((candidate) => {
                                const active = agentType === candidate;
                                return (
                                    <button
                                        key={candidate}
                                        type="button"
                                        aria-pressed={active}
                                        disabled={submitting}
                                        onClick={() => setAgentType(candidate)}
                                        className={`min-h-[42px] rounded-xl border px-3 py-2 text-sm font-medium transition-colors ${
                                            active
                                                ? "border-accent bg-accent/20 text-accent"
                                                : "border-border bg-background text-secondary-foreground"
                                        }`}>
                                        {AGENT_DISPLAY_NAMES[candidate]}
                                    </button>
                                );
                            })}
                        </div>
                    </div>

                    <label className="flex flex-col gap-1.5">
                        <span className="text-secondary-foreground text-xs font-medium">
                            Model {loadingModels ? "(loading…)" : ""}
                        </span>
                        <select
                            aria-label="Model"
                            value={model}
                            disabled={submitting || loadingModels}
                            onChange={(event) => setModel(event.target.value)}
                            className="border-border bg-background text-foreground min-h-[44px] w-full rounded-xl border px-3 py-2 text-base">
                            <option value="">Default (host settings)</option>
                            {models.map((opt) => (
                                <option key={opt.value} value={opt.value}>
                                    {opt.label}
                                </option>
                            ))}
                        </select>
                    </label>

                    {agentType === "claude" ||
                    agentType === "codex" ||
                    agentType === "antigravity" ? (
                        <label className="flex flex-col gap-1.5">
                            <span className="text-secondary-foreground text-xs font-medium">
                                Reasoning effort
                            </span>
                            <select
                                aria-label="Reasoning effort"
                                value={effort}
                                disabled={submitting}
                                onChange={(event) => setEffort(event.target.value)}
                                className="border-border bg-background text-foreground min-h-[44px] w-full rounded-xl border px-3 py-2 text-base">
                                <option value="">Default</option>
                                {(agentType === "claude"
                                    ? CLAUDE_EFFORT_LEVELS
                                    : agentType === "codex"
                                      ? CODEX_REASONING_EFFORTS
                                      : ANTIGRAVITY_EFFORT_LEVELS
                                ).map((lvl) => (
                                    <option key={lvl} value={lvl}>
                                        {capitalizeLabel(lvl)}
                                    </option>
                                ))}
                            </select>
                        </label>
                    ) : null}

                    {agentType === "claude" ? (
                        <label className="flex flex-col gap-1.5">
                            <span className="text-secondary-foreground text-xs font-medium">
                                Permission mode
                            </span>
                            <select
                                aria-label="Permission mode"
                                value={permissionMode}
                                disabled={submitting}
                                onChange={(event) => setPermissionMode(event.target.value)}
                                className="border-border bg-background text-foreground min-h-[44px] w-full rounded-xl border px-3 py-2 text-base">
                                <option value="">Default</option>
                                {CLAUDE_PERMISSION_MODES.map((mode) => (
                                    <option key={mode} value={mode}>
                                        {CLAUDE_PERMISSION_LABELS[mode] ?? mode}
                                    </option>
                                ))}
                            </select>
                        </label>
                    ) : null}

                    {agentType === "codex" ? (
                        <div className="grid grid-cols-2 gap-2.5">
                            <label className="flex flex-col gap-1.5">
                                <span className="text-secondary-foreground text-xs font-medium">
                                    Approval policy
                                </span>
                                <select
                                    aria-label="Approval policy"
                                    value={permissionMode}
                                    disabled={submitting}
                                    onChange={(event) => setPermissionMode(event.target.value)}
                                    className="border-border bg-background text-foreground min-h-[44px] w-full rounded-xl border px-3 py-2 text-base">
                                    <option value="">Default</option>
                                    {CODEX_APPROVAL_POLICIES.map((policy) => (
                                        <option key={policy} value={policy}>
                                            {CODEX_APPROVAL_LABELS[policy] ?? policy}
                                        </option>
                                    ))}
                                </select>
                            </label>
                            <label className="flex flex-col gap-1.5">
                                <span className="text-secondary-foreground text-xs font-medium">
                                    Sandbox
                                </span>
                                <select
                                    aria-label="Sandbox"
                                    value={sandbox}
                                    disabled={submitting}
                                    onChange={(event) => setSandbox(event.target.value)}
                                    className="border-border bg-background text-foreground min-h-[44px] w-full rounded-xl border px-3 py-2 text-base">
                                    <option value="">Default</option>
                                    {CODEX_SANDBOX_MODES.map((mode) => (
                                        <option key={mode} value={mode}>
                                            {CODEX_SANDBOX_LABELS[mode] ?? mode}
                                        </option>
                                    ))}
                                </select>
                            </label>
                        </div>
                    ) : null}

                    {agentType === "opencode" ? (
                        <label className="flex flex-col gap-1.5">
                            <span className="text-secondary-foreground text-xs font-medium">
                                Tool approvals
                            </span>
                            <select
                                aria-label="Tool approvals"
                                value={autoApprove}
                                disabled={submitting}
                                onChange={(event) =>
                                    setAutoApprove(
                                        event.target.value as "default" | "true" | "false",
                                    )
                                }
                                className="border-border bg-background text-foreground min-h-[44px] w-full rounded-xl border px-3 py-2 text-base">
                                <option value="default">Default</option>
                                <option value="false">Ask before edits/commands</option>
                                <option value="true">Auto-approve workspace tools</option>
                            </select>
                        </label>
                    ) : null}

                    {agentType === "kimi" ? (
                        <label className="flex flex-col gap-1.5">
                            <span className="text-secondary-foreground text-xs font-medium">
                                Permission mode
                            </span>
                            <select
                                aria-label="Permission mode"
                                value={permissionMode}
                                disabled={submitting}
                                onChange={(event) => setPermissionMode(event.target.value)}
                                className="border-border bg-background text-foreground min-h-[44px] w-full rounded-xl border px-3 py-2 text-base">
                                <option value="">Default</option>
                                {KIMI_PERMISSION_MODES.map((mode) => (
                                    <option key={mode} value={mode}>
                                        {KIMI_PERMISSION_LABELS[mode] ?? mode}
                                    </option>
                                ))}
                            </select>
                        </label>
                    ) : null}

                    {agentType === "antigravity" ? (
                        <label className="flex flex-col gap-1.5">
                            <span className="text-secondary-foreground text-xs font-medium">
                                Mode
                            </span>
                            <select
                                aria-label="Mode"
                                value={permissionMode}
                                disabled={submitting}
                                onChange={(event) => setPermissionMode(event.target.value)}
                                className="border-border bg-background text-foreground min-h-[44px] w-full rounded-xl border px-3 py-2 text-base">
                                <option value="">Default</option>
                                {ANTIGRAVITY_MODES.map((mode) => (
                                    <option key={mode} value={mode}>
                                        {ANTIGRAVITY_MODE_LABELS[mode] ?? mode}
                                    </option>
                                ))}
                            </select>
                        </label>
                    ) : null}

                    {(agentType === "claude" || agentType === "codex") && accounts.length > 0 ? (
                        <label className="flex flex-col gap-1.5">
                            <span className="text-secondary-foreground text-xs font-medium">
                                Account
                            </span>
                            <select
                                aria-label="Account"
                                value={account}
                                disabled={submitting}
                                onChange={(event) => setAccount(event.target.value)}
                                className="border-border bg-background text-foreground min-h-[44px] w-full rounded-xl border px-3 py-2 text-base">
                                <option value={INHERIT_AGENT_ACCOUNT}>
                                    Inherit project / global default
                                </option>
                                <option value={DEFAULT_AGENT_ACCOUNT_ID}>Built-in default</option>
                                {accounts.map((acc) => (
                                    <option key={acc.id} value={acc.id}>
                                        {acc.name}
                                    </option>
                                ))}
                            </select>
                        </label>
                    ) : null}

                    <button
                        type="submit"
                        disabled={submitting || worktreeBlocked}
                        className="bg-accent text-accent-foreground hover:bg-accent/90 min-h-[46px] w-full rounded-xl px-4 py-2.5 text-sm font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-50">
                        {submitting
                            ? "Starting…"
                            : `Start ${AGENT_DISPLAY_NAMES[agentType]} Session`}
                    </button>
                </form>
            )}
        </BottomSheet>
    );
}
