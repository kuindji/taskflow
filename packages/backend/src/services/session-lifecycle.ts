import { realFolder } from "../utils/real-folder";
import { withChosenConfig, type SdkConfigChoice } from "./sdk/chosen-config";
import { ConflictError, ForbiddenError } from "./errors";
import type { RecoveredFlowStep } from "./flow-runner";
import type { HtmlRenderService } from "./html-render/html-render-service";
import {
    MSG,
    TERMINAL_SCROLLBACK,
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
    ChatNotifications,
    ClosedChatRestoreResponse,
    ClosedChatsChangedPayload,
    SdkAgentType,
    Task,
    SdkSessionConfig,
    SdkStreamEvent,
    SdkUsageTotals,
    SessionHistoryResponse,
    SessionMode,
    SessionOwnerRef,
    SessionRef,
    SessionStatus,
    TerminalGrid,
    WsEvent,
} from "@taskflow/shared";
import type { BroadcastOptions } from "../ws/terminal-broadcaster";
import { viewerClientOf, type TerminalViewers } from "./terminal-viewers";
import { DEFAULT_GRID, type PtyManager } from "./pty-manager";
import {
    joinTerminalHistory,
    renderTerminalHistory,
    type TerminalHistoryEntry,
} from "./terminal-history";
import type { TaskStore } from "./task-store";
import type { ChatDraftService } from "./chat-draft-service";
import { readChatFile } from "./chat-file-preview";
import type { ClosedChatEntry, ClosedChatStore } from "./closed-chat-store";
import type { ChatNamer } from "./chat-namer";
import { belongsInHistory, closedChatEntry } from "./closed-chat-policy";
import { settleOpenChat } from "./closed-chat-repair";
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
import { stat } from "fs/promises";
import { dirname } from "path";
import { config } from "../config";
import {
    filterMasterSessions,
    filterOwnerSessions,
    filterProjectSessions,
    filterTaskSessions,
    registerSessionVisibilityGate,
} from "./instance-filter";
import { normalizePiLaunchOptions } from "./pi-options";
import { normalizeCodexLaunchOptions } from "./codex-options";
import type { fetchCodexModels, fetchPiModels } from "./runtime-detector";
import { claudeAutoCompactEnv, normalizeClaudeLaunchOptions } from "./claude-options";
import { KIMI_LOCAL_BUILTIN_COMMANDS, parseKimiSlashCommand } from "./sdk/acp-protocol";
import { hasPriorSdkTurns } from "./sdk/prior-turns";
import { firstMessageFromTranscript } from "./first-message";
import {
    acquireNativeSessionLaunchLock,
    captureNativeSessionIds,
    discoverNativeSessionId,
    findNativeSessionId,
    nativeConversationExists,
    newPiSessionPath,
    tryAcquireNativeSessionLaunchLock,
    WRITES_AT_LAUNCH,
} from "./native-session-discovery";
import { createConversationFinder } from "./conversation-finder";
import type { ConversationSearch, NativeSessionDiscovery } from "./conversation-finder";
import {
    accountEnv,
    headlessAgentEnv,
    resolveAgentAccount,
    resumeAccountOverride,
} from "./agent-accounts";
import { KeyedQueue } from "./keyed-queue";
import { isMissingFileError } from "./task-store-helpers";
import { writeFileAtomic } from "./write-file-atomic";
import { normalizeOwner, ownerFromKey, ownerIdOf, ownerKey, sameOwner } from "./session-owner";
import { settleSecretRequests } from "./secrets/secret-request-state";
import { buildShellPath } from "./shell-path";
import { createInputReader } from "./terminal-input";
import type { ClientContext } from "../ws/router";
import { SdkSessionLiveError, type SdkSessionManager } from "./sdk/sdk-session-manager";
import type {
    SdkDriverHandle,
    SdkMediaSink,
    SdkResumedProposedPlan,
    SdkTranscriptSource,
} from "./sdk/types";
import { DISABLED_MEDIA_SINK } from "./media/tool-images";

type SessionOwner = SessionOwnerRef;

/** What becomes of the chats of an owner that goes away: archived tasks keep them. */
interface OwnerRemovalOptions {
    chats: "keep" | "delete";
    beforeLocks?: () => Promise<void>;
}

/** What the hooks of a terminal Claude chat tell. */
export interface ConversationReport {
    /** `TASKFLOW_LAUNCH_ID` of the agent that reports. */
    launchId: string;
    nativeSessionId: string;
    /** The message, when one was sent. */
    prompt?: string;
}

/** One start of a terminal session. A later start of the same session replaces it. */
interface CliLaunch {
    /** Something was sent during this launch. */
    sent: boolean;
    /** A command was typed that may have opened another conversation. */
    mayHaveLeft: boolean;
    readInput: ReturnType<typeof createInputReader>;
    startedAt: number;
    /** Without a ref: a scheduled run. */
    isInternal: boolean;
    /** Only for an agent that doesn't say which conversation it writes. */
    search?: ConversationSearch;
}

/** How long a restore waits for the chat's old process. */
/** Lets the answer reach a session that closes itself before its process stops. */
const SELF_CLOSE_DELAY_MS = 300;
const CLOSING_TIMEOUT_MS = 5_000;
const CLOSING_POLL_MS = 20;
const STOP_ATTEMPTS = 3;
/** Another instance writes a shared task file in place in a few milliseconds. */
const UNREADABLE_OWNER_TIMEOUT_MS = 1_000;
const UNREADABLE_OWNER_POLL_MS = 50;
/** Lines above the screen in saved output that is sent to be read. */
const HISTORY_SCROLLBACK = 2000;
/** An agent that fails this soon after a restore did not find its conversation. */
const RESTORE_PROBATION_MS = 10_000;

const NOT_IN_HISTORY = "This chat is no longer in history.";
const CONVERSATION_GONE = "The agent no longer has this conversation.";
const CONVERSATION_NOT_REOPENED = "The agent couldn't reopen this conversation.";
const EXITED_BEFORE_PUBLICATION = "CLI session exited before publication";

/** Why a restore failed, for the user. */
function restoreFailureReason(error: unknown): string {
    const message = error instanceof Error ? error.message : String(error);
    if (message === EXITED_BEFORE_PUBLICATION) return CONVERSATION_NOT_REOPENED;
    return /no (conversation|rollout) found/i.test(message) ? CONVERSATION_GONE : message;
}

/** False only when the folder is certainly gone. */
async function folderExists(path: string): Promise<boolean> {
    try {
        return (await stat(path)).isDirectory();
    } catch (error) {
        return !isMissingFileError(error);
    }
}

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
    /** With `mode: "sdk"`: run as CLI when the agent's options rule SDK out, instead of failing. */
    cliFallback?: boolean;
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
    /** `stopped`: somebody closed the chat, so its agent did not end by itself. */
    onSessionExited?: (sessionId: string, exitCode: number, stopped?: boolean) => void;
    /** Called when a turn of a chat ends in an error; the chat itself goes on. */
    onTurnFailed?: (sessionId: string, error: string) => void;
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
    /** The session whose notification setting the new one copies. Grants nothing. */
    notificationsFrom?: string;
    /** How long the agent may take to start, instead of the driver's own limit. */
    startTimeoutMs?: number;
    /** The caller hands the resumed SDK chat to `continueAfterRestart` next. */
    continues?: boolean;
    /** Internal pre-registered launch handle from Phase 1 of `resumeSession`. */
    _preRegisteredLaunch?: InFlightLaunch;
}

type ResumeOpts = Pick<
    CreateSessionOpts,
    "continues" | "onSessionExited" | "startTimeoutMs" | "startedBySessionId"
>;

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
    /** Decides the size of new terminals. Absent in tests that don't need it. */
    terminalViewers?: TerminalViewers;
    sdkSessionManager?: SdkSessionManager;
    taskStore: TaskStore;
    /** The history of closed chats. Absent in tests that don't need one. */
    closedChats?: ClosedChatStore;
    /** The unsent texts. Absent in tests that don't need them. */
    chatDrafts?: Pick<ChatDraftService, "forget">;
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
    nativeSessionDiscovery?: NativeSessionDiscovery;
    /** Tests answer this without the real agent homes. */
    nativeConversationExists?: typeof nativeConversationExists;
    /** Work nobody awaits that a restart must still wait for. */
    track?: (work: Promise<void>) => void;
    /** Names new chats. Without it they keep their default name. */
    chatNamer?: ChatNamer;
}

/** A function sees the ref as it is when the change is written, whoever wrote it last. */
type SessionRefPatch = Partial<SessionRef> | ((current: SessionRef) => Partial<SessionRef>);

function patchRef(ref: SessionRef, patch: SessionRefPatch): SessionRef {
    return { ...ref, ...(typeof patch === "function" ? patch(ref) : patch) };
}

/**
 * The name and notification setting a chat got after `ref` was read, from the ref as it was
 * when it was removed.
 */
function changesSince(ref: SessionRef, removed?: SessionRef): Partial<SessionRef> | undefined {
    if (!removed) return undefined;
    const { label, labelSource, notifications } = removed;
    const isRenamed = label !== ref.label || labelSource !== ref.labelSource;
    const isSwitched = notifications !== ref.notifications;
    if (!isRenamed && !isSwitched) return undefined;
    return { ...(isRenamed && { label, labelSource }), ...(isSwitched && { notifications }) };
}

/** A chat, open or in history. */
export interface FoundChat {
    ref: SessionRef;
    owner: SessionOwner;
    isOpen: boolean;
}

/** Where the label of a session comes from that is about to start. */
function startLabelSource({
    label,
    resumeSession,
}: CreateSessionOpts): Pick<SessionRef, "labelSource"> {
    if (resumeSession) return { labelSource: resumeSession.labelSource };
    return { labelSource: label ? "fixed" : "default" };
}

/**
 * What a resume writes, `next`, with what changed on the chat while its agent was
 * starting: its name, its notification setting, and the conversation a terminal chat
 * reported.
 */
function keepChanges(next: SessionRef, current: SessionRef): SessionRef {
    const { label, labelSource, notifications, nativeSessionId } = current;
    return {
        ...next,
        label,
        labelSource,
        notifications,
        ...(next.mode !== "sdk" && nativeSessionId && { nativeSessionId }),
    };
}

interface ResumeReservation {
    session: SessionRef;
    owner: SessionOwner;
    inFlight: InFlightLaunch;
}

export interface RestoreOptions {
    cols?: number;
    rows?: number;
    callerCtx?: ClientContext;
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

function createSessionLifecycle(deps: SessionLifecycleDeps) {
    const {
        apiToken,
        ptyManager,
        taskStore,
        closedChats,
        settingsStore,
        broadcast,
        getPort,
        detectedEditors,
        trayStateTracker,
    } = deps;
    let sdkSessionManager: SdkSessionManager | undefined = deps.sdkSessionManager;
    const nativeSessionDiscovery = deps.nativeSessionDiscovery ?? {
        acquire: acquireNativeSessionLaunchLock,
        tryAcquire: tryAcquireNativeSessionLaunchLock,
        capture: captureNativeSessionIds,
        discover: discoverNativeSessionId,
        find: findNativeSessionId,
    };
    const conversationFinder = createConversationFinder({
        discovery: nativeSessionDiscovery,
        taskStore,
        closedChats,
        instanceId: config.instanceId,
    });
    let preservingSessionsForShutdown = false;
    let acceptingLaunches = true;
    let launchFence = false;
    let acceptingMoves = true;
    const movesInFlight = new Set<Promise<SessionOwner>>();
    let recoveredSessionExitHandler:
        ((session: SessionRef, owner: SessionOwner, exitCode: number) => void) | undefined;
    let recoveredSessionResumeHandler:
        | ((session: SessionRef, owner: SessionOwner) => Promise<RecoveredFlowStep | undefined>)
        | undefined;
    const resumingSessionIds = new Set<string>();
    /** SDK sessions being stopped: whoever stops one retires its chat, not the driver's exit. */
    const stoppingSessions = new Set<string>();
    /**
     * Tell whoever started a chat that it ended. A driver stays silent when it was
     * told to close, so whoever stops the chat calls this.
     */
    const exitReporters = new Map<string, (exitCode: number, stopped: boolean) => void>();
    function reportStopped(sessionId: string): void {
        exitReporters.get(sessionId)?.(0, true);
    }
    const cliLaunches = new Map<string, CliLaunch>();
    /** The last launch of each terminal chat, also after its process ended. */
    const lastLaunchIds = new Map<string, string>();
    /** Restores whose agent is starting. */
    const restoring = new Map<
        string,
        { inFlight: InFlightLaunch; result: Promise<ClosedChatRestoreResponse> }
    >();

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
        if (owner.master) return true;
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

    /** False when the owner does not list the session any more. */
    async function patchOwnedSessionRef(
        owner: SessionOwner,
        sessionId: string,
        patch: SessionRefPatch,
    ): Promise<boolean> {
        let isListed = false;
        // What clients see of a chat that is resuming.
        const prior = priorInterruptedRefs.get(sessionId);
        if (prior) {
            priorInterruptedRefs.set(sessionId, { ...prior, ref: patchRef(prior.ref, patch) });
        }
        if (owner.master) {
            const session = await findOwnedSessionRef(owner, sessionId);
            if (session) {
                isListed = true;
                await taskStore.updateMasterSession(sessionId, patchRef(session, patch));
            }
        } else {
            await updateOwnerSessions(owner, (sessions) =>
                sessions.map((session) => {
                    if (session.id !== sessionId) return session;
                    isListed = true;
                    return patchRef(session, patch);
                }),
            );
        }
        await broadcastOwner(owner);
        return isListed;
    }

    function broadcastClosedChats(
        { taskId, projectId }: SessionOwner,
        closedSessionId?: string,
    ): void {
        const payload: ClosedChatsChangedPayload = {
            ...(taskId ? { taskId } : { projectId }),
            ...(closedSessionId && { closedSessionId }),
        };
        broadcast({ type: MSG.CLOSED_CHATS_CHANGED, payload });
    }

    /** Best effort: the start-up sweep clears a log that stays. */
    async function discardOutputLog(owner: SessionOwner, sessionId: string): Promise<void> {
        await taskStore
            .discardSessionOutput(ownerIdOf(owner), sessionId)
            .catch((error: unknown) => {
                console.error(`[session] Failed to delete the output log of ${sessionId}:`, error);
            });
    }

    /** The session's ref and where it is listed: `owner` first, then everywhere, the archive too. */
    async function locateSessionRef(
        sessionId: string,
        owner?: SessionOwner,
    ): Promise<{ ref: SessionRef; owner: SessionOwner; archived: boolean } | null> {
        const known = owner && (await findOwnedSessionRef(owner, sessionId));
        if (known) return { ref: known, owner, archived: false };
        // Retired before: the usual case for a process that exits after its chat was closed.
        if (owner && closedChats?.get(sessionId)) return null;
        const open = await findSession(sessionId);
        if (open) return { ref: open.session, owner: open.owner, archived: false };
        for (const task of await taskStore.listArchived()) {
            const ref = task.sessions.find((session) => session.id === sessionId);
            if (ref) return { ref, owner: { taskId: task.id }, archived: true };
        }
        return null;
    }

    /**
     * Null when the chat was retired before. Another instance may be writing the task,
     * or was a moment ago: then the chat can still be in it, so this looks again.
     */
    async function locateToRetire(sessionId: string, owner?: SessionOwner) {
        const deadline = Date.now() + UNREADABLE_OWNER_TIMEOUT_MS;
        for (;;) {
            const located = await locateSessionRef(sessionId, owner);
            if (located || !owner || closedChats?.get(sessionId)) return located;
            const unreadable = (await taskStore.ownerRecordState(owner)) === "unreadable";
            if (!unreadable && !(await findOwnedSessionRef(owner, sessionId))) return null;
            if (Date.now() >= deadline) {
                throw new Error("The chat's task can't be read right now. Try again.");
            }
            await Bun.sleep(UNREADABLE_OWNER_POLL_MS);
        }
    }

    async function removeLocatedRef({
        ref,
        owner,
        archived,
    }: {
        ref: SessionRef;
        owner: SessionOwner;
        archived: boolean;
    }): Promise<SessionRef | undefined> {
        if (!archived || !owner.taskId) return removeOwnedSessionRef(owner, ref.id);
        let removed: SessionRef | undefined;
        await taskStore.updateArchived(owner.taskId, (task) => {
            removed = task.sessions.find((session) => session.id === ref.id);
            return { sessions: task.sessions.filter((session) => session !== removed) };
        });
        return removed;
    }

    /**
     * Delete the unsent text of a chat that isn't open. The caller may hold the session's
     * queue. A failure is only logged: the next start sweeps what is left.
     */
    async function forgetDraft(sessionId: string): Promise<void> {
        await deps.chatDrafts?.forget(sessionId).catch((error: unknown) => {
            console.error(`[session] Failed to delete the unsent text of ${sessionId}:`, error);
        });
    }

    /**
     * Take a session that ended out of its owner: a chat goes into history, the
     * rest is deleted. The caller holds the session's queue and no owner lock.
     * Harmless when the session was retired before. When the chat can't be stored
     * it stays open, as interrupted, and this throws.
     */
    async function retireQueued(
        sessionId: string,
        knownOwner?: SessionOwner,
        failedRestore: Pick<SessionRef, "closedAt" | "restoreError"> = {},
    ): Promise<void> {
        const located = await locateToRetire(sessionId, knownOwner);
        if (!located) {
            await forgetDraft(sessionId);
            const entry = closedChats?.get(sessionId);
            const owner = entry?.owner ?? knownOwner;
            if (!owner) return;
            if (entry) await findLateConversation(entry);
            // Its last output may have come after it was closed. Nothing more: whatever
            // deleted the ref deleted the rest, and the start-up sweep takes orphans.
            await discardOutputLog(owner, sessionId);
            return;
        }
        const { owner, archived } = located;
        if (located.ref.instance && located.ref.instance !== config.instanceId) return;
        const launch = cliLaunches.get(sessionId);
        if (launch && closedChats && !owner.master) {
            await lookBeforeRetiring(sessionId, launch, located);
        }
        const nativeSessionId = located.ref.nativeSessionId ?? launch?.search?.nativeSessionId;
        const ref: SessionRef = {
            ...located.ref,
            ...failedRestore,
            ...(nativeSessionId && { nativeSessionId }),
            ...(launch?.sent && { messaged: true }),
        };
        const removeRef = () => removeLocatedRef(located);
        const keepOpen = async (error: unknown): Promise<never> => {
            console.error(`[session] Failed to move chat ${sessionId} into history:`, error);
            if (!archived) await markInterrupted(owner, sessionId);
            throw error;
        };

        if (
            !closedChats ||
            !(await belongsInHistory(ref, owner, { store: closedChats, taskStore }).catch(keepOpen))
        ) {
            await removeRef();
            await forgetDraft(sessionId);
            await taskStore.deleteSessionHistory(ownerIdOf(owner), sessionId);
            await closedChats?.remove(sessionId);
            await broadcastOwner(owner);
            return;
        }

        try {
            await closedChats.put(closedChatEntry(ref, owner));
            const removed = await removeRef().catch(async (error: unknown) => {
                // The error alone proves nothing: the write may have worked.
                const entry = closedChats.get(sessionId);
                const again = await locateSessionRef(sessionId);
                if (!entry) return undefined;
                if (!again) {
                    // The owner was deleted meanwhile, and its history with it.
                    if ((await taskStore.ownerRecordState(owner)) === "absent") {
                        await closedChats.remove(sessionId);
                    }
                    return undefined;
                }
                // Another instance archived the task meanwhile. The chat closes all the same.
                if (again.archived && !archived && again.owner.taskId === owner.taskId) {
                    return removeLocatedRef(again);
                }
                await settleOpenChat({ store: closedChats, taskStore }, entry, again.owner);
                throw error;
            });
            const changes = changesSince(ref, removed);
            if (changes) {
                await closedChats.patch(sessionId, (current) => ({
                    ...current,
                    ref: patchRef(current.ref, changes),
                }));
            }
        } catch (error) {
            await keepOpen(error);
        }
        await forgetDraft(sessionId);
        await discardOutputLog(owner, sessionId);
        await broadcastOwner(owner);
        broadcastClosedChats(owner, sessionId);
        // Nobody waits for this: the name comes when the chat is in history.
        deps.chatNamer?.nameFromAgentFiles(sessionId);
    }

    /**
     * Store the conversation a search found, unless the chat was closed or started
     * again since, or another chat may have written it. The caller holds the
     * session's queue.
     */
    async function claimNativeIdQueued(
        sessionId: string,
        launch: CliLaunch,
        nativeSessionId: string,
        owner = currentOwnerOf(sessionId),
    ): Promise<void> {
        if (!launch.search || cliLaunches.get(sessionId) !== launch) return;
        // An internal session has no ref, but its conversation is still not another chat's.
        const isListed = Boolean(owner && (await findOwnedSessionRef(owner, sessionId)));
        if (!isListed && !launch.isInternal) return;
        if (!(await conversationFinder.take(launch.search, nativeSessionId))) return;
        if (owner && isListed) await patchOwnedSessionRef(owner, sessionId, { nativeSessionId });
    }

    /** Look for the conversation of a terminal chat that was used, now that its agent is quiet. */
    async function lookForConversation(sessionId: string): Promise<void> {
        const launch = cliLaunches.get(sessionId);
        if (!launch?.search) return;
        try {
            await conversationFinder.look(launch.search, (nativeSessionId) =>
                sessionQueue.run(sessionId, () =>
                    claimNativeIdQueued(sessionId, launch, nativeSessionId),
                ),
            );
        } catch (error) {
            console.error(`[session] Failed to find the conversation of ${sessionId}:`, error);
        }
    }

    /** The last look of a chat that closes. The caller holds the session's queue. */
    async function lookBeforeRetiring(
        sessionId: string,
        launch: CliLaunch,
        { owner, archived }: { owner: SessionOwner; archived: boolean },
    ): Promise<void> {
        const { search } = launch;
        if (!search) return;
        try {
            await conversationFinder.look(search, (nativeSessionId) =>
                archived
                    ? conversationFinder.take(search, nativeSessionId)
                    : claimNativeIdQueued(sessionId, launch, nativeSessionId, owner),
            );
        } catch (error) {
            console.error(`[session] Failed to find the conversation of ${sessionId}:`, error);
        }
    }

    /**
     * Its agent may have written the conversation of a closed chat just before it
     * ended. The caller holds the session's queue.
     */
    async function findLateConversation({ ref, owner }: ClosedChatEntry): Promise<void> {
        const launch = cliLaunches.get(ref.id);
        if (!launch?.search || ref.nativeSessionId) return;
        await lookBeforeRetiring(ref.id, launch, { owner, archived: true });
        const { nativeSessionId } = launch.search;
        if (!nativeSessionId) return;
        await patchChat({ ref, owner, isOpen: false }, { nativeSessionId });
        deps.chatNamer?.nameFromAgentFiles(ref.id);
    }

    /** Show a chat whose process is gone as one to resume or close. Best effort: a restart does it too. */
    async function markInterrupted(owner: SessionOwner, sessionId: string): Promise<void> {
        await patchOwnedSessionRef(owner, sessionId, { state: "interrupted" }).catch(
            (error: unknown) => {
                console.error(`[session] Failed to mark ${sessionId} interrupted:`, error);
            },
        );
    }

    /** An agent's one-shot run, whose conversation no chat may take. Returns what to call at its end. */
    function noteHeadlessRun(run: { type: AgentType; cwd: string }): () => void {
        const search: ConversationSearch = {
            ...run,
            cwd: realFolder(run.cwd),
            baseline: new Set(),
            startedAt: Date.now(),
            wasUsed: () => true,
        };
        conversationFinder.add(search);
        return () => conversationFinder.settle(search);
    }

    /** Whatever a client types into a terminal session. */
    function noteSessionInput(sessionId: string, data: string): void {
        const launch = cliLaunches.get(sessionId);
        if (!launch) return;
        const input = launch.readInput(data);
        if (input.mayLeaveConversation) launch.mayHaveLeft = true;
        if (launch.sent || !input.isSent) return;
        launch.sent = true;
        void sessionQueue
            .run(sessionId, async () => {
                const owner = currentOwnerOf(sessionId);
                const ref = owner && (await findOwnedSessionRef(owner, sessionId));
                if (!ref || ref.messaged || !isAgentType(ref.type)) return;
                await patchOwnedSessionRef(owner, sessionId, { messaged: true });
            })
            .catch((error: unknown) => {
                console.error(`[session] Failed to note a message in ${sessionId}:`, error);
            });
    }

    /**
     * Delete a closed chat for good, unless it is open: then its transcript and
     * media are in use, and start-up repair drops the entry. The caller holds the
     * session's queue.
     */
    async function deleteEntryQueued(sessionId: string): Promise<ClosedChatEntry | undefined> {
        if (!closedChats?.get(sessionId) || (await findSession(sessionId))) return undefined;
        return closedChats.remove(sessionId);
    }

    /** Delete those of `candidates` that are still due when their turn comes. */
    async function deleteEntries(
        candidates: Iterable<ClosedChatEntry>,
        isDue: (entry: ClosedChatEntry) => boolean | Promise<boolean>,
    ): Promise<void> {
        const changed = new Map<string, SessionOwner>();
        for (const { ref } of candidates) {
            try {
                await sessionQueue.run(ref.id, async () => {
                    const entry = closedChats?.get(ref.id);
                    if (!entry || !(await isDue(entry))) return;
                    const removed = await deleteEntryQueued(ref.id);
                    if (removed) changed.set(ownerKey(removed.owner), removed.owner);
                });
            } catch (error) {
                console.error(`[closed-chats] Failed to delete ${ref.id}:`, error);
            }
        }
        for (const owner of changed.values()) broadcastClosedChats(owner);
    }

    /**
     * Delete chats closed more than 30 days ago, and those of owners that were
     * deleted: by another instance, or just before a crash. A deletion mark alone
     * is not enough, because the deletion may have failed. Runs at start-up and daily.
     */
    async function purgeClosedChats(): Promise<void> {
        if (!closedChats) return;
        const now = Date.now();
        const deletedOwners = await closedChats.deletedOwners(now);
        await deleteEntries(
            new Set([...closedChats.expired(now), ...closedChats.ofOwners(deletedOwners)]),
            async (entry) =>
                closedChats.expired(now).includes(entry) ||
                (deletedOwners.has(ownerIdOf(entry.owner)) &&
                    (await taskStore.ownerRecordState(entry.owner)) === "absent"),
        );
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

        /** Antigravity Remote Control exists only in the CLI; ACP rejects it. */
        const optionsNeedCli = (type: AgentType, settings: AppSettings): boolean => {
            const effective = mergeAgentOptions(
                settingsToAgentOptions(type, settings),
                opts.agentOptions,
            );
            return effective.type === "antigravity" && !!effective.remoteControl;
        };

        const forcedCli =
            opts.type === "shell" || opts.type === "editor" || Boolean(opts.remoteControl);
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
            return opts.cliFallback && settings && optionsNeedCli(opts.type, settings)
                ? "cli"
                : "sdk";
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
        return optionsNeedCli(opts.type, settings) ? "cli" : "sdk";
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

    /** The notification setting of new chats that no owner lists yet. */
    const settingsBeforeListed = new Map<string, ChatNotifications | undefined>();

    /** The setting of the session that starts another. It may be starting itself, or closed. */
    async function notificationsOf(
        starterId: string | undefined,
    ): Promise<ChatNotifications | undefined> {
        if (!starterId) return undefined;
        if (settingsBeforeListed.has(starterId)) return settingsBeforeListed.get(starterId);
        // In its queue, so that a move never hides it.
        const starter = await sessionQueue.run(starterId, () => findChat(starterId));
        return starter?.ref.notifications;
    }

    /** What the terminal of a resumed session shows above the output of its new process. */
    async function renderForResume(
        ownerId: string,
        sessionId: string,
        { cols = DEFAULT_GRID.cols, rows = DEFAULT_GRID.rows }: Partial<TerminalGrid>,
    ): Promise<SessionHistoryResponse & { grid: TerminalGrid }> {
        const grid = { cols, rows };
        const entries = await taskStore.getSessionHistoryEntries(ownerId, sessionId);
        const options = { scrollback: TERMINAL_SCROLLBACK };
        return { ...(await renderTerminalHistory(entries, grid, options)), grid };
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
        const notifications = opts.resumeSession
            ? opts.resumeSession.notifications
            : await notificationsOf(opts.notificationsFrom);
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
            if (!opts.resumeSession) settingsBeforeListed.set(sessionId, notifications);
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
            let autoCompactTokens: number | undefined;
            let autoCompactEnv: Record<string, string> = {};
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
                        // From Settings on a resume, too: the limit isn't part of the chat.
                        autoCompactTokens = currentSettings[type].autoCompactTokens;
                        if (type === "claude")
                            autoCompactEnv = claudeAutoCompactEnv(autoCompactTokens);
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
                        autoCompactTokens,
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
                    internal: opts.internal,
                });
                sdkLaunchRegistered = true;

                // Set by the reservation, and maybe renamed since.
                if (opts.resumeSession && !priorInterruptedRefs.has(sessionId)) {
                    priorInterruptedRefs.set(sessionId, {
                        ref: { ...opts.resumeSession },
                        ownerKey: targetOwnerKey,
                    });
                }

                const skillPath = await ensureInternalAgentSkillFile(config.agentSkillsDir);
                const basePrompt = buildSystemPrompt(!task, !!flow);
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
                    ...autoCompactEnv,
                };
                if (task) sdkEnv.TASKFLOW_TASK_ID = task.id;
                if (project) sdkEnv.TASKFLOW_PROJECT_ID = project.id;
                if (flow) {
                    sdkEnv.TASKFLOW_FLOW_ID = flow.flowId;
                    sdkEnv.TASKFLOW_ACTION_ENTRY_ID = flow.actionEntryId;
                }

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
                let exitReported = false;
                const reportExit = (exitCode: number, stopped: boolean) => {
                    if (exitReported) return;
                    exitReported = true;
                    if (exitReporters.get(sessionId) === reportExit)
                        exitReporters.delete(sessionId);
                    onSessionExited?.(sessionId, exitCode, stopped);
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
                            autoCompactTokens,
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
                                    if (
                                        event.type === "turn.completed" &&
                                        event.status === "failed"
                                    ) {
                                        opts.onTurnFailed?.(
                                            sessionId,
                                            event.error ?? "The agent's turn failed",
                                        );
                                    }
                                } else {
                                    earlyEvents.push(event);
                                }
                            },
                            onNativeSessionId(nativeId) {
                                capturedNativeSessionId = nativeId;
                                conversationFinder.noteTaken(nativeId);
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
                                if (stoppingSessions.has(sessionId)) {
                                    // Its last events are still being written. Whoever stops it
                                    // retires the chat and tells the clients.
                                    if (launch.published) reportExit(exitCode, true);
                                    return;
                                }
                                const retired = sessionQueue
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
                                        await retireQueued(sessionId, owner);
                                    })
                                    .catch((err: unknown) => {
                                        console.error(
                                            `[sdk] Failed to clean up exited session ${sessionId}:`,
                                            err,
                                        );
                                    });
                                deps.track?.(retired);
                                if (!launch.published) return;
                                if (!opts.internal) {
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
                                }
                                reportExit(exitCode, false);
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
                    continues: opts.continues,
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
                    ...startLabelSource(opts),
                    automatedOpening: opts.resumeSession
                        ? opts.resumeSession.automatedOpening
                        : Boolean(flow || opts.internal),
                    createdAt: opts.resumeSession?.createdAt ?? new Date().toISOString(),
                    instance: config.instanceId,
                    bootId: config.bootId,
                    state: "live",
                    cwd,
                    ...(effectiveAgentOptions && { agentOptions: effectiveAgentOptions }),
                    ...(accountHomeDir && { agentHomeDir: accountHomeDir }),
                    ...(flow && { flow }),
                    ...(capturedNativeSessionId && { nativeSessionId: capturedNativeSessionId }),
                    ...(opts.trayExclude && { trayExclude: true }),
                    ...(notifications && { notifications }),
                    ...(opts.internal && { internal: true }),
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
                        await replaceResumedRef(spawnOwner, opts.resumeSession);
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
                                if (opts.resumeSession) {
                                    await replaceResumedRef(spawnOwner, sessionRef);
                                } else {
                                    await addOwnedSessionRef(spawnOwner, sessionRef);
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
                            exitReporters.set(sessionId, reportExit);
                            startingOwners.delete(sessionId);
                            settingsBeforeListed.delete(sessionId);
                            priorInterruptedRefs.delete(sessionId);
                            inFlight.settledSessionId = sessionId;

                            // A restart may have come before the chat had its name.
                            const firstMessage = firstMessageFromTranscript(priorRecords);
                            if (firstMessage) {
                                deps.chatNamer?.noteMessage(sessionId, firstMessage);
                            }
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

                if (opts.internal) {
                    // Whoever runs it sends the prompt, once it has written down the run.
                } else if (prompt && !opts.resumeSession && !arePhonesPaired()) {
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
            const launchId = crypto.randomUUID();
            const taskflowEnv: Record<string, string> = {
                TASKFLOW_API_URL: backendHttpOrigin(getPort()),
                TASKFLOW_API_TOKEN: apiToken,
                TASKFLOW_SESSION_ID: sessionId,
                TASKFLOW_LAUNCH_ID: launchId,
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
            const sizeNow = () =>
                deps.terminalViewers?.startGrid(sessionId, { cols, rows }) ?? { cols, rows };
            // Before the last checks, because it takes a moment. The process then starts at
            // the size this was rendered at.
            const restored = opts.resumeSession
                ? await renderForResume(ownerId, sessionId, sizeNow())
                : undefined;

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
            const cliLaunch: CliLaunch = {
                sent: Boolean(prompt) && !opts.resumeSession,
                mayHaveLeft: false,
                readInput: createInputReader(),
                startedAt: Date.now(),
                isInternal: opts.internal ?? false,
            };
            const resumedNativeId = opts.resumeSession?.nativeSessionId;
            const search: ConversationSearch | undefined =
                isAgentType(type) && (needsNativeDiscovery || resumedNativeId)
                    ? {
                          type,
                          cwd: realFolder(cwd),
                          homeDir: accountHomeDir,
                          baseline: new Set(),
                          startedAt: cliLaunch.startedAt,
                          wasUsed: () => cliLaunch.sent,
                          mayHaveLeft: () => cliLaunch.mayHaveLeft,
                          ...(resumedNativeId && { nativeSessionId: resumedNativeId }),
                      }
                    : undefined;
            cliLaunch.search = search;
            // Before the baseline is taken: a chat that ends meanwhile can still have
            // written a conversation that the baseline misses.
            const releaseNativeLaunchLock =
                search && acquiredNativeLaunchLock
                    ? conversationFinder.begin(search, acquiredNativeLaunchLock)
                    : null;
            if (search && !releaseNativeLaunchLock) conversationFinder.add(search);
            try {
                if (search && needsNativeDiscovery) {
                    search.baseline = await nativeSessionDiscovery.capture(
                        search.type,
                        search.cwd,
                        accountHomeDir,
                    );
                }
                if (inFlight.cancelled || isAnyTargetRemoving() || launchesRefused()) {
                    throw new Error("Session launch was cancelled");
                }
                // A CLI session's token can't be revoked, so this is the last chance to refuse.
                if (!arePhonesPaired()) {
                    throw new Error("Mobile session was revoked during launch");
                }
            } catch (error) {
                if (search) conversationFinder.settle(search);
                await releaseNativeLaunchLock?.();
                throw error;
            }

            const ownerNow = (): SessionOwner => owners.get(sessionId) ?? spawnOwner;
            const appendToLog = ({ data, sequence, ...rest }: TerminalHistoryEntry) => {
                void sessionQueue
                    .run(sessionId, () =>
                        taskStore.appendSessionOutput(
                            ownerIdOf(ownerNow()),
                            sessionId,
                            sequence,
                            data,
                            rest,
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
            };
            let cliPublished = false;
            let cliAbortedBeforePublish = false;
            let cliExitedBeforePublish = false;
            cliLaunch.startedAt = Date.now();
            const wasReplaced = () => cliLaunches.get(sessionId) !== cliLaunch;
            // From here until `started`, nothing waits. That applies a size that changed since.
            deps.terminalViewers?.starting(sessionId, callerCtx && viewerClientOf(callerCtx));
            const startGrid = restored?.grid ?? sizeNow();
            cliLaunches.set(sessionId, cliLaunch);
            lastLaunchIds.set(sessionId, launchId);

            try {
                ptyManager.spawn({
                    id: sessionId,
                    command,
                    args,
                    cwd,
                    env: { ...taskflowEnv, ...specEnv, ...accountSpawnEnv, ...autoCompactEnv },
                    initialInput: specInitialInput,
                    ...(restored && {
                        initialOutput: restored.data,
                        startSequence: restored.lastSequence,
                    }),
                    ...startGrid,
                    onData: (data, sequence, grid) => {
                        if (wasReplaced()) return;
                        appendToLog({ data, sequence, grid });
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
                    onExit: (exitCode, closed) => {
                        if (search) conversationFinder.end(search);
                        if (wasReplaced()) {
                            // The chat was closed and opened again since: what is there now
                            // belongs to the new process.
                            if (search) conversationFinder.settle(search);
                            onSessionExited?.(sessionId, exitCode);
                            return;
                        }
                        if (!cliPublished) {
                            cliExitedBeforePublish = true;
                        }
                        if (
                            preservingSessionsForShutdown ||
                            cliAbortedBeforePublish ||
                            (!cliPublished && Boolean(opts.resumeSession))
                        ) {
                            if (search) conversationFinder.settle(search);
                            void sessionQueue.run(sessionId, async () => {
                                owners.delete(sessionId);
                                if (!wasReplaced()) cliLaunches.delete(sessionId);
                            });
                            if (!opts.internal) {
                                trayStateTracker.clearSession(sessionId);
                            }
                            deps.terminalViewers?.ended(sessionId);
                            return;
                        }
                        // Restored, and gone at once by itself: the conversation could not be
                        // reopened. The caller was told `resumed` by then; history says what happened.
                        const restoredClosedAt = opts.resumeSession?.closedAt;
                        const restoreFailed =
                            restoredClosedAt !== undefined &&
                            exitCode !== 0 &&
                            !closed &&
                            !cliLaunch.sent &&
                            Date.now() - cliLaunch.startedAt < RESTORE_PROBATION_MS;
                        // Read the owner before the queued cleanup below drops it.
                        const mobileVisible =
                            !opts.internal &&
                            cliPublished &&
                            isOwnerVisibleToMobileBroadcast(ownerNow());
                        void sessionQueue
                            .run(sessionId, async () => {
                                const owner = ownerNow();
                                owners.delete(sessionId);
                                try {
                                    await retireQueued(
                                        sessionId,
                                        owner,
                                        restoreFailed
                                            ? {
                                                  closedAt: restoredClosedAt,
                                                  restoreError: CONVERSATION_NOT_REOPENED,
                                              }
                                            : undefined,
                                    );
                                } finally {
                                    if (search) conversationFinder.settle(search);
                                    if (!wasReplaced()) cliLaunches.delete(sessionId);
                                }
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
                        deps.terminalViewers?.ended(sessionId);
                        onSessionExited?.(sessionId, exitCode);
                    },
                });
            } catch (error) {
                if (!wasReplaced()) cliLaunches.delete(sessionId);
                deps.terminalViewers?.ended(sessionId);
                if (search) conversationFinder.settle(search);
                await releaseNativeLaunchLock?.();
                throw error;
            }
            if (restored) {
                const { grid, lastSequence: sequence } = restored;
                appendToLog({ data: "", sequence, grid, restart: true });
            }
            deps.terminalViewers?.started(sessionId);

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
                                throw new Error(EXITED_BEFORE_PUBLICATION);
                            }
                            // A resumed chat from before the field stays unknown.
                            const messaged =
                                cliLaunch.sent ||
                                (opts.resumeSession ? opts.resumeSession.messaged : false);
                            const sessionRef: SessionRef = {
                                id: sessionId,
                                type,
                                mode: "cli",
                                label:
                                    opts.label ??
                                    opts.resumeSession?.label ??
                                    getDefaultSessionLabel(type, accountName),
                                ...startLabelSource(opts),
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
                                ...(isAgentType(type) && messaged !== undefined && { messaged }),
                                ...(opts.trayExclude && { trayExclude: true }),
                                ...(opts.remoteControl &&
                                    type === "claude" && { remoteControl: true }),
                                ...(notifications && { notifications }),
                            };
                            if (opts.resumeSession) {
                                // Hide the tentative live CLI ref from concurrent readers until
                                // post-write validation commits or rollback restores interrupted.
                                priorInterruptedRefs.set(sessionId, {
                                    ref:
                                        (await findOwnedSessionRef(spawnOwner, sessionId)) ??
                                        opts.resumeSession,
                                    ownerKey: targetOwnerKey,
                                });
                            }
                            try {
                                if (opts.resumeSession) {
                                    await replaceResumedRef(spawnOwner, sessionRef);
                                } else {
                                    await addOwnedSessionRef(spawnOwner, sessionRef);
                                }

                                if (
                                    opts.resumeSession &&
                                    (cliExitedBeforePublish || !ptyManager.has(sessionId))
                                ) {
                                    await replaceResumedRef(spawnOwner, opts.resumeSession);
                                    startingOwners.delete(sessionId);
                                    throw new Error(EXITED_BEFORE_PUBLICATION);
                                }

                                if (ptyManager.has(sessionId)) {
                                    cliPublished = true;
                                    settingsBeforeListed.delete(sessionId);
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
                    if (opts.resumeSession) deps.chatNamer?.nameFromAgentFiles(sessionId);
                    else if (prompt) deps.chatNamer?.noteMessage(sessionId, prompt);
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

            if (search && releaseNativeLaunchLock) {
                if (cliLaunch.sent || WRITES_AT_LAUNCH.has(search.type)) {
                    // Until the id is stored, only the lock keeps other instances off it.
                    void nativeSessionDiscovery
                        .discover(
                            search.type,
                            search.cwd,
                            search.baseline,
                            search.startedAt,
                            search.homeDir,
                        )
                        .then(async (nativeSessionId) => {
                            if (!nativeSessionId) return;
                            await sessionQueue.run(sessionId, () =>
                                claimNativeIdQueued(sessionId, cliLaunch, nativeSessionId),
                            );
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
                } else {
                    await releaseNativeLaunchLock();
                }
            }

            return { sessionId, mode: "cli" };
        } catch (error) {
            startingOwners.delete(sessionId);
            if (sdkLaunchRegistered) {
                sdkSessionManager?.endSessionLaunch(sessionId, { cleanupToken: true });
            }
            throw error;
        } finally {
            settingsBeforeListed.delete(sessionId);
            if (ownsInFlightRegistration) {
                unregisterInFlightLaunch(inFlight);
            }
        }
    }

    async function createSession(opts: CreateSessionOpts): Promise<string> {
        const result = await createSessionWithMeta(opts);
        return result.sessionId;
    }

    /** Sends the prompt of an internal chat. Rejects when the chat doesn't take it. */
    async function startInternalChat(sessionId: string, prompt: string): Promise<void> {
        await sdkSessionManager?.sendPrompt(sessionId, prompt);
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

    /** The caller names the new chat, never the workspace or the files to read. */
    async function chatStarters(sessionId: string, ctx: ClientContext): Promise<string[]> {
        const owner = getLiveOrStartingOwner(sessionId);
        if (
            !owner ||
            !sdkSessionManager?.isLive(sessionId) ||
            sdkSessionManager.isInternal(sessionId)
        )
            return [];

        const open = filterOwnerSessions(
            await listOwnedSessionRefs(owner),
            config.instanceId,
            ownerKey(owner),
        );
        const closed = closedChats?.list(owner) ?? [];
        const candidates = [
            ...open.map((ref) => ({ ref, closed: false })),
            ...closed.map(({ ref }) => ({ ref, closed: true })),
        ]
            .filter(
                ({ ref }) =>
                    ref.id !== sessionId &&
                    ref.instance === config.instanceId &&
                    ref.mode === "sdk" &&
                    !ref.flow &&
                    !ref.internal &&
                    // Older history dropped origin. A fixed name can be a flow step or schedule.
                    !(
                        ref.automatedOpening ??
                        (ref.labelSource === "fixed" || ref.label.startsWith("[Scheduled] "))
                    ),
            )
            .sort((a, b) => Date.parse(b.ref.createdAt) - Date.parse(a.ref.createdAt));

        // Cap both the number of files opened and the size of each prefix, even when
        // this workspace has hundreds of empty or identical chats.
        const starters = new Set<string>();
        for (const { ref, closed: inHistory } of candidates.slice(0, 20)) {
            const text = inHistory
                ? await closedChats?.readStarter(ref.id)
                : await taskStore.readSdkChatStarter(ownerIdOf(owner), ref.id);
            if (text) starters.add(text);
            if (starters.size === 5) break;
        }
        if (
            ctx.principal === "mobile" &&
            (!(await isOwnerActiveForMobile(owner)) || !isMobilePairingActive(ctx.mobileSessionId))
        )
            return [];
        const current = getLiveOrStartingOwner(sessionId);
        if (
            !current ||
            !sameOwner(current, owner) ||
            isOwnerRemoving(ownerKey(owner)) ||
            !sdkSessionManager.isLive(sessionId) ||
            sdkSessionManager.isClosing(sessionId)
        )
            return [];
        return [...starters];
    }

    async function previewChatFile(sessionId: string, path: string, ctx: ClientContext) {
        const context = await getMediaSessionContext(sessionId);
        if (!context?.cwd) throw new Error("File unavailable");
        const preview = await readChatFile(taskStore, context.cwd, path);
        // The chat may have been archived or the phone unpaired during the read.
        if (ctx.principal === "mobile") {
            if (!(await isSessionMobileEligible(sessionId))) throw new Error("File unavailable");
            assertPaired(ctx);
        }
        return preview;
    }

    async function isSessionMobileEligible(sessionId: string): Promise<boolean> {
        if (ptyManager.has(sessionId) || sdkSessionManager?.isInternal(sessionId)) return false;
        const liveOwner = getLiveOrStartingOwner(sessionId);
        if (liveOwner && sdkSessionManager?.has(sessionId)) {
            return isOwnerActiveForMobile(liveOwner);
        }
        const found = await findSession(sessionId);
        if (found?.session.mode !== "sdk" || found.session.internal) return false;
        return isOwnerActiveForMobile(liveOwner ?? found.owner);
    }

    /**
     * Whether a chat can have an unsent text. "unknown" while it closes, and when a file that
     * may have it can't be read. Never waits for the session's queue: closing a chat holds it
     * and waits for the draft.
     */
    async function chatDraftState(sessionId: string): Promise<"open" | "closed" | "unknown"> {
        if (sdkSessionManager?.isClosing(sessionId)) return "unknown";
        const isPublished = publishedLiveGenerations.has(sessionId);
        if (isPublished && sdkSessionManager?.isLive(sessionId)) {
            return sdkSessionManager.isInternal(sessionId) ? "closed" : "open";
        }
        const unreadable = new Set<string>();
        // Twice: a chat that moves meanwhile can be missed once, but it joins its new owner
        // before it leaves the old one.
        for (let pass = 0; pass < 2; pass += 1) {
            const owners = [
                ...(await taskStore.listTasks(undefined, unreadable)),
                ...(await taskStore.listProjects(unreadable)),
                { sessions: taskStore.getMasterSessions(unreadable) },
            ];
            const ref = owners
                .flatMap(({ sessions }) => sessions)
                .find((session) => session.id === sessionId);
            if (!ref) continue;
            const isOpenChat =
                ref.mode === "sdk" && !ref.internal && ref.instance === config.instanceId;
            return isOpenChat ? "open" : "closed";
        }
        return unreadable.size > 0 ? "unknown" : "closed";
    }

    /** Whether a phone may use this terminal session, running or saved. */
    async function isTerminalMobileEligible(sessionId: string): Promise<boolean> {
        if (sdkSessionManager?.has(sessionId)) return false;
        const liveOwner = currentOwnerOf(sessionId);
        if (liveOwner && ptyManager.has(sessionId)) {
            return isOwnerVisibleToMobileBroadcast(liveOwner);
        }
        const found = await findSession(sessionId);
        return (
            found !== null &&
            found.session.mode !== "sdk" &&
            isOwnerVisibleToMobileBroadcast(found.owner) &&
            isOwnerActiveForMobile(found.owner)
        );
    }

    /**
     * Throws unless a phone may use this running terminal now; other clients always may.
     * From memory, so that input behind it keeps its order.
     */
    function assertLiveTerminalForMobile(sessionId: string, ctx: ClientContext): void {
        if (ctx.principal !== "mobile") return;
        assertPaired(ctx);
        const owner = ptyManager.has(sessionId) ? currentOwnerOf(sessionId) : undefined;
        if (!owner) throw new Error("This terminal isn't running");
        if (!isOwnerVisibleToMobileBroadcast(owner)) {
            throw new Error("Session is not accessible from mobile");
        }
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
     * Media mint and redemption (`MediaAccessDeps.sessionContext`): live sessions,
     * published or not, and saved transcripts alike. Null when the session is gone
     * or closing, or its owner is being removed. Master sessions have no workspace fallback: their cwd is the
     * SessionRef's, else null. Not `loadSdkTranscript`, which refuses live sessions.
     */
    async function getMediaSessionContext(
        sessionId: string,
    ): Promise<{ cwd: string | null } | null> {
        if (!getLiveOrStartingOwner(sessionId)) {
            // Saved transcript: resolve and validate the persisted owner under
            // `sessionQueue`, as the transcript loader does.
            const saved = await sessionQueue.run(sessionId, async () => {
                if (getLiveOrStartingOwner(sessionId)) return "live" as const;
                const found = await findSession(sessionId);
                if (!found || isOwnerRemoving(ownerKey(found.owner))) return null;
                const cwd = found.session.cwd ?? (await ownerWorkspaceDir(found.owner));
                if (getLiveOrStartingOwner(sessionId)) return "live" as const;
                // A close marks the session closing, then leaves the queue for teardown.
                if (sdkSessionManager?.isClosing(sessionId)) return null;
                return isOwnerRemoving(ownerKey(found.owner)) ? null : { cwd, owner: found.owner };
            });
            if (saved === null) return null;
            if (saved !== "live") {
                // Synchronously after leaving the queue: still not closing, owner still not being removed.
                if (sdkSessionManager?.isClosing(sessionId)) return null;
                return isOwnerRemoving(ownerKey(saved.owner)) ? null : { cwd: saved.cwd };
            }
        }

        const owner = getLiveOrStartingOwner(sessionId);
        if (!owner || isOwnerRemoving(ownerKey(owner))) return null;
        const found = await findSession(sessionId);
        const refCwd =
            found && ownerKey(found.owner) === ownerKey(owner) ? found.session.cwd : undefined;
        const cwd = refCwd ?? (await ownerWorkspaceDir(owner));
        // Synchronously after the last await (the SDK read path's pattern): the
        // session's current owner, not being removed, not closing.
        const current = getLiveOrStartingOwner(sessionId);
        if (!current || ownerKey(current) !== ownerKey(owner)) return null;
        if (isOwnerRemoving(ownerKey(current))) return null;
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

    /** Any owner that is not being removed. */
    function isOwnerVisibleToMobileBroadcast(owner: SessionOwner | undefined): boolean {
        return owner !== undefined && !isOwnerRemoving(ownerKey(owner));
    }

    function isSessionVisibleToMobileBroadcast(sessionId: string): boolean {
        if (exitingMobileEligibleSessionIds.has(sessionId)) return true;
        const owner = currentOwnerOf(sessionId);
        if (ptyManager.has(sessionId)) {
            // Once its owner is published.
            return isOwnerVisibleToMobileBroadcast(owner);
        }
        if (!publishedLiveGenerations.has(sessionId)) return false;
        if (sdkSessionManager?.isInternal(sessionId)) return false;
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

    function assertPaired(ctx: ClientContext): void {
        if (!isMobilePairingActive(ctx.mobileSessionId)) {
            throw new Error("Mobile session has been revoked");
        }
    }

    /** Refuses a mobile caller that may not act on a session of this owner. */
    async function assertMobileChatAccess(
        callerCtx: ClientContext | undefined,
        owner: SessionOwner | undefined,
    ): Promise<void> {
        if (callerCtx?.principal !== "mobile") return;
        assertPaired(callerCtx);
        if (!owner || !(await isOwnerActiveForMobile(owner))) {
            throw new Error("Session is not accessible from mobile");
        }
        assertPaired(callerCtx);
    }

    /** The mobile checks of `resumeSession`, for a caller that must know before it begins. */
    async function assertResumableFromMobile(sessionId: string, ctx: ClientContext): Promise<void> {
        const found = await findSession(sessionId);
        if (!found) throw new Error(`Session not found: ${sessionId}`);
        await assertMobileChatAccess(ctx, found.owner);
    }

    /**
     * Resume an interrupted session, in three phases that never nest a queue:
     * 1. In the session's queue: find the ref and reserve the launch (`reserveResume`).
     * 2. Outside it: start the driver or the PTY (`launchReserved`).
     * 3. In the queue again, while it is published: check everything once more and commit, or roll back.
     */
    async function resumeSession(
        sessionId: string,
        cols?: number,
        rows?: number,
        callerCtx?: ClientContext,
        resumeOpts: ResumeOpts = {},
    ): Promise<string> {
        const mobileSessionIds = phonesBehind(callerCtx, resumeOpts.startedBySessionId);
        // A close would take the chat, or this launch, with it when it ends.
        const reservation = await runOnceClosed(sessionId, async () => {
            assertLaunchesAccepted();
            const found = await findSession(sessionId);
            if (!found) throw new Error(`Session not found: ${sessionId}`);
            await assertMobileChatAccess(callerCtx, found.owner);
            await settleInterrupted(found.session, found.owner);
            return reserveResume(found, mobileSessionIds, callerCtx);
        });
        return launchReserved(reservation, { cols, rows, callerCtx }, resumeOpts);
    }

    /** Run `work` in the session's queue when no close of it is running any more. */
    async function runOnceClosed<T>(sessionId: string, work: () => Promise<T>): Promise<T> {
        const deadline = Date.now() + CLOSING_TIMEOUT_MS;
        for (;;) {
            while (isStillClosing(sessionId)) {
                if (Date.now() >= deadline) {
                    throw new Error("The chat is still closing. Try again.");
                }
                await Bun.sleep(CLOSING_POLL_MS);
            }
            // It may have been closed while this waited for the queue.
            const done = await sessionQueue.run(sessionId, async () =>
                isStillClosing(sessionId) ? null : { value: await work() },
            );
            if (done) return done.value;
        }
    }

    /**
     * A restore or a repair failed halfway and left an entry of this open chat. The
     * agent must not add to a transcript that the next start would replace with
     * the one in history. Not part of `reserveResume`: a restore still needs its
     * entry when the reservation fails.
     */
    async function settleInterrupted(session: SessionRef, owner: SessionOwner): Promise<void> {
        const entry = closedChats?.get(session.id);
        if (!closedChats || !entry || session.state !== "interrupted") return;
        await settleOpenChat({ store: closedChats, taskStore }, entry, owner);
    }

    /** Phase 1 of a resume. The caller holds the session's queue. */
    async function reserveResume(
        { session, owner }: { session: SessionRef; owner: SessionOwner },
        mobileSessionIds: string[],
        callerCtx?: ClientContext,
    ): Promise<ResumeReservation> {
        const sessionId = session.id;
        const key = ownerKey(owner);
        const taskForOwner = owner.taskId ? await taskStore.getTask(owner.taskId) : null;
        const extraFenceKeys = taskForOwner ? taskAncestorFenceKeys(taskForOwner) : [];
        await assertMobileChatAccess(callerCtx, owner);
        // Nothing below waits, so an archive that sets its fence later finds this launch.
        assertLaunchesAccepted();
        if ([key, ...extraFenceKeys].some((k) => isOwnerRemoving(k))) {
            throw new Error("Owner is being removed");
        }
        if (!isAgentType(session.type)) throw new Error("Only agent sessions can be resumed");
        if (session.instance !== config.instanceId) {
            throw new Error("Session belongs to another Taskflow instance");
        }
        if (session.state !== "interrupted") throw new Error("Session is not interrupted");
        if (!session.nativeSessionId) {
            throw new Error("The agent session identifier was not captured before interruption");
        }
        if (!session.cwd) throw new Error("The session working directory is unavailable");
        if (resumingSessionIds.has(sessionId)) {
            throw new Error("Session resume is already in progress");
        }

        resumingSessionIds.add(sessionId);
        // What the old agent still reports is about a conversation this resume doesn't open.
        lastLaunchIds.delete(sessionId);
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
    }

    /** Phases 2 and 3 of a resume, outside the queue. */
    async function launchReserved(
        reservation: ResumeReservation,
        { cols, rows, callerCtx }: RestoreOptions,
        resumeOpts: ResumeOpts = {},
    ): Promise<string> {
        const sessionId = reservation.session.id;
        let flowStep: RecoveredFlowStep | undefined;
        try {
            try {
                await assertNoFailedStartupTeardown(sessionId);
            } catch (teardownErr) {
                reservation.inFlight.teardownError =
                    teardownErr instanceof Error ? teardownErr : new Error(String(teardownErr));
                throw teardownErr;
            }
            flowStep = await recoveredSessionResumeHandler?.(
                reservation.session,
                reservation.owner,
            );
            return await createSession({
                owner: reservation.owner,
                type: reservation.session.type,
                mode: reservation.session.mode ?? "cli",
                cwd: reservation.session.cwd,
                agentOptions: reservation.session.agentOptions,
                flow: reservation.session.flow,
                // A terminal resumes with the command line it had, as it always did.
                systemPrompt:
                    reservation.session.mode === "sdk" ? flowStep?.systemPrompt : undefined,
                cols,
                rows,
                resumeSession: reservation.session,
                callerCtx,
                startTimeoutMs: resumeOpts.startTimeoutMs,
                startedBySessionId: resumeOpts.startedBySessionId,
                continues: resumeOpts.continues,
                _preRegisteredLaunch: reservation.inFlight,
                onSessionExited: (id, exitCode, stopped) => {
                    recoveredSessionExitHandler?.(reservation.session, reservation.owner, exitCode);
                    resumeOpts.onSessionExited?.(id, exitCode, stopped);
                },
            });
        } catch (error) {
            if (reservation.session.mode === "sdk") {
                sdkSessionManager?.endSessionLaunch(sessionId, { cleanupToken: true });
            }
            await flowStep?.rollback();
            throw error;
        } finally {
            resumingSessionIds.delete(sessionId);
            priorInterruptedRefs.delete(sessionId);
            startingOwners.delete(sessionId);
            unregisterInFlightLaunch(reservation.inFlight);
        }
    }

    /** A close is still running: the driver, the old process or a launch it cancelled is ending. */
    function isStillClosing(sessionId: string): boolean {
        return Boolean(
            ptyManager.isExiting(sessionId) ||
            sdkSessionManager?.isClosing(sessionId) ||
            inFlightBySession.get(sessionId)?.cancelled ||
            restoring.get(sessionId)?.inFlight.cancelled,
        );
    }

    /**
     * Put a closed chat back in its owner under the same id and resume it. A second
     * call while the agent starts gets the result of the first.
     */
    async function restoreClosedChat(
        sessionId: string,
        opts: RestoreOptions = {},
    ): Promise<ClosedChatRestoreResponse> {
        const answer = await runOnceClosed(sessionId, () => restoreQueued(sessionId, opts));
        return answer.result;
    }

    /** The result is wrapped: the queue must not wait for a launch that needs the queue itself. */
    async function restoreQueued(
        sessionId: string,
        opts: RestoreOptions,
    ): Promise<{ result: Promise<ClosedChatRestoreResponse> }> {
        const open = await findSession(sessionId);
        const entry = closedChats?.get(sessionId);
        const session = open?.session ?? entry?.ref;
        const owner = open?.owner ?? entry?.owner;
        if (!session || !owner) throw new Error(NOT_IN_HISTORY);
        await assertMobileChatAccess(opts.callerCtx, owner);
        const running = restoring.get(sessionId);
        if (running) return running;
        if (open) {
            await settleInterrupted(session, owner);
            return { result: Promise.resolve(openChatResponse(session)) };
        }
        if (!entry) throw new Error(NOT_IN_HISTORY);
        const begun = await beginRestoreQueued(entry, opts.callerCtx);
        if ("outcome" in begun) return { result: Promise.resolve(begun) };
        const result = finishRestore(begun, opts).finally(() => {
            restoring.delete(sessionId);
        });
        const started = { inFlight: begun.inFlight, result };
        restoring.set(sessionId, started);
        return started;
    }

    function openChatResponse(session: SessionRef): ClosedChatRestoreResponse {
        if (session.state !== "interrupted") return { sessionId: session.id, outcome: "resumed" };
        return {
            sessionId: session.id,
            outcome: "read-only",
            ...(session.restoreError && { reason: session.restoreError }),
        };
    }

    async function assertOwnerTakesChats(owner: SessionOwner): Promise<void> {
        const fenceKeys = [ownerKey(owner)];
        if (owner.taskId) {
            const task = await taskStore.getTask(owner.taskId);
            if (!task) {
                throw new Error(
                    (await taskStore.getArchived(owner.taskId))
                        ? "This task is archived. Unarchive it to restore its chats."
                        : "This task no longer exists.",
                );
            }
            fenceKeys.push(...taskAncestorFenceKeys(task));
        } else if (owner.projectId && !(await taskStore.getProject(owner.projectId))) {
            throw new Error("This project no longer exists.");
        }
        if (fenceKeys.some((key) => isOwnerRemoving(key))) {
            throw new Error("Owner is being removed");
        }
    }

    /** Why the agent can't continue this chat, when that is certain before starting it. */
    async function findRestoreProblem(ref: SessionRef): Promise<string | undefined> {
        if (!ref.nativeSessionId) return "The agent never reported its conversation.";
        if (!ref.cwd) return "The session working directory is unavailable";
        if (!(await folderExists(ref.cwd))) return `The folder ${ref.cwd} no longer exists.`;
        if (!isAgentType(ref.type)) return undefined;
        const lookUp = deps.nativeConversationExists ?? nativeConversationExists;
        const exists = await lookUp(ref.type, ref.nativeSessionId, { homeDir: ref.agentHomeDir });
        return exists === false ? CONVERSATION_GONE : undefined;
    }

    /**
     * Move the chat back to the open list and reserve its resume, in one queued
     * step: a Resume pressed elsewhere then finds it taken. The entry goes last,
     * because without it a failure here could not be undone. One that can't
     * continue opens read-only (SDK) or stays where it is (terminal).
     */
    async function beginRestoreQueued(
        entry: ClosedChatEntry,
        callerCtx?: ClientContext,
    ): Promise<ResumeReservation | ClosedChatRestoreResponse> {
        const { ref, owner } = entry;
        if (!closedChats) throw new Error(NOT_IN_HISTORY);
        assertLaunchesAccepted();
        await assertOwnerTakesChats(owner);
        const problem = await findRestoreProblem(ref);
        if (problem && ref.mode !== "sdk") {
            await closedChats.patch(ref.id, (current) => ({ ...current, restoreError: problem }));
            broadcastClosedChats(owner);
            return { sessionId: ref.id, outcome: "not-restorable", reason: problem };
        }
        const session: SessionRef = {
            ...ref,
            state: "interrupted",
            closedAt: entry.closedAt,
            ...(problem && { restoreError: problem }),
        };
        let reservation: ResumeReservation | undefined;
        // Once the chat is listed, a new text can be typed.
        await forgetDraft(ref.id);
        try {
            await addOwnedSessionRef(owner, session);
            await closedChats.returnTranscript(ref.id);
            // Before the resume reads them.
            await taskStore.appendSdkSessionEvents(
                ownerIdOf(owner),
                ref.id,
                settleSecretRequests(
                    await taskStore.readSdkSessionEvents(ownerIdOf(owner), ref.id),
                ),
            );
            // Another instance may have archived the task since, or the phone been unpaired.
            await assertOwnerTakesChats(owner);
            if (problem) await assertMobileChatAccess(callerCtx, owner);
            else {
                reservation = await reserveResume(
                    { session, owner },
                    phonesBehind(callerCtx, undefined),
                    callerCtx,
                );
            }
        } catch (error) {
            await undoRestore(closedChats, entry);
            throw error;
        }
        // The open list wins from here on, whatever fails.
        await closedChats.forget(ref.id).catch((error: unknown) => {
            console.error(`[closed-chats] Failed to drop the entry of ${ref.id}:`, error);
        });
        await broadcastOwner(owner).catch((error: unknown) => {
            console.error(`[session] Failed to announce restored chat ${ref.id}:`, error);
        });
        broadcastClosedChats(owner);
        return reservation ?? openChatResponse(session);
    }

    /**
     * The transcript goes first: a chat that is on neither list loses the one in
     * `session-logs`. If this fails too, the chat stays open and is settled by the
     * next resume or start.
     */
    async function undoRestore(
        store: ClosedChatStore,
        { ref, owner }: ClosedChatEntry,
    ): Promise<void> {
        try {
            await store.cancelReturn(ref.id);
            const located = await locateSessionRef(ref.id);
            if (located) await removeLocatedRef(located);
            // The chat was open for a moment, so a text can have been typed.
            await forgetDraft(ref.id);
        } catch (error) {
            console.error(`[closed-chats] Failed to undo the restore of ${ref.id}:`, error);
            await broadcastOwner(owner).catch(() => undefined);
        }
    }

    async function finishRestore(
        reservation: ResumeReservation,
        opts: RestoreOptions,
    ): Promise<ClosedChatRestoreResponse> {
        const sessionId = reservation.session.id;
        try {
            await launchReserved(reservation, opts);
            return { sessionId, outcome: "resumed" };
        } catch (error) {
            return sessionQueue.run(sessionId, () =>
                failRestoreQueued(reservation, error, opts.callerCtx),
            );
        }
    }

    /** The agent did not start: say why on the chat, or put a terminal chat back into history. */
    async function failRestoreQueued(
        { session, owner, inFlight }: ResumeReservation,
        error: unknown,
        callerCtx?: ClientContext,
    ): Promise<ClosedChatRestoreResponse> {
        const open = await findOwnedSessionRef(owner, session.id);
        const interfered =
            inFlight.cancelled ||
            launchesRefused() ||
            [ownerKey(owner), ...(inFlight.extraOwnerKeys ?? [])].some(isOwnerRemoving) ||
            (callerCtx?.principal === "mobile" &&
                !isMobilePairingActive(callerCtx.mobileSessionId));
        if (!open && (await locateSessionRef(session.id))?.archived) {
            // Another instance archived the task: its chats belong in history.
            await retireQueued(session.id, owner);
        }
        // Closed, archived, shut down or unpaired meanwhile: that says nothing about the chat.
        if (!open || interfered) throw error;
        // Somebody pressed Resume since.
        if (resumingSessionIds.has(session.id) || open.closedAt !== session.closedAt) {
            return openChatResponse(open);
        }
        const reason = restoreFailureReason(error);
        if (session.mode === "sdk") {
            await patchOwnedSessionRef(owner, session.id, { restoreError: reason });
            return { sessionId: session.id, outcome: "read-only", reason };
        }
        await retireQueued(session.id, owner, { restoreError: reason });
        return { sessionId: session.id, outcome: "not-restorable", reason };
    }

    /** Delete a chat from history for good. */
    async function deleteClosedChat(sessionId: string, callerCtx?: ClientContext): Promise<void> {
        await sessionQueue.run(sessionId, async () => {
            const entry = closedChats?.get(sessionId);
            if (!closedChats || !entry || (await findSession(sessionId))) {
                throw new Error(NOT_IN_HISTORY);
            }
            // Last, so an unpaired phone can't get past it while something else is awaited.
            await assertMobileChatAccess(callerCtx, entry.owner);
            await closedChats.remove(sessionId);
            broadcastClosedChats(entry.owner);
        });
    }

    async function stopSession(sessionId: string): Promise<void> {
        if (sdkSessionManager?.has(sessionId)) {
            const isAnnounced =
                publishedLiveGenerations.has(sessionId) && !sdkSessionManager.isInternal(sessionId);
            stoppingSessions.add(sessionId);
            try {
                await sdkSessionManager.stopSession(sessionId);
            } finally {
                stoppingSessions.delete(sessionId);
            }
            deps.htmlRenderService?.ledger.forget(sessionId);
            deps.htmlRenderService?.previewImages?.forget(sessionId);
            publishedLiveGenerations.delete(sessionId);
            owners.delete(sessionId);
            startingOwners.delete(sessionId);
            reportStopped(sessionId);
            if (isAnnounced) {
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
                    for (const session of await listOwnedSessionRefs(ownerFromKey(key))) {
                        ids.add(session.id);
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

            const stops = await Promise.allSettled(allSessionIds.map((id) => stopSession(id)));
            const failed = stops.find((stop) => stop.status === "rejected");
            if (failed) throw failed.reason;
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

    /**
     * Retire every session of owners that are being archived, once they are stopped
     * and behind the fence. No owner lock is held: a move holds a session's queue
     * while it waits for one. The first failure stops this, and the chats that are
     * left stay open.
     */
    async function retireOwnerSessions(ownerKeys: string[]): Promise<void> {
        for (const owner of ownerKeys.map(ownerFromKey)) {
            for (const { id } of await listOwnedSessionRefs(owner)) {
                await sessionQueue.run(id, () => retireQueued(id, owner));
            }
            // Another instance may have been writing the task while it was listed. One
            // read decides, because the next one can differ.
            if (!owner.taskId) continue;
            const task = await taskStore.getTask(owner.taskId);
            const clear = task
                ? !task.sessions.some((ref) => ref.instance === config.instanceId)
                : (await taskStore.getArchived(owner.taskId)) !== null;
            if (!clear) throw new Error("The task can't be read right now. Try again.");
        }
    }

    /** The owners stay after all: chats whose agent was stopped must not look alive. */
    async function markStoppedChats(ownerKeys: string[]): Promise<void> {
        for (const owner of ownerKeys.map(ownerFromKey)) {
            for (const { id, instance, type } of await listOwnedSessionRefs(owner)) {
                if (instance !== config.instanceId || !isAgentType(type)) continue;
                await sessionQueue.run(id, async () => {
                    if (sdkSessionManager?.has(id) || ptyManager.has(id)) return;
                    if (await findOwnedSessionRef(owner, id)) await markInterrupted(owner, id);
                });
            }
        }
    }

    /**
     * `delete` marks the owners first: this instance may crash before their history
     * is gone, and other instances have chats of theirs too.
     */
    async function withDrainedOwnersForRemoval<T>(
        ownerKeys: string[],
        listKeys: () => Promise<string[]>,
        work: () => Promise<T>,
        opts: OwnerRemovalOptions,
    ): Promise<T> {
        const uniqueKeys = [...new Set(ownerKeys)];
        const deletedKeys = opts.chats === "delete" ? uniqueKeys : [];
        let releaseFence: (() => void) | undefined;
        try {
            releaseFence = await drainOwnerSessionsForRemoval(uniqueKeys);
            if (opts.chats === "keep") await retireOwnerSessions(uniqueKeys);
            // Run external-lock teardown (e.g. FlowRunner) after the removal fence is
            // active and while TaskStore owner locks are NOT held to prevent AB-BA deadlocks.
            if (opts.beforeLocks) {
                await opts.beforeLocks();
            }
            const deletedChats: Array<{ owner: SessionOwner; ids: string[] }> = [];
            const deletedIds = new Set<string>();
            for (const owner of closedChats ? deletedKeys.map(ownerFromKey) : []) {
                if ((await taskStore.ownerRecordState(owner)) !== "absent") {
                    deletedIds.add(ownerIdOf(owner));
                }
            }
            if (deletedIds.size > 0) await closedChats?.markOwnersDeleted([...deletedIds]);
            const result = await taskStore.withOwnerLocks(uniqueKeys, async () => {
                // A task file that could not be read is missing from the first list. Its
                // agents still run, so `work` must not take it along. A task created since
                // has none here: the fence of its parent or project covers it. Another
                // instance may have chats of it.
                const added: string[] = [];
                for (const key of await listKeys()) {
                    if (uniqueKeys.includes(key)) continue;
                    const owner = ownerFromKey(key);
                    const refs = await listOwnedSessionRefs(owner);
                    if (
                        refs.some((ref) => ref.instance === config.instanceId) ||
                        closedChats?.list(owner).length
                    ) {
                        throw new ConflictError("The tasks changed meanwhile. Try again.");
                    }
                    added.push(ownerIdOf(owner));
                }
                if (opts.chats === "delete" && added.length > 0) {
                    await closedChats?.markOwnersDeleted(added);
                }
                for (const owner of deletedKeys.map(ownerFromKey)) {
                    const ids = (await listOwnedSessionRefs(owner)).map(({ id }) => id);
                    if (ids.length > 0) deletedChats.push({ owner, ids });
                }
                return work();
            });
            for (const { owner, ids } of deletedChats) {
                if ((await taskStore.ownerRecordState(owner)) !== "absent") continue;
                for (const id of ids) await forgetDraft(id);
            }
            // Outside the locks, because it waits for the sessions' queues. An owner that
            // is still there, unarchived meanwhile, keeps its history.
            await deleteEntries(
                closedChats?.ofOwners(deletedIds) ?? [],
                async (entry) => (await taskStore.ownerRecordState(entry.owner)) === "absent",
            );
            return result;
        } catch (error) {
            await markStoppedChats(uniqueKeys).catch((markError: unknown) => {
                console.error("[session] Failed to mark stopped chats:", markError);
            });
            throw error;
        } finally {
            releaseFence?.();
        }
    }

    /**
     * The keys of these tasks, active and archived. A file that another instance is
     * writing gets a moment to become readable: a removal must not miss its task. The
     * active ones twice: one that is archived or unarchived meanwhile is in a list then.
     */
    async function listTaskKeys(belongs: (task: Task) => boolean): Promise<string[]> {
        const deadline = Date.now() + UNREADABLE_OWNER_TIMEOUT_MS;
        for (;;) {
            const unreadable = new Set<string>();
            const tasks = await taskStore.listTasks(undefined, unreadable);
            tasks.push(...(await taskStore.listArchived(unreadable)));
            tasks.push(...(await taskStore.listTasks(undefined, unreadable)));
            if (unreadable.size === 0 || Date.now() >= deadline) {
                return tasks.filter(belongs).map((task) => ownerKey({ taskId: task.id }));
            }
            await Bun.sleep(UNREADABLE_OWNER_POLL_MS);
        }
    }

    async function withTaskCascadeRemoval<T>(
        taskId: string,
        work: () => Promise<T>,
        opts: OwnerRemovalOptions,
    ): Promise<T> {
        const parentKey = ownerKey({ taskId });
        // Install the parent fence BEFORE listing subtasks so no newly created subtask
        // can accept a launch or moved session between the snapshot and drain.
        addOwnerFence([parentKey]);
        try {
            const listKeys = async () => [
                parentKey,
                ...(await listTaskKeys((task) => task.parentId === taskId)),
            ];
            const keys = await taskStore.withOwnerLocks([parentKey], listKeys);
            return await withDrainedOwnersForRemoval(keys, listKeys, work, opts);
        } finally {
            releaseOwnerFence([parentKey]);
        }
    }

    async function withProjectRemoval<T>(
        projectId: string,
        work: () => Promise<T>,
        opts?: Pick<OwnerRemovalOptions, "beforeLocks">,
    ): Promise<T> {
        const projectKey = ownerKey({ projectId });
        // Install the project fence BEFORE listing tasks so no newly created task
        // can accept a launch or moved session between the snapshot and drain.
        addOwnerFence([projectKey]);
        try {
            const listKeys = async () => [
                projectKey,
                ...(await listTaskKeys((task) => task.projectId === projectId)),
            ];
            const keys = await taskStore.withOwnerLocks([projectKey], listKeys);
            return await withDrainedOwnersForRemoval(keys, listKeys, work, {
                chats: "delete",
                ...(opts?.beforeLocks ? { beforeLocks: opts.beforeLocks } : {}),
            });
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
        ) => Promise<RecoveredFlowStep | undefined>,
    ): void {
        recoveredSessionResumeHandler = handler;
    }

    /** For a phone, the owner that counts is the session's own, not the one it named. */
    async function readSessionHistory(
        sessionId: string,
        fallbackOwnerId: string,
        { fit, callerCtx }: { fit?: TerminalGrid; callerCtx?: ClientContext } = {},
    ): Promise<SessionHistoryResponse> {
        const phone = callerCtx?.principal === "mobile" ? callerCtx : undefined;
        const assertReadable = (owner: SessionOwner | undefined) => {
            if (!phone) return;
            assertPaired(phone);
            if (!isOwnerVisibleToMobileBroadcast(owner)) {
                throw new Error("Session is not accessible from mobile");
            }
        };
        const { entries, owner } = await sessionQueue.run(sessionId, async () => {
            const owner =
                currentOwnerOf(sessionId) ??
                (phone ? (await findSession(sessionId))?.owner : undefined);
            assertReadable(owner);
            const ownerId = owner ? ownerIdOf(owner) : fallbackOwnerId;
            return { entries: await taskStore.getSessionHistoryEntries(ownerId, sessionId), owner };
        });
        const history = fit
            ? await renderTerminalHistory(entries, fit, { scrollback: HISTORY_SCROLLBACK })
            : joinTerminalHistory(entries);
        // Its owner may be on its way out meanwhile.
        assertReadable(currentOwnerOf(sessionId) ?? owner);
        return history;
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
     * 3. Inside `sessionQueue`: retire the chat (`retireQueued`), clear closing, broadcast owner update.
     * A terminal session is retired first; its process then exits in its own time.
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

            await assertMobileChatAccess(callerCtx, liveOwner ?? found?.owner);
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

            inFlightBySession.get(sessionId)?.cancel();
            try {
                await retireQueued(sessionId, liveOwner ?? found?.owner);
            } finally {
                ptyManager.close(sessionId);
            }
            return { isSdk: false as const };
        });

        if (!phase1.isSdk) return;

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
        stoppingSessions.add(sessionId);
        try {
            await stopAndRetire(sessionId, phase1.owner);
        } finally {
            stoppingSessions.delete(sessionId);
        }
    }

    /**
     * End a session Taskflow itself started, terminal or chat. Never rejects. With
     * `self`, the session is asking for it in a request that is about to be answered.
     * From the first step of a shutdown on, chats stay, to be resumed.
     */
    async function closeManagedSession(
        sessionId: string,
        { self = false }: { self?: boolean } = {},
    ): Promise<void> {
        try {
            if (ptyManager.has(sessionId)) {
                ptyManager.close(sessionId);
                return;
            }
            if (self) await Bun.sleep(SELF_CLOSE_DELAY_MS);
            if (!acceptingLaunches || !(await isSdkSession(sessionId))) return;
            await closeClientSession(sessionId);
        } catch (error) {
            console.error(`[session] Failed to close ${sessionId}:`, error);
        }
    }

    /**
     * Put the internal chats that an earlier start left open into history. Only schedules
     * run such chats, and those belong to projects.
     */
    async function retireStaleInternalChats(): Promise<void> {
        for (const { id: projectId, sessions } of await taskStore.listProjects()) {
            for (const { id, internal, instance, bootId } of sessions) {
                if (!internal || instance !== config.instanceId || bootId === config.bootId) {
                    continue;
                }
                await sessionQueue
                    .run(id, () => retireQueued(id, { projectId }))
                    .catch((error: unknown) => {
                        console.error(`[session] Failed to retire background chat ${id}:`, error);
                    });
            }
        }
    }

    /**
     * On a busy machine a stop can run out of time while the agent is still going down. The
     * chat takes no more messages by then, so try again instead of handing back a dead one.
     */
    async function stopPersistently(sessionId: string): Promise<void> {
        for (let attempt = 1; ; attempt += 1) {
            try {
                await sdkSessionManager?.stopSession(sessionId);
                return;
            } catch (error) {
                if (attempt === STOP_ATTEMPTS) throw error;
                console.warn(`[session] Stopping ${sessionId} failed, trying again:`, error);
            }
        }
    }

    /** Phases 2 and 3 of `closeClientSession`: stop the SDK driver, then retire its chat. */
    async function stopAndRetire(sessionId: string, knownOwner?: SessionOwner): Promise<void> {
        // Read before the stop, which forgets it.
        const isInternal = Boolean(sdkSessionManager?.isInternal(sessionId));
        await stopPersistently(sessionId);

        // Phase 3 (inside sessionQueue): retire the chat, clear closing, broadcast.
        let closedOwner: SessionOwner | undefined;
        let wasPublished = false;
        const retired = await sessionQueue.run(sessionId, async () => {
            const owner = currentOwnerOf(sessionId) ?? knownOwner;
            closedOwner = owner;
            wasPublished = publishedLiveGenerations.has(sessionId);
            deps.htmlRenderService?.ledger.forget(sessionId);
            deps.htmlRenderService?.previewImages?.forget(sessionId);
            owners.delete(sessionId);
            startingOwners.delete(sessionId);
            publishedLiveGenerations.delete(sessionId);
            priorInterruptedRefs.delete(sessionId);
            // The process is gone either way, so clients hear that first.
            const result = await Promise.allSettled([retireQueued(sessionId, owner)]);
            reportStopped(sessionId);
            sdkSessionManager?.clearClosing(sessionId);
            return result[0];
        });
        if (!isInternal) announceStopped(sessionId, wasPublished ? closedOwner : undefined);
        if (retired.status === "rejected") throw retired.reason;
    }

    /** Tells the clients that a chat was stopped; phones only if they could see its `owner`. */
    function announceStopped(sessionId: string, owner: SessionOwner | undefined): void {
        const mobileVisible = isOwnerVisibleToMobileBroadcast(owner);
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

    /** What an active owner lists, other instances' sessions included. */
    async function listOwnedSessionRefs(owner: SessionOwner): Promise<SessionRef[]> {
        if (owner.master) return taskStore.getMasterSessions();
        const record = owner.taskId
            ? await taskStore.getTask(owner.taskId)
            : owner.projectId
              ? await taskStore.getProject(owner.projectId)
              : null;
        return record?.sessions ?? [];
    }

    async function findOwnedSessionRef(
        owner: SessionOwner,
        sessionId: string,
    ): Promise<SessionRef | undefined> {
        return (await listOwnedSessionRefs(owner)).find((session) => session.id === sessionId);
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

    /** Returns the ref as it was then: another instance may have renamed the chat. */
    async function removeOwnedSessionRef(
        owner: SessionOwner,
        sessionId: string,
    ): Promise<SessionRef | undefined> {
        let removed: SessionRef | undefined;
        if (owner.master) {
            await taskStore.removeMasterSession(sessionId);
        } else {
            await updateOwnerSessions(owner, (sessions) => {
                removed = sessions.find((session) => session.id === sessionId);
                return sessions.filter((session) => session !== removed);
            });
        }
        return removed;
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
    async function undoMoveStep(step: () => Promise<unknown>): Promise<void> {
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
        if (sdkSessionManager?.isInternal(sessionId)) {
            throw new Error("A background session can't be moved");
        }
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
            let changes: Partial<SessionRef> | undefined;
            try {
                await addOwnedSessionRef(destination, ref);
                try {
                    const removed = await removeOwnedSessionRef(source, sessionId);
                    changes = changesSince(ref, removed);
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
            if (changes) {
                // Unless it was changed again, at its new place.
                await patchOwnedSessionRef(destination, sessionId, (current) => ({
                    ...changes,
                    ...changesSince(ref, current),
                })).catch((error: unknown) => {
                    console.error(`[session] Failed to keep the changes of ${sessionId}:`, error);
                });
            }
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

    /**
     * Put what a resume writes in the place of the chat's ref. The caller holds the
     * session's queue. Throws when the chat is no longer listed.
     */
    async function replaceResumedRef(owner: SessionOwner, next: SessionRef): Promise<void> {
        const replaceIn = (sessions: SessionRef[]): SessionRef[] => {
            if (!sessions.some((session) => session.id === next.id)) {
                throw new Error("Session was closed while it was resuming");
            }
            return sessions.map((session) =>
                session.id === next.id ? keepChanges(next, session) : session,
            );
        };
        if (owner.master) {
            for (const session of replaceIn(taskStore.getMasterSessions())) {
                if (session.id === next.id) await taskStore.updateMasterSession(next.id, session);
            }
        } else {
            await updateOwnerSessions(owner, replaceIn);
        }
    }

    async function findChat(sessionId: string): Promise<FoundChat | null> {
        const open = await findSession(sessionId);
        if (open) return { ref: open.session, owner: open.owner, isOpen: true };
        const entry = closedChats?.get(sessionId);
        return entry ? { ref: entry.ref, owner: entry.owner, isOpen: false } : null;
    }

    /** Change a chat where it is listed, and tell every client. The caller holds its queue. */
    async function patchChat(
        { ref, owner, isOpen }: FoundChat,
        patch: SessionRefPatch,
    ): Promise<void> {
        if (isOpen) {
            await patchOwnedSessionRef(owner, ref.id, patch);
            return;
        }
        await closedChats?.patch(ref.id, (current) => ({
            ...current,
            ref: patchRef(current.ref, patch),
        }));
        broadcastClosedChats(owner);
    }

    /** Keep options chosen in a live chat for its next resume. */
    function rememberChosenConfig(sessionId: string, choice: SdkConfigChoice): Promise<void> {
        return sessionQueue.run(sessionId, async () => {
            const chat = await findChat(sessionId);
            if (!chat || !isAgentType(chat.ref.type)) return;
            const { type } = chat.ref;
            const changed = withChosenConfig(type, chat.ref.agentOptions, choice);
            if (Bun.deepEquals(changed, chat.ref.agentOptions)) return;
            await patchChat(chat, (current) => ({
                agentOptions: withChosenConfig(type, current.agentOptions, choice),
            }));
        });
    }

    /** Store a generated name, unless the chat has another one by now or is gone. */
    function applyGeneratedLabel(sessionId: string, label: string): Promise<boolean> {
        return sessionQueue.run(sessionId, async () => {
            const chat = await findChat(sessionId);
            if (!chat) return false;
            let isApplied = false;
            await patchChat(chat, (current) => {
                isApplied = current.labelSource === "default";
                return isApplied ? { label, labelSource: "generated" } : {};
            });
            return isApplied;
        });
    }

    /** Change a session wherever it is listed and tell every client. False when no owner lists it. */
    function changeListedSession(
        sessionId: string,
        patch: Partial<SessionRef>,
        callerCtx?: ClientContext,
    ): Promise<boolean> {
        return sessionQueue.run(sessionId, async () => {
            for (;;) {
                const found = await findSession(sessionId);
                if (!found) return false;
                await assertMobileChatAccess(callerCtx, found.owner);
                if (await patchOwnedSessionRef(found.owner, sessionId, patch)) return true;
                // Another instance moved or closed it since: look again.
            }
        });
    }

    function renameSession(
        sessionId: string,
        label: string,
        callerCtx?: ClientContext,
    ): Promise<boolean> {
        const name = { label, labelSource: "fixed" as const };
        return changeListedSession(sessionId, name, callerCtx);
    }

    /** Null goes back to the default. */
    function setSessionNotifications(
        sessionId: string,
        value: ChatNotifications | null,
        callerCtx?: ClientContext,
    ): Promise<boolean> {
        const setting = { notifications: value ?? undefined };
        return changeListedSession(sessionId, setting, callerCtx);
    }

    /**
     * Follow a terminal Claude chat into the conversation it is in now. One that was
     * closed meanwhile has it in history. A report from before a restore is dropped.
     * False when nobody knows the chat.
     */
    function reportConversation(
        sessionId: string,
        { launchId, nativeSessionId, prompt }: ConversationReport,
    ): Promise<boolean> {
        return sessionQueue.run(sessionId, async () => {
            const chat = await findChat(sessionId);
            if (!chat) return false;
            if (lastLaunchIds.get(sessionId) !== launchId) return true;
            if (chat.ref.nativeSessionId !== nativeSessionId) {
                await patchChat(chat, { nativeSessionId });
            }
            if (prompt) deps.chatNamer?.noteMessage(sessionId, prompt);
            else deps.chatNamer?.nameFromAgentFiles(sessionId);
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

    function getClosedChatOwner(sessionId: string): SessionOwner | null {
        return closedChats?.get(sessionId)?.owner ?? null;
    }

    trayStateTracker.onStatusChange((sessionId, status) => {
        broadcastActivityStatus(sessionId, status);
        if (status !== "attention" || !cliLaunches.has(sessionId)) return;
        void lookForConversation(sessionId).then(() => {
            deps.chatNamer?.nameFromAgentFiles(sessionId);
        });
    });

    return {
        createSession,
        createSessionWithMeta,
        setSdkSessionManager,
        noteHeadlessRun,
        noteSessionInput,
        purgeClosedChats,
        setLaunchFence,
        findSession,
        getResumableChat,
        resumeSession,
        restoreClosedChat,
        deleteClosedChat,
        assertResumableFromMobile,
        readSessionHistory,
        drainSessionOutput,
        closeClientSession,
        closeManagedSession,
        startInternalChat,
        retireStaleInternalChats,
        stopSession,
        drainOwnerSessionsForRemoval,
        withDrainedOwnersForRemoval,
        withTaskCascadeRemoval,
        withProjectRemoval,
        moveSession,
        renameSession,
        setSessionNotifications,
        applyGeneratedLabel,
        rememberChosenConfig,
        /** In the session's queue, so that a move never hides the chat. */
        findChat: (sessionId: string) => sessionQueue.run(sessionId, () => findChat(sessionId)),
        reportConversation,
        getSessionOwner,
        getClosedChatOwner,
        getLiveOrStartingOwner,
        countLiveSessionsByAgent,
        isSdkSession,
        chatStarters,
        isSessionMobileEligible,
        chatDraftState,
        isTerminalMobileEligible,
        assertLiveTerminalForMobile,
        getMediaSessionContext,
        previewChatFile,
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
    SELF_CLOSE_DELAY_MS,
    createSessionLifecycle,
    collectDrainSessionIds,
    extractLastSdkSessionConfig,
    extractLastSdkSessionUsage,
    extractOpenSdkProposedPlans,
    hasPriorNonSlashUserPrompt,
};
export type {
    CreateSessionOpts,
    InFlightLaunch,
    OwnerRemovalOptions,
    SessionOwner,
    SessionLifecycleDeps,
};
