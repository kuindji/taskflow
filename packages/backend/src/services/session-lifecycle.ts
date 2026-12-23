import { ForbiddenError } from "./errors";
import type { HtmlRenderService } from "./html-render/html-render-service";
import {
    MSG,
    backendHttpOrigin,
    isAccountAgentType,
    isAgentType,
    pickSdkContextUsage,
    supportsSdkMode,
} from "@taskflow/shared";
import type {
    AgentLaunchOptions,
    AgentType,
    AppSettings,
    SdkAgentType,
    SdkSessionConfig,
    SdkStreamEvent,
    SdkUsageTotals,
    SessionMode,
    SessionOwnerRef,
    SessionRef,
    SessionStatus,
    WsEvent,
} from "@taskflow/shared";
import type { BroadcastOptions } from "../ws/terminal-broadcaster";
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
import {
    filterMasterSessions,
    filterProjectSessions,
    filterTaskSessions,
    registerSessionVisibilityGate,
} from "./instance-filter";
import { normalizePiLaunchOptions } from "./pi-options";
import { normalizeCodexLaunchOptions } from "./codex-options";
import type { fetchCodexModels, fetchPiModels } from "./runtime-detector";
import { normalizeClaudeLaunchOptions } from "./claude-options";
import { KIMI_LOCAL_BUILTIN_COMMANDS, parseKimiSlashCommand } from "./sdk/acp-protocol";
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
import { buildShellPath } from "./shell-path";
import type { ClientContext } from "../ws/router";
import type { MediaAudience } from "./media/media-access";
import { SdkSessionLiveError, type SdkSessionManager } from "./sdk/sdk-session-manager";
import type {
    SdkDriverHandle,
    SdkMediaSink,
    SdkResumedProposedPlan,
    SdkTranscriptSource,
} from "./sdk/types";
import { DISABLED_MEDIA_SINK } from "./media/tool-images";

type SessionOwner = SessionOwnerRef;

interface InFlightLaunch {
    sessionId: string;
    ownerKey: string;
    extraOwnerKeys?: string[];
    cancelled: boolean;
    cancel: () => void;
    onCancel?: (listener: () => void) => () => void;
    done: Promise<void>;
    resolveDone: () => void;
    settledSessionId?: string;
    teardownError?: Error;
}

function taskAncestorFenceKeys(task: { parentId?: string | null; projectId: string }): string[] {
    const keys: string[] = [];
    if (task.parentId) keys.push(ownerKey({ taskId: task.parentId }));
    keys.push(ownerKey({ projectId: task.projectId }));
    return keys;
}

interface CreateSessionOpts {
    owner: SessionOwner;
    type: "claude" | "codex" | "opencode" | "pi" | "kimi" | "antigravity" | "shell" | "editor";
    mode?: SessionMode;
    /**
     * Interactive desktop launches only (WS `SESSION_CREATE`): an omitted `mode`
     * takes `settings.general.defaultSessionMode`. Everyone else stays CLI.
     */
    useDefaultSessionMode?: boolean;
    label?: string;
    prompt?: string;
    systemPrompt?: string;
    shell?: string;
    cwd?: string;
    editorId?: string;
    filePath?: string;
    line?: number;
    agentOptions?: AgentLaunchOptions;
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
    /** Existing durable session record being attached to a new PTY or SDK driver. */
    resumeSession?: SessionRef;
    /** WebSocket caller context (used for mobile pairing & ownership enforcement). */
    callerCtx?: ClientContext;
    /** The SDK session that asked for this one; the new session inherits its phones. */
    startedBySessionId?: string;
    /** How long the agent may take to start, instead of the driver's own limit. */
    startTimeoutMs?: number;
    /** Internal pre-registered launch handle from Phase 1 of `resumeSession`. */
    _preRegisteredLaunch?: InFlightLaunch;
}

function isAutonomousAgent(opts: AgentLaunchOptions | undefined, type: string): boolean {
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
    sdkSessionManager?: SdkSessionManager;
    taskStore: TaskStore;
    settingsStore: SettingsStore;
    broadcast: (event: WsEvent, opts?: BroadcastOptions) => void;
    getPort: () => number;
    detectedEditors: import("@taskflow/shared").EditorInfo[];
    trayStateTracker: TrayStateTracker;
    sessionQueue?: KeyedQueue;
    isMobileSessionActive?: (mobileSessionId: string) => boolean;
    /** The tool-image store a driver writes to; none when absent. */
    htmlRenderService?: HtmlRenderService;
    mediaSinkFor?: (sessionId: string) => SdkMediaSink;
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

/** Merge persisted session IDs and any session IDs produced by settled in-flight launches. */
function collectDrainSessionIds(
    persistedIds: Iterable<string>,
    handles: Iterable<{ sessionId: string; settledSessionId?: string }>,
): string[] {
    const merged = new Set<string>(persistedIds);
    for (const handle of handles) {
        if (handle.settledSessionId) merged.add(handle.settledSessionId);
        if (handle.sessionId) merged.add(handle.sessionId);
    }
    return [...merged];
}

function extractLastSdkSessionConfig(records: readonly string[]): SdkSessionConfig | undefined {
    let merged: SdkSessionConfig | undefined;
    for (const line of records) {
        try {
            const parsed = JSON.parse(line) as {
                event?: {
                    type?: unknown;
                    config?: unknown;
                };
            };
            const event = parsed?.event;
            if (
                event?.type === "session.config" &&
                typeof event.config === "object" &&
                event.config !== null &&
                !Array.isArray(event.config)
            ) {
                const cfg = event.config as SdkSessionConfig;
                const next: SdkSessionConfig = {
                    ...merged,
                    ...cfg,
                    ...(merged?.options || cfg.options
                        ? {
                              options: {
                                  ...(merged?.options ?? {}),
                                  ...(cfg.options ?? {}),
                              },
                          }
                        : {}),
                };
                if (next.model === "") delete next.model;
                // Preserve `effort: ""` as an explicit clear sentinel so resuming an ACP session
                // does not fall back to the original launch `effort` after the user reset it.
                if (next.permissionMode === "") delete next.permissionMode;
                if (next.approvalPolicy === "") delete next.approvalPolicy;
                if (next.sandbox === "") delete next.sandbox;
                if (next.options) {
                    if (next.options.taskflowDefaultModel === "") {
                        delete next.options.taskflowDefaultModel;
                    }
                    if (next.options.taskflowDefaultEffort === "") {
                        delete next.options.taskflowDefaultEffort;
                    }
                    if (Object.keys(next.options).length === 0) {
                        delete next.options;
                    }
                }
                merged = next;
            }
        } catch {
            // Ignore malformed lines; corrupt trailing lines are repaired by the store.
        }
    }
    return merged;
}

function addUsageTotals(base: SdkUsageTotals | undefined, delta: SdkUsageTotals): SdkUsageTotals {
    const sumOpt = (a: number | undefined, b: number | undefined): number | undefined =>
        a !== undefined || b !== undefined ? (a ?? 0) + (b ?? 0) : undefined;
    const inputTokens = sumOpt(base?.inputTokens, delta.inputTokens);
    const outputTokens = sumOpt(base?.outputTokens, delta.outputTokens);
    const cacheReadTokens = sumOpt(base?.cacheReadTokens, delta.cacheReadTokens);
    const cacheWriteTokens = sumOpt(base?.cacheWriteTokens, delta.cacheWriteTokens);
    const totalCostUsd = sumOpt(base?.totalCostUsd, delta.totalCostUsd);
    return {
        ...base,
        ...delta,
        ...(inputTokens !== undefined ? { inputTokens } : {}),
        ...(outputTokens !== undefined ? { outputTokens } : {}),
        ...(cacheReadTokens !== undefined ? { cacheReadTokens } : {}),
        ...(cacheWriteTokens !== undefined ? { cacheWriteTokens } : {}),
        ...(totalCostUsd !== undefined ? { totalCostUsd } : {}),
    };
}

function extractLastSdkSessionUsage(records: readonly string[]): SdkUsageTotals | undefined {
    const activeTurnIds = new Set<string>();
    let settledSessionUsage: SdkUsageTotals | undefined;
    let liveSessionUsage: SdkUsageTotals | undefined;
    let pendingTurnUsage: SdkUsageTotals | undefined;

    for (const line of records) {
        try {
            const parsed = JSON.parse(line) as {
                event?: {
                    type?: unknown;
                    turnId?: unknown;
                    usage?: unknown;
                };
            };
            const event = parsed?.event;
            if (!event) continue;

            if (event.type === "turn.started" && typeof event.turnId === "string") {
                if (activeTurnIds.size > 0) {
                    // An SDK session runs one active turn at a time; a new `turn.started` while an
                    // older turn lacks `turn.completed` means the earlier turn ended on a crash.
                    if (liveSessionUsage !== undefined) {
                        settledSessionUsage = { ...settledSessionUsage, ...liveSessionUsage };
                        pendingTurnUsage = undefined;
                        liveSessionUsage = undefined;
                    }
                    activeTurnIds.clear();
                }
                activeTurnIds.add(event.turnId);
                continue;
            }

            const usage =
                typeof event.usage === "object" &&
                event.usage !== null &&
                !Array.isArray(event.usage)
                    ? (event.usage as SdkUsageTotals)
                    : undefined;

            if (event.type === "session.usage" && usage) {
                if (activeTurnIds.size > 0) {
                    // Live mid-turn `session.usage` snapshots already include the active turn's
                    // streamed usage; keep them separate from settled post-turn checkpoints so a
                    // crash between `turn.completed` and the final `session.usage` never double-counts.
                    liveSessionUsage = { ...liveSessionUsage, ...usage };
                } else {
                    settledSessionUsage = { ...settledSessionUsage, ...usage };
                    pendingTurnUsage = undefined;
                    liveSessionUsage = undefined;
                }
            } else if (event.type === "turn.completed") {
                if (typeof event.turnId === "string") {
                    activeTurnIds.delete(event.turnId);
                }
                if (usage) {
                    if (liveSessionUsage !== undefined) {
                        // Per-turn usage reports neither the context size nor, always, the cost.
                        settledSessionUsage = {
                            ...settledSessionUsage,
                            ...pickSdkContextUsage(liveSessionUsage),
                            ...(usage.totalCostUsd === undefined &&
                            liveSessionUsage.totalCostUsd !== undefined
                                ? { totalCostUsd: liveSessionUsage.totalCostUsd }
                                : {}),
                        };
                    }
                    pendingTurnUsage = addUsageTotals(pendingTurnUsage, usage);
                    liveSessionUsage = undefined;
                } else if (liveSessionUsage !== undefined) {
                    settledSessionUsage = { ...settledSessionUsage, ...liveSessionUsage };
                    liveSessionUsage = undefined;
                }
            }
        } catch {
            // Ignore malformed lines; corrupt trailing lines are repaired by the store.
        }
    }

    const reconciledSettled =
        pendingTurnUsage !== undefined
            ? settledSessionUsage !== undefined
                ? addUsageTotals(settledSessionUsage, pendingTurnUsage)
                : pendingTurnUsage
            : settledSessionUsage;

    if (activeTurnIds.size > 0 && liveSessionUsage !== undefined) {
        return { ...reconciledSettled, ...liveSessionUsage };
    }
    return reconciledSettled;
}

function extractOpenSdkProposedPlans(records: readonly string[]): SdkResumedProposedPlan[] {
    const openByPlanId = new Map<string, SdkResumedProposedPlan>();
    const planIdByItemId = new Map<string, string>();

    for (const line of records) {
        try {
            const parsed = JSON.parse(line) as {
                event?: {
                    type?: unknown;
                    itemId?: unknown;
                    field?: unknown;
                    delta?: unknown;
                    item?: {
                        id?: unknown;
                        turnId?: unknown;
                        createdAt?: unknown;
                        kind?: unknown;
                        markdown?: unknown;
                        status?: unknown;
                        items?: unknown;
                    };
                };
            };
            const event = parsed?.event;
            if (!event) continue;

            if (
                event.type === "item.upsert" &&
                (event.item?.kind === "proposed_plan" || event.item?.kind === "todo_list")
            ) {
                const itemId = typeof event.item.id === "string" ? event.item.id : undefined;
                const turnId =
                    typeof event.item.turnId === "string" ? event.item.turnId : undefined;
                const createdAt =
                    typeof event.item.createdAt === "string" ? event.item.createdAt : undefined;
                if (!itemId || !turnId || !createdAt) continue;
                const prefix = `${turnId}:plan:`;
                if (!itemId.startsWith(prefix)) continue;
                const planId = itemId.slice(prefix.length);
                if (planId.length === 0) continue;

                if (event.item.kind === "proposed_plan") {
                    const markdown =
                        typeof event.item.markdown === "string" ? event.item.markdown : undefined;
                    const status =
                        typeof event.item.status === "string" ? event.item.status : undefined;
                    if (markdown === undefined) continue;
                    if (status === "proposed") {
                        openByPlanId.set(planId, {
                            kind: "proposed_plan",
                            planId,
                            itemId,
                            turnId,
                            createdAt,
                            markdown,
                        });
                        planIdByItemId.set(itemId, planId);
                    } else if (openByPlanId.get(planId)?.itemId === itemId) {
                        openByPlanId.delete(planId);
                    }
                } else if (planId !== "legacy") {
                    const entries = Array.isArray(event.item.items) ? event.item.items : [];
                    if (entries.length > 0) {
                        openByPlanId.set(planId, {
                            kind: "todo_list",
                            planId,
                            itemId,
                            turnId,
                            createdAt,
                        });
                        planIdByItemId.set(itemId, planId);
                    } else if (openByPlanId.get(planId)?.itemId === itemId) {
                        openByPlanId.delete(planId);
                    }
                }
            } else if (
                event.type === "item.delta" &&
                event.field === "markdown" &&
                typeof event.itemId === "string" &&
                typeof event.delta === "string"
            ) {
                const planId = planIdByItemId.get(event.itemId);
                if (!planId) continue;
                const entry = openByPlanId.get(planId);
                if (entry && entry.kind !== "todo_list" && entry.itemId === event.itemId) {
                    entry.markdown += event.delta;
                }
            }
        } catch {
            // Ignore malformed lines; corrupt trailing lines are repaired by the store.
        }
    }

    return [...openByPlanId.values()];
}

function hasPriorNonSlashUserPrompt(records: readonly string[]): boolean {
    const userPromptByTurn = new Map<string, string>();
    const agentEvidenceTurnIds = new Set<string>();
    const turnStatusById = new Map<string, string>();
    const unknownCommandTurnIds = new Set<string>();
    let explicitContextDelivered: boolean | undefined;

    for (const line of records) {
        try {
            const parsed = JSON.parse(line) as {
                event?: {
                    type?: unknown;
                    turnId?: unknown;
                    status?: unknown;
                    config?: { options?: { taskflowContextDelivered?: unknown } };
                    item?: { kind?: unknown; text?: unknown; turnId?: unknown };
                };
            };
            const event = parsed?.event;
            if (!event) continue;

            if (
                event.type === "session.config" &&
                typeof event.config?.options?.taskflowContextDelivered === "boolean"
            ) {
                explicitContextDelivered = event.config.options.taskflowContextDelivered;
            } else if (event.type === "item.upsert" && event.item) {
                const itemTurnId =
                    typeof event.item.turnId === "string" ? event.item.turnId : undefined;
                if (event.item.kind === "user_message" && typeof event.item.text === "string") {
                    if (event.item.text.trim().length > 0 && itemTurnId) {
                        userPromptByTurn.set(itemTurnId, event.item.text);
                    }
                } else if (
                    itemTurnId &&
                    event.item.kind !== "error" &&
                    typeof event.item.kind === "string"
                ) {
                    if (
                        event.item.kind === "assistant_message" &&
                        typeof event.item.text === "string" &&
                        event.item.text.startsWith("Unknown ACP command: /")
                    ) {
                        unknownCommandTurnIds.add(itemTurnId);
                    } else {
                        agentEvidenceTurnIds.add(itemTurnId);
                    }
                }
            } else if (
                event.type === "turn.completed" &&
                typeof event.turnId === "string" &&
                typeof event.status === "string"
            ) {
                turnStatusById.set(event.turnId, event.status);
            }
        } catch {
            // Ignore malformed lines; corrupt trailing lines are repaired by the store.
        }
    }

    if (explicitContextDelivered !== undefined) {
        return explicitContextDelivered;
    }

    for (const [turnId, userText] of userPromptByTurn.entries()) {
        if (unknownCommandTurnIds.has(turnId)) {
            continue;
        }
        const status = turnStatusById.get(turnId);
        // Match AcpDriver's live completion rule: failed turns never count as having delivered
        // `<taskflow-context>`, even if reasoning or partial items streamed before failure.
        const accepted =
            status === "completed" ||
            ((status === "interrupted" || status === undefined) &&
                agentEvidenceTurnIds.has(turnId));
        if (!accepted) {
            continue;
        }
        // Use the exact same Kimi slash command parser as dispatch so `/ help` (space after `/`)
        // is recognized as a local built-in command rather than a model prompt.
        const parsedKimiCmd = parseKimiSlashCommand(userText);
        if (!parsedKimiCmd) {
            return true;
        }
        // Installed Kimi skill commands (e.g. `/deploy`, `/skill:deploy`) start a real model turn
        // with `<taskflow-context>` in args, unlike Kimi's 6 local built-in commands.
        if (!KIMI_LOCAL_BUILTIN_COMMANDS.has(parsedKimiCmd.commandName)) {
            return true;
        }
    }
    return false;
}

function hasPriorSdkTurns(records: readonly string[]): boolean {
    for (const line of records) {
        try {
            const parsed = JSON.parse(line) as {
                event?: {
                    type?: unknown;
                    turnId?: unknown;
                    item?: { turnId?: unknown };
                };
            };
            const event = parsed?.event;
            const eventType = event?.type;
            if (eventType === "turn.started" || eventType === "turn.completed") {
                return true;
            }
            if (eventType === "item.upsert") {
                const itemTurnId = event?.item?.turnId;
                if (
                    typeof itemTurnId === "string" &&
                    itemTurnId.length > 0 &&
                    itemTurnId !== "session"
                ) {
                    return true;
                }
            }
            if (eventType === "item.delta") {
                const deltaTurnId = event?.turnId;
                if (
                    typeof deltaTurnId === "string" &&
                    deltaTurnId.length > 0 &&
                    deltaTurnId !== "session"
                ) {
                    return true;
                }
            }
        } catch {
            // Ignore malformed line; replay parser handles corruption separately.
        }
    }
    return false;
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
    let sdkSessionManager: SdkSessionManager | undefined = deps.sdkSessionManager;
    const nativeSessionDiscovery = deps.nativeSessionDiscovery ?? {
        acquire: acquireNativeSessionLaunchLock,
        capture: captureNativeSessionIds,
        discover: discoverNativeSessionId,
    };
    let preservingSessionsForShutdown = false;
    let acceptingLaunches = true;
    let launchFence = false;
    let acceptingMoves = true;
    const movesInFlight = new Set<Promise<SessionOwner>>();
    let recoveredSessionExitHandler:
        ((session: SessionRef, owner: SessionOwner, exitCode: number) => void) | undefined;
    let recoveredSessionResumeHandler:
        | ((session: SessionRef, owner: SessionOwner) => Promise<(() => Promise<void>) | undefined>)
        | undefined;
    const resumingSessionIds = new Set<string>();

    // Live published owners & synchronous startup owner reservations.
    const owners = new Map<string, SessionOwner>();
    const startingOwners = new Map<string, SessionOwner>();
    /**
     * The agent of every session that started here. A scheduled session is in neither
     * owner map while it runs, so entries go when `countLiveSessionsByAgent` finds them over.
     */
    const startedAgents = new Map<string, AgentType>();
    const sessionQueue = deps.sessionQueue ?? new KeyedQueue();

    // Owner removal fence (ref-counted so overlapping drains never drop early) & in-flight launches.
    const removingOwners = new Map<string, number>();
    const startingByOwner = new Map<string, Set<InFlightLaunch>>();
    const inFlightBySession = new Map<string, InFlightLaunch>();
    // Retain failed startup teardowns for managesProcessTree drivers so subsequent
    // closeClientSession / owner removal attempts surface the failure (or retry close)
    // instead of deleting saved SessionRef and `.sdk.jsonl` history before teardown completes.
    const failedStartupTeardowns = new Map<
        string,
        {
            error: Error;
            retry?: () => Promise<void>;
            waitForPendingSignals?: () => Promise<void>;
            hasPendingSignals?: () => boolean;
            ownerKeys: string[];
        }
    >();

    /**
     * While on, a launch that isn't published yet fails its checks as in a shutdown. A chat
     * that is already running isn't affected.
     */
    function setLaunchFence(on: boolean): void {
        launchFence = on;
    }

    function launchesRefused(): boolean {
        return launchFence || !acceptingLaunches;
    }

    /** Refuses a launch before it has done anything. */
    function assertLaunchesAccepted(): void {
        if (!acceptingLaunches) throw new Error("Taskflow is shutting down");
        if (launchFence) throw new Error("Taskflow is restarting. Try again in a moment.");
    }

    function isShutdownSignaling(): boolean {
        if (sdkSessionManager?.hasPendingSignals()) return true;
        for (const entry of failedStartupTeardowns.values()) {
            if (entry.hasPendingSignals?.()) return true;
        }
        return false;
    }

    async function recheckUnresolvedStartupTeardowns(): Promise<number> {
        if (failedStartupTeardowns.size === 0) return 0;
        const ids = [...failedStartupTeardowns.keys()];
        await Promise.allSettled(ids.map((id) => assertNoFailedStartupTeardown(id)));
        return failedStartupTeardowns.size;
    }

    async function assertNoFailedStartupTeardown(sessionId: string): Promise<void> {
        const entry = failedStartupTeardowns.get(sessionId);
        if (!entry) return;
        if (entry.retry) {
            try {
                await entry.retry();
                failedStartupTeardowns.delete(sessionId);
                return;
            } catch (retryErr) {
                const nextError =
                    retryErr instanceof Error ? retryErr : new Error(String(retryErr));
                failedStartupTeardowns.set(sessionId, {
                    error: nextError,
                    retry: entry.retry,
                    ...(entry.waitForPendingSignals
                        ? { waitForPendingSignals: entry.waitForPendingSignals }
                        : {}),
                    ...(entry.hasPendingSignals
                        ? { hasPendingSignals: entry.hasPendingSignals }
                        : {}),
                    ownerKeys: entry.ownerKeys,
                });
                throw nextError;
            }
        }
        throw entry.error;
    }

    // Authoritative generation-scoped publication gate for SDK live refs.
    const publishedLiveGenerations = new Map<string, { generation: string; ownerKey: string }>();
    const priorInterruptedRefs = new Map<string, { ref: SessionRef; ownerKey: string }>();
    const exitingMobileEligibleSessionIds = new Set<string>();

    function isPublishedGeneration(sessionId: string, generation: string): boolean {
        const entry = publishedLiveGenerations.get(sessionId);
        return Boolean(entry && entry.generation === generation);
    }

    registerSessionVisibilityGate({
        instanceId: config.instanceId,
        bootId: config.bootId,
        isPublishedLiveGeneration(sessionId, generation, key) {
            const entry = publishedLiveGenerations.get(sessionId);
            return Boolean(
                entry &&
                generation !== undefined &&
                entry.generation === generation &&
                entry.ownerKey === key,
            );
        },
        getPriorInterruptedRef(sessionId, key) {
            const published = publishedLiveGenerations.get(sessionId);
            if (published && published.ownerKey === key) return undefined;
            const prior = priorInterruptedRefs.get(sessionId);
            return prior && prior.ownerKey === key ? prior.ref : undefined;
        },
    });

    function setSdkSessionManager(manager: SdkSessionManager): void {
        sdkSessionManager = manager;
    }

    function isOwnerRemoving(key: string): boolean {
        return (removingOwners.get(key) ?? 0) > 0;
    }

    function addOwnerFence(keys: string[]): void {
        for (const key of keys) {
            removingOwners.set(key, (removingOwners.get(key) ?? 0) + 1);
        }
    }

    function releaseOwnerFence(keys: string[]): void {
        for (const key of keys) {
            const next = (removingOwners.get(key) ?? 1) - 1;
            if (next <= 0) removingOwners.delete(key);
            else removingOwners.set(key, next);
        }
    }

    function createInFlightLaunch(
        sessionId: string,
        key: string,
        extraOwnerKeys?: string[],
    ): InFlightLaunch {
        let resolveDone!: () => void;
        const done = new Promise<void>((resolve) => {
            resolveDone = resolve;
        });
        const cancelListeners = new Set<() => void>();
        const handle: InFlightLaunch = {
            sessionId,
            ownerKey: key,
            extraOwnerKeys,
            cancelled: false,
            cancel() {
                if (handle.cancelled) return;
                handle.cancelled = true;
                for (const listener of [...cancelListeners]) {
                    try {
                        listener();
                    } catch {
                        // Best-effort cancellation hook
                    }
                }
                cancelListeners.clear();
            },
            onCancel(listener: () => void) {
                if (handle.cancelled) {
                    listener();
                    return () => {};
                }
                cancelListeners.add(listener);
                return () => {
                    cancelListeners.delete(listener);
                };
            },
            done,
            resolveDone,
        };
        return handle;
    }

    function launchOwnerKeys(handle: InFlightLaunch): string[] {
        return handle.extraOwnerKeys?.length
            ? [handle.ownerKey, ...handle.extraOwnerKeys]
            : [handle.ownerKey];
    }

    function registerInFlightLaunch(handle: InFlightLaunch): void {
        inFlightBySession.set(handle.sessionId, handle);
        for (const key of launchOwnerKeys(handle)) {
            let set = startingByOwner.get(key);
            if (!set) {
                set = new Set();
                startingByOwner.set(key, set);
            }
            set.add(handle);
        }
    }

    function unregisterInFlightLaunch(handle: InFlightLaunch): void {
        if (inFlightBySession.get(handle.sessionId) === handle) {
            inFlightBySession.delete(handle.sessionId);
        }
        for (const key of launchOwnerKeys(handle)) {
            const set = startingByOwner.get(key);
            if (set) {
                set.delete(handle);
                if (set.size === 0) startingByOwner.delete(key);
            }
        }
        handle.resolveDone();
    }

    function isMobilePairingActive(mobileSessionId: string | undefined): boolean {
        if (!mobileSessionId) return false;
        return deps.isMobileSessionActive ? deps.isMobileSessionActive(mobileSessionId) : true;
    }

    async function isOwnerActiveForMobile(owner: SessionOwner): Promise<boolean> {
        if (owner.master) return false;
        if (owner.taskId) {
            const task = await taskStore.getTask(owner.taskId);
            return Boolean(task && task.status === "active");
        }
        if (owner.projectId) {
            const project = await taskStore.getProject(owner.projectId);
            return Boolean(project);
        }
        return false;
    }

    function currentOwnerOf(sessionId: string): SessionOwner | undefined {
        return owners.get(sessionId);
    }

    /** Purely synchronous lookup reading live `owners` first, then startup reservations. */
    function getLiveOrStartingOwner(sessionId: string): SessionOwner | null {
        const owner = owners.get(sessionId) ?? startingOwners.get(sessionId);
        return owner ? { ...owner } : null;
    }

    /** Every session that runs or starts here, idle, scheduled and Master ones included. */
    function countLiveSessionsByAgent(): Partial<Record<AgentType, number>> {
        const counts: Partial<Record<AgentType, number>> = {};
        for (const [sessionId, type] of startedAgents) {
            const isLive =
                getLiveOrStartingOwner(sessionId) !== null ||
                ptyManager.has(sessionId) ||
                sdkSessionManager?.has(sessionId);
            if (isLive) counts[type] = (counts[type] ?? 0) + 1;
            else startedAgents.delete(sessionId);
        }
        return counts;
    }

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

    async function broadcastOwner(owner: SessionOwner): Promise<void> {
        if (owner.master) {
            broadcast({
                type: MSG.MASTER_SESSIONS_LIST,
                payload: {
                    sessions: filterMasterSessions(
                        taskStore.getMasterSessions(),
                        config.instanceId,
                    ),
                },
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
            await broadcastOwner({ master: true });
        }
    }

    function resolveEffectiveMode(
        opts: CreateSessionOpts,
        settings: AppSettings | null,
    ): SessionMode {
        if (opts.resumeSession) {
            const resumedMode: SessionMode = opts.resumeSession.mode ?? "cli";
            if (opts.mode && opts.mode !== resumedMode) {
                throw new Error(`Cannot resume ${resumedMode} session in ${opts.mode} mode`);
            }
            return resumedMode;
        }

        const forcedCli =
            opts.type === "shell" ||
            opts.type === "editor" ||
            Boolean(opts.flow) ||
            Boolean(opts.remoteControl) ||
            Boolean(opts.internal);
        if (forcedCli) {
            if (opts.mode === "sdk") {
                throw new Error(`SDK mode is not supported for ${opts.type} sessions`);
            }
            return "cli";
        }

        if (opts.mode === "sdk") {
            if (!supportsSdkMode(opts.type)) {
                throw new Error(`SDK mode is not supported for agent type: ${opts.type}`);
            }
            return "sdk";
        }
        if (opts.mode === "cli") {
            return "cli";
        }

        if (
            !opts.useDefaultSessionMode ||
            !settings ||
            settings.general.defaultSessionMode !== "sdk" ||
            !supportsSdkMode(opts.type)
        ) {
            return "cli";
        }
        // Antigravity Remote Control exists only in the CLI; ACP rejects it.
        const effectiveOptions = mergeAgentOptions(
            settingsToAgentOptions(opts.type, settings),
            opts.agentOptions,
        );
        if (effectiveOptions.type === "antigravity" && effectiveOptions.remoteControl) {
            return "cli";
        }
        return "sdk";
    }

    /** The phones a launch acts for: the one that asked, or those of the SDK session that did. */
    function phonesBehind(
        callerCtx: ClientContext | undefined,
        startedBySessionId: string | undefined,
    ): string[] {
        if (callerCtx?.principal === "mobile" && callerCtx.mobileSessionId) {
            return [callerCtx.mobileSessionId];
        }
        return startedBySessionId
            ? (sdkSessionManager?.getLinkedPhones(startedBySessionId) ?? [])
            : [];
    }

    async function createSessionWithMeta(
        opts: CreateSessionOpts,
    ): Promise<{ sessionId: string; mode: SessionMode }> {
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
            callerCtx,
        } = opts;
        const { taskId, projectId, master } = owner;
        // Read before the first await: the starting session may close meanwhile, and its
        // phones go with it.
        const mobileSessionIds = phonesBehind(callerCtx, opts.startedBySessionId);
        const arePhonesPaired = () => mobileSessionIds.every((id) => isMobilePairingActive(id));

        assertLaunchesAccepted();
        if ((taskId ? 1 : 0) + (projectId ? 1 : 0) + (master ? 1 : 0) !== 1) {
            throw new Error("Exactly one of taskId, projectId, or master is required");
        }

        const sessionId = opts.resumeSession?.id ?? crypto.randomUUID();
        const spawnOwner: SessionOwner = normalizeOwner(
            master ? { master: true } : taskId ? { taskId } : { projectId },
        );
        const targetOwnerKey = ownerKey(spawnOwner);
        // For task-owned launches, also fence on the parent task (for subtasks) and
        // containing project so a task or subtask created while removal is draining
        // cannot start an orphaned session.
        const initialTask = taskId ? await taskStore.getTask(taskId) : null;
        if (taskId && !initialTask) {
            throw new Error(`Task not found: ${taskId}`);
        }
        const extraFenceKeys = initialTask ? taskAncestorFenceKeys(initialTask) : [];
        const fenceKeys = [targetOwnerKey, ...extraFenceKeys];
        const isAnyTargetRemoving = (): boolean => fenceKeys.some((k) => isOwnerRemoving(k));

        // Check the removal fence before waiting on TaskStore owner locks so a
        // flow holding its own runner lock fails immediately instead of deadlocking.
        if (isAnyTargetRemoving()) {
            throw new Error("Owner is being removed");
        }

        // Register in-flight launch under owner fence before async spawn unless
        // Phase 1 of `resumeSession` already registered it.
        let inFlight: InFlightLaunch;
        let ownsInFlightRegistration = !opts._preRegisteredLaunch;
        if (opts._preRegisteredLaunch) {
            inFlight = opts._preRegisteredLaunch;
        } else {
            inFlight = createInFlightLaunch(
                sessionId,
                targetOwnerKey,
                extraFenceKeys.length > 0 ? extraFenceKeys : undefined,
            );
            await taskStore.withOwnerLocks(fenceKeys, async () => {
                assertLaunchesAccepted();
                if (isAnyTargetRemoving()) {
                    throw new Error("Owner is being removed");
                }
                registerInFlightLaunch(inFlight);
                startingOwners.set(sessionId, spawnOwner);
                if (isAgentType(type)) startedAgents.set(sessionId, type);
            });
        }

        let effectiveMode: SessionMode = "cli";
        let sdkLaunchRegistered = false;

        try {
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
                    (task?.worktree.enabled && task.worktree.path
                        ? task.worktree.path
                        : project.path);
            }

            const settings =
                type !== "editor" && type !== "shell" ? await settingsStore.get() : null;
            effectiveMode = resolveEffectiveMode(opts, settings);

            // Enforce the four explicit worktree states (spec §1).
            if (task && task.worktree.enabled && !task.worktree.path) {
                if (task.worktree.setupError) {
                    // Failed state: reject ALL agent launches (both CLI and SDK).
                    // Non-agent sessions (`shell`, `editor`) remain available for inspection/recovery.
                    if (isAgentType(type)) {
                        throw new Error(task.worktree.setupError);
                    }
                } else if (effectiveMode === "sdk") {
                    // Pending state: reject SDK launch until worktree is ready.
                    throw new Error("Task worktree is still being prepared");
                }
            }

            if (callerCtx?.principal === "mobile" || mobileSessionIds.length > 0) {
                if (mobileSessionIds.length === 0 || !arePhonesPaired()) {
                    throw new Error("Mobile session has been revoked");
                }
                if (
                    callerCtx?.principal === "mobile" &&
                    !(await isOwnerActiveForMobile(spawnOwner))
                ) {
                    throw new Error("Owner is not accessible from mobile");
                }
            }

            // Build effective agent options, account env, and system prompt.
            let effectiveSystemPrompt = systemPrompt;
            let effectiveAgentOptions: AgentLaunchOptions | undefined;
            let accountHomeDir: string | undefined;
            let accountName: string | null = null;
            let accountSpawnEnv: Record<string, string> = {};
            let command = "";
            const args: string[] = [];
            let specEnv: Record<string, string> | undefined;
            let specInitialInput: string | undefined;
            let shellSystemPrompt: string | undefined;

            const newNativeSessionId = opts.resumeSession
                ? undefined
                : type === "claude"
                  ? sessionId
                  : type === "pi"
                    ? newPiSessionPath(cwd)
                    : undefined;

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
                let resolvedAgentOptions =
                    type === "claude" ? normalizeClaudeLaunchOptions(agentOptions) : agentOptions;
                if (type !== "shell") {
                    if (!isAgentType(type)) {
                        throw new Error(`Unsupported agent type: ${String(type)}`);
                    }
                    const currentSettings = settings ?? (await settingsStore.get());
                    let explicitAgentOptions: AgentLaunchOptions | undefined;
                    if (opts.resumeSession?.agentOptions) {
                        // Resume restores saved effective agentOptions verbatim without
                        // re-merging newer settingsToAgentOptions defaults over omitted fields,
                        // while still running provider normalization (e.g. Pi xhigh).
                        resolvedAgentOptions =
                            type === "claude"
                                ? normalizeClaudeLaunchOptions(opts.resumeSession.agentOptions)
                                : opts.resumeSession.agentOptions;
                        explicitAgentOptions =
                            resolvedAgentOptions?.type === type ? resolvedAgentOptions : undefined;
                    } else {
                        const defaultAgentOptions = settingsToAgentOptions(type, currentSettings);
                        explicitAgentOptions =
                            resolvedAgentOptions?.type === type ? resolvedAgentOptions : undefined;
                        resolvedAgentOptions = mergeAgentOptions(
                            defaultAgentOptions,
                            explicitAgentOptions,
                        );
                    }
                    if (resolvedAgentOptions?.type === "pi") {
                        resolvedAgentOptions = await normalizePiLaunchOptions(
                            resolvedAgentOptions,
                            {
                                env: headlessAgentEnv(
                                    "pi",
                                    resolvedAgentOptions,
                                    currentSettings,
                                    project,
                                ),
                                cwd,
                            },
                            deps.discoverPiModels,
                        );
                    } else if (!opts.resumeSession && resolvedAgentOptions?.type === "codex") {
                        resolvedAgentOptions = await normalizeCodexLaunchOptions(
                            resolvedAgentOptions,
                            explicitAgentOptions?.type === "codex"
                                ? explicitAgentOptions
                                : undefined,
                            () =>
                                headlessAgentEnv(
                                    "codex",
                                    resolvedAgentOptions,
                                    currentSettings,
                                    project,
                                ),
                            deps.discoverCodexModels,
                        );
                    }
                    effectiveAgentOptions = resolvedAgentOptions;
                    if (isAccountAgentType(type)) {
                        if (opts.resumeSession) {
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
                                currentSettings,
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
                    const basePrompt = buildSystemPrompt(!task, !!flow);
                    shellSystemPrompt = effectiveSystemPrompt
                        ? `${basePrompt}\n\n${effectiveSystemPrompt}`
                        : basePrompt;
                } else if (effectiveMode === "cli") {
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
                        await writeFileAtomic(
                            spec.instructionFile.path,
                            spec.instructionFile.content,
                        );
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

            if (effectiveMode === "sdk") {
                if (!supportsSdkMode(type)) {
                    throw new Error(`SDK mode is not supported for agent type: ${type}`);
                }
                if (!sdkSessionManager) {
                    throw new Error("SDK session manager is not configured");
                }
                const driver = sdkSessionManager.getDriver(type);
                if (!driver) {
                    throw new Error(`No SDK driver registered for agent type: ${type}`);
                }

                const manager = sdkSessionManager;
                const sdkAgentType: SdkAgentType = type;
                const generation = crypto.randomUUID();
                const ownerId = ownerIdOf(spawnOwner);
                const ownerNow = (): SessionOwner => owners.get(sessionId) ?? spawnOwner;

                manager.beginSessionLaunch(sessionId, {
                    mobileSessionIds,
                    // Resuming a chat doesn't make it one that the caller started.
                    startedBySessionId: opts.resumeSession ? undefined : opts.startedBySessionId,
                });
                sdkLaunchRegistered = true;

                if (opts.resumeSession) {
                    priorInterruptedRefs.set(sessionId, {
                        ref: { ...opts.resumeSession },
                        ownerKey: targetOwnerKey,
                    });
                }

                const skillPath = await ensureInternalAgentSkillFile(config.agentSkillsDir);
                const basePrompt = buildSystemPrompt(!task);
                const fullSystemPrompt = effectiveSystemPrompt
                    ? `${basePrompt}\n\n${effectiveSystemPrompt}`
                    : basePrompt;

                const priorRecords = opts.resumeSession
                    ? await taskStore.readSdkSessionEvents(ownerId, sessionId)
                    : [];

                if (inFlight.cancelled || isAnyTargetRemoving() || launchesRefused()) {
                    throw new Error("Session launch was cancelled");
                }

                // Atomically re-checks associated mobile pairings right before minting.
                const scopedAgentToken = manager.mintAgentToken(sessionId, generation);

                const sdkEnv: Record<string, string> = {
                    PATH: buildShellPath(),
                    TASKFLOW_API_URL: backendHttpOrigin(getPort()),
                    TASKFLOW_API_TOKEN: scopedAgentToken,
                    TASKFLOW_SESSION_ID: sessionId,
                    ...accountSpawnEnv,
                };
                if (task) sdkEnv.TASKFLOW_TASK_ID = task.id;
                if (project) sdkEnv.TASKFLOW_PROJECT_ID = project.id;

                if (!opts.internal && !opts.trayExclude) {
                    trayStateTracker.registerSession(sessionId, type);
                }

                const launch = {
                    sessionId,
                    generation,
                    ownerKey: targetOwnerKey,
                    published: false,
                    exitedBeforePublish: false,
                    aborted: false,
                };

                let liveRegistration: ReturnType<SdkSessionManager["registerLiveSession"]> | null =
                    null;
                const earlyEvents: SdkStreamEvent[] = [];
                let capturedNativeSessionId: string | undefined =
                    opts.resumeSession?.nativeSessionId ?? newNativeSessionId;
                let capturedPid: number | undefined;
                let capturedPidStartedAt: string | undefined;

                const startAbort = new AbortController();
                const unsubscribeCancel = inFlight.onCancel?.(() => {
                    launch.aborted = true;
                    startAbort.abort();
                });

                let handle: SdkDriverHandle;
                try {
                    const isAcpAgent =
                        sdkAgentType === "opencode" ||
                        sdkAgentType === "kimi" ||
                        sdkAgentType === "antigravity";
                    const startPromise = driver.start(
                        {
                            sessionId,
                            agentType: sdkAgentType,
                            cwd,
                            env: sdkEnv,
                            agentOptions: effectiveAgentOptions,
                            accountHomeDir,
                            systemPrompt: fullSystemPrompt,
                            skillPath,
                            media: deps.mediaSinkFor?.(sessionId) ?? DISABLED_MEDIA_SINK,
                            mcp: {
                                url: `${backendHttpOrigin(getPort())}/api/mcp`,
                                authorization: `Bearer ${scopedAgentToken}`,
                            },
                            htmlRenders: {
                                take: (query) =>
                                    deps.htmlRenderService?.ledger.take(sessionId, query) ?? null,
                            },
                            resumeNativeSessionId: opts.resumeSession?.nativeSessionId,
                            ...(opts.resumeSession
                                ? isAcpAgent
                                    ? {
                                          resumeHasPriorTurns: hasPriorSdkTurns(priorRecords),
                                          resumeHasPriorModelPrompt:
                                              hasPriorNonSlashUserPrompt(priorRecords),
                                          resumeConfig: extractLastSdkSessionConfig(priorRecords),
                                          resumeUsage: extractLastSdkSessionUsage(priorRecords),
                                          resumeProposedPlans:
                                              extractOpenSdkProposedPlans(priorRecords),
                                      }
                                    : {
                                          resumeHasPriorTurns: hasPriorSdkTurns(priorRecords),
                                      }
                                : {}),
                            initialNativeSessionId: newNativeSessionId,
                            signal: startAbort.signal,
                            startTimeoutMs: opts.startTimeoutMs,
                        },
                        {
                            onEvent(event) {
                                if (launch.aborted) return;
                                // Keep startup events buffered until publication commits so a
                                // pre-publish exit or rollback leaves durable `.sdk.jsonl` unchanged.
                                if (launch.published && liveRegistration) {
                                    liveRegistration.onEvent(event);
                                } else {
                                    earlyEvents.push(event);
                                }
                            },
                            onNativeSessionId(nativeId) {
                                capturedNativeSessionId = nativeId;
                                void sessionQueue
                                    .run(sessionId, async () => {
                                        if (
                                            launch.aborted ||
                                            !isPublishedGeneration(sessionId, launch.generation)
                                        ) {
                                            return;
                                        }
                                        await patchOwnedSessionRef(ownerNow(), sessionId, {
                                            nativeSessionId: nativeId,
                                        });
                                    })
                                    .catch((err: unknown) => {
                                        console.error(
                                            `[sdk] Failed to persist nativeSessionId for ${sessionId}:`,
                                            err,
                                        );
                                    });
                            },
                            onChildPid(pid, startedAt) {
                                capturedPid = pid;
                                capturedPidStartedAt = startedAt ?? new Date().toISOString();
                                if (launch.aborted || startAbort.signal.aborted) {
                                    if (!driver.managesProcessTree) {
                                        void manager.forceStopPid(pid, capturedPidStartedAt);
                                    }
                                    return;
                                }
                                liveRegistration?.onChildPid(pid, capturedPidStartedAt);
                            },
                            onProcessExit() {
                                if (!launch.published) {
                                    launch.exitedBeforePublish = true;
                                }
                                manager.revokeSessionToken(sessionId, launch.generation);
                            },
                            onExit(exitCode) {
                                // Synchronously mark pre-publish exit BEFORE enqueueing cleanup.
                                if (!launch.published) {
                                    launch.exitedBeforePublish = true;
                                }
                                // Scope exit cleanup to this launch's generation so a delayed
                                // exit from an aborted launch never tears down a replacement.
                                manager.handleNaturalExit(sessionId, launch.generation);
                                // From the first step of a shutdown on, a chat is kept to be resumed.
                                if (!acceptingLaunches) {
                                    void sessionQueue.run(sessionId, async () => {
                                        if (!isPublishedGeneration(sessionId, launch.generation)) {
                                            return;
                                        }
                                        deps.htmlRenderService?.ledger.forget(sessionId);
                                        deps.htmlRenderService?.previewImages?.forget(sessionId);
                                        owners.delete(sessionId);
                                        publishedLiveGenerations.delete(sessionId);
                                    });
                                    return;
                                }
                                void sessionQueue
                                    .run(sessionId, async () => {
                                        // Must re-check inside queued closure so an aborted or
                                        // pre-publish exit never deletes a rolled-back interrupted ref or .sdk.jsonl.
                                        if (
                                            launch.aborted ||
                                            !isPublishedGeneration(sessionId, launch.generation)
                                        ) {
                                            return;
                                        }
                                        const owner = ownerNow();
                                        deps.htmlRenderService?.ledger.forget(sessionId);
                                        deps.htmlRenderService?.previewImages?.forget(sessionId);
                                        owners.delete(sessionId);
                                        publishedLiveGenerations.delete(sessionId);
                                        if (!opts.internal) {
                                            await removeSessionFromOwner(sessionId, owner);
                                        }
                                        await taskStore.deleteSessionHistory(
                                            ownerIdOf(owner),
                                            sessionId,
                                        );
                                    })
                                    .catch((err: unknown) => {
                                        console.error(
                                            `[sdk] Failed to clean up exited session ${sessionId}:`,
                                            err,
                                        );
                                    });
                                if (launch.published && !opts.internal) {
                                    const exitingOwner = ownerNow();
                                    const mobileVisible =
                                        isOwnerVisibleToMobileBroadcast(exitingOwner);
                                    trayStateTracker.clearSession(sessionId);
                                    if (mobileVisible) {
                                        exitingMobileEligibleSessionIds.add(sessionId);
                                    }
                                    try {
                                        broadcast({
                                            type: MSG.SESSION_EXITED,
                                            payload: { sessionId, exitCode },
                                        });
                                    } finally {
                                        exitingMobileEligibleSessionIds.delete(sessionId);
                                    }
                                    onSessionExited?.(sessionId, exitCode);
                                }
                            },
                        },
                    );

                    const abortPromise = new Promise<never>((_, reject) => {
                        const onAbort = () => {
                            reject(new Error("Session launch was cancelled"));
                        };
                        if (startAbort.signal.aborted) {
                            onAbort();
                        } else {
                            startAbort.signal.addEventListener("abort", onAbort, { once: true });
                        }
                    });

                    let obtainedHandle: SdkDriverHandle | null = null;
                    try {
                        handle = await Promise.race([startPromise, abortPromise]);
                        obtainedHandle = handle;
                    } catch (err) {
                        launch.aborted = true;
                        if (driver.managesProcessTree) {
                            // Driver owns full process-tree teardown on startup abort: await its
                            // cleanup directly instead of racing a separate forceStopPid() that
                            // can see the parent as "gone" while descendants are still stopping.
                            if (!obtainedHandle) {
                                let lateHandle: SdkDriverHandle | null = null;
                                try {
                                    lateHandle = await startPromise;
                                } catch (startCleanupErr) {
                                    if (
                                        startCleanupErr instanceof Error &&
                                        startCleanupErr.name === "SdkStartupTeardownError"
                                    ) {
                                        const retryTeardown =
                                            "retryTeardown" in startCleanupErr &&
                                            typeof startCleanupErr.retryTeardown === "function"
                                                ? (startCleanupErr.retryTeardown as () => Promise<void>)
                                                : undefined;
                                        const waitForPendingSignals =
                                            "waitForPendingSignals" in startCleanupErr &&
                                            typeof startCleanupErr.waitForPendingSignals ===
                                                "function"
                                                ? (startCleanupErr.waitForPendingSignals as () => Promise<void>)
                                                : undefined;
                                        const hasPendingSignals =
                                            "hasPendingSignals" in startCleanupErr &&
                                            typeof startCleanupErr.hasPendingSignals === "function"
                                                ? (startCleanupErr.hasPendingSignals as () => boolean)
                                                : undefined;
                                        const failedOwnerKeys = [
                                            inFlight.ownerKey,
                                            ...(inFlight.extraOwnerKeys ?? []),
                                        ];
                                        inFlight.teardownError = startCleanupErr;
                                        failedStartupTeardowns.set(sessionId, {
                                            error: startCleanupErr,
                                            ...(retryTeardown ? { retry: retryTeardown } : {}),
                                            ...(waitForPendingSignals
                                                ? { waitForPendingSignals }
                                                : {}),
                                            ...(hasPendingSignals ? { hasPendingSignals } : {}),
                                            ownerKeys: failedOwnerKeys,
                                        });
                                    }
                                }
                                if (lateHandle) {
                                    const handleToClose = lateHandle;
                                    try {
                                        await handleToClose.close();
                                    } catch (closeErr) {
                                        const teardownErr =
                                            closeErr instanceof Error
                                                ? closeErr
                                                : new Error(String(closeErr));
                                        inFlight.teardownError = teardownErr;
                                        failedStartupTeardowns.set(sessionId, {
                                            error: teardownErr,
                                            retry: () => handleToClose.close(),
                                            ...(handleToClose.waitForPendingSignals
                                                ? {
                                                      waitForPendingSignals: () =>
                                                          handleToClose.waitForPendingSignals?.() ??
                                                          Promise.resolve(),
                                                  }
                                                : {}),
                                            ...(handleToClose.hasPendingSignals
                                                ? {
                                                      hasPendingSignals: () =>
                                                          Boolean(
                                                              handleToClose.hasPendingSignals?.(),
                                                          ),
                                                  }
                                                : {}),
                                            ownerKeys: [
                                                inFlight.ownerKey,
                                                ...(inFlight.extraOwnerKeys ?? []),
                                            ],
                                        });
                                    }
                                }
                            }
                        } else {
                            if (!obtainedHandle) {
                                // Always dispose any handle resolved by the losing startPromise,
                                // even if it settled in the same turn as cancellation.
                                void startPromise.then(
                                    (lateHandle) => lateHandle.close().catch(() => undefined),
                                    () => undefined,
                                );
                            }
                            if (capturedPid !== undefined && capturedPid > 0) {
                                await manager.forceStopPid(capturedPid, capturedPidStartedAt);
                            }
                        }
                        throw err;
                    }
                } catch (error) {
                    earlyEvents.length = 0;
                    priorInterruptedRefs.delete(sessionId);
                    trayStateTracker.clearSession(sessionId);
                    manager.endSessionLaunch(sessionId, { cleanupToken: true });
                    throw error;
                } finally {
                    unsubscribeCancel?.();
                }

                liveRegistration = manager.registerLiveSession({
                    sessionId,
                    agentType: sdkAgentType,
                    generation: launch.generation,
                    handle,
                    initialRecords: priorRecords,
                    childPid: capturedPid,
                    childStartedAt: capturedPidStartedAt,
                    requirePublish: true,
                });

                // Publication step (non-reentrant: disk write + rollback inside sessionQueue,
                // driver teardown outside sessionQueue).
                const sessionRef: SessionRef = {
                    id: sessionId,
                    type,
                    mode: "sdk",
                    generation: launch.generation,
                    label:
                        opts.label ??
                        opts.resumeSession?.label ??
                        getDefaultSessionLabel(type, accountName),
                    createdAt: opts.resumeSession?.createdAt ?? new Date().toISOString(),
                    instance: config.instanceId,
                    bootId: config.bootId,
                    state: "live",
                    cwd,
                    ...(effectiveAgentOptions && { agentOptions: effectiveAgentOptions }),
                    ...(accountHomeDir && { agentHomeDir: accountHomeDir }),
                    ...(capturedNativeSessionId && { nativeSessionId: capturedNativeSessionId }),
                    ...(opts.trayExclude && { trayExclude: true }),
                };

                const checkPreOrPostPublishInvalidReason = async (): Promise<string | null> => {
                    if (launch.exitedBeforePublish) {
                        return "SDK driver exited before session was published";
                    }
                    if (inFlight.cancelled || launchesRefused() || manager.isClosing(sessionId)) {
                        return "Session launch was cancelled";
                    }
                    if (isAnyTargetRemoving()) {
                        return "Owner is being removed";
                    }
                    if (opts.resumeSession && !resumingSessionIds.has(sessionId)) {
                        return "Session resume reservation was invalidated";
                    }
                    if (mobileSessionIds.length > 0) {
                        if (!arePhonesPaired()) {
                            return "Mobile session was revoked during launch";
                        }
                        if (
                            callerCtx?.principal === "mobile" &&
                            !(await isOwnerActiveForMobile(spawnOwner))
                        ) {
                            return "Owner is no longer accessible from mobile";
                        }
                    }
                    return null;
                };

                const checkSyncPostWriteInvalidReason = (): string | null => {
                    if (launch.exitedBeforePublish) {
                        return "SDK driver exited before session was published";
                    }
                    if (inFlight.cancelled || launchesRefused() || manager.isClosing(sessionId)) {
                        return "Session launch was cancelled";
                    }
                    if (isAnyTargetRemoving()) {
                        return "Owner is being removed";
                    }
                    if (!arePhonesPaired()) {
                        return "Mobile session was revoked during launch";
                    }
                    return null;
                };

                const rollbackPersistedRef = async (): Promise<void> => {
                    if (opts.resumeSession) {
                        const originalRef = opts.resumeSession;
                        if (master) {
                            await taskStore.updateMasterSession(sessionId, originalRef);
                        } else {
                            await updateOwnerSessions(spawnOwner, (sessions) =>
                                sessions.map((s) => (s.id === sessionId ? originalRef : s)),
                            );
                        }
                    } else {
                        if (master) {
                            await taskStore.removeMasterSession(sessionId);
                        } else {
                            await updateOwnerSessions(spawnOwner, (sessions) =>
                                sessions.filter((s) => s.id !== sessionId),
                            );
                        }
                    }
                };

                let publishResult: { ok: true } | { ok: false; reason: string };
                try {
                    publishResult = await sessionQueue.run(
                        sessionId,
                        async (): Promise<{ ok: true } | { ok: false; reason: string }> => {
                            const preReason = await checkPreOrPostPublishInvalidReason();
                            if (preReason) {
                                launch.aborted = true;
                                priorInterruptedRefs.delete(sessionId);
                                startingOwners.delete(sessionId);
                                return { ok: false, reason: preReason };
                            }

                            // Write tentative live ref (still hidden by generation gate until published!).
                            let wroteRef = false;
                            try {
                                const requireResumedRef = (sessions: SessionRef[]): void => {
                                    if (!sessions.some((s) => s.id === sessionId)) {
                                        throw new Error("Session was closed while it was resuming");
                                    }
                                };
                                const withResumedRef = (sessions: SessionRef[]): SessionRef[] => {
                                    requireResumedRef(sessions);
                                    return sessions.map((s) =>
                                        s.id === sessionId ? sessionRef : s,
                                    );
                                };

                                if (master) {
                                    if (opts.resumeSession) {
                                        requireResumedRef(taskStore.getMasterSessions());
                                        await taskStore.updateMasterSession(sessionId, sessionRef);
                                    } else {
                                        await taskStore.addMasterSession(sessionRef);
                                    }
                                } else if (task) {
                                    await taskStore.updateTask(task.id, (currentTask) => ({
                                        sessions: opts.resumeSession
                                            ? withResumedRef(currentTask.sessions)
                                            : [...currentTask.sessions, sessionRef],
                                    }));
                                } else {
                                    await taskStore.updateProject(
                                        resolvedProjectId,
                                        (currentProject) => ({
                                            sessions: opts.resumeSession
                                                ? withResumedRef(currentProject.sessions)
                                                : [...currentProject.sessions, sessionRef],
                                        }),
                                    );
                                }
                                wroteRef = true;
                            } catch (error) {
                                launch.aborted = true;
                                priorInterruptedRefs.delete(sessionId);
                                startingOwners.delete(sessionId);
                                return {
                                    ok: false,
                                    reason: error instanceof Error ? error.message : String(error),
                                };
                            }

                            // Immediately re-check synchronously after owner write resolves BEFORE marking published.
                            const postReason = checkSyncPostWriteInvalidReason();
                            if (postReason) {
                                launch.aborted = true;
                                if (wroteRef) {
                                    await rollbackPersistedRef().catch((err: unknown) => {
                                        console.error(
                                            `[sdk] Failed to roll back unpublished ref ${sessionId}:`,
                                            err,
                                        );
                                    });
                                }
                                priorInterruptedRefs.delete(sessionId);
                                startingOwners.delete(sessionId);
                                return { ok: false, reason: postReason };
                            }

                            // Commit publication atomically.
                            launch.published = true;
                            liveRegistration.markPublished();
                            publishedLiveGenerations.set(sessionId, {
                                generation: launch.generation,
                                ownerKey: targetOwnerKey,
                            });
                            owners.set(sessionId, spawnOwner);
                            startingOwners.delete(sessionId);
                            priorInterruptedRefs.delete(sessionId);
                            inFlight.settledSessionId = sessionId;

                            for (const ev of earlyEvents.splice(0)) {
                                liveRegistration.onEvent(ev);
                            }

                            await broadcastOwner(spawnOwner);
                            manager.publishCurrentStatus(sessionId, "all");
                            return { ok: true };
                        },
                    );
                } catch (error) {
                    launch.aborted = true;
                    priorInterruptedRefs.delete(sessionId);
                    startingOwners.delete(sessionId);
                    publishResult = {
                        ok: false,
                        reason: error instanceof Error ? error.message : String(error),
                    };
                }

                if (!publishResult.ok) {
                    earlyEvents.length = 0;
                    // Outside sessionQueue: tear down driver and drain writes without self-deadlock.
                    try {
                        await manager.stopSession(sessionId);
                    } catch (stopErr) {
                        trayStateTracker.clearSession(sessionId);
                        if (driver.managesProcessTree) {
                            const teardownErr =
                                stopErr instanceof Error ? stopErr : new Error(String(stopErr));
                            inFlight.teardownError = teardownErr;
                            failedStartupTeardowns.set(sessionId, {
                                error: teardownErr,
                                retry: () => manager.stopSession(sessionId),
                                ownerKeys: [inFlight.ownerKey, ...(inFlight.extraOwnerKeys ?? [])],
                            });
                            throw teardownErr;
                        }
                        throw stopErr;
                    }
                    trayStateTracker.clearSession(sessionId);
                    throw new Error(publishResult.reason);
                }

                // End launch tracking as soon as the session is published so owner removal
                // and shutdown can close the driver immediately instead of waiting on a
                // long-running or approval-blocked initial turn.
                if (ownsInFlightRegistration) {
                    ownsInFlightRegistration = false;
                    unregisterInFlightLaunch(inFlight);
                }

                if (project?.hidden && isAgentType(type)) {
                    try {
                        const updatedProject = await taskStore.updateProject(project.id, {
                            hidden: false,
                        });
                        broadcast({
                            type: MSG.PROJECT_UPDATED,
                            payload: filterProjectSessions(updatedProject, config.instanceId),
                        });
                    } catch (err) {
                        console.error(
                            `[sdk] Failed to unhide project ${project.id} after publishing session ${sessionId}:`,
                            err,
                        );
                    }
                }

                if (prompt && !opts.resumeSession && !arePhonesPaired()) {
                    manager.reportSessionError(
                        sessionId,
                        "Mobile session was revoked before the first prompt was sent",
                    );
                } else if (prompt && !opts.resumeSession && manager.isSendingHeld()) {
                    // The caller is told that the chat starts later, so the prompt must be safe.
                    try {
                        await manager.sendPrompt(sessionId, prompt, callerCtx, {
                            skipAsyncEligibilityCheck: true,
                        });
                    } catch (err) {
                        await closeClientSession(sessionId).catch((closeErr: unknown) => {
                            console.error(
                                `[sdk] Failed to remove session ${sessionId} after its first prompt couldn't be queued:`,
                                closeErr,
                            );
                        });
                        throw err;
                    }
                    // The exit handler removes such a chat. A shutdown keeps it, with its prompt.
                    if (!manager.isLive(sessionId) && acceptingLaunches) {
                        throw new Error("The agent exited before its first message was saved");
                    }
                } else if (prompt && !opts.resumeSession) {
                    void manager
                        .sendPrompt(sessionId, prompt, callerCtx, {
                            skipAsyncEligibilityCheck: true,
                        })
                        .catch((err: unknown) => {
                            console.error(
                                `[sdk] Initial prompt failed for session ${sessionId}:`,
                                err,
                            );
                            manager.reportSessionError(
                                sessionId,
                                err instanceof Error ? err.message : String(err),
                            );
                        });
                }

                return { sessionId, mode: "sdk" };
            }

            // --- CLI (PTY) launch path ---
            const taskflowEnv: Record<string, string> = {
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
            let acquiredNativeLaunchLock: (() => Promise<void>) | null = null;
            if (needsNativeDiscovery) {
                if (inFlight.cancelled || isAnyTargetRemoving() || launchesRefused()) {
                    throw new Error("Session launch was cancelled");
                }
                // Make native-session lock waits cancellation-aware so graceful shutdown
                // or owner removal does not wait up to 15s for another launch's discovery.
                const acquirePromise = nativeSessionDiscovery.acquire(type, accountHomeDir);
                let unsubAcquireCancel: (() => void) | undefined;
                const cancelWait = new Promise<never>((_, reject) => {
                    unsubAcquireCancel = inFlight.onCancel?.(() => {
                        reject(new Error("Session launch was cancelled"));
                    });
                });
                let acquired = false;
                try {
                    acquiredNativeLaunchLock = await Promise.race([acquirePromise, cancelWait]);
                    acquired = true;
                } catch (err) {
                    if (!acquired) {
                        void acquirePromise.then(
                            (release) => release().catch(() => undefined),
                            () => undefined,
                        );
                    }
                    throw err;
                } finally {
                    unsubAcquireCancel?.();
                }
            }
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

            if (inFlight.cancelled || isAnyTargetRemoving() || launchesRefused()) {
                await releaseNativeLaunchLock?.();
                throw new Error("Session launch was cancelled");
            }
            // A CLI session's token can't be revoked, so this is the last chance to refuse.
            if (!arePhonesPaired()) {
                await releaseNativeLaunchLock?.();
                throw new Error("Mobile session was revoked during launch");
            }

            const nativeDiscoveryStartedAt = Date.now();
            const ownerNow = (): SessionOwner => owners.get(sessionId) ?? spawnOwner;
            let cliPublished = false;
            let cliAbortedBeforePublish = false;
            let cliExitedBeforePublish = false;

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
                        if (!cliPublished) {
                            cliExitedBeforePublish = true;
                        }
                        if (
                            preservingSessionsForShutdown ||
                            cliAbortedBeforePublish ||
                            (!cliPublished && Boolean(opts.resumeSession))
                        ) {
                            void sessionQueue.run(sessionId, async () => {
                                owners.delete(sessionId);
                            });
                            if (!opts.internal) {
                                trayStateTracker.clearSession(sessionId);
                            }
                            return;
                        }
                        // Read the owner before the queued cleanup below drops it.
                        const mobileVisible =
                            !opts.internal &&
                            cliPublished &&
                            isOwnerVisibleToMobileBroadcast(ownerNow());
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
                            // The PTY manager already forgot this session, so mobile
                            // visibility came from the owner, as in the SDK path.
                            trayStateTracker.clearSession(sessionId);
                            if (mobileVisible) {
                                exitingMobileEligibleSessionIds.add(sessionId);
                            }
                            try {
                                broadcast({
                                    type: MSG.SESSION_EXITED,
                                    payload: { sessionId, exitCode },
                                });
                            } finally {
                                exitingMobileEligibleSessionIds.delete(sessionId);
                            }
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
                    await sessionQueue.run(sessionId, async () => {
                        await taskStore.withOwnerLocks(fenceKeys, async () => {
                            assertLaunchesAccepted();
                            if (inFlight.cancelled) {
                                throw new Error("Session launch was cancelled");
                            }
                            if (isAnyTargetRemoving()) {
                                throw new Error("Owner is being removed");
                            }
                            if (opts.resumeSession && cliExitedBeforePublish) {
                                throw new Error("CLI session exited before publication");
                            }
                            const sessionRef: SessionRef = {
                                id: sessionId,
                                type,
                                mode: "cli",
                                label:
                                    opts.label ??
                                    opts.resumeSession?.label ??
                                    getDefaultSessionLabel(type, accountName),
                                createdAt:
                                    opts.resumeSession?.createdAt ?? new Date().toISOString(),
                                instance: config.instanceId,
                                bootId: config.bootId,
                                state: "live",
                                cwd,
                                ...(type === "shell" && shell && { shell: shellName(shell) }),
                                ...(effectiveAgentOptions && {
                                    agentOptions: effectiveAgentOptions,
                                }),
                                ...(accountHomeDir && { agentHomeDir: accountHomeDir }),
                                ...(opts.resumeSession?.nativeSessionId
                                    ? { nativeSessionId: opts.resumeSession.nativeSessionId }
                                    : newNativeSessionId
                                      ? { nativeSessionId: newNativeSessionId }
                                      : {}),
                                ...(flow && { flow }),
                                ...(opts.trayExclude && { trayExclude: true }),
                                ...(opts.remoteControl &&
                                    type === "claude" && { remoteControl: true }),
                            };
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
                            if (opts.resumeSession) {
                                // Hide the tentative live CLI ref from concurrent readers until
                                // post-write validation commits or rollback restores interrupted.
                                priorInterruptedRefs.set(sessionId, {
                                    ref: opts.resumeSession,
                                    ownerKey: targetOwnerKey,
                                });
                            }
                            try {
                                if (master) {
                                    if (opts.resumeSession) {
                                        requireResumedRef(taskStore.getMasterSessions());
                                        await taskStore.updateMasterSession(sessionId, sessionRef);
                                    } else {
                                        await taskStore.addMasterSession(sessionRef);
                                    }
                                } else if (task) {
                                    await taskStore.updateTask(task.id, (currentTask) => ({
                                        sessions: opts.resumeSession
                                            ? withResumedRef(currentTask.sessions)
                                            : [...currentTask.sessions, sessionRef],
                                    }));
                                } else {
                                    await taskStore.updateProject(
                                        resolvedProjectId,
                                        (currentProject) => ({
                                            sessions: opts.resumeSession
                                                ? withResumedRef(currentProject.sessions)
                                                : [...currentProject.sessions, sessionRef],
                                        }),
                                    );
                                }

                                if (
                                    opts.resumeSession &&
                                    (cliExitedBeforePublish || !ptyManager.has(sessionId))
                                ) {
                                    const originalRef = opts.resumeSession;
                                    if (master) {
                                        await taskStore.updateMasterSession(sessionId, originalRef);
                                    } else if (task) {
                                        await taskStore.updateTask(task.id, (currentTask) => ({
                                            sessions: currentTask.sessions.map((s) =>
                                                s.id === sessionId ? originalRef : s,
                                            ),
                                        }));
                                    } else {
                                        await taskStore.updateProject(
                                            resolvedProjectId,
                                            (currentProject) => ({
                                                sessions: currentProject.sessions.map((s) =>
                                                    s.id === sessionId ? originalRef : s,
                                                ),
                                            }),
                                        );
                                    }
                                    startingOwners.delete(sessionId);
                                    throw new Error("CLI session exited before publication");
                                }

                                if (ptyManager.has(sessionId)) {
                                    cliPublished = true;
                                    owners.set(sessionId, spawnOwner);
                                    inFlight.settledSessionId = sessionId;
                                }
                                startingOwners.delete(sessionId);
                            } finally {
                                priorInterruptedRefs.delete(sessionId);
                            }

                            // Broadcast only after post-write validation succeeds so other
                            // clients never receive a stale `live` state for a rolled-back resume.
                            if (master) {
                                await broadcastOwner({ master: true });
                            } else if (task) {
                                const updatedTask = await taskStore.getTask(task.id);
                                if (updatedTask) {
                                    broadcast({
                                        type: MSG.TASK_UPDATED,
                                        payload: filterTaskSessions(updatedTask, config.instanceId),
                                    });
                                }
                            } else {
                                const updatedProject =
                                    await taskStore.getProject(resolvedProjectId);
                                if (updatedProject) {
                                    broadcast({
                                        type: MSG.PROJECT_UPDATED,
                                        payload: filterProjectSessions(
                                            updatedProject,
                                            config.instanceId,
                                        ),
                                    });
                                }
                            }

                            if (type !== "shell" && type !== "editor") {
                                broadcast({
                                    type: MSG.SESSION_STATUS,
                                    payload: { sessionId, status: "initializing" },
                                });
                            }
                            // Output can arrive before the owner is published, while the mobile
                            // filter still drops the tracker's transition. Tell mobile where
                            // the tracker stands now.
                            broadcastCurrentCliStatus(sessionId);
                        });
                    });
                } else {
                    startingOwners.delete(sessionId);
                }
                if (project?.hidden && isAgentType(type)) {
                    try {
                        const updatedProject = await taskStore.updateProject(project.id, {
                            hidden: false,
                        });
                        broadcast({
                            type: MSG.PROJECT_UPDATED,
                            payload: filterProjectSessions(updatedProject, config.instanceId),
                        });
                    } catch (err) {
                        console.error(
                            `[sdk] Failed to unhide project ${project.id} after publishing session ${sessionId}:`,
                            err,
                        );
                    }
                }
            } catch (error) {
                if (!cliPublished) {
                    cliAbortedBeforePublish = true;
                }
                startingOwners.delete(sessionId);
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

            return { sessionId, mode: "cli" };
        } catch (error) {
            startingOwners.delete(sessionId);
            if (sdkLaunchRegistered) {
                sdkSessionManager?.endSessionLaunch(sessionId, { cleanupToken: true });
            }
            throw error;
        } finally {
            if (ownsInFlightRegistration) {
                unregisterInFlightLaunch(inFlight);
            }
        }
    }

    async function createSession(opts: CreateSessionOpts): Promise<string> {
        const result = await createSessionWithMeta(opts);
        return result.sessionId;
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

    /**
     * The saved ref of a chat that is live or can be resumed; a chat that is still being
     * resumed has the ref it had before. Null for one that is being created.
     */
    async function getResumableChat(
        sessionId: string,
        owner: SessionOwner,
    ): Promise<SessionRef | null> {
        const prior = priorInterruptedRefs.get(sessionId);
        if (prior) return prior.ref;
        const sessions = owner.taskId
            ? (await taskStore.getTask(owner.taskId))?.sessions
            : owner.projectId
              ? (await taskStore.getProject(owner.projectId))?.sessions
              : taskStore.getMasterSessions();
        const ref =
            sessions?.find((session) => session.id === sessionId) ??
            // It may just have been moved: it joins its new owner before it leaves the old one.
            (await findSession(sessionId))?.session;
        if (ref?.mode !== "sdk") return null;
        return ref.state === "interrupted" || publishedLiveGenerations.has(sessionId) ? ref : null;
    }

    async function isSdkSession(sessionId: string): Promise<boolean> {
        if (sdkSessionManager?.has(sessionId)) return true;
        const found = await findSession(sessionId);
        return found?.session.mode === "sdk";
    }

    async function isSessionMobileEligible(sessionId: string): Promise<boolean> {
        if (ptyManager.has(sessionId)) return false;
        const liveOwner = getLiveOrStartingOwner(sessionId);
        if (liveOwner) {
            if (liveOwner.master) return false;
            if (!sdkSessionManager?.has(sessionId) && !(await isSdkSession(sessionId))) {
                return false;
            }
            return isOwnerActiveForMobile(liveOwner);
        }
        const found = await findSession(sessionId);
        if (!found || found.session.mode !== "sdk") return false;
        return isOwnerActiveForMobile(found.owner);
    }

    /** The launch cwd of a session whose ref names none: the task's worktree, else the project root. */
    async function ownerWorkspaceDir(owner: SessionOwner): Promise<string | null> {
        if (owner.taskId) {
            const task = await taskStore.getTask(owner.taskId);
            if (!task) return null;
            if (task.worktree.enabled && task.worktree.path) return task.worktree.path;
            return (await taskStore.getProject(task.projectId))?.path ?? null;
        }
        if (owner.projectId) return (await taskStore.getProject(owner.projectId))?.path ?? null;
        return null;
    }

    /**
     * Whether `audience` may read media of a session with this owner: a local
     * principal any owner not being removed (master included), mobile only a
     * task or project owner (`isOwnerVisibleToMobileBroadcast`).
     */
    function isOwnerReadableForMedia(owner: SessionOwner, audience: MediaAudience): boolean {
        if (audience === "mobile") return isOwnerVisibleToMobileBroadcast(owner);
        return !isOwnerRemoving(ownerKey(owner));
    }

    /**
     * Media mint and redemption (`MediaAccessDeps.sessionContext`): live sessions,
     * published or not, and saved transcripts alike, whose owner `audience` may
     * read (`isOwnerReadableForMedia`). Null when the session is gone, closing or
     * not readable. Master sessions have no workspace fallback: their cwd is the
     * SessionRef's, else null. Not `loadSdkTranscript`, which refuses live sessions.
     */
    async function getMediaSessionContext(
        sessionId: string,
        audience: MediaAudience,
    ): Promise<{ cwd: string | null } | null> {
        if (!getLiveOrStartingOwner(sessionId)) {
            // Saved transcript: resolve and validate the persisted owner under
            // `sessionQueue`, as the transcript loader does.
            const saved = await sessionQueue.run(sessionId, async () => {
                if (getLiveOrStartingOwner(sessionId)) return "live" as const;
                const found = await findSession(sessionId);
                if (!found || !isOwnerReadableForMedia(found.owner, audience)) return null;
                const cwd = found.session.cwd ?? (await ownerWorkspaceDir(found.owner));
                if (getLiveOrStartingOwner(sessionId)) return "live" as const;
                // A close marks the session closing, then leaves the queue for teardown.
                if (sdkSessionManager?.isClosing(sessionId)) return null;
                return isOwnerReadableForMedia(found.owner, audience)
                    ? { cwd, owner: found.owner }
                    : null;
            });
            if (saved === null) return null;
            if (saved !== "live") {
                // Synchronously after leaving the queue: still not closing, owner still readable.
                if (sdkSessionManager?.isClosing(sessionId)) return null;
                return isOwnerReadableForMedia(saved.owner, audience) ? { cwd: saved.cwd } : null;
            }
        }

        const owner = getLiveOrStartingOwner(sessionId);
        if (!owner || !isOwnerReadableForMedia(owner, audience)) return null;
        const found = await findSession(sessionId);
        const refCwd =
            found && ownerKey(found.owner) === ownerKey(owner) ? found.session.cwd : undefined;
        const cwd = refCwd ?? (await ownerWorkspaceDir(owner));
        // Synchronously after the last await (the SDK read path's pattern): the
        // session's current owner, readable by `audience`, not being removed, not closing.
        const current = getLiveOrStartingOwner(sessionId);
        if (!current || ownerKey(current) !== ownerKey(owner)) return null;
        if (!isOwnerReadableForMedia(current, audience)) return null;
        if (sdkSessionManager?.isClosing(sessionId)) return null;
        return { cwd };
    }

    /** See `SdkTranscriptLoader`. Runs inside `sessionQueue` for the whole read. */
    function loadSdkTranscript<T>(
        sessionId: string,
        callerCtx: ClientContext | undefined,
        build: (source: SdkTranscriptSource) => Promise<T>,
    ): Promise<T> {
        return sessionQueue.run(sessionId, async () => {
            const found = await findSession(sessionId);
            if (!found || found.session.mode !== "sdk" || !supportsSdkMode(found.session.type)) {
                throw new Error(`SDK session not found: ${sessionId}`);
            }
            if (publishedLiveGenerations.has(sessionId)) {
                throw new SdkSessionLiveError(sessionId);
            }
            const { owner } = found;
            const mobile = callerCtx?.principal === "mobile";
            const assertMobileAccess = async (): Promise<void> => {
                if (!isMobilePairingActive(callerCtx?.mobileSessionId)) {
                    throw new Error("Mobile session has been revoked");
                }
                if (isOwnerRemoving(ownerKey(owner)) || !(await isOwnerActiveForMobile(owner))) {
                    throw new Error("Session is not accessible from mobile");
                }
                if (!isMobilePairingActive(callerCtx?.mobileSessionId)) {
                    throw new Error("Mobile session has been revoked");
                }
            };
            if (mobile) await assertMobileAccess();
            const ownerId = ownerIdOf(owner);
            const log = await taskStore.statSdkSessionLog(ownerId, sessionId);
            const result = await build({
                agentType: found.session.type,
                version: `${ownerId}:${log?.size ?? 0}:${log?.mtimeMs ?? 0}`,
                readRecords: () => taskStore.readSdkSessionEvents(ownerId, sessionId),
            });
            if (mobile) await assertMobileAccess();
            return result;
        });
    }

    /** A task or project owner that is not being removed; master sessions never qualify. */
    function isOwnerVisibleToMobileBroadcast(owner: SessionOwner | undefined): boolean {
        if (!owner || owner.master) return false;
        if (!owner.taskId && !owner.projectId) return false;
        return !isOwnerRemoving(ownerKey(owner));
    }

    function isSessionVisibleToMobileBroadcast(sessionId: string): boolean {
        if (exitingMobileEligibleSessionIds.has(sessionId)) return true;
        const owner = currentOwnerOf(sessionId);
        if (ptyManager.has(sessionId)) {
            // CLI sessions are read-only for mobile: status only (`isSessionMobileEligible`
            // still refuses them), once their owner is published.
            return isOwnerVisibleToMobileBroadcast(owner);
        }
        if (!publishedLiveGenerations.has(sessionId)) return false;
        return isOwnerVisibleToMobileBroadcast(owner) && Boolean(sdkSessionManager?.has(sessionId));
    }

    /** Live CLI sessions mobile may see, with the tracker's non-idle status. */
    function getCliStatuses(): Record<string, SessionStatus> {
        const statuses: Record<string, SessionStatus> = {};
        for (const sessionId of ptyManager.list()) {
            if (!isSessionVisibleToMobileBroadcast(sessionId)) continue;
            const status = trayStateTracker.getSessionStatus(sessionId);
            if (status !== "idle") statuses[sessionId] = status;
        }
        return statuses;
    }

    /** Tells mobile where the tracker stands now, for a session that just became visible to it. */
    function broadcastCurrentCliStatus(sessionId: string): void {
        const status = trayStateTracker.getSessionStatus(sessionId);
        if (status !== "idle") broadcastActivityStatus(sessionId, status);
    }

    function broadcastActivityStatus(sessionId: string, status: "working" | "attention"): void {
        if (!ptyManager.has(sessionId) || !isSessionVisibleToMobileBroadcast(sessionId)) return;
        broadcast(
            {
                type: MSG.SESSION_STATUS,
                payload: { sessionId, status, mode: "cli", source: "activity" },
            },
            { audience: "mobile" },
        );
    }

    async function assertMobileMayResume(
        session: SessionRef,
        owner: SessionOwner,
        ctx: ClientContext,
    ): Promise<void> {
        if (session.mode !== "sdk") {
            throw new Error("Only SDK sessions can be resumed from mobile");
        }
        if (!isMobilePairingActive(ctx.mobileSessionId)) {
            throw new Error("Mobile session has been revoked");
        }
        if (!(await isOwnerActiveForMobile(owner))) {
            throw new Error("Session is not accessible from mobile");
        }
    }

    /** The mobile checks of `resumeSession`, for a caller that must know before it begins. */
    async function assertResumableFromMobile(sessionId: string, ctx: ClientContext): Promise<void> {
        const found = await findSession(sessionId);
        if (!found) throw new Error(`Session not found: ${sessionId}`);
        await assertMobileMayResume(found.session, found.owner, ctx);
    }

    /**
     * Non-reentrant three-phase `resumeSession` boundary:
     * 1. Inside `sessionQueue.run(sessionId)`: locate ref, re-check eligibility/pairing/fence,
     *    reserve `resumingSessionIds` + `startingByOwner` + `associatedMobileSessionIds`, then exit queue.
     * 2. Outside `sessionQueue`: async driver/PTY startup (`createSessionWithMeta`).
     * 3. Inside `sessionQueue.run(sessionId)` during persistence: revalidate and commit (or rollback).
     */
    async function resumeSession(
        sessionId: string,
        cols?: number,
        rows?: number,
        callerCtx?: ClientContext,
        resumeOpts: Pick<
            CreateSessionOpts,
            "onSessionExited" | "startTimeoutMs" | "startedBySessionId"
        > = {},
    ): Promise<string> {
        const mobileSessionIds = phonesBehind(callerCtx, resumeOpts.startedBySessionId);
        const reservation = await sessionQueue.run(sessionId, async () => {
            assertLaunchesAccepted();
            const found = await findSession(sessionId);
            if (!found) throw new Error(`Session not found: ${sessionId}`);
            const { session, owner } = found;
            const key = ownerKey(owner);
            const taskForOwner = owner.taskId ? await taskStore.getTask(owner.taskId) : null;
            const extraFenceKeys = taskForOwner ? taskAncestorFenceKeys(taskForOwner) : [];
            if ([key, ...extraFenceKeys].some((k) => isOwnerRemoving(k))) {
                throw new Error("Owner is being removed");
            }
            if (!isAgentType(session.type)) throw new Error("Only agent sessions can be resumed");
            if (session.instance !== config.instanceId) {
                throw new Error("Session belongs to another Taskflow instance");
            }
            if (session.state !== "interrupted") throw new Error("Session is not interrupted");
            if (!session.nativeSessionId) {
                throw new Error(
                    "The agent session identifier was not captured before interruption",
                );
            }
            if (!session.cwd) throw new Error("The session working directory is unavailable");
            if (callerCtx?.principal === "mobile") {
                await assertMobileMayResume(session, owner, callerCtx);
            }
            if (resumingSessionIds.has(sessionId)) {
                throw new Error("Session resume is already in progress");
            }

            resumingSessionIds.add(sessionId);
            const inFlight = createInFlightLaunch(
                sessionId,
                key,
                extraFenceKeys.length > 0 ? extraFenceKeys : undefined,
            );
            registerInFlightLaunch(inFlight);
            startingOwners.set(sessionId, owner);
            startedAgents.set(sessionId, session.type);
            if (session.mode === "sdk") {
                sdkSessionManager?.beginSessionLaunch(sessionId, { mobileSessionIds });
                priorInterruptedRefs.set(sessionId, {
                    ref: { ...session },
                    ownerKey: key,
                });
            }
            return { session, owner, inFlight };
        });

        let rollback: (() => Promise<void>) | undefined;
        try {
            try {
                await assertNoFailedStartupTeardown(sessionId);
            } catch (teardownErr) {
                reservation.inFlight.teardownError =
                    teardownErr instanceof Error ? teardownErr : new Error(String(teardownErr));
                throw teardownErr;
            }
            rollback = await recoveredSessionResumeHandler?.(
                reservation.session,
                reservation.owner,
            );
            return await createSession({
                owner: reservation.owner,
                type: reservation.session.type,
                mode: reservation.session.mode ?? "cli",
                label: reservation.session.label,
                cwd: reservation.session.cwd,
                agentOptions: reservation.session.agentOptions,
                flow: reservation.session.flow,
                cols,
                rows,
                resumeSession: reservation.session,
                callerCtx,
                startTimeoutMs: resumeOpts.startTimeoutMs,
                startedBySessionId: resumeOpts.startedBySessionId,
                _preRegisteredLaunch: reservation.inFlight,
                onSessionExited: (id, exitCode) => {
                    recoveredSessionExitHandler?.(reservation.session, reservation.owner, exitCode);
                    resumeOpts.onSessionExited?.(id, exitCode);
                },
            });
        } catch (error) {
            if (reservation.session.mode === "sdk") {
                sdkSessionManager?.endSessionLaunch(sessionId, { cleanupToken: true });
            }
            await rollback?.();
            throw error;
        } finally {
            resumingSessionIds.delete(sessionId);
            priorInterruptedRefs.delete(sessionId);
            startingOwners.delete(sessionId);
            unregisterInFlightLaunch(reservation.inFlight);
        }
    }

    async function stopSession(sessionId: string): Promise<void> {
        if (sdkSessionManager?.has(sessionId)) {
            const wasPublished = publishedLiveGenerations.has(sessionId);
            await sdkSessionManager.stopSession(sessionId);
            deps.htmlRenderService?.ledger.forget(sessionId);
            deps.htmlRenderService?.previewImages?.forget(sessionId);
            publishedLiveGenerations.delete(sessionId);
            owners.delete(sessionId);
            startingOwners.delete(sessionId);
            if (wasPublished) {
                broadcast({
                    type: MSG.SESSION_EXITED,
                    payload: { sessionId, exitCode: 0 },
                });
            }
            return;
        }
        publishedLiveGenerations.delete(sessionId);
        if (ptyManager.has(sessionId)) {
            ptyManager.close(sessionId);
        }
        await sessionQueue.run(sessionId, async () => {});
        owners.delete(sessionId);
        startingOwners.delete(sessionId);
    }

    /**
     * Lock-safe two-phase session drain before owner archive/delete/remove:
     * 1. Under `taskStore.withOwnerLocks(ownerKeys)`, fence `removingOwners` and
     *    snapshot BOTH persisted `sessionIds` AND in-flight `startingByOwner` handles.
     * 2. Release owner locks, cancel & await all in-flight handles, merge any
     *    `sessionId` produced by starts that settled during drain, and await `stopSession`
     *    on all of them (outside owner locks to avoid AB-BA deadlock with `moveSession`).
     *
     * Returns a `releaseFence` callback that the caller MUST invoke in `finally`
     * after reacquiring owner locks to delete/archive the owner data.
     */
    async function drainOwnerSessionsForRemoval(
        ownerKeys: string[],
        extraHandles: InFlightLaunch[] = [],
    ): Promise<() => void> {
        const uniqueKeys = [...new Set(ownerKeys)];
        let persistedSessionIds: string[] = [];
        const inFlightHandles: InFlightLaunch[] = [];

        let fenceInstalled = false;
        try {
            await taskStore.withOwnerLocks(uniqueKeys, async () => {
                addOwnerFence(uniqueKeys);
                fenceInstalled = true;
                const ids = new Set<string>();
                for (const key of uniqueKeys) {
                    if (key === "master") {
                        for (const s of taskStore.getMasterSessions()) ids.add(s.id);
                    } else if (key.startsWith("task:")) {
                        const taskId = key.slice("task:".length);
                        const task = await taskStore.getTask(taskId);
                        if (task) {
                            for (const s of task.sessions) ids.add(s.id);
                        }
                    } else if (key.startsWith("project:")) {
                        const projectId = key.slice("project:".length);
                        const project = await taskStore.getProject(projectId);
                        if (project) {
                            for (const s of project.sessions) ids.add(s.id);
                        }
                    }
                    for (const [sid, owner] of owners) {
                        if (ownerKey(owner) === key) ids.add(sid);
                    }
                    const starting = startingByOwner.get(key);
                    if (starting) {
                        for (const handle of starting) {
                            inFlightHandles.push(handle);
                        }
                    }
                }
                for (const extra of extraHandles) {
                    inFlightHandles.push(extra);
                }
                persistedSessionIds = [...ids];
            });

            // Outside owner locks: cancel & await in-flight starts, then stop all sessions.
            for (const handle of inFlightHandles) {
                handle.cancel();
            }
            await Promise.allSettled(inFlightHandles.map((handle) => handle.done));
            const startupTeardownFailure = inFlightHandles.find(
                (h) => h.teardownError,
            )?.teardownError;
            if (startupTeardownFailure) {
                throw startupTeardownFailure;
            }

            const allSessionIds = collectDrainSessionIds(persistedSessionIds, inFlightHandles);
            const drainKeySet = new Set(uniqueKeys);
            const allTeardownIds = new Set(allSessionIds);
            for (const [failedId, entry] of failedStartupTeardowns) {
                if (entry.ownerKeys.some((k) => drainKeySet.has(k))) {
                    allTeardownIds.add(failedId);
                }
            }
            for (const id of allTeardownIds) {
                await assertNoFailedStartupTeardown(id);
            }

            await Promise.all(allSessionIds.map((id) => stopSession(id)));
        } catch (error) {
            if (fenceInstalled) {
                releaseOwnerFence(uniqueKeys);
            }
            throw error;
        }

        let released = false;
        return () => {
            if (released) return;
            released = true;
            releaseOwnerFence(uniqueKeys);
        };
    }

    async function withDrainedOwnersForRemoval<T>(
        ownerKeys: string[],
        work: () => Promise<T>,
        opts?: { beforeLocks?: () => Promise<void> },
    ): Promise<T> {
        const uniqueKeys = [...new Set(ownerKeys)];
        const releaseFence = await drainOwnerSessionsForRemoval(uniqueKeys);
        try {
            // Run external-lock teardown (e.g. FlowRunner) after the removal fence is
            // active and while TaskStore owner locks are NOT held to prevent AB-BA deadlocks.
            if (opts?.beforeLocks) {
                await opts.beforeLocks();
            }
            return await taskStore.withOwnerLocks(uniqueKeys, work);
        } finally {
            releaseFence();
        }
    }

    async function withTaskCascadeRemoval<T>(
        taskId: string,
        work: () => Promise<T>,
        opts?: { beforeLocks?: () => Promise<void> },
    ): Promise<T> {
        const parentKey = ownerKey({ taskId });
        // Install the parent fence BEFORE listing subtasks so no newly created subtask
        // can accept a launch or moved session between the snapshot and drain.
        addOwnerFence([parentKey]);
        try {
            const keys = await taskStore.withOwnerLocks([parentKey], async () => {
                const [subtasks, archived] = await Promise.all([
                    taskStore.getSubtasks(taskId),
                    taskStore.getArchivedSubtasks(taskId),
                ]);
                return [taskId, ...subtasks.map((t) => t.id), ...archived.map((t) => t.id)].map(
                    (id) => ownerKey({ taskId: id }),
                );
            });
            return await withDrainedOwnersForRemoval(keys, work, opts);
        } finally {
            releaseOwnerFence([parentKey]);
        }
    }

    async function withProjectRemoval<T>(projectId: string, work: () => Promise<T>): Promise<T> {
        const projectKey = ownerKey({ projectId });
        // Install the project fence BEFORE listing tasks so no newly created task
        // can accept a launch or moved session between the snapshot and drain.
        addOwnerFence([projectKey]);
        try {
            const keys = await taskStore.withOwnerLocks([projectKey], async () => {
                const tasks = await taskStore.listTasks(projectId);
                return [projectKey, ...tasks.map((task) => ownerKey({ taskId: task.id }))];
            });
            return await withDrainedOwnersForRemoval(keys, work);
        } finally {
            releaseOwnerFence([projectKey]);
        }
    }

    async function prepareForShutdown(): Promise<void> {
        // Reserve 5s for exit-verification retries so active descendant signaling
        // still completes cleanly inside Electron's coordinated quit deadline.
        const shutdownDeadline = Date.now() + 5_000;
        acceptingLaunches = false;
        acceptingMoves = false;
        sdkSessionManager?.beginStopping();

        // Cancel and settle any in-flight launches and moves before marking interrupted.
        const inFlightHandles: InFlightLaunch[] = [];
        for (const set of startingByOwner.values()) {
            for (const handle of set) {
                handle.cancel();
                inFlightHandles.push(handle);
            }
        }
        await Promise.allSettled([...inFlightHandles.map((h) => h.done), ...movesInFlight]);

        preservingSessionsForShutdown = true;
        let markError: Error | null = null;
        try {
            await taskStore.markBootSessionsInterrupted(config.instanceId, config.bootId);
        } catch (err) {
            markError = err instanceof Error ? err : new Error(String(err));
            console.error(
                "[session] Failed to mark boot sessions interrupted during shutdown:",
                err,
            );
        } finally {
            const remainingBudgetMs = Math.max(100, shutdownDeadline - Date.now());
            const retryRetainedStartups = async (): Promise<void> => {
                if (failedStartupTeardowns.size === 0) return;
                let attempted = false;
                for (;;) {
                    const remaining = shutdownDeadline - Date.now();
                    if (attempted && remaining <= 0) break;
                    const ids = [...failedStartupTeardowns.keys()];
                    if (ids.length === 0) break;
                    attempted = true;
                    const batchPromise = Promise.allSettled(
                        ids.map((id) => assertNoFailedStartupTeardown(id)),
                    );
                    let timer: ReturnType<typeof setTimeout> | undefined;
                    const raced = await Promise.race([
                        batchPromise,
                        new Promise<"timeout">((resolve) => {
                            timer = setTimeout(() => resolve("timeout"), Math.max(0, remaining));
                        }),
                    ]).finally(() => {
                        clearTimeout(timer);
                    });
                    if (raced === "timeout") {
                        void batchPromise.catch(() => undefined);
                        const signalWaits: Array<Promise<void>> = [];
                        for (const id of ids) {
                            const wait = failedStartupTeardowns.get(id)?.waitForPendingSignals?.();
                            if (wait) signalWaits.push(wait);
                        }
                        if (signalWaits.length > 0) {
                            await Promise.allSettled(signalWaits);
                        }
                        console.error(
                            "[session] Timed out retrying retained SDK startup teardowns during shutdown",
                        );
                        break;
                    }
                    const anyFailed = raced.some((res) => res.status === "rejected");
                    if (
                        !anyFailed ||
                        failedStartupTeardowns.size === 0 ||
                        Date.now() >= shutdownDeadline
                    ) {
                        for (const res of raced) {
                            if (res.status === "rejected") {
                                console.error(
                                    "[session] Failed to stop retained SDK startup process during shutdown:",
                                    res.reason,
                                );
                            }
                        }
                        break;
                    }
                    const sleepMs = Math.min(100, Math.max(0, shutdownDeadline - Date.now()));
                    if (sleepMs <= 0) break;
                    await Bun.sleep(sleepMs);
                }
            };
            await Promise.all([
                sdkSessionManager?.stopAllSessions(remainingBudgetMs),
                retryRetainedStartups(),
            ]);
            await sessionQueue.drain();
        }
        if (markError) {
            throw markError;
        }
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
     * Non-reentrant three-phase `closeClientSession(sessionId, callerCtx?, closingSessionId?)`,
     * where `closingSessionId` is the SDK session asking for the close.
     * For SDK sessions:
     * 1. Inside `sessionQueue`: check mobile eligibility and the asking session's token, mark closing, revoke token, cancel pending requests, exit queue.
     * 2. Outside `sessionQueue`: await `stopSession` (`handle.close()` + drain `.sdk.jsonl`).
     * 3. Inside `sessionQueue`: remove ref, delete `.sdk.jsonl`, clear closing, broadcast owner update.
     */
    async function closeClientSession(
        sessionId: string,
        callerCtx?: ClientContext,
        closingSessionId?: string,
    ): Promise<void> {
        const phase1 = await sessionQueue.run(sessionId, async () => {
            const liveOwner = currentOwnerOf(sessionId);
            const isLiveSdk = Boolean(sdkSessionManager?.has(sessionId));
            const isLivePty = ptyManager.has(sessionId);
            // Keep known live closes on the fast path; scan persisted refs only when
            // runtime ownership or session mode is not already known in memory.
            const found =
                liveOwner && (isLiveSdk || isLivePty) ? null : await findSession(sessionId);
            const isSdk = isLiveSdk || found?.session.mode === "sdk";

            if (callerCtx?.principal === "mobile") {
                if (!isSdk) {
                    throw new Error("Only SDK sessions can be closed from mobile");
                }
                if (!isMobilePairingActive(callerCtx.mobileSessionId)) {
                    throw new Error("Mobile session has been revoked");
                }
                const ownerToCheck = liveOwner ?? found?.owner;
                if (!ownerToCheck || !(await isOwnerActiveForMobile(ownerToCheck))) {
                    throw new Error("Session is not accessible from mobile");
                }
            }
            // The asking session may have been closed or revoked while this waited.
            if (closingSessionId && !sdkSessionManager?.hasAgentToken(closingSessionId)) {
                throw new ForbiddenError("The session asking for this has ended");
            }

            if (isSdk) {
                // Invalidate any in-flight resume/launch reservation before releasing sessionQueue.
                // Preserve publishedLiveGenerations until Phase 2 teardown succeeds so a failed
                // stop remains visible for user retry and late-exit cleanup.
                resumingSessionIds.delete(sessionId);
                const inFlight = inFlightBySession.get(sessionId);
                inFlight?.cancel();
                sdkSessionManager?.markClosing(sessionId);
                return { isSdk: true as const, owner: liveOwner ?? found?.owner, inFlight };
            }

            await removeSessionFromOwner(sessionId, liveOwner);
            return { isSdk: false as const, owner: liveOwner, inFlight: undefined };
        });

        if (!phase1.isSdk) {
            ptyManager.close(sessionId);
            return;
        }

        // Phase 2 (outside sessionQueue): settle any cancelled in-flight launch/resume,
        // then await driver teardown & drain `.sdk.jsonl` writes.
        if (phase1.inFlight) {
            await phase1.inFlight.done;
        }
        try {
            if (phase1.inFlight?.teardownError) {
                throw phase1.inFlight.teardownError;
            }
            await assertNoFailedStartupTeardown(sessionId);
        } catch (teardownErr) {
            sdkSessionManager?.clearClosing(sessionId);
            throw teardownErr;
        }
        await sdkSessionManager?.stopSession(sessionId);

        // Phase 3 (inside sessionQueue): remove SessionRef, delete `.sdk.jsonl`, clear closing, broadcast.
        let closedOwner: SessionOwner | undefined;
        let wasPublished = false;
        await sessionQueue.run(sessionId, async () => {
            const owner = currentOwnerOf(sessionId) ?? phase1.owner;
            closedOwner = owner;
            wasPublished = publishedLiveGenerations.has(sessionId);
            deps.htmlRenderService?.ledger.forget(sessionId);
            deps.htmlRenderService?.previewImages?.forget(sessionId);
            owners.delete(sessionId);
            startingOwners.delete(sessionId);
            publishedLiveGenerations.delete(sessionId);
            priorInterruptedRefs.delete(sessionId);
            await removeSessionFromOwner(sessionId, owner);
            if (owner) {
                await taskStore.deleteSessionHistory(ownerIdOf(owner), sessionId);
            }
            sdkSessionManager?.clearClosing(sessionId);
        });
        const mobileVisible =
            wasPublished &&
            closedOwner !== undefined &&
            !closedOwner.master &&
            Boolean(closedOwner.taskId || closedOwner.projectId) &&
            !isOwnerRemoving(ownerKey(closedOwner));
        if (mobileVisible) {
            exitingMobileEligibleSessionIds.add(sessionId);
        }
        try {
            broadcast({
                type: MSG.SESSION_EXITED,
                payload: { sessionId, exitCode: 0 },
            });
        } finally {
            exitingMobileEligibleSessionIds.delete(sessionId);
        }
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
        const isLive =
            ptyManager.has(sessionId) ||
            Boolean(
                sdkSessionManager?.isLive(sessionId) && !sdkSessionManager.isClosing(sessionId),
            );
        if (!source || !isLive) throw new Error("Session is not running");
        const sourceKey = ownerKey(source);
        const destKey = ownerKey(destination);
        const lockKeys = [sourceKey, destKey];
        if (source.taskId) {
            const sourceTask = await taskStore.getTask(source.taskId);
            if (sourceTask) lockKeys.push(...taskAncestorFenceKeys(sourceTask));
        }
        if (destination.taskId) {
            const destTask = await taskStore.getTask(destination.taskId);
            if (destTask) lockKeys.push(...taskAncestorFenceKeys(destTask));
        }
        if (lockKeys.some((key) => isOwnerRemoving(key))) {
            throw new Error("Owner is being removed");
        }
        return taskStore.withOwnerLocks(lockKeys, async () => {
            if (lockKeys.some((key) => isOwnerRemoving(key))) {
                throw new Error("Owner is being removed");
            }
            const ref = await findOwnedSessionRef(source, sessionId);
            if (!ref) throw new Error("Session is not running");
            if (!isAgentType(ref.type)) throw new Error("Only agent sessions can be moved");
            if (ref.flow) throw new Error("Flow sessions cannot be moved");
            if (ref.remoteControl) throw new Error("The remote agent session cannot be moved");
            if (ref.instance !== config.instanceId) {
                throw new Error("Session belongs to another instance");
            }
            await assertOwnerExists(destination);
            if (source.taskId) {
                const sourceTask = await taskStore.getTask(source.taskId);
                if (
                    sourceTask &&
                    taskAncestorFenceKeys(sourceTask).some((k) => isOwnerRemoving(k))
                ) {
                    throw new Error("Owner is being removed");
                }
            }
            if (destination.taskId) {
                const destTask = await taskStore.getTask(destination.taskId);
                if (!destTask) throw new Error("Task not found");
                if (taskAncestorFenceKeys(destTask).some((k) => isOwnerRemoving(k))) {
                    throw new Error("Owner is being removed");
                }
            }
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
            const published = publishedLiveGenerations.get(sessionId);
            if (published) {
                publishedLiveGenerations.set(sessionId, {
                    generation: published.generation,
                    ownerKey: destKey,
                });
            }
            sdkSessionManager?.onSessionOwnerChanged(sessionId, destination);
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
            // A move out of master makes a session visible to mobile, which missed its
            // earlier transitions.
            broadcastCurrentCliStatus(sessionId);
            sdkSessionManager?.publishCurrentStatus(sessionId, "all");
        } finally {
            movesInFlight.delete(move);
        }
    }

    /** Relabel a session wherever it is listed and tell every client. False when no owner lists it. */
    function renameSession(
        sessionId: string,
        label: string,
        callerCtx?: ClientContext,
    ): Promise<boolean> {
        return sessionQueue.run(sessionId, async () => {
            const found = await findSession(sessionId);
            if (!found) return false;
            if (callerCtx?.principal === "mobile") {
                if (found.session.mode !== "sdk") {
                    throw new Error("Only SDK sessions can be renamed from mobile");
                }
                if (!isMobilePairingActive(callerCtx.mobileSessionId)) {
                    throw new Error("Mobile session has been revoked");
                }
                if (!(await isOwnerActiveForMobile(found.owner))) {
                    throw new Error("Session is not accessible from mobile");
                }
            }
            await patchOwnedSessionRef(found.owner, sessionId, { label });
            return true;
        });
    }

    async function getSessionOwner(sessionId: string): Promise<SessionOwner | null> {
        const owner = getLiveOrStartingOwner(sessionId);
        if (!owner) return null;
        if (!owner.taskId) return { ...owner };
        const task = await taskStore.getTask(owner.taskId);
        return task ? { taskId: task.id, projectId: task.projectId } : { taskId: owner.taskId };
    }

    trayStateTracker.onStatusChange(broadcastActivityStatus);

    return {
        createSession,
        createSessionWithMeta,
        setSdkSessionManager,
        setLaunchFence,
        findSession,
        getResumableChat,
        removeSessionFromOwner,
        resumeSession,
        assertResumableFromMobile,
        readSessionHistory,
        drainSessionOutput,
        closeClientSession,
        stopSession,
        drainOwnerSessionsForRemoval,
        withDrainedOwnersForRemoval,
        withTaskCascadeRemoval,
        withProjectRemoval,
        moveSession,
        renameSession,
        getSessionOwner,
        getLiveOrStartingOwner,
        countLiveSessionsByAgent,
        isSdkSession,
        isSessionMobileEligible,
        getMediaSessionContext,
        loadSdkTranscript,
        isSessionVisibleToMobileBroadcast,
        getCliStatuses,
        unresolvedStartupTeardownCount: () => failedStartupTeardowns.size,
        recheckUnresolvedStartupTeardowns,
        isShutdownSignaling,
        prepareForShutdown,
        setRecoveredSessionExitHandler,
        setRecoveredSessionResumeHandler,
        sessionQueue,
    };
}

/** `C:\Windows\System32\cmd.exe` → `cmd`, `/bin/zsh` → `zsh`. */
function shellName(shellPath: string): string {
    const file = shellPath.split(/[/\\]/).pop() ?? shellPath;
    return file.replace(/\.exe$/i, "").toLowerCase();
}

export {
    createSessionLifecycle,
    collectDrainSessionIds,
    extractLastSdkSessionConfig,
    extractLastSdkSessionUsage,
    extractOpenSdkProposedPlans,
    hasPriorSdkTurns,
    hasPriorNonSlashUserPrompt,
};
export type { CreateSessionOpts, InFlightLaunch, SessionOwner, SessionLifecycleDeps };
