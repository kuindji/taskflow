import { MSG, isAccountAgentType, isAgentType, backendHttpOrigin } from "@taskflow/shared";
import type {
    AgentLaunchOptions,
    AgentType,
    AppSettings,
    SessionOwnerRef,
    SessionRef,
    WsEvent,
} from "@taskflow/shared";
import type { PtyManager } from "./pty-manager";
import type { TaskStore } from "./task-store";
import type { SettingsStore } from "./settings-store";
import {
    buildAgentLaunchSpec,
    buildProjectContextBlock,
    buildSystemPrompt,
    ensureInternalAgentSkillFile,
    PROMPT_AUTONOMOUS,
} from "./internal-agent-skill";
import { getEditorById } from "./editor-detector";
import type { TrayStateTracker } from "./tray-state-tracker";
import { mkdirSync } from "fs";
import { dirname } from "path";
import { config } from "../config";
import { filterTaskSessions, filterProjectSessions } from "./instance-filter";
import { normalizePiLaunchOptions } from "./pi-options";
import { normalizeCodexLaunchOptions } from "./codex-options";
import type { fetchCodexModels, fetchPiModels } from "./runtime-detector";
import { normalizeClaudeLaunchOptions } from "./claude-options";
import {
    acquireNativeSessionLaunchLock,
    captureNativeSessionIds,
    discoverNativeSessionId,
    newPiSessionPath,
} from "./native-session-discovery";
import {
    accountEnv,
    headlessAgentEnv,
    resolveAgentAccount,
    resumeAccountOverride,
} from "./agent-accounts";
import { KeyedQueue } from "./keyed-queue";
import { writeFileAtomic } from "./write-file-atomic";
import { normalizeOwner, ownerIdOf, ownerKey, sameOwner } from "./session-owner";

type SessionOwner = SessionOwnerRef;

interface CreateSessionOpts {
    owner: SessionOwner;
    type: "claude" | "codex" | "opencode" | "pi" | "kimi" | "antigravity" | "shell" | "editor";
    label?: string;
    prompt?: string;
    systemPrompt?: string;
    shell?: string;
    cwd?: string;
    editorId?: string;
    filePath?: string;
    line?: number;
    agentOptions?: import("@taskflow/shared").AgentLaunchOptions;
    flow?: {
        flowId: string;
        actionEntryId: string;
    };
    cols?: number;
    rows?: number;
    onSessionExited?: (sessionId: string, exitCode: number) => void;
    /** Called on every PTY data event for this session. */
    onSessionData?: (sessionId: string) => void;
    /** When true, the session is not registered as a tab in the UI. */
    internal?: boolean;
    /** Display name passed to the agent CLI (e.g. Claude's --name flag). */
    sessionName?: string;
    /** Start an interactive Claude session with native Remote Control enabled. */
    remoteControl?: boolean;
    /** When true, the session does not contribute to the system tray status dot. */
    trayExclude?: boolean;
    /** Existing durable session record being attached to a new PTY. */
    resumeSession?: SessionRef;
}

function isAutonomousAgent(
    opts: import("@taskflow/shared").AgentLaunchOptions | undefined,
    type: string,
): boolean {
    if (!opts || type === "claude") return false;
    if (opts.type === "codex")
        return !!opts.dangerouslyBypassApprovalsAndSandbox || opts.approvalPolicy === "never";
    if (opts.type === "kimi")
        return opts.permissionMode === "auto" || opts.permissionMode === "yolo";
    if (opts.type === "antigravity")
        return !!opts.dangerouslySkipPermissions || opts.mode === "auto";
    return "dontAskQuestions" in opts && !!opts.dontAskQuestions;
}

interface SessionLifecycleDeps {
    discoverPiModels?: typeof fetchPiModels;
    discoverCodexModels?: typeof fetchCodexModels;
    apiToken: string;
    ptyManager: PtyManager;
    taskStore: TaskStore;
    settingsStore: SettingsStore;
    broadcast: (event: WsEvent, opts?: { dropOnBackpressure?: boolean }) => void;
    getPort: () => number;
    detectedEditors: import("@taskflow/shared").EditorInfo[];
    trayStateTracker: TrayStateTracker;
    nativeSessionDiscovery?: {
        acquire: typeof acquireNativeSessionLaunchLock;
        capture: typeof captureNativeSessionIds;
        discover: typeof discoverNativeSessionId;
    };
}

function settingsToAgentOptions(type: AgentType, settings: AppSettings): AgentLaunchOptions {
    switch (type) {
        case "claude": {
            const s = settings.claude;
            return {
                type: "claude",
                permissionMode: s.permissionMode === "default" ? undefined : s.permissionMode,
                model: s.defaultModel === "default" ? undefined : s.defaultModel || undefined,
                effort: s.defaultEffort === "default" ? undefined : s.defaultEffort,
            };
        }
        case "codex": {
            const s = settings.codex;
            return {
                type: "codex",
                model: s.defaultModel === "default" ? undefined : s.defaultModel || undefined,
                reasoningEffort:
                    s.defaultReasoningEffort === "default" ? undefined : s.defaultReasoningEffort,
                sandbox: s.sandbox,
                approvalPolicy: s.approvalPolicy,
                dangerouslyBypassApprovalsAndSandbox:
                    s.dangerouslyBypassApprovalsAndSandbox || undefined,
            };
        }
        case "opencode": {
            const s = settings.opencode;
            return {
                type: "opencode",
                model: s.defaultModel || undefined,
                autoApprove: s.autoApprove || undefined,
            };
        }
        case "pi": {
            const s = settings.pi;
            return {
                type: "pi",
                model: s.defaultModel || undefined,
                thinking: s.thinking === "off" ? undefined : s.thinking,
                tools: s.tools || undefined,
            };
        }
        case "kimi": {
            const s = settings.kimi;
            return {
                type: "kimi",
                model: s.defaultModel || undefined,
                permissionMode: s.permissionMode === "manual" ? undefined : s.permissionMode,
            };
        }
        case "antigravity": {
            const s = settings.antigravity;
            return {
                type: "antigravity",
                model: s.defaultModel || undefined,
                effort: s.defaultEffort === "default" ? undefined : s.defaultEffort,
                mode: s.mode,
                sandbox: s.sandbox,
                dangerouslySkipPermissions: s.dangerouslySkipPermissions || undefined,
                remoteControl: s.remoteControl || undefined,
            };
        }
    }
}

function mergeAgentOptions(
    defaults: AgentLaunchOptions,
    explicit: AgentLaunchOptions | undefined,
): AgentLaunchOptions {
    switch (defaults.type) {
        case "claude":
            return explicit?.type === "claude" ? { ...defaults, ...explicit } : defaults;
        case "codex":
            return explicit?.type === "codex" ? { ...defaults, ...explicit } : defaults;
        case "opencode":
            return explicit?.type === "opencode" ? { ...defaults, ...explicit } : defaults;
        case "pi":
            return explicit?.type === "pi" ? { ...defaults, ...explicit } : defaults;
        case "kimi":
            return explicit?.type === "kimi" ? { ...defaults, ...explicit } : defaults;
        case "antigravity":
            return explicit?.type === "antigravity" ? { ...defaults, ...explicit } : defaults;
    }
}

function getBaseSessionLabel(type: CreateSessionOpts["type"]): string {
    if (type === "claude") return "Claude";
    if (type === "codex") return "Codex";
    if (type === "opencode") return "OpenCode";
    if (type === "pi") return "Pi";
    if (type === "kimi") return "Kimi";
    if (type === "antigravity") return "Antigravity";
    if (type === "editor") return "Editor";
    return `${type} session`;
}

function getDefaultSessionLabel(
    type: CreateSessionOpts["type"],
    accountName?: string | null,
): string {
    const base = getBaseSessionLabel(type);
    return accountName ? `${base} · ${accountName}` : base;
}

function createSessionLifecycle(deps: SessionLifecycleDeps) {
    const {
        apiToken,
        ptyManager,
        taskStore,
        settingsStore,
        broadcast,
        getPort,
        detectedEditors,
        trayStateTracker,
    } = deps;
    const nativeSessionDiscovery = deps.nativeSessionDiscovery ?? {
        acquire: acquireNativeSessionLaunchLock,
        capture: captureNativeSessionIds,
        discover: discoverNativeSessionId,
    };
    let preservingSessionsForShutdown = false;
    let acceptingMoves = true;
    const movesInFlight = new Set<Promise<SessionOwner>>();
    let recoveredSessionExitHandler:
        ((session: SessionRef, owner: SessionOwner, exitCode: number) => void) | undefined;
    let recoveredSessionResumeHandler:
        | ((session: SessionRef, owner: SessionOwner) => Promise<(() => Promise<void>) | undefined>)
        | undefined;
    const resumingSessionIds = new Set<string>();

    async function broadcastTaskUpdate(taskId: string): Promise<void> {
        const updated = await taskStore.getTask(taskId);
        if (updated) {
            broadcast({
                type: MSG.TASK_UPDATED,
                payload: filterTaskSessions(updated, config.instanceId),
            });
        }
    }

    async function broadcastProjectUpdate(projectId: string): Promise<void> {
        const updated = await taskStore.getProject(projectId);
        if (updated) {
            broadcast({
                type: MSG.PROJECT_UPDATED,
                payload: filterProjectSessions(updated, config.instanceId),
            });
        }
    }

    // The current owner of every registered live session, and one queue per
    // session that output, history reads, moves, exit cleanup and native-id
    // discovery all go through, reading the owner when they run.
    const owners = new Map<string, SessionOwner>();
    const sessionQueue = new KeyedQueue();

    function currentOwnerOf(sessionId: string): SessionOwner | undefined {
        return owners.get(sessionId);
    }

    async function broadcastOwner(owner: SessionOwner): Promise<void> {
        if (owner.master) {
            broadcast({
                type: MSG.MASTER_SESSIONS_LIST,
                payload: { sessions: taskStore.getMasterSessions() },
            });
        } else if (owner.taskId) {
            await broadcastTaskUpdate(owner.taskId);
        } else if (owner.projectId) {
            await broadcastProjectUpdate(owner.projectId);
        }
    }

    /** Rewrite a task's or project's session list. Master sessions have their own store calls. */
    async function updateOwnerSessions(
        owner: SessionOwner,
        change: (sessions: SessionRef[]) => SessionRef[],
    ): Promise<void> {
        if (owner.taskId) {
            await taskStore.updateTask(owner.taskId, (task) => ({
                sessions: change(task.sessions),
            }));
        } else if (owner.projectId) {
            await taskStore.updateProject(owner.projectId, (project) => ({
                sessions: change(project.sessions),
            }));
        }
    }

    async function patchOwnedSessionRef(
        owner: SessionOwner,
        sessionId: string,
        patch: Partial<SessionRef>,
    ): Promise<void> {
        if (owner.master) {
            await taskStore.updateMasterSession(sessionId, patch);
        } else {
            await updateOwnerSessions(owner, (sessions) =>
                sessions.map((session) =>
                    session.id === sessionId ? { ...session, ...patch } : session,
                ),
            );
        }
        await broadcastOwner(owner);
    }

    async function removeSessionFromOwner(sessionId: string, owner?: SessionOwner): Promise<void> {
        const targetTask = owner?.taskId ? await taskStore.getTask(owner.taskId) : null;
        if (targetTask?.sessions.some((session) => session.id === sessionId)) {
            await taskStore.updateTask(targetTask.id, (task) => ({
                sessions: task.sessions.filter((session) => session.id !== sessionId),
            }));
            await taskStore.deleteSessionHistory(targetTask.id, sessionId);
            await broadcastTaskUpdate(targetTask.id);
            return;
        }

        const targetProject = owner?.projectId ? await taskStore.getProject(owner.projectId) : null;
        if (targetProject?.sessions.some((session) => session.id === sessionId)) {
            await taskStore.updateProject(targetProject.id, (project) => ({
                sessions: project.sessions.filter((session) => session.id !== sessionId),
            }));
            await taskStore.deleteSessionHistory(targetProject.id, sessionId);
            await broadcastProjectUpdate(targetProject.id);
            return;
        }

        const activeOwner = (owner?.taskId ? [] : await taskStore.listTasks()).find((task) =>
            task.sessions.some((session) => session.id === sessionId),
        );
        if (activeOwner) {
            await taskStore.updateTask(activeOwner.id, (task) => ({
                sessions: task.sessions.filter((session) => session.id !== sessionId),
            }));
            await taskStore.deleteSessionHistory(activeOwner.id, sessionId);
            await broadcastTaskUpdate(activeOwner.id);
            return;
        }

        const activeProjectOwner = (owner?.projectId ? [] : await taskStore.listProjects()).find(
            (project) => project.sessions.some((session) => session.id === sessionId),
        );
        if (activeProjectOwner) {
            await taskStore.updateProject(activeProjectOwner.id, (project) => ({
                sessions: project.sessions.filter((session) => session.id !== sessionId),
            }));
            await taskStore.deleteSessionHistory(activeProjectOwner.id, sessionId);
            await broadcastProjectUpdate(activeProjectOwner.id);
            return;
        }

        const archivedOwner = (await taskStore.listArchived()).find((task) =>
            task.sessions.some((session) => session.id === sessionId),
        );
        if (archivedOwner) {
            await taskStore.updateArchived(archivedOwner.id, (task) => ({
                sessions: task.sessions.filter((session) => session.id !== sessionId),
            }));
            await taskStore.deleteSessionHistory(archivedOwner.id, sessionId);
            return;
        }

        // Check master sessions
        const masterSessions = taskStore.getMasterSessions();
        if (masterSessions.some((s) => s.id === sessionId)) {
            await taskStore.removeMasterSession(sessionId);
            await taskStore.deleteSessionHistory("master", sessionId);
            broadcast({
                type: MSG.MASTER_SESSIONS_LIST,
                payload: { sessions: taskStore.getMasterSessions() },
            });
        }
    }

    async function createSession(opts: CreateSessionOpts): Promise<string> {
        const {
            owner,
            type,
            prompt,
            systemPrompt,
            shell,
            cwd: cwdOverride,
            editorId,
            filePath,
            line,
            agentOptions,
            flow,
            cols,
            rows,
            onSessionExited,
        } = opts;
        const { taskId, projectId, master } = owner;

        if ((taskId ? 1 : 0) + (projectId ? 1 : 0) + (master ? 1 : 0) !== 1) {
            throw new Error("Exactly one of taskId, projectId, or master is required");
        }

        const sessionId = opts.resumeSession?.id ?? crypto.randomUUID();

        let task: Awaited<ReturnType<typeof taskStore.getTask>> | null = null;
        let project: Awaited<ReturnType<typeof taskStore.getProject>> | null = null;
        let cwd: string;
        let resolvedProjectId = "";

        if (master) {
            cwd = cwdOverride ?? config.baseDir;
            mkdirSync(cwd, { recursive: true });
        } else {
            task = taskId ? await taskStore.getTask(taskId) : null;
            if (taskId && !task) throw new Error(`Task not found: ${taskId}`);

            project = task
                ? await taskStore.getProject(task.projectId)
                : projectId
                  ? await taskStore.getProject(projectId)
                  : null;
            if (!project) throw new Error(`Project not found: ${task?.projectId ?? projectId}`);

            resolvedProjectId = project.id;
            cwd =
                cwdOverride ??
                (task?.worktree.enabled && task.worktree.path ? task.worktree.path : project.path);
        }

        // Agents Taskflow can tell which conversation to start skip discovery.
        const newNativeSessionId = opts.resumeSession
            ? undefined
            : type === "claude"
              ? sessionId
              : type === "pi"
                ? newPiSessionPath(cwd)
                : undefined;

        let command: string;
        const args: string[] = [];
        let specEnv: Record<string, string> | undefined;
        let specInitialInput: string | undefined;
        let shellSystemPrompt: string | undefined;
        let effectiveAgentOptions: AgentLaunchOptions | undefined;
        let accountHomeDir: string | undefined;
        let accountName: string | null = null;
        let accountSpawnEnv: Record<string, string> = {};
        if (type === "editor") {
            if (!editorId || !filePath) {
                throw new Error("editorId and filePath are required for editor sessions");
            }
            const editor = getEditorById(detectedEditors, editorId);
            if (!editor) throw new Error(`Editor not found: ${editorId}`);

            command = editor.command;
            if (editor.extraArgs) args.push(...editor.extraArgs);

            if (line && editor.lineFlag) {
                const resolvedFlag = editor.lineFlag
                    .replace("{line}", String(line))
                    .replace("{file}", filePath);

                if (editor.lineFlag.includes("{file}")) {
                    args.push(resolvedFlag);
                } else {
                    args.push(resolvedFlag, filePath);
                }
            } else {
                args.push(filePath);
            }
        } else {
            // Build effective system prompt for both shell and agent sessions
            let effectiveSystemPrompt = systemPrompt;
            let resolvedAgentOptions =
                type === "claude" ? normalizeClaudeLaunchOptions(agentOptions) : agentOptions;
            if (type !== "shell") {
                // Persisted stores may still reference removed agent types; the
                // compile-time union cannot protect against casts from JSON.
                if (!isAgentType(type)) {
                    throw new Error(`Unsupported agent type: ${String(type)}`);
                }
                // Merge user-configured defaults under any explicit per-run options.
                const settings = await settingsStore.get();
                const defaultAgentOptions = settingsToAgentOptions(type, settings);
                const explicitAgentOptions =
                    resolvedAgentOptions?.type === type ? resolvedAgentOptions : undefined;
                resolvedAgentOptions = mergeAgentOptions(defaultAgentOptions, explicitAgentOptions);
                if (resolvedAgentOptions.type === "pi") {
                    resolvedAgentOptions = await normalizePiLaunchOptions(
                        resolvedAgentOptions,
                        {
                            env: headlessAgentEnv("pi", resolvedAgentOptions, settings, project),
                            cwd,
                        },
                        deps.discoverPiModels,
                    );
                } else if (resolvedAgentOptions.type === "codex") {
                    resolvedAgentOptions = await normalizeCodexLaunchOptions(
                        resolvedAgentOptions,
                        explicitAgentOptions?.type === "codex" ? explicitAgentOptions : undefined,
                        () => headlessAgentEnv("codex", resolvedAgentOptions, settings, project),
                        deps.discoverCodexModels,
                    );
                }
                effectiveAgentOptions = resolvedAgentOptions;
                if (isAccountAgentType(type)) {
                    if (opts.resumeSession) {
                        // The home dir saved at launch wins, so a session still
                        // resumes after its account was removed from settings.
                        accountHomeDir = opts.resumeSession.agentHomeDir;
                        accountSpawnEnv = accountEnv(
                            type,
                            resumeAccountOverride(type, accountHomeDir),
                        );
                    } else {
                        const account = resolveAgentAccount(
                            type,
                            resolvedAgentOptions,
                            project,
                            settings,
                        );
                        accountHomeDir = account.effectiveHomeDir;
                        accountName = account.accountName;
                        accountSpawnEnv = accountEnv(type, account.override);
                    }
                }
                if (isAutonomousAgent(resolvedAgentOptions, type)) {
                    effectiveSystemPrompt = effectiveSystemPrompt
                        ? `${effectiveSystemPrompt}\n\n${PROMPT_AUTONOMOUS}`
                        : PROMPT_AUTONOMOUS;
                }
            }
            if (project && (project.prompt || project.linkedProjects?.length)) {
                const resolvedProjects: Record<string, { name: string; path: string }> = {};
                for (const link of project.linkedProjects ?? []) {
                    const linked = await taskStore.getProject(link.projectId);
                    if (linked) {
                        resolvedProjects[link.projectId] = {
                            name: linked.name,
                            path: linked.path,
                        };
                    }
                }
                const projectBlock = buildProjectContextBlock({
                    prompt: project.prompt,
                    linkedProjects: project.linkedProjects,
                    resolvedProjects,
                });
                if (projectBlock) {
                    effectiveSystemPrompt = effectiveSystemPrompt
                        ? `${effectiveSystemPrompt}\n\n${projectBlock}`
                        : projectBlock;
                }
            }

            if (type === "shell") {
                if (!shell) throw new Error("shell path is required for shell sessions");
                command = shell;
                // Assemble full system prompt and expose via env var
                const basePrompt = buildSystemPrompt(!task, !!flow);
                shellSystemPrompt = effectiveSystemPrompt
                    ? `${basePrompt}\n\n${effectiveSystemPrompt}`
                    : basePrompt;
            } else {
                const skillPath = await ensureInternalAgentSkillFile(config.agentSkillsDir);
                const spec = buildAgentLaunchSpec(
                    type,
                    prompt,
                    skillPath,
                    resolvedAgentOptions,
                    effectiveSystemPrompt,
                    !task,
                    !!flow,
                    opts.resumeSession
                        ? { mode: "resume", id: opts.resumeSession.nativeSessionId }
                        : { mode: "new", id: newNativeSessionId },
                );
                if (spec.instructionFile) {
                    mkdirSync(dirname(spec.instructionFile.path), { recursive: true });
                    await writeFileAtomic(spec.instructionFile.path, spec.instructionFile.content);
                }
                command = spec.command;
                if (opts.sessionName && type === "claude") {
                    args.push("--name", opts.sessionName);
                }
                if (opts.remoteControl && type === "claude") {
                    args.push("--remote-control");
                }
                args.push(...spec.args);
                specEnv = spec.env;
                specInitialInput = spec.initialInput;
            }
        }

        const taskflowEnv: Record<string, string> = {
            // Not `localhost`: the backend may be bound to `::1`, which `localhost`
            // does not reach on a host that resolves the name to IPv4 only.
            TASKFLOW_API_URL: backendHttpOrigin(getPort()),
            TASKFLOW_API_TOKEN: apiToken,
            TASKFLOW_SESSION_ID: sessionId,
        };
        if (task) taskflowEnv.TASKFLOW_TASK_ID = task.id;
        if (project) taskflowEnv.TASKFLOW_PROJECT_ID = project.id;
        if (flow) {
            taskflowEnv.TASKFLOW_FLOW_ID = flow.flowId;
            taskflowEnv.TASKFLOW_ACTION_ENTRY_ID = flow.actionEntryId;
        }
        if (shellSystemPrompt) {
            taskflowEnv.TASKFLOW_SYSTEM_PROMPT = shellSystemPrompt;
        }

        if (!opts.internal && !opts.trayExclude) {
            trayStateTracker.registerSession(sessionId, type);
        }

        const ownerId = master ? "master" : (task?.id ?? resolvedProjectId);
        const priorHistory = opts.resumeSession
            ? await taskStore.getSessionHistory(ownerId, sessionId)
            : { data: "", lastSequence: 0 };

        let appendErrorLogged = false;
        const needsNativeDiscovery =
            !opts.resumeSession && isAgentType(type) && newNativeSessionId === undefined;
        const acquiredNativeLaunchLock = needsNativeDiscovery
            ? await nativeSessionDiscovery.acquire(type, accountHomeDir)
            : null;
        let nativeLaunchLockReleased = false;
        const releaseNativeLaunchLock = acquiredNativeLaunchLock
            ? async () => {
                  if (nativeLaunchLockReleased) return;
                  nativeLaunchLockReleased = true;
                  await acquiredNativeLaunchLock();
              }
            : null;
        let nativeSessionBaseline = new Set<string>();
        try {
            if (needsNativeDiscovery) {
                nativeSessionBaseline = await nativeSessionDiscovery.capture(
                    type,
                    cwd,
                    accountHomeDir,
                );
            }
        } catch (error) {
            await releaseNativeLaunchLock?.();
            throw error;
        }
        const nativeDiscoveryStartedAt = Date.now();
        const spawnOwner: SessionOwner = normalizeOwner(
            master
                ? { master: true }
                : task
                  ? { taskId: task.id }
                  : { projectId: resolvedProjectId },
        );
        const ownerNow = (): SessionOwner => owners.get(sessionId) ?? spawnOwner;

        try {
            ptyManager.spawn({
                id: sessionId,
                command,
                args,
                cwd,
                env: { ...taskflowEnv, ...specEnv, ...accountSpawnEnv },
                initialInput: specInitialInput,
                ...(opts.resumeSession && {
                    initialOutput: priorHistory.data,
                    startSequence: priorHistory.lastSequence,
                }),
                cols,
                rows,
                onData: (data, sequence) => {
                    void sessionQueue
                        .run(sessionId, () =>
                            taskStore.appendSessionOutput(
                                ownerIdOf(ownerNow()),
                                sessionId,
                                sequence,
                                data,
                            ),
                        )
                        .catch((err: unknown) => {
                            if (!appendErrorLogged) {
                                appendErrorLogged = true;
                                console.error(
                                    `[session] Failed to persist output for session ${sessionId}:`,
                                    err,
                                );
                            }
                        });
                    trayStateTracker.markSessionActivity(sessionId);
                    opts.onSessionData?.(sessionId);
                    broadcast(
                        {
                            type: MSG.TERMINAL_OUTPUT,
                            payload: { sessionId, data, sequence },
                        },
                        { dropOnBackpressure: true },
                    );
                },
                onExit: (exitCode) => {
                    if (preservingSessionsForShutdown) {
                        // The PTY flushed its last output just before this
                        // callback, and those appends are still queued. They
                        // must read the current owner, so deregister behind them.
                        void sessionQueue.run(sessionId, async () => {
                            owners.delete(sessionId);
                        });
                        return;
                    }
                    // The owner may already have dropped this session (archive
                    // clears the list before closing PTYs; internal sessions are
                    // never registered), so removeSessionFromOwner alone would
                    // leave the log behind. Delete it by the owner id we know.
                    void sessionQueue
                        .run(sessionId, async () => {
                            const owner = ownerNow();
                            owners.delete(sessionId);
                            if (!opts.internal) await removeSessionFromOwner(sessionId, owner);
                            await taskStore.deleteSessionHistory(ownerIdOf(owner), sessionId);
                        })
                        .catch((err: unknown) => {
                            console.error(
                                `[session] Failed to clean up exited session ${sessionId}:`,
                                err,
                            );
                        });
                    if (!opts.internal) {
                        trayStateTracker.clearSession(sessionId);
                        broadcast({
                            type: MSG.SESSION_EXITED,
                            payload: { sessionId, exitCode },
                        });
                    }
                    onSessionExited?.(sessionId, exitCode);
                },
            });
        } catch (error) {
            await releaseNativeLaunchLock?.();
            throw error;
        }

        try {
            if (!opts.internal) {
                // Queued before the PTY can queue its exit cleanup or a client its
                // close, so both find the ref this saves instead of racing it.
                await sessionQueue.run(sessionId, async () => {
                    const sessionRef: SessionRef = {
                        id: sessionId,
                        type,
                        label:
                            opts.label ??
                            opts.resumeSession?.label ??
                            getDefaultSessionLabel(type, accountName),
                        createdAt: opts.resumeSession?.createdAt ?? new Date().toISOString(),
                        instance: config.instanceId,
                        bootId: config.bootId,
                        state: "live",
                        cwd,
                        ...(type === "shell" && shell && { shell: shellName(shell) }),
                        ...(effectiveAgentOptions && { agentOptions: effectiveAgentOptions }),
                        ...(accountHomeDir && { agentHomeDir: accountHomeDir }),
                        ...(opts.resumeSession?.nativeSessionId
                            ? { nativeSessionId: opts.resumeSession.nativeSessionId }
                            : newNativeSessionId
                              ? { nativeSessionId: newNativeSessionId }
                              : {}),
                        ...(flow && { flow }),
                        ...(opts.trayExclude && { trayExclude: true }),
                        ...(opts.remoteControl && type === "claude" && { remoteControl: true }),
                    };
                    // A client may close an interrupted session while it resumes.
                    const requireResumedRef = (sessions: SessionRef[]): void => {
                        if (!sessions.some((session) => session.id === sessionId)) {
                            throw new Error("Session was closed while it was resuming");
                        }
                    };
                    const withResumedRef = (sessions: SessionRef[]): SessionRef[] => {
                        requireResumedRef(sessions);
                        return sessions.map((session) =>
                            session.id === sessionId ? sessionRef : session,
                        );
                    };
                    if (master) {
                        if (opts.resumeSession) {
                            requireResumedRef(taskStore.getMasterSessions());
                            await taskStore.updateMasterSession(sessionId, sessionRef);
                        } else {
                            await taskStore.addMasterSession(sessionRef);
                        }
                        broadcast({
                            type: MSG.MASTER_SESSIONS_LIST,
                            payload: { sessions: taskStore.getMasterSessions() },
                        });
                    } else if (task) {
                        await taskStore.updateTask(task.id, (currentTask) => ({
                            sessions: opts.resumeSession
                                ? withResumedRef(currentTask.sessions)
                                : [...currentTask.sessions, sessionRef],
                        }));
                        const updatedTask = await taskStore.getTask(task.id);
                        if (updatedTask) {
                            broadcast({
                                type: MSG.TASK_UPDATED,
                                payload: filterTaskSessions(updatedTask, config.instanceId),
                            });
                        }
                    } else {
                        await taskStore.updateProject(resolvedProjectId, (currentProject) => ({
                            sessions: opts.resumeSession
                                ? withResumedRef(currentProject.sessions)
                                : [...currentProject.sessions, sessionRef],
                        }));
                        const updatedProject = await taskStore.getProject(resolvedProjectId);
                        if (updatedProject) {
                            broadcast({
                                type: MSG.PROJECT_UPDATED,
                                payload: filterProjectSessions(updatedProject, config.instanceId),
                            });
                        }
                    }

                    if (type !== "shell" && type !== "editor") {
                        broadcast({
                            type: MSG.SESSION_STATUS,
                            payload: { sessionId, status: "initializing" },
                        });
                    }

                    // Registered only once the ref is persisted: a move must never copy
                    // the ref of a session that is still being created or resumed.
                    if (ptyManager.has(sessionId)) owners.set(sessionId, spawnOwner);
                });
            }
            // Automated agents also need to bring their project back into the
            // sidebar, including scheduled sessions that have no visible tab.
            if (project?.hidden && isAgentType(type)) {
                const updatedProject = await taskStore.updateProject(project.id, { hidden: false });
                broadcast({
                    type: MSG.PROJECT_UPDATED,
                    payload: filterProjectSessions(updatedProject, config.instanceId),
                });
            }
        } catch (error) {
            // The owner or the resumed ref went away while the agent was starting
            // (the task was deleted or archived, or the session closed): nothing
            // will ever list or close this PTY.
            ptyManager.close(sessionId);
            await releaseNativeLaunchLock?.();
            throw error;
        }

        if (needsNativeDiscovery && releaseNativeLaunchLock) {
            void nativeSessionDiscovery
                .discover(
                    type,
                    cwd,
                    nativeSessionBaseline,
                    nativeDiscoveryStartedAt,
                    accountHomeDir,
                )
                .then(async (nativeSessionId) => {
                    // Identified: free the launch lock before queueing behind a move.
                    await releaseNativeLaunchLock();
                    if (!nativeSessionId) return;
                    await sessionQueue.run(sessionId, async () => {
                        if (!ptyManager.has(sessionId)) return;
                        await patchOwnedSessionRef(ownerNow(), sessionId, { nativeSessionId });
                    });
                })
                .catch((error: unknown) => {
                    console.error(
                        `[session] Failed to identify native ${type} session ${sessionId}:`,
                        error,
                    );
                })
                .finally(() => {
                    void releaseNativeLaunchLock();
                });
        }

        return sessionId;
    }

    async function findSession(
        sessionId: string,
    ): Promise<{ session: SessionRef; owner: SessionOwner } | null> {
        const task = (await taskStore.listTasks()).find((candidate) =>
            candidate.sessions.some((session) => session.id === sessionId),
        );
        if (task) {
            const session = task.sessions.find((candidate) => candidate.id === sessionId);
            if (!session) return null;
            return {
                session,
                owner: { taskId: task.id },
            };
        }
        const project = (await taskStore.listProjects()).find((candidate) =>
            candidate.sessions.some((session) => session.id === sessionId),
        );
        if (project) {
            const session = project.sessions.find((candidate) => candidate.id === sessionId);
            if (!session) return null;
            return {
                session,
                owner: { projectId: project.id },
            };
        }
        const master = taskStore.getMasterSessions().find((session) => session.id === sessionId);
        return master ? { session: master, owner: { master: true } } : null;
    }

    async function resumeSession(sessionId: string, cols?: number, rows?: number): Promise<string> {
        const found = await findSession(sessionId);
        if (!found) throw new Error(`Session not found: ${sessionId}`);
        const { session, owner } = found;
        if (!isAgentType(session.type)) throw new Error("Only agent sessions can be resumed");
        if (session.instance !== config.instanceId) {
            throw new Error("Session belongs to another Taskflow instance");
        }
        if (session.state !== "interrupted") throw new Error("Session is not interrupted");
        if (!session.nativeSessionId) {
            throw new Error("The agent session identifier was not captured before interruption");
        }
        if (!session.cwd) throw new Error("The session working directory is unavailable");
        if (resumingSessionIds.has(sessionId))
            throw new Error("Session resume is already in progress");

        resumingSessionIds.add(sessionId);
        let rollback: (() => Promise<void>) | undefined;
        try {
            rollback = await recoveredSessionResumeHandler?.(session, owner);
            return await createSession({
                owner,
                type: session.type,
                label: session.label,
                cwd: session.cwd,
                agentOptions: session.agentOptions,
                flow: session.flow,
                cols,
                rows,
                resumeSession: session,
                onSessionExited: (_id, exitCode) => {
                    recoveredSessionExitHandler?.(session, owner, exitCode);
                },
            });
        } catch (error) {
            await rollback?.();
            throw error;
        } finally {
            resumingSessionIds.delete(sessionId);
        }
    }

    async function prepareForShutdown(): Promise<void> {
        // A move still writing refs would otherwise land a "live" ref in an
        // owner the interrupted-marking pass has already visited.
        acceptingMoves = false;
        await Promise.allSettled([...movesInFlight]);
        preservingSessionsForShutdown = true;
        await taskStore.markBootSessionsInterrupted(config.instanceId, config.bootId);
    }

    function setRecoveredSessionExitHandler(
        handler: (session: SessionRef, owner: SessionOwner, exitCode: number) => void,
    ): void {
        recoveredSessionExitHandler = handler;
    }

    function setRecoveredSessionResumeHandler(
        handler: (
            session: SessionRef,
            owner: SessionOwner,
        ) => Promise<(() => Promise<void>) | undefined>,
    ): void {
        recoveredSessionResumeHandler = handler;
    }

    function readSessionHistory(
        sessionId: string,
        fallbackOwnerId: string,
    ): Promise<{ data: string; lastSequence: number }> {
        return sessionQueue.run(sessionId, () => {
            const owner = currentOwnerOf(sessionId);
            return taskStore.getSessionHistory(
                owner ? ownerIdOf(owner) : fallbackOwnerId,
                sessionId,
            );
        });
    }

    function drainSessionOutput(): Promise<void> {
        return sessionQueue.drain();
    }

    /**
     * A client closing a session: drop its ref from the owner it has now, on
     * its queue so a move can't interleave, then kill the process. The exit
     * cleanup that follows finds nothing left to remove but the log.
     */
    async function closeClientSession(sessionId: string): Promise<void> {
        await sessionQueue.run(sessionId, () =>
            removeSessionFromOwner(sessionId, currentOwnerOf(sessionId)),
        );
        ptyManager.close(sessionId);
    }

    async function findOwnedSessionRef(
        owner: SessionOwner,
        sessionId: string,
    ): Promise<SessionRef | undefined> {
        const match = (session: SessionRef) => session.id === sessionId;
        if (owner.master) return taskStore.getMasterSessions().find(match);
        if (owner.taskId) return (await taskStore.getTask(owner.taskId))?.sessions.find(match);
        if (owner.projectId) {
            return (await taskStore.getProject(owner.projectId))?.sessions.find(match);
        }
        return undefined;
    }

    async function addOwnedSessionRef(owner: SessionOwner, ref: SessionRef): Promise<void> {
        if (owner.master) {
            // Master is never the source here (sameOwner was checked), so it can't list the ref.
            await taskStore.addMasterSession(ref);
        } else {
            await updateOwnerSessions(owner, (sessions) => [
                ...sessions.filter((session) => session.id !== ref.id),
                ref,
            ]);
        }
    }

    async function removeOwnedSessionRef(owner: SessionOwner, sessionId: string): Promise<void> {
        if (owner.master) {
            await taskStore.removeMasterSession(sessionId);
        } else {
            await updateOwnerSessions(owner, (sessions) =>
                sessions.filter((session) => session.id !== sessionId),
            );
        }
    }

    async function assertOwnerExists(owner: SessionOwner): Promise<void> {
        if (owner.taskId && !(await taskStore.getTask(owner.taskId))) {
            throw new Error("Task not found");
        }
        if (owner.projectId && !(await taskStore.getProject(owner.projectId))) {
            throw new Error("Project not found");
        }
    }

    /** Best-effort undo of a step a failed move already made. */
    async function undoMoveStep(step: () => Promise<void>): Promise<void> {
        await step().catch((error: unknown) => {
            console.error("[session] Failed to roll back a session move:", error);
        });
    }

    /** Runs on the session's queue: no output, history read, exit or discovery interleaves. */
    async function moveQueued(sessionId: string, destination: SessionOwner): Promise<SessionOwner> {
        const source = currentOwnerOf(sessionId);
        if (!source || !ptyManager.has(sessionId)) throw new Error("Session is not running");
        return taskStore.withOwnerLocks([ownerKey(source), ownerKey(destination)], async () => {
            const ref = await findOwnedSessionRef(source, sessionId);
            if (!ref) throw new Error("Session is not running");
            if (!isAgentType(ref.type)) throw new Error("Only agent sessions can be moved");
            if (ref.flow) throw new Error("Flow sessions cannot be moved");
            if (ref.remoteControl) throw new Error("The remote agent session cannot be moved");
            if (ref.instance !== config.instanceId) {
                throw new Error("Session belongs to another instance");
            }
            await assertOwnerExists(destination);
            if (sameOwner(source, destination)) throw new Error("Session is already there");

            // Order matters for boot repair (TaskStore.repairMovedSessions):
            // log first, then target, then source.
            const fromId = ownerIdOf(source);
            const toId = ownerIdOf(destination);
            await taskStore.moveSessionHistory(fromId, toId, sessionId);
            try {
                await addOwnedSessionRef(destination, ref);
                try {
                    await removeOwnedSessionRef(source, sessionId);
                } catch (error) {
                    await undoMoveStep(() => removeOwnedSessionRef(destination, sessionId));
                    throw error;
                }
            } catch (error) {
                await undoMoveStep(() => taskStore.moveSessionHistory(toId, fromId, sessionId));
                throw error;
            }
            owners.set(sessionId, destination);
            return source;
        });
    }

    /**
     * Re-home a live agent session: its ref, its output log and the owner the
     * lifecycle reads. The process and its cwd are untouched.
     */
    async function moveSession(sessionId: string, target: SessionOwner): Promise<void> {
        if (!acceptingMoves) throw new Error("Taskflow is shutting down");
        const destination = normalizeOwner(target);
        const move = sessionQueue.run(sessionId, () => moveQueued(sessionId, destination));
        movesInFlight.add(move);
        try {
            const source = await move;
            await broadcastOwner(source);
            await broadcastOwner(destination);
        } finally {
            movesInFlight.delete(move);
        }
    }

    /** Relabel a session wherever it is listed and tell every client. False when no owner lists it. */
    function renameSession(sessionId: string, label: string): Promise<boolean> {
        return sessionQueue.run(sessionId, async () => {
            const found = await findSession(sessionId);
            if (!found) return false;
            await patchOwnedSessionRef(found.owner, sessionId, { label });
            return true;
        });
    }

    async function getSessionOwner(sessionId: string): Promise<SessionOwner | null> {
        const owner = currentOwnerOf(sessionId);
        if (!owner) return null;
        if (!owner.taskId) return { ...owner };
        const task = await taskStore.getTask(owner.taskId);
        return task ? { taskId: task.id, projectId: task.projectId } : { taskId: owner.taskId };
    }

    return {
        createSession,
        removeSessionFromOwner,
        resumeSession,
        readSessionHistory,
        drainSessionOutput,
        closeClientSession,
        moveSession,
        renameSession,
        getSessionOwner,
        prepareForShutdown,
        setRecoveredSessionExitHandler,
        setRecoveredSessionResumeHandler,
    };
}

/** `C:\Windows\System32\cmd.exe` → `cmd`, `/bin/zsh` → `zsh`. */
function shellName(shellPath: string): string {
    const file = shellPath.split(/[/\\]/).pop() ?? shellPath;
    return file.replace(/\.exe$/i, "").toLowerCase();
}

export { createSessionLifecycle };
export type { CreateSessionOpts, SessionOwner, SessionLifecycleDeps };
