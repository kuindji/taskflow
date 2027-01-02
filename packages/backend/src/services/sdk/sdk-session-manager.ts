import { randomBytes, randomUUID, timingSafeEqual } from "crypto";
import {
    MEDIA_LIMITS,
    MSG,
    SDK_MAX_QUEUE_BYTES,
    SDK_MAX_QUEUED_PROMPTS,
    SDK_TRANSCRIPT_GENERATION,
    isOpenSecretRequest,
    isSdkSlashCommandPrompt,
    pendingKindOf,
    readSecretAnswerMessage,
    secretAnswerMessage,
    summarizePendingKind,
    NO_BACKGROUND_WORK,
    hasBackgroundWork,
    mediaKindFromPath,
    withoutDevServers,
    type AgentChatMessage,
    type AgentChatMessages,
    type SdkAgentType,
    type SdkAssistantMessageItem,
    type SdkBackgroundWork,
    type SdkFileSearchMatch,
    type SdkImageAttachment,
    type SdkItemDeltaField,
    type SdkMessageSender,
    type SdkPendingApprovalRequest,
    type SdkPendingAttentionKind,
    type SdkPendingRequest,
    type SdkPendingRequestsChangedEvent,
    type SdkPromptFollowUpMode,
    type SdkQueuedPrompt,
    type SdkSecretRequestItem,
    type SdkSessionCommandsResponse,
    type SdkSessionConfig,
    type SdkSessionHistoryPageResponse,
    type SdkSessionItemDetailResponse,
    type SdkSessionPromptResponse,
    type SdkSessionQueueChangedEvent,
    type SdkSessionQueueEditPayload,
    type SdkSessionQueueEditResponse,
    type SdkSessionQueueState,
    type SdkSessionRespondRequestPayload,
    type SdkSessionRuntimeStatus,
    type SdkSessionSetConfigPayload,
    type SdkSessionSnapshot,
    type SdkSessionSubscribeResponse,
    type SdkSessionTranscriptResponse,
    type SdkStreamEnvelope,
    type SdkStreamEvent,
    type SdkTurnItem,
    type SdkTurnSummary,
    type SdkUsageTotals,
    type SdkUserMessageItem,
    type SecretAnswerDelivery,
    type SecretRequestDetails,
    type SessionOwnerRef,
    type SessionStatus,
    type UnseenOutcome,
    type WsEvent,
    pickSdkContextUsage,
    type ChatBusyState,
} from "@taskflow/shared";
import { ForbiddenError, NotFoundError } from "../errors";
import type { SdkConfigChoice } from "./chosen-config";
import type { ClientContext, WsPrincipal } from "../../ws/router";
import type { SendToClientOptions } from "../../ws/server";
import type { TaskStore } from "../task-store";
import type { TrayStateTracker } from "../tray-state-tracker";
import type { KeyedQueue } from "../keyed-queue";
import type { AttachmentClaimBudget } from "../media/attachments";
import type { MintPrincipal } from "../media/media-access";
import { ownerIdOf } from "../session-owner";
import {
    MAX_UNSETTLED_SECRET_REQUESTS,
    isUnsettledSecretRequest,
    secretRequestRecord,
} from "../secrets/secret-request-state";
import { createProcessStopper, type StopCallOptions, type StopProcess } from "../process-stopper";
import { parseMessageSender, readSenderLine, withSenderLine } from "./agent-message";
import { MAX_DELTA_CHUNK_BYTES, splitUtf8Chunks, TextDeltaCoalescer } from "./delta-coalescer";
import { parseStructuredSearchOutputText } from "./acp-protocol";
import {
    promptImageAttachment,
    SdkDefinitivePreDeliveryError,
    SdkSteerUnsupportedError,
    type SdkDriverHandle,
    type SdkPromptImage,
    type SdkSessionDriver,
    type SdkTranscriptLoader,
    type SdkTranscriptSource,
} from "./types";

export const SDK_MAX_FIELD_BYTES = 64 * 1024;
export const SDK_MAX_LIVE_EVENT_BYTES = 256 * 1024;
export const SDK_MAX_SNAPSHOT_BYTES = 1024 * 1024;
/** Items in one snapshot or default history page; a phone may load them over a slow network. */
export const SDK_ITEM_WINDOW_BYTES = 256 * 1024;
/** What a snapshot or history page keeps of a finished command's or tool's output. */
export const SDK_OUTPUT_PREVIEW_BYTES = 1024;
/** For queue saves that must not fail: unconfirmed messages can come on top of a full queue. */
const SDK_MAX_RECOVERY_QUEUE_BYTES = SDK_MAX_SNAPSHOT_BYTES / 2;
export const SDK_DEFAULT_ITEM_DETAIL_LIMIT = 128 * 1024;
export const SDK_MAX_RING_EVENTS = 128;
export const SDK_MAX_RING_BYTES = 512 * 1024;
const PERSIST_DELTA_CHECKPOINT_BYTES = 4096;
/** Room left in a 1 MiB snapshot/page for the WS response envelope around it. */
const SDK_FRAME_ENVELOPE_RESERVE_BYTES = 4096;
/** How many messages another agent gets at a time, and how much of each. */
const AGENT_CHAT_PAGE = 10;
const AGENT_CHAT_PAGE_MAX = 50;
const AGENT_CHAT_TEXT_MAX = 4_000;
const SDK_TRANSCRIPT_CACHE_MAX_ENTRIES = 2;
const SDK_TRANSCRIPT_CACHE_TTL_MS = 30_000;
/** Every client gets it with each change, whether or not it shows the list. */
const MAX_LISTED_APPROVAL_BYTES = 8 * 1024;
const SDK_MAX_PERSIST_RECORD_BYTES = 4 * 1024 * 1024;
// Budget driver teardown + process-stopper escalation (1.5s + 1.5s + 0.5s = 3.5s)
// strictly inside Electron's 5s graceful quit deadline so writes still drain cleanly.
export const SDK_STOP_HANDLE_TIMEOUT_MS = 1500;
export const SDK_STOP_TERM_GRACE_MS = 1500;
export const SDK_STOP_KILL_GRACE_MS = 500;

interface SubscriberEntry {
    clientId: string;
    principal: WsPrincipal;
    mobileSessionId?: string;
}

interface RingEntry {
    envelope: SdkStreamEnvelope;
    bytes: number;
}

interface PendingPersistDelta {
    turnId: string;
    itemId: string;
    field: SdkItemDeltaField;
    delta: string;
    bytes: number;
}

/** Transcript state rebuilt from events; shared by live sessions and read-only transcripts. */
interface SdkSessionState {
    sessionId: string;
    agentType: SdkAgentType;
    status: SdkSessionRuntimeStatus;
    activeTurnId: string | null;
    turns: SdkTurnSummary[];
    items: SdkTurnItem[];
    itemsById: Map<string, SdkTurnItem>;
    itemIndexById: Map<string, number>;
    fileSearchFullOutputByItemId: Map<string, string>;
    fileSearchAwaitingAppendNewline: Set<string>;
    unpersistedDeltas: Map<string, PendingPersistDelta>;
    pendingRequests: Map<string, SdkPendingRequest>;
    /** Requests for a key that are open or whose answer is on its way, oldest first. */
    unsettledSecretRequests: Map<string, SdkSecretRequestItem>;
    queuedPrompts: SdkQueuedPrompt[];
    queueHeld: boolean;
    queueRevision: number;
    usage?: SdkUsageTotals;
    config?: SdkSessionConfig;
    error?: string;
}

interface InFlightQueueOp {
    promptId: string;
    revision: number;
    kind: "drain" | "promote";
    stopGeneration: number;
}

interface ContinueOptions {
    message: string | null;
    /** False keeps the queue on hold. */
    releaseQueue: boolean;
    /** Sets the "finished, not read yet" mark, unless something newer replaced it. */
    unread: boolean;
    /** When that result came, if known. */
    unreadSince: string | null;
    /** Asked in the tick of the hand-off. */
    mayHandOff: () => boolean;
}

/** A message sent past the queue, from the driver call until the driver answers. */
interface DirectSend {
    entry: SdkQueuedPrompt;
    /** Where the message belongs if a stop cuts it off. */
    position: "first" | "last";
    /** A stop is putting the message in the queue as `uncertain`. */
    takenByStop: boolean;
    /** Ends the wait for a driver that may never answer. `isKept`: the message was saved. */
    cutOff: (isKept: boolean) => void;
}

/** A late answer the driver was given, until the agent shows that it has it. */
interface SecretAnswerInFlight {
    requestId: string;
    /** The turn it started; null until that is known. */
    turnId: string | null;
}

/** What a chat is doing, for deciding whether Taskflow can restart. */
export interface ChatActivity {
    sessionId: string;
    /** Ignores background work; the caller decides what that means. Null = nothing running. */
    state: Exclude<ChatBusyState, "background"> | null;
    /** ISO start of the running turn. */
    since: string | null;
    /** A turn is running or a request is open; queue writes alone don't count. */
    turnActive: boolean;
    /** A driver send was issued and hasn't settled. */
    sendUnconfirmed: boolean;
    hasTurns: boolean;
    /** True from the moment a hold is wanted, also while its save is pending. */
    queueHeld: boolean;
    queued: boolean;
    /** It finished or failed and nobody has viewed it yet. */
    unread: boolean;
    /** When that result came; null when nothing is unread or the time is unknown. */
    unreadSince: string | null;
    /** A turn started, or a result came, since this process started or resumed the chat. */
    newerActivity: boolean;
    /** The owner pressed Stop since this process started or resumed the chat. */
    stopped: boolean;
    /** A turn failed or was interrupted since then. */
    turnFailed: boolean;
    background: SdkBackgroundWork;
}

interface LiveSdkSession extends SdkSessionState {
    generation: string;
    handle: SdkDriverHandle;
    coalescer: TextDeltaCoalescer;
    lastSequence: number;
    ring: RingEntry[];
    ringBytes: number;
    subscribers: Map<string, SubscriberEntry>;
    childPid?: number;
    childStartedAt?: string;
    published: boolean;
    stopPromise: Promise<void> | null;
    closed: boolean;
    ingestionClosed: boolean;
    /** Whether mid-turn steering is currently supported for this live session. */
    activeSteering: boolean;
    /** The driver's `steeringPaused()` as clients were last told; changes with `queueRevision`. */
    steeringPaused: boolean;
    /** True while a foreground `handle.sendPrompt` call is in flight. */
    dispatchingPrompt: boolean;
    /** Number of `handle.steerPrompt` calls in flight (defers queue drain until settled). */
    steeringPromptCount: number;
    /** Direct sends and steers the driver hasn't answered yet. */
    directSends: Set<DirectSend>;
    /** Number of concurrent `interrupt()` calls in flight. */
    stoppingCount: number;
    /** Monotonic counter incremented every time `interrupt()` begins. */
    stopGeneration: number;
    /** Reserved queued entry currently being resolved, persisted, or dispatched. */
    inFlightQueueOp: InFlightQueueOp | null;
    /** Prompt id currently handed off to the driver (stamped `uncertain` on disk checkpoints until settled). */
    dispatchingQueuePromptId: string | null;
    /** `continueAfterRestart` is handing over its message: the queue comes after it. */
    recoveryHold: boolean;
    /** A turn failed or was interrupted since this process started or resumed the chat. */
    turnFailed: boolean;
    /** Prevents scheduling redundant drain microtasks. */
    drainScheduled: boolean;
    /** Serializes all queue checkpoint writes and state commits for this session. */
    queueMutationChain: Promise<void>;
    /** Number of queued/in-flight `commitQueueChange` operations (blocks auto-drain until settled). */
    pendingQueueMutations: number;
    /** How many of those put the queue on hold. */
    pendingQueueHolds: number;
    /** Changes of key requests that were asked for and aren't done; nothing is sent meanwhile. */
    pendingSecretChanges: number;
    secretAnswerInFlight: SecretAnswerInFlight | null;
    /** Resumed by a restart that has yet to call `continueAfterRestart`: answers come after it. */
    awaitsContinue: boolean;
    /** Cached claimed images by queued prompt id; falls back to disk resolution after resume. */
    promptImagesById: Map<string, SdkPromptImage[]>;
    /**
     * A finished turn or an error nobody has viewed yet, under an id unique across
     * generations; a client's `SDK_SESSION_VISIT` for this id marks it seen.
     */
    unseenOutcome: UnseenOutcome | null;
    /** A live turn start or outcome was tracked: a result from before a restart is outdated. */
    newerActivity: boolean;
    /** The outcome the chat waits with, as last told to `onUnseenOutcome`. */
    waitingOutcomeId: string | null;
    /** An outcome from before a restart: marked unread again, but no news. */
    restoredOutcomeId: string | null;
    /** What the agent waits for between turns, as clients know it. */
    backgroundWork: SdkBackgroundWork;
    /** Runs between the end of that work and the turn it wakes the agent for. */
    wakeTimer: ReturnType<typeof setTimeout> | null;
    /** The last status published to all clients, so unchanged statuses aren't re-sent. */
    lastPublished: PublishedSdkStatus | undefined;
}

interface PublishedSdkStatus {
    status: SessionStatus | null;
    outcome: UnseenOutcome | null;
}

function newOutcome(at: string | null = new Date().toISOString()): UnseenOutcome {
    return { id: randomUUID(), at };
}

/** Enough for the first words of a turn on a long chat. */
const WAKE_GRACE_MS = 20_000;

const SENDING_HELD_MESSAGE = "Taskflow is about to restart. This message will be sent afterwards.";

export interface SdkSessionManagerDeps {
    taskStore: TaskStore;
    trayStateTracker: TrayStateTracker;
    broadcast: (event: WsEvent) => void;
    sendToClient: (clientId: string, event: WsEvent, opts?: SendToClientOptions) => boolean;
    sessionQueue: KeyedQueue;
    getLiveOrStartingOwner: (sessionId: string) => SessionOwnerRef | null;
    isMobileSessionActive?: (mobileSessionId: string) => boolean;
    isSessionMobileEligible?: (sessionId: string) => Promise<boolean>;
    isSessionMobileEligibleSync?: (sessionId: string) => boolean;
    /** Reads a non-live session's persisted transcript (see `SdkTranscriptLoader`). */
    loadTranscript?: SdkTranscriptLoader;
    /** How many of the session's background commands only keep a server running. */
    countDevServers?: (sessionId: string) => number;
    /** How long finished background work may take to wake the agent. */
    wakeGraceMs?: number;
    /** Called with each message of the user that a transcript records. */
    onUserMessage?: (sessionId: string, text: string) => void;
    /** Called when an agent has read a file; `path` is as the agent named it. */
    onFileRead?: (sessionId: string, path: string) => void;
    /** A permission, plan, question or request for a key came up. */
    onRequestOpened?: (
        sessionId: string,
        request: { requestId: string; kind: SdkPendingAttentionKind },
    ) => void;
    /** `isWaitingUnseen` became true for this outcome, maybe not for the first time. */
    onUnseenOutcome?: (sessionId: string, outcome: string) => void;
    /** Called when options of a live chat changed that its next resume should keep. */
    onConfigChosen?: (sessionId: string, choice: SdkConfigChoice) => void;
    /** The service behind the `request_secret` tool. */
    secretRequests?: {
        /** A tool call of this chat is waiting for an answer right now. */
        isWaiting(sessionId: string): boolean;
        stopRequested(sessionId: string): void;
        messageSent(sessionId: string): void;
        closing(sessionId: string): void;
        filesExist(files: Record<string, string>): Promise<boolean>;
    };
    stopProcess?: StopProcess;
    coalesceWindowMs?: number;
    stopTimeoutMs?: number;
    managedStopTimeoutMs?: number;
    drivers?: Iterable<SdkSessionDriver>;
    /** Claims pending image uploads for a prompt (the attachment store's `claim`). */
    claimAttachments?: (
        sessionId: string,
        ids: string[],
        budget?: AttachmentClaimBudget,
    ) => Promise<SdkPromptImage[]>;
    /** Resolves already-claimed attachment ids from disk manifests in `att/`. */
    resolveClaimedAttachments?: (
        sessionId: string,
        attachmentIds: readonly string[],
    ) => Promise<SdkPromptImage[]>;
    /** Reclaims already-claimed `att/` files and quota for discarded queued attachments. */
    discardClaimedAttachments?: (
        sessionId: string,
        attachmentIds: readonly string[],
    ) => Promise<void>;
    /** Restores claimed `att/` files back to `pending/` when queue admission fails after claim. */
    restorePendingAttachments?: (
        sessionId: string,
        attachmentIds: readonly string[],
    ) => Promise<void>;
}

class MobileAuthorizationError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "MobileAuthorizationError";
    }
}

/** The chat's queue has no room for the message, which wasn't sent. */
export class QueueFullError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "QueueFullError";
    }
}

/** The agent may or may not have the message. */
export class UnconfirmedDeliveryError extends Error {
    constructor(what: string, cause: unknown) {
        super(unconfirmedDeliveryMessage(what, cause), { cause });
        this.name = "UnconfirmedDeliveryError";
    }
}

/** The chat ended during a direct send. */
export class SendCutOffError extends UnconfirmedDeliveryError {
    constructor(
        cause: unknown,
        /** The message is in the chat's queue. False when that couldn't be saved. */
        readonly isKept: boolean,
    ) {
        super("message", cause);
        this.name = "SendCutOffError";
    }
}

function unconfirmedDeliveryMessage(what: string, err: unknown): string {
    return `Couldn't confirm whether the ${what} was delivered (${err instanceof Error ? err.message : String(err)}). Check the transcript before sending again or removing it.`;
}

interface PersistedSdkRecord {
    v: 1;
    timestamp: string;
    event: SdkStreamEvent;
    replaceFileSearchOutput?: boolean;
}

interface PersistedSdkQueueRecord {
    v: 1;
    timestamp: string;
    kind: "queue.checkpoint";
    queuedPrompts: SdkQueuedPrompt[];
    queueHeld: boolean;
}

function cloneQueuedPrompt(entry: SdkQueuedPrompt): SdkQueuedPrompt {
    return {
        ...entry,
        ...(entry.attachments ? { attachments: entry.attachments.map((att) => ({ ...att })) } : {}),
        ...(entry.sender ? { sender: { ...entry.sender } } : {}),
    };
}

function parsePersistedQueuedPrompt(raw: unknown): SdkQueuedPrompt | null {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
    const rec = raw as Record<string, unknown>;
    if (
        typeof rec.id !== "string" ||
        rec.id.length === 0 ||
        typeof rec.text !== "string" ||
        typeof rec.createdAt !== "string"
    ) {
        return null;
    }
    const revision =
        typeof rec.revision === "number" && Number.isInteger(rec.revision) && rec.revision >= 1
            ? rec.revision
            : 1;
    let attachments: SdkImageAttachment[] | undefined;
    if (Array.isArray(rec.attachments) && rec.attachments.length > 0) {
        const parsed: SdkImageAttachment[] = [];
        for (const candidate of rec.attachments) {
            if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) continue;
            const a = candidate as Record<string, unknown>;
            if (
                typeof a.id === "string" &&
                typeof a.name === "string" &&
                typeof a.mimeType === "string" &&
                typeof a.sizeBytes === "number"
            ) {
                parsed.push({
                    id: a.id,
                    name: a.name,
                    mimeType: a.mimeType,
                    sizeBytes: a.sizeBytes,
                    ...(typeof a.width === "number" ? { width: a.width } : {}),
                    ...(typeof a.height === "number" ? { height: a.height } : {}),
                });
            }
        }
        if (parsed.length > 0) attachments = parsed;
    }
    const sender = parseMessageSender(rec.sender);
    return {
        id: rec.id,
        revision,
        text: rec.text,
        createdAt: rec.createdAt,
        ...(attachments ? { attachments } : {}),
        ...(typeof rec.clientMessageId === "string"
            ? { clientMessageId: rec.clientMessageId }
            : {}),
        ...(rec.deliveryState === "uncertain" ? { deliveryState: "uncertain" } : {}),
        ...(rec.ahead === true ? { ahead: true } : {}),
        ...(sender ? { sender } : {}),
    };
}

/** How many messages at the front of a queue went before it and still wait. */
function countAhead(prompts: readonly SdkQueuedPrompt[]): number {
    const end = prompts.findIndex((p) => p.ahead !== true || p.deliveryState === "uncertain");
    return end === -1 ? prompts.length : end;
}

function insertAhead(
    prompts: readonly SdkQueuedPrompt[],
    entry: SdkQueuedPrompt,
): SdkQueuedPrompt[] {
    const index = countAhead(prompts);
    return [...prompts.slice(0, index), entry, ...prompts.slice(index)];
}

function createSessionState(sessionId: string, agentType: SdkAgentType): SdkSessionState {
    return {
        sessionId,
        agentType,
        status: "idle",
        activeTurnId: null,
        turns: [],
        items: [],
        itemsById: new Map(),
        itemIndexById: new Map(),
        fileSearchFullOutputByItemId: new Map(),
        fileSearchAwaitingAppendNewline: new Set(),
        unpersistedDeltas: new Map(),
        pendingRequests: new Map(),
        unsettledSecretRequests: new Map(),
        queuedPrompts: [],
        queueHeld: false,
        queueRevision: 0,
    };
}

/** Thrown when a transcript read finds the session live; clients must subscribe instead. */
export class SdkSessionLiveError extends Error {
    constructor(sessionId: string) {
        super(`SDK session is live: ${sessionId}`);
        this.name = "SdkSessionLiveError";
    }
}

function jsonByteLength(value: unknown): number {
    return Buffer.byteLength(JSON.stringify(value), "utf-8");
}

function truncateUtf8(value: string, maxJsonBytes: number): { value: string; truncated: boolean } {
    if (Buffer.byteLength(JSON.stringify(value), "utf-8") <= maxJsonBytes) {
        return { value, truncated: false };
    }
    const chunks = splitUtf8Chunks(value, maxJsonBytes);
    return { value: chunks[0] ?? "", truncated: true };
}

function cloneItem(item: SdkTurnItem): SdkTurnItem {
    if (item.kind === "file_search") {
        return { ...item, matches: item.matches?.map((m) => ({ ...m })) };
    }
    if (item.kind === "todo_list") {
        return { ...item, items: item.items.map((entry) => ({ ...entry })) };
    }
    return { ...item };
}

function budgetItemFields(item: SdkTurnItem, fieldCap: number): SdkTurnItem {
    const cap = Math.max(0, fieldCap);
    switch (item.kind) {
        case "user_message":
        case "assistant_message":
        case "reasoning": {
            const { value, truncated } = truncateUtf8(item.text, cap);
            return truncated ? { ...item, text: value, textTruncated: true } : { ...item };
        }
        case "command_execution": {
            let next: SdkTurnItem & { kind: "command_execution" } = { ...item };
            const outputRes = truncateUtf8(next.output, cap);
            if (outputRes.truncated) {
                next = { ...next, output: outputRes.value, outputTruncated: true };
            }
            const cmdRes = truncateUtf8(next.command, Math.min(cap, 8192));
            if (cmdRes.truncated) next = { ...next, command: cmdRes.value };
            if (next.cwd !== undefined) {
                const cwdRes = truncateUtf8(next.cwd, Math.min(cap, 2048));
                if (cwdRes.truncated) next = { ...next, cwd: cwdRes.value };
            }
            return next;
        }
        case "file_change": {
            let next: SdkTurnItem & { kind: "file_change" } = { ...item };
            const pathRes = truncateUtf8(next.path, Math.min(cap, 2048));
            if (pathRes.truncated) next = { ...next, path: pathRes.value };
            if (next.diff !== undefined) {
                const { value, truncated } = truncateUtf8(next.diff, cap);
                if (truncated) next = { ...next, diff: value, diffTruncated: true };
            }
            return next;
        }
        case "file_read": {
            let next: SdkTurnItem & { kind: "file_read" } = { ...item };
            const pathRes = truncateUtf8(next.path, Math.min(cap, 2048));
            if (pathRes.truncated) next = { ...next, path: pathRes.value };
            if (next.content !== undefined) {
                const { value, truncated } = truncateUtf8(next.content, cap);
                if (truncated) next = { ...next, content: value, contentTruncated: true };
            }
            return next;
        }
        case "tool_call": {
            let next: SdkTurnItem & { kind: "tool_call" } = { ...item };
            const nameRes = truncateUtf8(next.toolName, Math.min(cap, 1024));
            if (nameRes.truncated) next = { ...next, toolName: nameRes.value };
            if (next.inputSummary !== undefined) {
                const sumRes = truncateUtf8(next.inputSummary, Math.min(cap, 4096));
                if (sumRes.truncated) next = { ...next, inputSummary: sumRes.value };
            }
            if (next.output !== undefined) {
                const { value, truncated } = truncateUtf8(next.output, cap);
                if (truncated) next = { ...next, output: value, outputTruncated: true };
            }
            if (next.inputJson !== undefined) {
                const { value } = truncateUtf8(next.inputJson, cap);
                if (value !== next.inputJson) next = { ...next, inputJson: value };
            }
            return next;
        }
        case "proposed_plan": {
            const { value, truncated } = truncateUtf8(item.markdown, cap);
            return truncated ? { ...item, markdown: value, markdownTruncated: true } : { ...item };
        }
        case "file_search": {
            const queryRes = truncateUtf8(item.query, Math.min(cap, 4096));
            const patternRes =
                item.pattern !== undefined
                    ? truncateUtf8(item.pattern, Math.min(cap, 4096))
                    : undefined;
            const pathCap = Math.min(cap, 1024);
            const previewCap = Math.min(cap, 1024);
            let outputTruncated =
                Boolean(item.outputTruncated) ||
                (item.matches !== undefined && item.matches.length > 200);
            const matches = item.matches?.slice(0, 200).map((m) => {
                const pathRes = truncateUtf8(m.path, pathCap);
                if (pathRes.truncated) outputTruncated = true;
                const previewRes =
                    m.preview !== undefined ? truncateUtf8(m.preview, previewCap) : undefined;
                if (previewRes?.truncated) outputTruncated = true;
                return {
                    ...m,
                    path: pathRes.value,
                    ...(previewRes !== undefined ? { preview: previewRes.value } : {}),
                };
            });
            return {
                ...item,
                query: queryRes.value,
                ...(patternRes !== undefined ? { pattern: patternRes.value } : {}),
                ...(matches !== undefined ? { matches } : {}),
                ...(item.totalMatches !== undefined
                    ? { totalMatches: item.totalMatches }
                    : item.matches !== undefined
                      ? { totalMatches: item.matches.length }
                      : {}),
                ...(outputTruncated ? { outputTruncated: true } : {}),
            };
        }
        case "todo_list": {
            const textCap = Math.min(cap, 4096);
            return {
                ...item,
                items: item.items.map((entry) => ({
                    ...entry,
                    text: truncateUtf8(entry.text, textCap).value,
                })),
            };
        }
        case "error": {
            const msgRes = truncateUtf8(item.message, cap);
            const codeRes =
                item.code !== undefined ? truncateUtf8(item.code, Math.min(cap, 256)) : undefined;
            return {
                ...item,
                message: msgRes.value,
                ...(codeRes !== undefined ? { code: codeRes.value } : {}),
            };
        }
        // Bounded where they are made: `parseSecretRequestDetails` limits the details.
        case "secret_request":
        case "secret_answer":
            return { ...item };
    }
}

function fitCollectionItemToBudget(item: SdkTurnItem, maxBytes: number): SdkTurnItem {
    if (item.kind === "file_search" && item.matches && item.matches.length > 0) {
        const base: SdkTurnItem & { kind: "file_search" } = { ...item, matches: [] };
        let remaining = maxBytes - jsonByteLength(base);
        const kept: NonNullable<typeof item.matches> = [];
        for (const match of item.matches) {
            const entryBytes = jsonByteLength(match) + (kept.length > 0 ? 1 : 0);
            if (entryBytes <= remaining) {
                kept.push(match);
                remaining -= entryBytes;
            } else {
                break;
            }
        }
        return {
            ...base,
            matches: kept,
            ...(kept.length < item.matches.length ? { outputTruncated: true } : {}),
        };
    }
    if (item.kind === "todo_list" && item.items.length > 0) {
        const base: SdkTurnItem & { kind: "todo_list" } = { ...item, items: [] };
        let remaining = maxBytes - jsonByteLength(base);
        const kept: typeof item.items = [];
        for (const entry of item.items) {
            const entryBytes = jsonByteLength(entry) + (kept.length > 0 ? 1 : 0);
            if (entryBytes <= remaining) {
                kept.push(entry);
                remaining -= entryBytes;
            } else {
                break;
            }
        }
        return { ...base, items: kept };
    }
    return item;
}

function fitItemToBudget(item: SdkTurnItem, maxBytes: number): SdkTurnItem {
    let fieldCap = Math.min(SDK_MAX_FIELD_BYTES, Math.max(0, maxBytes));
    let budgeted = fitCollectionItemToBudget(budgetItemFields(item, fieldCap), maxBytes);
    while (jsonByteLength(budgeted) > maxBytes && fieldCap > 0) {
        fieldCap = fieldCap <= 64 ? 0 : Math.floor(fieldCap / 2);
        budgeted = fitCollectionItemToBudget(budgetItemFields(item, fieldCap), maxBytes);
    }
    return budgeted;
}

/**
 * Cuts the output of a finished command or tool to a preview, since outputs are most of a chat's
 * bytes. Clients load the rest with `getItemDetail`: on request, or when the row is opened if
 * `outputDeferred` is set. A running item keeps its output, because clients append deltas to it.
 */
function previewOutput(item: SdkTurnItem): SdkTurnItem {
    if (item.kind !== "command_execution" && item.kind !== "tool_call") return item;
    if (item.status === "running" || item.output === undefined) return item;
    const { value, truncated } = truncateUtf8(item.output, SDK_OUTPUT_PREVIEW_BYTES);
    if (!truncated) return item;
    const isShort = Buffer.byteLength(item.output, "utf-8") <= SDK_MAX_FIELD_BYTES;
    return {
        ...item,
        output: value,
        outputTruncated: true,
        ...(isShort && !item.outputTruncated ? { outputDeferred: true } : {}),
    };
}

function budgetPendingRequest(
    request: SdkPendingRequest,
    fieldCap = SDK_MAX_FIELD_BYTES,
): SdkPendingRequest {
    const cap = Math.max(0, fieldCap);
    if (request.kind === "approval") {
        let next = { ...request };
        let truncatedAny = Boolean(next.detailTruncated);
        const titleRes = truncateUtf8(next.title, Math.min(cap, 4096));
        if (titleRes.truncated) {
            next = { ...next, title: titleRes.value };
            truncatedAny = true;
        }
        if (next.filePath !== undefined) {
            const pathRes = truncateUtf8(next.filePath, Math.min(cap, 2048));
            if (pathRes.truncated) {
                next = { ...next, filePath: pathRes.value };
                truncatedAny = true;
            }
        }
        if (next.detail !== undefined) {
            const { value, truncated } = truncateUtf8(next.detail, cap);
            if (truncated) {
                next = { ...next, detail: value };
                truncatedAny = true;
            }
        }
        if (next.command !== undefined) {
            const { value, truncated } = truncateUtf8(next.command, cap);
            if (truncated) {
                next = { ...next, command: value };
                truncatedAny = true;
            }
        }
        if (truncatedAny) {
            // Never let a client blindly approve a request whose title, path,
            // detail, or command exceeded the display budget: mark it truncated
            // and withhold allow decisions (only "deny" remains).
            next = {
                ...next,
                detailTruncated: true,
                options: ["deny"],
            };
        }
        return next;
    }
    return {
        ...request,
        questions: request.questions.map((q) => ({
            ...q,
            ...(q.header !== undefined
                ? { header: truncateUtf8(q.header, Math.min(cap, 512)).value }
                : {}),
            question: truncateUtf8(q.question, cap).value,
            options: q.options?.map((opt) => ({
                ...opt,
                label: truncateUtf8(opt.label, Math.min(cap, 1024)).value,
                ...(opt.description !== undefined
                    ? { description: truncateUtf8(opt.description, Math.min(cap, 4096)).value }
                    : {}),
                ...(opt.value !== undefined
                    ? { value: truncateUtf8(opt.value, Math.min(cap, 1024)).value }
                    : {}),
            })),
        })),
    };
}

function fitPendingRequestCollection(
    request: SdkPendingRequest,
    maxBytes: number,
): SdkPendingRequest {
    if (request.kind !== "user_input") return request;
    const base: SdkPendingRequest & { kind: "user_input" } = { ...request, questions: [] };
    let remaining = maxBytes - jsonByteLength(base);
    const keptQuestions: typeof request.questions = [];
    for (const q of request.questions) {
        const qBytes = jsonByteLength(q) + (keptQuestions.length > 0 ? 1 : 0);
        if (qBytes <= remaining) {
            keptQuestions.push(q);
            remaining -= qBytes;
        } else if (q.options && q.options.length > 0) {
            const qBase = { ...q, options: [] };
            let qRemaining = remaining - jsonByteLength(qBase) - (keptQuestions.length > 0 ? 1 : 0);
            if (qRemaining >= 0) {
                const keptOpts: NonNullable<typeof q.options> = [];
                for (const opt of q.options) {
                    const optBytes = jsonByteLength(opt) + (keptOpts.length > 0 ? 1 : 0);
                    if (optBytes <= qRemaining) {
                        keptOpts.push(opt);
                        qRemaining -= optBytes;
                    } else {
                        break;
                    }
                }
                const trimmedQ = { ...qBase, options: keptOpts };
                const trimmedBytes = jsonByteLength(trimmedQ) + (keptQuestions.length > 0 ? 1 : 0);
                if (trimmedBytes <= remaining) {
                    keptQuestions.push(trimmedQ);
                    remaining -= trimmedBytes;
                }
            }
            break;
        } else {
            break;
        }
    }
    return { ...base, questions: keptQuestions };
}

/**
 * Nothing of it is cut off, so the owner can answer it without opening the chat. A plan is read
 * in the chat.
 */
function isListableApproval(request: SdkPendingRequest): request is SdkPendingApprovalRequest {
    return (
        request.kind === "approval" &&
        request.requestKind !== "plan" &&
        !request.detailTruncated &&
        jsonByteLength(request) <= MAX_LISTED_APPROVAL_BYTES
    );
}

function fitPendingRequestToBudget(
    request: SdkPendingRequest,
    maxBytes: number,
): SdkPendingRequest {
    let fieldCap = Math.min(SDK_MAX_FIELD_BYTES, Math.max(0, maxBytes));
    let budgeted = fitPendingRequestCollection(budgetPendingRequest(request, fieldCap), maxBytes);
    while (jsonByteLength(budgeted) > maxBytes && fieldCap > 0) {
        fieldCap = fieldCap <= 64 ? 0 : Math.floor(fieldCap / 2);
        budgeted = fitPendingRequestCollection(budgetPendingRequest(request, fieldCap), maxBytes);
    }
    return budgeted;
}

/** The clients don't get all of its details, so nobody can approve it knowingly. */
function isCutApproval(request: SdkPendingRequest): boolean {
    const fitted = fitPendingRequestToBudget(request, SDK_MAX_LIVE_EVENT_BYTES);
    return fitted.kind === "approval" && fitted.detailTruncated === true;
}

function fitSessionConfigToBudget(config: SdkSessionConfig, maxBytes: number): SdkSessionConfig {
    const build = (cap: number): SdkSessionConfig => {
        const next: SdkSessionConfig = {};
        if (config.model !== undefined) {
            next.model = truncateUtf8(config.model, Math.min(cap, 512)).value;
        }
        if (config.mode !== undefined) {
            next.mode = truncateUtf8(config.mode, Math.min(cap, 256)).value;
        }
        if (config.effort !== undefined) {
            next.effort = truncateUtf8(config.effort, Math.min(cap, 256)).value;
        }
        if (config.permissionMode !== undefined) {
            next.permissionMode = truncateUtf8(config.permissionMode, Math.min(cap, 256)).value;
        }
        if (config.approvalPolicy !== undefined) {
            next.approvalPolicy = truncateUtf8(config.approvalPolicy, Math.min(cap, 256)).value;
        }
        if (config.sandbox !== undefined) {
            next.sandbox = truncateUtf8(config.sandbox, Math.min(cap, 256)).value;
        }
        if (config.options !== undefined) {
            const keptOptions: Record<string, unknown> = {};
            let remaining = Math.max(0, maxBytes - jsonByteLength({ ...next, options: {} }) - 16);
            for (const [rawKey, rawVal] of Object.entries(config.options)) {
                const key = truncateUtf8(rawKey, Math.min(cap, 256)).value;
                const val =
                    typeof rawVal === "string"
                        ? truncateUtf8(
                              rawVal,
                              Math.max(0, Math.min(cap, remaining - jsonByteLength(key) - 6)),
                          ).value
                        : rawVal;
                const pairBytes = jsonByteLength(key) + 1 + jsonByteLength(val) + 1;
                if (pairBytes > remaining) continue;
                keptOptions[key] = val;
                remaining -= pairBytes;
            }
            next.options = keptOptions;
        }
        return next;
    };

    let cap = Math.min(SDK_MAX_FIELD_BYTES, Math.max(0, maxBytes));
    let budgeted = build(cap);
    while (jsonByteLength(budgeted) > maxBytes && cap > 0) {
        cap = cap <= 64 ? 0 : Math.floor(cap / 2);
        budgeted = build(cap);
    }
    return budgeted;
}

function fitRequestResolvedToBudget(
    event: Extract<SdkStreamEvent, { type: "request.resolved" }>,
    maxBytes: number,
): Extract<SdkStreamEvent, { type: "request.resolved" }> {
    if (!event.answers) return event;
    const base: Extract<SdkStreamEvent, { type: "request.resolved" }> = {
        type: "request.resolved",
        requestId: event.requestId,
        ...(event.decision !== undefined ? { decision: event.decision } : {}),
    };
    const build = (cap: number): Extract<SdkStreamEvent, { type: "request.resolved" }> => {
        const answers: Record<string, string | string[]> = {};
        let remaining = Math.max(0, maxBytes - jsonByteLength({ ...base, answers: {} }) - 16);
        for (const [k, rawVal] of Object.entries(event.answers ?? {})) {
            const key = truncateUtf8(k, Math.min(cap, 256)).value;
            let val: string | string[];
            if (Array.isArray(rawVal)) {
                const kept: string[] = [];
                let arrRemaining = Math.max(0, remaining - jsonByteLength(key) - 8);
                for (const entry of rawVal) {
                    const trimmed = truncateUtf8(entry, Math.min(cap, arrRemaining)).value;
                    const bytes = jsonByteLength(trimmed) + (kept.length > 0 ? 1 : 0);
                    if (bytes > arrRemaining) break;
                    kept.push(trimmed);
                    arrRemaining -= bytes;
                }
                val = kept;
            } else {
                const maxValBytes = Math.max(0, Math.min(cap, remaining - jsonByteLength(key) - 6));
                val = truncateUtf8(rawVal, maxValBytes).value;
            }
            const pairBytes = jsonByteLength(key) + 1 + jsonByteLength(val) + 1;
            if (pairBytes > remaining) break;
            answers[key] = val;
            remaining -= pairBytes;
        }
        return { ...base, answers };
    };

    let cap = Math.min(SDK_MAX_FIELD_BYTES, Math.max(0, maxBytes));
    let budgeted = build(cap);
    while (jsonByteLength(budgeted) > maxBytes && cap > 0) {
        cap = cap <= 64 ? 0 : Math.floor(cap / 2);
        budgeted = build(cap);
    }
    return budgeted;
}

function budgetStreamEvent(event: SdkStreamEvent, maxEventBytes: number): SdkStreamEvent {
    const innerMax = Math.max(256, maxEventBytes - 48);
    if (event.type === "item.upsert") {
        return {
            type: "item.upsert",
            item: fitItemToBudget(event.item, innerMax),
        };
    }
    if (event.type === "request.opened") {
        return {
            type: "request.opened",
            request: fitPendingRequestToBudget(event.request, innerMax),
        };
    }
    if (event.type === "request.resolved") {
        return fitRequestResolvedToBudget(event, innerMax);
    }
    if (event.type === "session.config") {
        return {
            type: "session.config",
            config: fitSessionConfigToBudget(event.config, innerMax),
        };
    }
    if (event.type === "item.delta") {
        const { value } = truncateUtf8(event.delta, Math.min(MAX_DELTA_CHUNK_BYTES, innerMax));
        return value === event.delta ? event : { ...event, delta: value };
    }
    if (event.type === "turn.completed" && event.error !== undefined) {
        const { value } = truncateUtf8(event.error, Math.min(SDK_MAX_FIELD_BYTES, innerMax));
        return value === event.error ? event : { ...event, error: value };
    }
    if (event.type === "session.status" && event.error !== undefined) {
        const { value } = truncateUtf8(event.error, Math.min(SDK_MAX_FIELD_BYTES, innerMax));
        return value === event.error ? event : { ...event, error: value };
    }
    return event;
}

function formatFileSearchMatchesOutput(matches: readonly SdkFileSearchMatch[] | undefined): string {
    if (!matches || matches.length === 0) return "";
    return matches
        .map((match) => {
            if (match.line !== undefined) {
                return `${match.path}:${match.line}:${match.preview ?? ""}`;
            }
            return match.preview !== undefined ? `${match.path}:${match.preview}` : match.path;
        })
        .join("\n");
}

function getItemFieldValue(item: SdkTurnItem, field: SdkItemDeltaField): string | undefined {
    switch (field) {
        case "text":
            return item.kind === "user_message" ||
                item.kind === "assistant_message" ||
                item.kind === "reasoning"
                ? item.text
                : undefined;
        case "output":
            if (item.kind === "command_execution" || item.kind === "tool_call") {
                return item.output ?? "";
            }
            if (item.kind === "file_search") {
                return formatFileSearchMatchesOutput(item.matches);
            }
            return undefined;
        case "diff":
            return item.kind === "file_change" ? (item.diff ?? "") : undefined;
        case "content":
            return item.kind === "file_read" ? (item.content ?? "") : undefined;
        case "markdown":
            return item.kind === "proposed_plan" ? item.markdown : undefined;
    }
}

function appendItemFieldDelta(item: SdkTurnItem, field: SdkItemDeltaField, delta: string): boolean {
    switch (field) {
        case "text":
            if (
                item.kind === "user_message" ||
                item.kind === "assistant_message" ||
                item.kind === "reasoning"
            ) {
                item.text += delta;
                return true;
            }
            return false;
        case "output":
            if (item.kind === "command_execution") {
                item.output += delta;
                return true;
            }
            if (item.kind === "tool_call") {
                item.output = (item.output ?? "") + delta;
                return true;
            }
            return false;
        case "diff":
            if (item.kind === "file_change") {
                item.diff = (item.diff ?? "") + delta;
                return true;
            }
            return false;
        case "content":
            if (item.kind === "file_read") {
                item.content = (item.content ?? "") + delta;
                return true;
            }
            return false;
        case "markdown":
            if (item.kind === "proposed_plan") {
                item.markdown += delta;
                return true;
            }
            return false;
    }
}

function createPlaceholderItemForDelta(
    turnId: string,
    itemId: string,
    field: SdkItemDeltaField,
    delta: string,
    timestamp: string,
): SdkTurnItem {
    switch (field) {
        case "text":
            return {
                id: itemId,
                turnId,
                createdAt: timestamp,
                kind: "assistant_message",
                text: delta,
                streaming: true,
            };
        case "output":
            return {
                id: itemId,
                turnId,
                createdAt: timestamp,
                kind: "command_execution",
                command: "",
                status: "running",
                output: delta,
            };
        case "diff":
            return {
                id: itemId,
                turnId,
                createdAt: timestamp,
                kind: "file_change",
                path: "",
                operation: "edit",
                diff: delta,
                status: "running",
            };
        case "content":
            return {
                id: itemId,
                turnId,
                createdAt: timestamp,
                kind: "file_read",
                path: "",
                content: delta,
                status: "running",
            };
        case "markdown":
            return {
                id: itemId,
                turnId,
                createdAt: timestamp,
                kind: "proposed_plan",
                markdown: delta,
                streaming: true,
                status: "proposed",
            };
    }
}

/**
 * Slice a UTF-8 buffer from `offset` for at most `limit` bytes without
 * splitting multi-byte UTF-8 characters.
 */
function sliceUtf8ByBytes(
    buf: Buffer,
    offset: number,
    limit: number,
): { chunk: string; nextOffset: number | null; totalBytes: number } {
    const totalBytes = buf.byteLength;
    let start = Math.max(0, Math.min(offset, totalBytes));
    // Advance past any UTF-8 continuation bytes (10xxxxxx) if caller passed mid-codepoint offset.
    while (start < totalBytes && (buf[start] & 0xc0) === 0x80) {
        start += 1;
    }
    if (start >= totalBytes) {
        return { chunk: "", nextOffset: null, totalBytes };
    }
    let end = Math.min(totalBytes, start + Math.max(1, limit));
    if (end < totalBytes) {
        // Back up if `end` lands in the middle of a multi-byte UTF-8 sequence.
        let charStart = end;
        while (charStart > start && (buf[charStart] & 0xc0) === 0x80) {
            charStart -= 1;
        }
        if (charStart < end) {
            const lead = buf[charStart];
            const expectedLen = lead < 0x80 ? 1 : lead < 0xe0 ? 2 : lead < 0xf0 ? 3 : 4;
            if (charStart + expectedLen > end) {
                end = charStart;
            }
        }
        // Guarantee forward progress even if limit < codepoint length
        if (end === start) {
            const lead = buf[start];
            const expectedLen = lead < 0x80 ? 1 : lead < 0xe0 ? 2 : lead < 0xf0 ? 3 : 4;
            end = Math.min(totalBytes, start + expectedLen);
        }
    }
    const chunk = buf.subarray(start, end).toString("utf-8");
    return {
        chunk,
        nextOffset: end < totalBytes ? end : null,
        totalBytes,
    };
}

function tokensMatch(a: string, b: string): boolean {
    const bufA = Buffer.from(a, "utf-8");
    const bufB = Buffer.from(b, "utf-8");
    return bufA.length === bufB.length && timingSafeEqual(bufA, bufB);
}

/** The steers that the agent didn't read before their turn ended, marked so. */
function unreadSteersOf(
    session: Pick<SdkSessionState, "items">,
    turnId: string,
): SdkUserMessageItem[] {
    return session.items.flatMap((item) =>
        item.kind === "user_message" && item.turnId === turnId && item.steer === "waiting"
            ? [{ ...item, steer: "unread" as const }]
            : [],
    );
}

/** Only the renderer parses Markdown. Keep potential embeds and file links for it. */
function imageCandidate(item: SdkTurnItem): SdkTurnItem | null {
    switch (item.kind) {
        case "user_message":
            return item.attachments?.length ? { ...item, text: "" } : null;
        case "assistant_message":
            if (item.text.includes("[")) return item;
            return item.generatedImages?.length ? { ...item, text: "" } : null;
        case "proposed_plan":
            return item.markdown.includes("[") ? item : null;
        case "file_read":
            return item.status === "completed" && mediaKindFromPath(item.path) === "image"
                ? { ...item, content: undefined }
                : null;
        case "tool_call":
            return item.outputImages?.length
                ? {
                      id: item.id,
                      turnId: item.turnId,
                      createdAt: item.createdAt,
                      kind: item.kind,
                      toolName: item.toolName,
                      status: item.status,
                      outputImages: item.outputImages,
                  }
                : null;
        default:
            return null;
    }
}

/** Older items ending before `endIdx`, newest-first filled up to `budget` bytes. */
function buildHistoryPage(
    state: SdkSessionState,
    endIdx: number,
    budget: number,
    imageCandidatesOnly: boolean,
): SdkSessionHistoryPageResponse {
    const end = Math.min(state.items.length, endIdx);
    const pageReversed: SdkTurnItem[] = [];
    let usedBytes = 0;
    let startIdx = end;
    for (let i = end - 1; i >= 0; i -= 1) {
        const item = imageCandidatesOnly ? imageCandidate(state.items[i]) : state.items[i];
        if (!item) {
            startIdx = i;
            continue;
        }
        const budgeted = fitItemToBudget(
            previewOutput(item),
            Math.min(SDK_MAX_LIVE_EVENT_BYTES, budget),
        );
        const itemBytes = jsonByteLength(budgeted) + 1;
        if (usedBytes + itemBytes > budget && pageReversed.length > 0) {
            break;
        }
        pageReversed.push(budgeted);
        usedBytes += itemBytes;
        startIdx = i;
    }
    pageReversed.reverse();
    const hasMore = startIdx > 0;
    return {
        items: pageReversed,
        nextCursor: hasMore ? String(startIdx) : null,
        hasMore,
    };
}

type ChatMessageItem = SdkUserMessageItem | SdkAssistantMessageItem;

/** Images alone, and a reply that has no words yet, are left out. */
function isChatMessage(item: SdkTurnItem): item is ChatMessageItem {
    return (
        (item.kind === "user_message" || item.kind === "assistant_message") &&
        item.text.trim() !== ""
    );
}

function toAgentChatMessage(item: ChatMessageItem): AgentChatMessage {
    const { id, createdAt, text } = item;
    const sender = item.kind === "user_message" ? item.sender : undefined;
    const isCut = text.length > AGENT_CHAT_TEXT_MAX;
    return {
        id,
        at: createdAt,
        from: sender ? "agent" : item.kind === "user_message" ? "user" : "assistant",
        ...(sender ? { sender } : {}),
        // The cut may land inside a surrogate pair; drop the orphaned half.
        text: isCut ? text.slice(0, AGENT_CHAT_TEXT_MAX).replace(/[\uD800-\uDBFF]$/, "") : text,
        ...(isCut || item.textTruncated ? { truncated: true } : {}),
    };
}

/** One bounded byte chunk of an item's full field value. */
function readItemDetail(
    state: SdkSessionState,
    itemId: string,
    field: SdkItemDeltaField,
    offset: number,
    limit: number,
): SdkSessionItemDetailResponse {
    const item = state.itemsById.get(itemId);
    if (!item) {
        throw new Error(`SDK item not found: ${itemId}`);
    }
    const value =
        item.kind === "file_search" && field === "output"
            ? (state.fileSearchFullOutputByItemId.get(item.id) ?? getItemFieldValue(item, field))
            : getItemFieldValue(item, field);
    if (value === undefined) {
        throw new Error(`Field "${field}" is not available on item kind "${item.kind}"`);
    }
    const safeLimit = Math.max(1, Math.min(limit, SDK_DEFAULT_ITEM_DETAIL_LIMIT));
    const safeOffset = Number.isInteger(offset) && offset >= 0 ? offset : 0;
    return sliceUtf8ByBytes(Buffer.from(value, "utf-8"), safeOffset, safeLimit);
}

export class SdkSessionManager {
    private readonly deps: SdkSessionManagerDeps;
    private readonly stopProcess: StopProcess;
    private readonly drivers = new Map<SdkAgentType, SdkSessionDriver>();
    private readonly startingSessionIds = new Set<string>();
    private readonly liveSessions = new Map<string, LiveSdkSession>();
    private readonly closingSessionIds = new Set<string>();
    private readonly associatedMobileSessionIds = new Map<string, Set<string>>();
    /** Session id → the SDK session that started it. */
    private readonly startedBySessionIds = new Map<string, string>();
    /** Chats Taskflow runs in the background: no client hears of them. */
    private readonly internalSessionIds = new Set<string>();
    private sendingHeld = false;
    private stopping = false;
    private readonly turnStartedWhileStoppingIds = new Set<string>();
    private readonly agentTokenBySession = new Map<string, string>();
    private readonly agentSessionByToken = new Map<string, string>();
    private readonly agentTokenGenerationBySession = new Map<string, string>();
    private readonly stopTimeoutMs: number;
    private readonly managedStopTimeoutMs: number;
    private readonly activeFallbackEscalateControllers = new Set<AbortController>();
    private readonly pendingFallbackDiscoveryBarriers = new Set<Promise<void>>();
    private readonly pendingFallbackForceEscalationBarriers = new Set<Promise<void>>();
    private readonly pendingFallbackSignalBarriers = new Set<Promise<void>>();
    private readonly transcriptCache = new Map<
        string,
        { version: string; state: SdkSessionState; expiresAt: number }
    >();

    constructor(deps: SdkSessionManagerDeps) {
        this.deps = deps;
        this.stopProcess =
            deps.stopProcess ??
            createProcessStopper({
                termGraceMs: SDK_STOP_TERM_GRACE_MS,
                killGraceMs: SDK_STOP_KILL_GRACE_MS,
            });
        this.stopTimeoutMs = deps.stopTimeoutMs ?? SDK_STOP_HANDLE_TIMEOUT_MS;
        this.managedStopTimeoutMs =
            deps.managedStopTimeoutMs ?? Math.max(this.stopTimeoutMs * 3, 100);
        if (deps.drivers) {
            for (const driver of deps.drivers) {
                this.registerDriver(driver);
            }
        }
    }

    registerDriver(driver: SdkSessionDriver): void {
        for (const agentType of driver.supportedAgents) {
            this.drivers.set(agentType, driver);
        }
    }

    getDriver(agentType: SdkAgentType): SdkSessionDriver | undefined {
        return this.drivers.get(agentType);
    }

    has(sessionId: string): boolean {
        return (
            this.liveSessions.has(sessionId) ||
            this.startingSessionIds.has(sessionId) ||
            this.closingSessionIds.has(sessionId)
        );
    }

    /** Whether this message of a client waits in the chat's queue. */
    hasQueuedMessage(sessionId: string, clientMessageId: string): boolean {
        const prompts = this.liveSessions.get(sessionId)?.queuedPrompts ?? [];
        return prompts.some((prompt) => prompt.clientMessageId === clientMessageId);
    }

    isLive(sessionId: string): boolean {
        const session = this.liveSessions.get(sessionId);
        return Boolean(session && !session.closed && session.published);
    }

    /** Counts starting, running, and closing SDK sessions for DataDirMigrator busy checks. */
    activeSessionCount(): number {
        const ids = new Set<string>();
        for (const id of this.startingSessionIds) ids.add(id);
        for (const id of this.liveSessions.keys()) ids.add(id);
        for (const id of this.closingSessionIds) ids.add(id);
        return ids.size;
    }

    /**
     * While held, no message goes to an agent: prompts are queued and queues don't move.
     * A send that was already reserved may still go out. `queueHeld` is not involved.
     */
    setSendingHeld(held: boolean): void {
        this.sendingHeld = held || this.stopping;
        if (this.sendingHeld) return;
        for (const session of this.liveSessions.values()) this.scheduleQueueDrain(session);
    }

    /**
     * Waits until no queue is being saved and no message is on its way to an agent, but no
     * longer than `timeoutMs`.
     */
    async settleSends(timeoutMs: number): Promise<void> {
        const deadline = Date.now() + timeoutMs;
        const unsettled = () =>
            [...this.liveSessions.values()].some(
                (session) =>
                    session.pendingQueueMutations > 0 ||
                    session.pendingSecretChanges > 0 ||
                    session.dispatchingPrompt ||
                    session.steeringPromptCount > 0 ||
                    session.inFlightQueueOp !== null,
            );
        while (unsettled() && Date.now() < deadline) await Bun.sleep(20);
    }

    isSendingHeld(): boolean {
        return this.sendingHeld;
    }

    /** A background chat is work the restart waits for, so only a shutdown holds it. */
    private isHeld({ sessionId }: LiveSdkSession): boolean {
        return this.stopping || (this.sendingHeld && !this.isInternal(sessionId));
    }

    private assertSendingNotHeld(session: LiveSdkSession): void {
        if (this.isHeld(session)) throw new Error(SENDING_HELD_MESSAGE);
    }

    /**
     * Every chat that is starting, live or closing. One whose process couldn't be stopped
     * is none of these. Background chats are left out: whoever runs them reports them.
     */
    listActivity(): ChatActivity[] {
        const ids = new Set([
            ...this.startingSessionIds,
            ...this.liveSessions.keys(),
            ...this.closingSessionIds,
        ]);
        return [...ids]
            .filter(
                (id) =>
                    !this.isInternal(id) &&
                    (!this.liveSessions.get(id)?.closed || this.closingSessionIds.has(id)),
            )
            .map((id) => this.activityOf(id));
    }

    private activityOf(sessionId: string): ChatActivity {
        const session = this.liveSessions.get(sessionId);
        if (!session) {
            return {
                sessionId,
                state: "starting",
                since: null,
                turnActive: false,
                sendUnconfirmed: false,
                hasTurns: false,
                queueHeld: false,
                queued: false,
                unread: false,
                unreadSince: null,
                newerActivity: false,
                stopped: false,
                turnFailed: false,
                background: { commands: 0, other: 0 },
            };
        }
        const turnActive = session.activeTurnId !== null || session.pendingRequests.size > 0;
        const sendUnconfirmed = session.dispatchingPrompt || session.steeringPromptCount > 0;
        let state: ChatActivity["state"] = null;
        if (!session.published || this.closingSessionIds.has(sessionId)) {
            state = "starting";
        } else if (
            session.pendingRequests.size > 0 ||
            // Once its call has returned, an open card doesn't hold up a restart.
            this.deps.secretRequests?.isWaiting(sessionId) === true
        ) {
            state = "needs-you";
        } else if (
            turnActive ||
            sendUnconfirmed ||
            session.inFlightQueueOp !== null ||
            session.pendingQueueMutations > 0
        ) {
            state = "working";
        }
        const activeTurn = session.turns.find((turn) => turn.turnId === session.activeTurnId);
        return {
            sessionId,
            state,
            since: activeTurn?.startedAt ?? null,
            turnActive,
            sendUnconfirmed,
            hasTurns: session.turns.length > 0,
            queueHeld: session.queueHeld || session.pendingQueueHolds > 0,
            queued: session.queuedPrompts.length > 0,
            unread: session.unseenOutcome !== null,
            unreadSince: session.unseenOutcome?.at ?? null,
            newerActivity: session.newerActivity,
            stopped: session.stopGeneration > 0,
            turnFailed: session.turnFailed,
            background: session.handle.backgroundWork?.() ?? { commands: 0, other: 0 },
        };
    }

    /**
     * Shutdown has begun. Nothing more goes to an agent, also not a send that was reserved,
     * and a turn that starts anyway will be cut off.
     */
    beginStopping(): void {
        this.stopping = true;
        this.setSendingHeld(true);
    }

    /** Chats whose turn started after `beginStopping()`. */
    turnsStartedWhileStopping(): string[] {
        return [...this.turnStartedWhileStoppingIds];
    }

    listLiveSessionIds(): string[] {
        return [...this.liveSessions.keys()];
    }

    /**
     * The session's status for dots and the tray. Open requests are `attention` (clients show
     * them as input); an outcome is `attention` only until someone views the session, and not
     * while the agent waits for background work that will wake it.
     */
    getGlobalSessionStatus(sessionId: string): SessionStatus | null {
        const session = this.liveSessions.get(sessionId);
        if (!session) return "initializing";
        if (this.pendingSummary(session).count > 0) return "attention";
        if (session.activeTurnId !== null || session.status === "working") {
            return "working";
        }
        if (this.isWaitingForWork(session)) return "working";
        if (session.unseenOutcome !== null) return "attention";
        if (session.turns.length === 0 && session.status !== "error") return "initializing";
        return null;
    }

    /** Whether any agent reports a background command, dev servers and background chats included. */
    hasBackgroundCommands(): boolean {
        return [...this.liveSessions.values()].some(
            ({ handle }) => (handle.backgroundWork?.().commands ?? 0) > 0,
        );
    }

    private isWaitingForWork(session: LiveSdkSession): boolean {
        if (session.status === "error") return false;
        return hasBackgroundWork(session.backgroundWork) || session.wakeTimer !== null;
    }

    private clearWakeTimer(session: LiveSdkSession): void {
        if (session.wakeTimer === null) return;
        clearTimeout(session.wakeTimer);
        session.wakeTimer = null;
    }

    /** Takes over what the driver reports, less the dev servers, and tells clients of a change. */
    private syncBackgroundWork(session: LiveSdkSession): void {
        const previous = session.backgroundWork;
        const work = withoutDevServers(
            session.handle.backgroundWork?.() ?? NO_BACKGROUND_WORK,
            this.deps.countDevServers?.(session.sessionId) ?? 0,
        );
        if (work.commands === previous.commands && work.other === previous.other) return;
        session.backgroundWork = work;
        this.emitLiveEvent(session, { type: "session.background", work });
    }

    /** A scan found a new dev server or missed one, maybe between turns. */
    devServersChanged(): void {
        for (const session of this.liveSessions.values()) {
            const previous = session.backgroundWork;
            this.syncBackgroundWork(session);
            if (session.backgroundWork !== previous) this.publishStatus(session);
        }
    }

    private handleBackgroundChange(session: LiveSdkSession): void {
        const wasWaiting = hasBackgroundWork(session.backgroundWork);
        this.syncBackgroundWork(session);
        if (hasBackgroundWork(session.backgroundWork)) this.clearWakeTimer(session);
        else if (wasWaiting && session.activeTurnId === null) this.startWakeTimer(session);
        this.publishStatus(session);
    }

    /** The agent hears that its work ended, and its next turn starts a moment later. */
    private startWakeTimer(session: LiveSdkSession): void {
        this.clearWakeTimer(session);
        session.wakeTimer = setTimeout(() => {
            session.wakeTimer = null;
            this.publishStatus(session);
        }, this.deps.wakeGraceMs ?? WAKE_GRACE_MS);
        session.wakeTimer.unref?.();
    }

    getUnseenOutcomeId(sessionId: string): string | null {
        return this.liveSessions.get(sessionId)?.unseenOutcome?.id ?? null;
    }

    // --- Launch tracking & per-session sdk-agent tokens ---

    beginSessionLaunch(
        sessionId: string,
        opts?: {
            mobileSessionIds?: readonly string[];
            startedBySessionId?: string;
            internal?: boolean;
        },
    ): void {
        this.startingSessionIds.add(sessionId);
        if (opts?.internal) this.internalSessionIds.add(sessionId);
        for (const mobileSessionId of opts?.mobileSessionIds ?? []) {
            this.recordAssociatedMobileSession(sessionId, mobileSessionId);
        }
        if (opts?.startedBySessionId) {
            this.startedBySessionIds.set(sessionId, opts.startedBySessionId);
        }
    }

    /** Whether this chat runs in the background. Known from its launch until it is gone. */
    isInternal(sessionId: string): boolean {
        return this.internalSessionIds.has(sessionId);
    }

    /** The phones a session acts for, which it passes on to every session it starts. */
    getLinkedPhones(sessionId: string): string[] {
        // Without a token the session was closed or revoked, and its links may be gone.
        // It has one before it is live: a startup hook may already start sessions.
        if (!this.hasAgentToken(sessionId)) {
            throw new ForbiddenError("The starting session has ended");
        }
        return [...(this.associatedMobileSessionIds.get(sessionId) ?? [])];
    }

    hasAgentToken(sessionId: string): boolean {
        return this.agentTokenBySession.has(sessionId);
    }

    /** The SDK session that started this one, while both are known. */
    getStartedBy(sessionId: string): string | null {
        return this.startedBySessionIds.get(sessionId) ?? null;
    }

    /** After a resume: links a chat to the one that started it, which may not be live yet. */
    restoreStartedBy(sessionId: string, startedBySessionId: string): void {
        this.startedBySessionIds.set(sessionId, startedBySessionId);
    }

    private forgetLaunchLinks(sessionId: string): void {
        this.associatedMobileSessionIds.delete(sessionId);
        this.startedBySessionIds.delete(sessionId);
        this.internalSessionIds.delete(sessionId);
    }

    endSessionLaunch(sessionId: string, opts?: { cleanupToken?: boolean }): void {
        this.startingSessionIds.delete(sessionId);
        if (opts?.cleanupToken && !this.liveSessions.has(sessionId)) {
            this.revokeAgentToken(sessionId);
            this.forgetLaunchLinks(sessionId);
        }
    }

    private recordAssociatedMobileSession(sessionId: string, mobileSessionId: string): void {
        let set = this.associatedMobileSessionIds.get(sessionId);
        if (!set) {
            set = new Set<string>();
            this.associatedMobileSessionIds.set(sessionId, set);
        }
        set.add(mobileSessionId);
    }

    private isMobilePairingActive(mobileSessionId: string): boolean {
        return this.deps.isMobileSessionActive
            ? this.deps.isMobileSessionActive(mobileSessionId)
            : true;
    }

    /**
     * Mint a per-session ephemeral `sdk-agent` token.
     * Atomically re-checks every associated mobile pairing right before minting.
     */
    mintAgentToken(sessionId: string, generation?: string): string {
        const associated = this.associatedMobileSessionIds.get(sessionId);
        if (associated) {
            for (const mobileSessionId of associated) {
                if (!this.isMobilePairingActive(mobileSessionId)) {
                    throw new Error(
                        "Mobile session was revoked before agent token could be minted",
                    );
                }
            }
        }
        this.revokeAgentToken(sessionId);
        const token = randomBytes(32).toString("base64url");
        this.agentTokenBySession.set(sessionId, token);
        this.agentSessionByToken.set(token, sessionId);
        if (generation !== undefined) {
            this.agentTokenGenerationBySession.set(sessionId, generation);
        }
        return token;
    }

    revokeAgentToken(sessionId: string): void {
        const token = this.agentTokenBySession.get(sessionId);
        this.agentTokenGenerationBySession.delete(sessionId);
        if (!token) return;
        this.agentTokenBySession.delete(sessionId);
        this.agentSessionByToken.delete(token);
    }

    /**
     * Revoke the `sdk-agent` token without removing a live session that may
     * still be retained awaiting descendant teardown confirmation.
     */
    revokeSessionToken(sessionId: string, generation?: string): void {
        if (generation !== undefined) {
            if (this.agentTokenGenerationBySession.get(sessionId) !== generation) {
                return;
            }
        }
        this.revokeAgentToken(sessionId);
    }

    revokeAgentTokensForMobileSession(mobileSessionId: string): void {
        for (const [sessionId, mobileIds] of this.associatedMobileSessionIds) {
            if (mobileIds.has(mobileSessionId)) {
                this.revokeAgentToken(sessionId);
            }
        }
    }

    revokeAllMobileAgentTokens(): void {
        for (const [sessionId, mobileIds] of this.associatedMobileSessionIds) {
            if (mobileIds.size > 0) {
                this.revokeAgentToken(sessionId);
            }
        }
    }

    /**
     * Purely synchronous token verification. Resolves the session's current
     * dynamic owner via `getLiveOrStartingOwner` without any async store reads.
     */
    verifyAgentToken(token: string): { sessionId: string; owner: SessionOwnerRef } | null {
        const sessionId = this.agentSessionByToken.get(token);
        if (!sessionId) return null;
        const stored = this.agentTokenBySession.get(sessionId);
        if (!stored || !tokensMatch(token, stored)) return null;
        const owner = this.deps.getLiveOrStartingOwner(sessionId);
        if (!owner) return null;
        return { sessionId, owner: { ...owner } };
    }

    // --- Live session registration & event processing ---

    registerLiveSession(params: {
        sessionId: string;
        agentType: SdkAgentType;
        generation?: string;
        handle: SdkDriverHandle;
        initialRecords?: string[];
        childPid?: number;
        childStartedAt?: string;
        /** When true, client reads/controls stay gated until `markPublished()` is called. */
        requirePublish?: boolean;
        /** `continueAfterRestart` follows, or `stopWaitingToContinue`. */
        continues?: boolean;
    }): {
        generation: string;
        onEvent: (event: SdkStreamEvent) => void;
        onChildPid: (pid: number, startedAt?: string) => void;
        markPublished: () => void;
    } {
        const generation = params.generation ?? randomUUID();
        const session: LiveSdkSession = {
            ...createSessionState(params.sessionId, params.agentType),
            generation,
            handle: params.handle,
            coalescer: new TextDeltaCoalescer(
                (delta) => {
                    this.emitLiveEvent(session, {
                        type: "item.delta",
                        turnId: delta.turnId,
                        itemId: delta.itemId,
                        field: delta.field,
                        delta: delta.delta,
                    });
                },
                { windowMs: this.deps.coalesceWindowMs },
            ),
            lastSequence: 0,
            ring: [],
            ringBytes: 0,
            subscribers: new Map(),
            childPid: params.childPid,
            childStartedAt: params.childStartedAt,
            published: !(params.requirePublish ?? false),
            stopPromise: null,
            closed: false,
            ingestionClosed: false,
            activeSteering: params.handle.activeSteering === true,
            steeringPaused: false,
            dispatchingPrompt: false,
            steeringPromptCount: 0,
            directSends: new Set(),
            stoppingCount: 0,
            stopGeneration: 0,
            inFlightQueueOp: null,
            dispatchingQueuePromptId: null,
            recoveryHold: false,
            turnFailed: false,
            drainScheduled: false,
            queueMutationChain: Promise.resolve(),
            pendingQueueMutations: 0,
            pendingQueueHolds: 0,
            pendingSecretChanges: 0,
            secretAnswerInFlight: null,
            awaitsContinue: params.continues ?? false,
            promptImagesById: new Map(),
            unseenOutcome: null,
            newerActivity: false,
            waitingOutcomeId: null,
            restoredOutcomeId: null,
            backgroundWork: NO_BACKGROUND_WORK,
            wakeTimer: null,
            lastPublished: undefined,
        };

        const interruptedTurnIds =
            params.initialRecords && params.initialRecords.length > 0
                ? this.hydrateFromPersistedLines(session, params.initialRecords)
                : [];
        let persistedInterruptedTurns = false;
        const persistInterruptedTurns = (): void => {
            if (persistedInterruptedTurns || interruptedTurnIds.length === 0) return;
            persistedInterruptedTurns = true;
            const finishedAt = new Date().toISOString();
            for (const turnId of interruptedTurnIds) {
                this.enqueuePersistRecord(
                    session,
                    {
                        type: "turn.completed",
                        turnId,
                        status: "interrupted",
                        finishedAt,
                    },
                    finishedAt,
                );
            }
        };

        this.liveSessions.set(params.sessionId, session);
        this.transcriptCache.delete(params.sessionId);
        this.startingSessionIds.delete(params.sessionId);
        if (!params.requirePublish) {
            persistInterruptedTurns();
            this.scheduleQueueDrain(session);
        }

        return {
            generation,
            onEvent: (event) => this.handleDriverEvent(session, event),
            onChildPid: (pid, startedAt) => {
                session.childPid = pid;
                session.childStartedAt = startedAt ?? new Date().toISOString();
            },
            markPublished: () => {
                session.published = true;
                persistInterruptedTurns();
                // An answer may be left from the last process.
                this.scheduleQueueDrain(session);
            },
        };
    }

    private hydrateFromPersistedLines(session: SdkSessionState, lines: string[]): string[] {
        const appendedFileSearchIds = new Set<string>();
        const replayedPendingRequests = new Map<string, SdkPendingRequest>();
        for (const line of lines) {
            try {
                const parsed = JSON.parse(line) as Partial<PersistedSdkRecord> &
                    Partial<PersistedSdkQueueRecord> & {
                        event?: SdkStreamEvent;
                    };
                if (parsed.kind === "queue.checkpoint") {
                    const nextPrompts: SdkQueuedPrompt[] = [];
                    if (Array.isArray(parsed.queuedPrompts)) {
                        for (const rawPrompt of parsed.queuedPrompts) {
                            const prompt = parsePersistedQueuedPrompt(rawPrompt);
                            if (prompt) nextPrompts.push(prompt);
                        }
                    }
                    session.queuedPrompts = nextPrompts;
                    session.queueHeld = parsed.queueHeld === true;
                    continue;
                }
                if (!parsed.event || typeof parsed.event.type !== "string") continue;
                if (parsed.event.type === "request.opened") {
                    replayedPendingRequests.set(
                        parsed.event.request.requestId,
                        parsed.event.request,
                    );
                } else if (parsed.event.type === "request.resolved") {
                    replayedPendingRequests.delete(parsed.event.requestId);
                }
                const replaceFileSearchOutput = parsed.replaceFileSearchOutput === true;
                if (
                    parsed.event.type === "item.upsert" &&
                    parsed.event.item.kind === "file_search"
                ) {
                    appendedFileSearchIds.delete(parsed.event.item.id);
                } else if (
                    parsed.event.type === "item.delta" &&
                    parsed.event.field === "output" &&
                    !replaceFileSearchOutput
                ) {
                    const existing = session.itemsById.get(parsed.event.itemId);
                    if (existing?.kind === "file_search") {
                        appendedFileSearchIds.add(parsed.event.itemId);
                    }
                }
                this.applyEventToState(
                    session,
                    parsed.event,
                    parsed.timestamp ?? new Date().toISOString(),
                    true,
                    replaceFileSearchOutput,
                );
            } catch {
                continue;
            }
        }
        // Populate bounded match previews on `file_search` cards that either received append-only
        // streaming checkpoints before an abrupt restart OR lost their `matches` preview when log
        // compaction synthesized a metadata-only checkpoint for retained split output chunks.
        for (const [itemId, rawOutput] of session.fileSearchFullOutputByItemId.entries()) {
            const item = session.itemsById.get(itemId);
            if (item?.kind !== "file_search" || !rawOutput) continue;
            const isAppended = appendedFileSearchIds.has(itemId);
            const missingPreview = item.matches === undefined || item.matches.length === 0;
            if (!isAppended && !missingPreview) continue;
            const parsed = parseStructuredSearchOutputText(rawOutput, 200);
            if (parsed.matches && parsed.matches.length > 0) {
                item.matches = parsed.matches;
                item.totalMatches = isAppended
                    ? parsed.totalMatches
                    : (item.totalMatches ?? parsed.totalMatches);
            }
        }
        // Any turn left running before interruption is marked interrupted on restore. For ACP
        // sessions (which do not reconcile pre-resume tool calls or abandoned plan reviews after
        // restart), settle still-running cards to `failed` and abandoned plan reviews to `rejected`
        // while leaving unresolved Claude background commands open for post-resume reconciliation.
        const isAcpSession =
            session.agentType === "opencode" ||
            session.agentType === "kimi" ||
            session.agentType === "antigravity";
        const interruptedTurnIds: string[] = [];
        const turnStatusById = new Map<string, string>();
        for (const turn of session.turns) {
            if (turn.status === "running") {
                turn.status = "interrupted";
                interruptedTurnIds.push(turn.turnId);
            }
            turnStatusById.set(turn.turnId, turn.status);
        }
        const abandonedPlanRequestItemIds = new Set<string>();
        const abandonedPlanRequestTurnIds = new Set<string>();
        for (const req of replayedPendingRequests.values()) {
            if (req.kind === "approval" && req.requestKind === "plan") {
                if (req.planItemId) {
                    abandonedPlanRequestItemIds.add(req.planItemId);
                } else {
                    abandonedPlanRequestTurnIds.add(req.turnId);
                }
            } else if (session.agentType === "kimi" && req.kind === "user_input") {
                abandonedPlanRequestTurnIds.add(req.turnId);
            }
        }
        for (const item of session.items) {
            if ("streaming" in item && item.streaming) {
                item.streaming = false;
            }
            if (item.kind === "user_message" && item.steer === "waiting") {
                item.steer = "unread";
            }
            if (isAcpSession && "status" in item && item.status === "running") {
                item.status = "failed";
            }
            if (
                isAcpSession &&
                item.kind === "proposed_plan" &&
                item.status === "proposed" &&
                (abandonedPlanRequestItemIds.has(item.id) ||
                    abandonedPlanRequestTurnIds.has(item.turnId) ||
                    (session.agentType === "kimi" &&
                        turnStatusById.get(item.turnId) !== "completed"))
            ) {
                item.status = "rejected";
            }
        }
        for (const request of session.unsettledSecretRequests.values()) {
            // Nobody knows how far it got.
            if (request.delivery === "sending") request.delivery = "unconfirmed";
        }
        session.activeTurnId = null;
        session.pendingRequests.clear();
        session.status = "idle";
        // Resumed sessions never auto-fire queued prompts from a prior process.
        if (session.queuedPrompts.length > 0) {
            session.queueHeld = true;
        }
        return interruptedTurnIds;
    }

    private flushUnpersistedDeltas(session: LiveSdkSession, timestamp: string): void {
        if (session.unpersistedDeltas.size === 0) return;
        const pending = [...session.unpersistedDeltas.values()];
        session.unpersistedDeltas.clear();
        for (const entry of pending) {
            this.enqueuePersistRecord(
                session,
                {
                    type: "item.delta",
                    turnId: entry.turnId,
                    itemId: entry.itemId,
                    field: entry.field,
                    delta: entry.delta,
                },
                timestamp,
            );
        }
    }

    private handleDriverEvent(session: LiveSdkSession, event: SdkStreamEvent): void {
        if (session.ingestionClosed) return;
        const timestamp = new Date().toISOString();

        if (event.type === "session.background") {
            this.handleBackgroundChange(session);
            return;
        }

        if (event.type === "item.delta") {
            const isNewItem = !session.itemsById.has(event.itemId);
            this.applyDeltaToState(session, event, timestamp);
            this.trackSecretAnswer(session, event);
            if (isNewItem) {
                // Persist item creation immediately so transcript item order on resume
                // matches live order even if another item is upserted before the next checkpoint.
                this.enqueuePersistRecord(session, event, timestamp);
            } else {
                const key = `${event.itemId}::${event.field}`;
                const deltaBytes = Buffer.byteLength(event.delta, "utf-8");
                const existing = session.unpersistedDeltas.get(key);
                if (existing && existing.turnId === event.turnId) {
                    existing.delta += event.delta;
                    existing.bytes += deltaBytes;
                    if (existing.bytes >= PERSIST_DELTA_CHECKPOINT_BYTES) {
                        session.unpersistedDeltas.delete(key);
                        this.enqueuePersistRecord(
                            session,
                            {
                                type: "item.delta",
                                turnId: existing.turnId,
                                itemId: existing.itemId,
                                field: existing.field,
                                delta: existing.delta,
                            },
                            timestamp,
                        );
                    }
                } else {
                    if (existing) {
                        session.unpersistedDeltas.delete(key);
                        this.enqueuePersistRecord(
                            session,
                            {
                                type: "item.delta",
                                turnId: existing.turnId,
                                itemId: existing.itemId,
                                field: existing.field,
                                delta: existing.delta,
                            },
                            timestamp,
                        );
                    }
                    if (deltaBytes >= PERSIST_DELTA_CHECKPOINT_BYTES) {
                        this.enqueuePersistRecord(session, event, timestamp);
                    } else {
                        session.unpersistedDeltas.set(key, {
                            turnId: event.turnId,
                            itemId: event.itemId,
                            field: event.field,
                            delta: event.delta,
                            bytes: deltaBytes,
                        });
                    }
                }
            }
            session.coalescer.push(event.turnId, event.itemId, event.field, event.delta);
            return;
        }

        if (event.type === "turn.completed") {
            for (const item of unreadSteersOf(session, event.turnId)) {
                this.handleDriverEvent(session, { type: "item.upsert", item });
            }
        }

        // Flush any buffered live deltas synchronously before any non-delta event or turn completion.
        session.coalescer.flush();
        if (event.type === "item.upsert") {
            // A full item upsert supersedes any buffered deltas for the same item.
            for (const [key, entry] of session.unpersistedDeltas) {
                if (entry.itemId === event.item.id) {
                    session.unpersistedDeltas.delete(key);
                }
            }
        }
        // Flush any remaining buffered deltas so persisted ordering matches live event ordering.
        this.flushUnpersistedDeltas(session, timestamp);
        const effectiveEvent = this.normalizeUpsertEvent(session, event);
        if (!effectiveEvent) return;
        const modeBefore = session.config?.permissionMode;
        this.applyEventToState(session, effectiveEvent, timestamp, false);
        if (effectiveEvent.type === "session.config") this.notePlanMode(session, modeBefore);
        this.trackOutcome(session, effectiveEvent);
        this.trackSecretAnswer(session, effectiveEvent);
        this.enqueuePersistRecord(session, effectiveEvent, timestamp);
        this.emitLiveEvent(session, effectiveEvent, timestamp);
        if (effectiveEvent.type === "turn.started") this.clearWakeTimer(session);
        // A dev server is found after its command has started.
        if (effectiveEvent.type === "turn.completed") this.syncBackgroundWork(session);
        this.updateStatusAndPendingBroadcasts(session, effectiveEvent);
        if (effectiveEvent.type === "turn.started" || effectiveEvent.type === "turn.completed") {
            this.syncSteeringPaused(session);
        }

        if (effectiveEvent.type === "item.upsert") {
            const { item } = effectiveEvent;
            if (item.kind === "user_message") {
                this.deps.onUserMessage?.(session.sessionId, item.text);
            } else if (item.kind === "file_read" && item.status === "completed") {
                this.deps.onFileRead?.(session.sessionId, item.path);
            }
        }

        if (effectiveEvent.type === "turn.started" && this.stopping) {
            this.turnStartedWhileStoppingIds.add(session.sessionId);
        }
        if (effectiveEvent.type === "turn.completed") {
            if (effectiveEvent.status === "completed") {
                this.scheduleQueueDrain(session);
            } else {
                session.turnFailed = true;
                this.holdQueueAfterFailedTurn(session, effectiveEvent.status);
                const shuttingDown =
                    this.stopping ||
                    session.stopPromise !== null ||
                    this.closingSessionIds.has(session.sessionId);
                // The turn a shutdown cuts off says nothing against sending them later.
                if (!shuttingDown) this.holdSecretAnswers(session);
            }
        } else if (
            effectiveEvent.type === "request.resolved" &&
            session.pendingRequests.size === 0 &&
            session.activeTurnId === null
        ) {
            this.scheduleQueueDrain(session);
        }
    }

    /**
     * When a resumed driver reconciles a previously-hydrated tool/command item
     * by ID alone (`command === ""`), merge into the stored record without
     * overwriting its kind, command, toolName, or turn metadata.
     *
     * The message that carries a late answer becomes a row of its own: the owner didn't write it.
     * A message from another agent gets its sender, and loses the line that named it.
     */
    private normalizeUpsertEvent(
        session: SdkSessionState,
        event: SdkStreamEvent,
    ): SdkStreamEvent | null {
        if (event.type === "item.upsert" && event.item.kind === "user_message") {
            const { id, turnId, createdAt, text, sender } = event.item;
            // Drivers repeat a message under its id.
            if (session.itemsById.get(id)?.kind === "secret_answer") return null;
            if (sender) return event;
            const fromAgent = readSenderLine(text);
            if (fromAgent) {
                return { type: "item.upsert", item: { ...event.item, ...fromAgent } };
            }
            const answer = readSecretAnswerMessage(text);
            if (!answer || !this.secretRequestOf(session, answer.requestId)) return event;
            return {
                type: "item.upsert",
                item: { id, turnId, createdAt, kind: "secret_answer", ...answer },
            };
        }
        if (
            event.type !== "item.upsert" ||
            event.item.kind !== "command_execution" ||
            event.item.command !== ""
        ) {
            return event;
        }
        const existing = session.itemsById.get(event.item.id);
        if (!existing) {
            return event.item.turnId === "resumed" ? null : event;
        }
        const combineOutput = (prev: string | undefined, next: string): string =>
            next
                ? prev && !prev.includes(next)
                    ? `${prev}\n${next}`
                    : prev || next
                : (prev ?? "");
        if (existing.kind === "command_execution") {
            return {
                type: "item.upsert",
                item: {
                    ...existing,
                    status: event.item.status,
                    output: combineOutput(existing.output, event.item.output),
                    exitCode: event.item.exitCode,
                },
            };
        }
        if (existing.kind === "tool_call") {
            return {
                type: "item.upsert",
                item: {
                    ...existing,
                    status: event.item.status,
                    output: combineOutput(existing.output, event.item.output),
                },
            };
        }
        return null;
    }

    private applyDeltaToState(
        session: SdkSessionState,
        event: Extract<SdkStreamEvent, { type: "item.delta" }>,
        timestamp: string,
        replaceFileSearchOutput = false,
    ): SdkTurnItem {
        let item = session.itemsById.get(event.itemId);
        if (!item) {
            item = createPlaceholderItemForDelta(
                event.turnId,
                event.itemId,
                event.field,
                event.delta,
                timestamp,
            );
            session.itemIndexById.set(item.id, session.items.length);
            session.items.push(item);
            session.itemsById.set(item.id, item);
            return item;
        }
        if (item.kind === "file_search" && event.field === "output") {
            let prev = session.fileSearchFullOutputByItemId.get(item.id);
            if (replaceFileSearchOutput) {
                session.fileSearchFullOutputByItemId.set(item.id, (prev ?? "") + event.delta);
                session.fileSearchAwaitingAppendNewline.add(item.id);
                return item;
            }
            if (prev === undefined) {
                const existingFormatted = formatFileSearchMatchesOutput(item.matches);
                prev =
                    existingFormatted.length > 0 &&
                    !existingFormatted.endsWith("\n") &&
                    !event.delta.startsWith("\n")
                        ? `${existingFormatted}\n`
                        : existingFormatted;
            } else if (session.fileSearchAwaitingAppendNewline.delete(item.id)) {
                if (prev.length > 0 && !prev.endsWith("\n") && !event.delta.startsWith("\n")) {
                    prev = `${prev}\n`;
                }
            }
            session.fileSearchFullOutputByItemId.set(item.id, prev + event.delta);
            return item;
        }
        appendItemFieldDelta(item, event.field, event.delta);
        return item;
    }

    private applyEventToState(
        session: SdkSessionState,
        event: SdkStreamEvent,
        timestamp: string,
        replaying: boolean,
        replaceFileSearchOutput = false,
    ): void {
        switch (event.type) {
            case "turn.started": {
                session.activeTurnId = event.turnId;
                session.status = "working";
                const existing = session.turns.find((t) => t.turnId === event.turnId);
                if (!existing) {
                    session.turns.push({
                        turnId: event.turnId,
                        status: "running",
                        startedAt: event.startedAt,
                    });
                }
                break;
            }
            case "turn.completed": {
                if (session.activeTurnId === event.turnId) {
                    session.activeTurnId = null;
                }
                const turn = session.turns.find((t) => t.turnId === event.turnId);
                if (turn) {
                    turn.status = event.status;
                    turn.finishedAt = event.finishedAt;
                    if (event.usage) turn.usage = event.usage;
                    if (event.error) turn.error = event.error;
                } else {
                    session.turns.push({
                        turnId: event.turnId,
                        status: event.status,
                        startedAt: timestamp,
                        finishedAt: event.finishedAt,
                        usage: event.usage,
                        error: event.error,
                    });
                }
                if (event.usage) {
                    session.usage = { ...pickSdkContextUsage(session.usage), ...event.usage };
                }
                if (!replaying) {
                    session.status =
                        event.status === "failed"
                            ? "error"
                            : session.pendingRequests.size > 0
                              ? "attention"
                              : "idle";
                }
                break;
            }
            case "item.upsert": {
                const normalized = this.normalizeUpsertEvent(session, event);
                if (!normalized || normalized.type !== "item.upsert") break;
                const copy = cloneItem(normalized.item);
                const existingIdx = session.itemIndexById.get(copy.id);
                if (existingIdx !== undefined) {
                    session.items[existingIdx] = copy;
                } else {
                    session.itemIndexById.set(copy.id, session.items.length);
                    session.items.push(copy);
                }
                session.itemsById.set(copy.id, copy);
                if (copy.kind === "secret_request") {
                    if (isUnsettledSecretRequest(copy)) {
                        session.unsettledSecretRequests.set(copy.id, copy);
                    } else {
                        session.unsettledSecretRequests.delete(copy.id);
                    }
                }
                if (copy.kind === "file_search") {
                    session.fileSearchFullOutputByItemId.delete(copy.id);
                    session.fileSearchAwaitingAppendNewline.delete(copy.id);
                }
                for (const key of [...session.unpersistedDeltas.keys()]) {
                    if (key.startsWith(`${copy.id}::`)) {
                        session.unpersistedDeltas.delete(key);
                    }
                }
                break;
            }
            case "item.delta": {
                this.applyDeltaToState(session, event, timestamp, replaceFileSearchOutput);
                break;
            }
            case "request.opened": {
                if (!replaying) {
                    session.pendingRequests.set(event.request.requestId, event.request);
                    session.status = "attention";
                }
                break;
            }
            case "request.resolved": {
                session.pendingRequests.delete(event.requestId);
                if (!replaying) {
                    session.status =
                        session.pendingRequests.size > 0
                            ? "attention"
                            : session.activeTurnId !== null
                              ? "working"
                              : "idle";
                }
                break;
            }
            case "session.status": {
                session.status = event.status;
                session.error = event.error;
                break;
            }
            case "session.config": {
                const merged: SdkSessionConfig = { ...session.config, ...event.config };
                if (merged.model === "") {
                    delete merged.model;
                }
                if (merged.effort === "") {
                    delete merged.effort;
                }
                if (merged.permissionMode === "") {
                    delete merged.permissionMode;
                }
                if (merged.approvalPolicy === "") {
                    delete merged.approvalPolicy;
                }
                if (merged.sandbox === "") {
                    delete merged.sandbox;
                }
                session.config = merged;
                break;
            }
            case "session.usage": {
                session.usage = { ...session.usage, ...event.usage };
                break;
            }
        }
    }

    private splitOversizedUpsertForPersist(
        event: Extract<SdkStreamEvent, { type: "item.upsert" }>,
    ): Array<{ event: SdkStreamEvent; replaceFileSearchOutput?: boolean }> | null {
        const item = event.item;
        let field: SdkItemDeltaField | null = null;
        let value: string | undefined;
        let strippedItem: SdkTurnItem | null = null;
        switch (item.kind) {
            case "user_message":
            case "assistant_message":
            case "reasoning":
                field = "text";
                value = item.text;
                strippedItem = { ...item, text: "" };
                break;
            case "command_execution":
                field = "output";
                value = item.output;
                strippedItem = { ...item, output: "" };
                break;
            case "file_change":
                if (item.diff !== undefined) {
                    field = "diff";
                    value = item.diff;
                    strippedItem = { ...item, diff: "" };
                }
                break;
            case "file_read":
                if (item.content !== undefined) {
                    field = "content";
                    value = item.content;
                    strippedItem = { ...item, content: "" };
                }
                break;
            case "tool_call":
                if (item.output !== undefined) {
                    field = "output";
                    value = item.output;
                    strippedItem = { ...item, output: "" };
                }
                break;
            case "proposed_plan":
                field = "markdown";
                value = item.markdown;
                strippedItem = { ...item, markdown: "" };
                break;
            case "file_search": {
                const fullOutput = formatFileSearchMatchesOutput(item.matches);
                if (fullOutput.length === 0) return null;
                const previewItem = fitItemToBudget(item, SDK_MAX_LIVE_EVENT_BYTES);
                const chunks = splitUtf8Chunks(fullOutput, 1024 * 1024);
                const records: Array<{ event: SdkStreamEvent; replaceFileSearchOutput?: boolean }> =
                    [{ event: { type: "item.upsert", item: previewItem } }];
                for (const chunk of chunks) {
                    records.push({
                        event: {
                            type: "item.delta",
                            turnId: item.turnId,
                            itemId: item.id,
                            field: "output",
                            delta: chunk,
                        },
                        replaceFileSearchOutput: true,
                    });
                }
                return records;
            }
            default:
                return null;
        }
        if (!field || !strippedItem || !value) return null;
        const persistChunkCap = 1024 * 1024;
        if (Buffer.byteLength(JSON.stringify(value), "utf-8") <= persistChunkCap) {
            return null;
        }
        const chunks = splitUtf8Chunks(value, persistChunkCap);
        const records: Array<{ event: SdkStreamEvent; replaceFileSearchOutput?: boolean }> = [
            { event: { type: "item.upsert", item: strippedItem } },
        ];
        for (const chunk of chunks) {
            records.push({
                event: {
                    type: "item.delta",
                    turnId: item.turnId,
                    itemId: item.id,
                    field,
                    delta: chunk,
                },
            });
        }
        return records;
    }

    private enqueuePersistRecord(
        session: LiveSdkSession,
        event: SdkStreamEvent,
        timestamp: string,
    ): void {
        const record: PersistedSdkRecord = { v: 1, timestamp, event };
        const singleLine = JSON.stringify(record);
        let lines: string[];
        if (Buffer.byteLength(singleLine, "utf-8") <= SDK_MAX_PERSIST_RECORD_BYTES) {
            lines = [singleLine];
        } else {
            // Preserve large item detail fields and streamed deltas across resume by
            // chunking them into <= 1 MiB delta records instead of truncating them to live preview limits.
            const split: Array<{
                event: SdkStreamEvent;
                replaceFileSearchOutput?: boolean;
            }> | null =
                event.type === "item.upsert"
                    ? this.splitOversizedUpsertForPersist(event)
                    : event.type === "item.delta"
                      ? splitUtf8Chunks(event.delta, 1024 * 1024).map((chunk) => ({
                            event: {
                                type: "item.delta" as const,
                                turnId: event.turnId,
                                itemId: event.itemId,
                                field: event.field,
                                delta: chunk,
                            },
                        }))
                      : null;
            if (split) {
                lines = split.map((part) => {
                    const partRecord: PersistedSdkRecord = {
                        v: 1,
                        timestamp,
                        event: part.event,
                        ...(part.replaceFileSearchOutput ? { replaceFileSearchOutput: true } : {}),
                    };
                    const partLine = JSON.stringify(partRecord);
                    if (Buffer.byteLength(partLine, "utf-8") <= SDK_MAX_PERSIST_RECORD_BYTES) {
                        return partLine;
                    }
                    return JSON.stringify({
                        v: 1,
                        timestamp,
                        event: budgetStreamEvent(part.event, SDK_MAX_PERSIST_RECORD_BYTES - 256),
                        ...(part.replaceFileSearchOutput ? { replaceFileSearchOutput: true } : {}),
                    });
                });
            } else {
                lines = [
                    JSON.stringify({
                        v: 1,
                        timestamp,
                        event: budgetStreamEvent(event, SDK_MAX_PERSIST_RECORD_BYTES - 256),
                    }),
                ];
            }
        }
        void this.deps.sessionQueue
            .run(session.sessionId, async () => {
                const owner = this.deps.getLiveOrStartingOwner(session.sessionId);
                if (!owner) return;
                await this.deps.taskStore.appendSdkSessionEvents(
                    ownerIdOf(owner),
                    session.sessionId,
                    lines,
                );
            })
            .catch((err: unknown) => {
                console.error(
                    `[sdk] Failed to persist event for session ${session.sessionId}:`,
                    err,
                );
            });
    }

    private emitLiveEvent(
        session: LiveSdkSession,
        event: SdkStreamEvent,
        timestamp = new Date().toISOString(),
    ): void {
        session.lastSequence += 1;
        const baseFrameBytes = jsonByteLength({
            type: MSG.SDK_SESSION_EVENT,
            payload: {
                sessionId: session.sessionId,
                generation: session.generation,
                sequence: session.lastSequence,
                timestamp,
                event: null,
            },
        });
        let eventBudget = Math.max(256, SDK_MAX_LIVE_EVENT_BYTES - baseFrameBytes);
        let budgetedEvent = budgetStreamEvent(event, eventBudget);
        let envelope: SdkStreamEnvelope = {
            sessionId: session.sessionId,
            generation: session.generation,
            sequence: session.lastSequence,
            timestamp,
            event: budgetedEvent,
        };
        let wsEvent: WsEvent<SdkStreamEnvelope> = {
            type: MSG.SDK_SESSION_EVENT,
            payload: envelope,
        };
        let frameBytes = jsonByteLength(wsEvent);
        for (let attempt = 0; attempt < 3 && frameBytes > SDK_MAX_LIVE_EVENT_BYTES; attempt += 1) {
            const excess = frameBytes - SDK_MAX_LIVE_EVENT_BYTES;
            eventBudget = Math.max(256, jsonByteLength(budgetedEvent) - excess - 16);
            budgetedEvent = budgetStreamEvent(event, eventBudget);
            envelope = { ...envelope, event: budgetedEvent };
            wsEvent = { type: MSG.SDK_SESSION_EVENT, payload: envelope };
            frameBytes = jsonByteLength(wsEvent);
        }
        const encodedBytes = jsonByteLength(envelope);

        session.ring.push({ envelope, bytes: encodedBytes });
        session.ringBytes += encodedBytes;
        while (
            session.ring.length > SDK_MAX_RING_EVENTS ||
            session.ringBytes > SDK_MAX_RING_BYTES
        ) {
            const dropped = session.ring.shift();
            if (dropped) session.ringBytes -= dropped.bytes;
        }

        for (const [clientId, subscriber] of [...session.subscribers.entries()]) {
            if (subscriber.principal === "mobile") {
                const pairingOk =
                    subscriber.mobileSessionId !== undefined &&
                    this.isMobilePairingActive(subscriber.mobileSessionId);
                if (!pairingOk || !this.isMobileOwnerEligibleSync(session.sessionId)) {
                    session.subscribers.delete(clientId);
                    continue;
                }
            }
            this.deps.sendToClient(clientId, wsEvent, { sdkSessionId: session.sessionId });
        }
    }

    /** Tells every client something about this chat, unless it runs in the background. */
    private announce({ sessionId }: LiveSdkSession, event: WsEvent): void {
        if (!this.isInternal(sessionId)) this.deps.broadcast(event);
    }

    private updateStatusAndPendingBroadcasts(session: LiveSdkSession, event: SdkStreamEvent): void {
        const { sessionId } = session;
        // A closing session's requests were cancelled; teardown already cleared its status.
        if (session.closed || this.closingSessionIds.has(sessionId)) return;
        if (event.type === "request.opened") {
            this.announce(
                session,
                this.pendingSummaryEvent(session, {
                    openedKind: pendingKindOf(event.request),
                    openedRequestId: event.request.requestId,
                }),
            );
            this.reportRequest(session, event.request.requestId, pendingKindOf(event.request));
        } else if (event.type === "request.resolved") {
            this.announce(session, this.pendingSummaryEvent(session));
        }
        if (
            event.type === "turn.started" ||
            event.type === "turn.completed" ||
            event.type === "request.opened" ||
            event.type === "request.resolved" ||
            event.type === "session.status"
        ) {
            this.publishStatus(session);
        }
    }

    /** Live events only (never replay): a finished turn or an error is news until viewed. */
    private trackOutcome(session: LiveSdkSession, event: SdkStreamEvent): void {
        if (event.type === "turn.started") {
            session.unseenOutcome = null;
            session.newerActivity = true;
        } else if (event.type === "turn.completed") {
            // A user stop is not news; t3code doesn't flag interrupted runs either.
            if (event.status !== "interrupted") {
                session.unseenOutcome = newOutcome();
                session.newerActivity = true;
            }
        } else if (
            event.type === "session.status" &&
            (event.status === "error" || event.status === "attention")
        ) {
            session.unseenOutcome = newOutcome();
            session.newerActivity = true;
        }
    }

    private currentStatus(session: LiveSdkSession): PublishedSdkStatus {
        return {
            status: this.getGlobalSessionStatus(session.sessionId),
            outcome: session.unseenOutcome,
        };
    }

    /** Whether status for this session may reach clients: published, live, not closing. */
    private canPublishStatus(session: LiveSdkSession): boolean {
        return (
            session.published &&
            !session.closed &&
            !this.closingSessionIds.has(session.sessionId) &&
            this.liveSessions.get(session.sessionId) === session
        );
    }

    private statusEvent(session: LiveSdkSession, current: PublishedSdkStatus): WsEvent {
        return {
            type: MSG.SESSION_STATUS,
            payload: {
                sessionId: session.sessionId,
                status: current.status,
                mode: "sdk",
                outcome: current.outcome?.id ?? null,
                outcomeAt: current.outcome?.at ?? null,
            },
        };
    }

    private pendingSummaryEvent(
        session: LiveSdkSession,
        opened?: Pick<SdkPendingRequestsChangedEvent, "openedKind" | "openedRequestId">,
    ): WsEvent {
        const payload: SdkPendingRequestsChangedEvent = {
            sessionId: session.sessionId,
            ...this.pendingSummary(session),
            ...opened,
        };
        return { type: MSG.SDK_PENDING_REQUESTS_CHANGED, payload };
    }

    private setTrayStatus(sessionId: string, status: SessionStatus | null): void {
        if (this.isInternal(sessionId)) return;
        this.deps.trayStateTracker.setExactSessionStatus(
            sessionId,
            status === "initializing" ? null : status,
        );
    }

    hasPendingRequest(sessionId: string, requestId: string): boolean {
        const session = this.liveSessions.get(sessionId);
        if (!session || !this.canPublishStatus(session)) return false;
        const secret = session.unsettledSecretRequests.get(requestId);
        return (
            session.pendingRequests.has(requestId) ||
            (secret !== undefined && isOpenSecretRequest(secret))
        );
    }

    /**
     * Whether a notification may offer Approve and Deny for this open request. Not for one that
     * grants more than the action at hand, or whose details were too long to show.
     */
    isAnswerableByButton(sessionId: string, requestId: string): boolean {
        const session = this.liveSessions.get(sessionId);
        const request = session?.pendingRequests.get(requestId);
        return (
            session !== undefined &&
            this.canPublishStatus(session) &&
            request?.kind === "approval" &&
            request.requestKind !== "permission" &&
            request.options.includes("allow_once") &&
            request.options.includes("deny") &&
            !isCutApproval(request)
        );
    }

    /** The chat waits for the owner because of this outcome alone, and nobody has viewed it. */
    isWaitingUnseen(sessionId: string, outcome: string): boolean {
        const session = this.liveSessions.get(sessionId);
        return Boolean(
            session &&
            this.canPublishStatus(session) &&
            session.unseenOutcome?.id === outcome &&
            this.pendingSummary(session).count === 0 &&
            this.getGlobalSessionStatus(sessionId) === "attention",
        );
    }

    private reportWaitingOutcome(session: LiveSdkSession): void {
        const { sessionId, unseenOutcome } = session;
        const waiting =
            unseenOutcome !== null && this.isWaitingUnseen(sessionId, unseenOutcome.id)
                ? unseenOutcome.id
                : null;
        if (waiting === session.waitingOutcomeId) return;
        session.waitingOutcomeId = waiting;
        if (waiting === null || waiting === session.restoredOutcomeId) return;
        this.report(() => this.deps.onUnseenOutcome?.(sessionId, waiting));
    }

    private reportRequest(
        { sessionId }: LiveSdkSession,
        requestId: string,
        kind: SdkPendingAttentionKind,
    ): void {
        this.report(() => this.deps.onRequestOpened?.(sessionId, { requestId, kind }));
    }

    /** What listens to the chats must not disturb them. */
    private report(call: () => void): void {
        try {
            call();
        } catch (err) {
            console.error("[sdk] A listener failed:", err);
        }
    }

    /** Broadcasts the status when it (or its unseen outcome) changed since the last one. */
    private publishStatus(session: LiveSdkSession): void {
        if (!this.canPublishStatus(session)) return;
        // Also when the status looks the same: it is "attention" for a request and an outcome.
        this.reportWaitingOutcome(session);
        const current = this.currentStatus(session);
        const last = session.lastPublished;
        if (last && last.status === current.status && last.outcome?.id === current.outcome?.id)
            return;
        session.lastPublished = current;
        this.setTrayStatus(session.sessionId, current.status);
        this.announce(session, this.statusEvent(session, current));
    }

    /**
     * Sends the current status and pending summary unconditionally: to everyone when the
     * session is published or moves into view, or to one client answering its visit.
     */
    publishCurrentStatus(sessionId: string, target: "all" | { clientId: string }): void {
        const session = this.liveSessions.get(sessionId);
        if (!session || !this.canPublishStatus(session)) return;
        const current = this.currentStatus(session);
        if (target === "all") {
            this.reportWaitingOutcome(session);
            session.lastPublished = current;
            this.setTrayStatus(sessionId, current.status);
            this.announce(session, this.statusEvent(session, current));
            this.announce(session, this.pendingSummaryEvent(session));
            return;
        }
        this.deps.sendToClient(target.clientId, this.statusEvent(session, current));
        this.deps.sendToClient(target.clientId, this.pendingSummaryEvent(session));
    }

    /** Teardown has begun: nothing is unseen or answerable any more. */
    private enterClosing(session: LiveSdkSession): void {
        session.unseenOutcome = null;
        this.clearWakeTimer(session);
        this.setTrayStatus(session.sessionId, null);
        if (!session.published) return;
        const last = session.lastPublished;
        if (last && last.status === null && last.outcome === null) return;
        const cleared: PublishedSdkStatus = { status: null, outcome: null };
        session.lastPublished = cleared;
        this.announce(session, this.statusEvent(session, cleared));
    }

    /**
     * The client is showing the session: mark `outcome` seen if it is still the unseen one,
     * then tell that client where the session stands (a stale visit corrects its view).
     */
    async visit(sessionId: string, outcome: string, ctx: ClientContext): Promise<{ ok: true }> {
        const session = this.requireMutableSession(sessionId);
        if (ctx.principal === "mobile") {
            await this.assertMobileReadEligible(sessionId, ctx);
        }
        if (this.requireMutableSession(sessionId) !== session) {
            throw new Error(`SDK session restarted: ${sessionId}`);
        }
        if (session.unseenOutcome?.id === outcome) {
            session.unseenOutcome = null;
            this.publishStatus(session);
        }
        this.publishCurrentStatus(sessionId, { clientId: ctx.clientId });
        return { ok: true };
    }

    // --- Mobile eligibility helpers ---

    private isMobileOwnerEligibleSync(sessionId: string): boolean {
        if (!this.deps.getLiveOrStartingOwner(sessionId)) return false;
        return this.deps.isSessionMobileEligibleSync?.(sessionId) ?? true;
    }

    private async assertMobileReadEligible(
        sessionId: string,
        callerCtx?: ClientContext,
    ): Promise<void> {
        if (callerCtx?.principal !== "mobile") return;
        if (callerCtx.mobileSessionId && !this.isMobilePairingActive(callerCtx.mobileSessionId)) {
            throw new Error("Mobile session has been revoked");
        }
        if (!this.isMobileOwnerEligibleSync(sessionId)) {
            throw new Error("Session is not accessible from mobile");
        }
        if (this.deps.isSessionMobileEligible) {
            const eligible = await this.deps.isSessionMobileEligible(sessionId);
            if (!eligible) {
                throw new Error("Session is not accessible from mobile");
            }
            // Revalidate pairing and current owner synchronously after the async lookup
            // so a revocation while awaiting cannot leak transcript data.
            if (
                callerCtx.mobileSessionId &&
                !this.isMobilePairingActive(callerCtx.mobileSessionId)
            ) {
                throw new Error("Mobile session has been revoked");
            }
            if (!this.isMobileOwnerEligibleSync(sessionId)) {
                throw new Error("Session is not accessible from mobile");
            }
        }
    }

    private assertMobileMutationSync(sessionId: string, callerCtx?: ClientContext): void {
        if (callerCtx?.principal !== "mobile") return;
        if (!callerCtx.mobileSessionId || !this.isMobilePairingActive(callerCtx.mobileSessionId)) {
            throw new MobileAuthorizationError("Mobile session has been revoked");
        }
        if (!this.isMobileOwnerEligibleSync(sessionId)) {
            throw new MobileAuthorizationError("Session is not accessible from mobile");
        }
    }

    private assertAndBindMobileMutationSync(sessionId: string, callerCtx?: ClientContext): void {
        this.assertMobileMutationSync(sessionId, callerCtx);
        if (callerCtx?.principal === "mobile" && callerCtx.mobileSessionId) {
            this.recordAssociatedMobileSession(sessionId, callerCtx.mobileSessionId);
        }
    }

    // --- Subscriptions, snapshots, history paging, item detail ---

    async subscribe(
        clientId: string,
        sessionId: string,
        opts?: {
            afterGeneration?: string;
            afterSequence?: number;
            callerCtx?: ClientContext;
        },
    ): Promise<SdkSessionSubscribeResponse> {
        const session = this.liveSessions.get(sessionId);
        if (!session || !session.published) {
            throw new Error(`SDK session not found: ${sessionId}`);
        }
        const callerCtx = opts?.callerCtx;
        await this.assertMobileReadEligible(sessionId, callerCtx);
        if (session.closed || !session.published || this.liveSessions.get(sessionId) !== session) {
            throw new Error(`SDK session is no longer live: ${sessionId}`);
        }

        // Flush pending deltas, register subscriber, and capture snapshot/cursor in one
        // synchronous turn after all async checks so snapshot text and lastSequence stay aligned.
        session.coalescer.flush();
        session.subscribers.set(clientId, {
            clientId,
            principal: callerCtx?.principal ?? "local",
            mobileSessionId: callerCtx?.mobileSessionId,
        });

        try {
            if (
                opts?.afterGeneration === session.generation &&
                typeof opts.afterSequence === "number" &&
                Number.isInteger(opts.afterSequence) &&
                opts.afterSequence >= 0
            ) {
                const afterSequence = opts.afterSequence;
                if (afterSequence === session.lastSequence) {
                    return {
                        kind: "delta",
                        sessionId,
                        generation: session.generation,
                        events: [],
                        lastSequence: session.lastSequence,
                        queueState: this.buildQueueState(session),
                    };
                }
                if (
                    afterSequence < session.lastSequence &&
                    session.ring.length > 0 &&
                    session.ring[0].envelope.sequence <= afterSequence + 1
                ) {
                    const events = session.ring
                        .filter((entry) => entry.envelope.sequence > afterSequence)
                        .map((entry) => entry.envelope);
                    return {
                        kind: "delta",
                        sessionId,
                        generation: session.generation,
                        events,
                        lastSequence: session.lastSequence,
                        queueState: this.buildQueueState(session),
                    };
                }
            }

            return {
                kind: "snapshot",
                snapshot: this.buildSnapshot(
                    session,
                    session,
                    session.handle.imageInput === true,
                    this.offersSteering(session),
                    session.backgroundWork,
                ),
            };
        } catch (error) {
            session.subscribers.delete(clientId);
            throw error;
        }
    }

    unsubscribe(clientId: string, sessionId: string): void {
        this.liveSessions.get(sessionId)?.subscribers.delete(clientId);
    }

    releaseClient(clientId: string): void {
        for (const session of this.liveSessions.values()) {
            session.subscribers.delete(clientId);
        }
    }

    private offersSteering(session: LiveSdkSession): boolean {
        return session.activeSteering && !session.steeringPaused;
    }

    /**
     * Follows the driver's `steeringPaused()` at a turn's start and end. The new revision matters:
     * a client that is subscribing replays only queue states newer than its snapshot.
     */
    private syncSteeringPaused(session: LiveSdkSession): void {
        const paused = session.handle.steeringPaused?.() === true;
        if (paused === session.steeringPaused) return;
        session.steeringPaused = paused;
        if (!session.activeSteering) return;
        session.queueRevision += 1;
        this.broadcastQueueState(session);
    }

    private buildQueueState(session: LiveSdkSession): SdkSessionQueueState {
        return {
            revision: session.queueRevision,
            queuedPrompts: session.queuedPrompts.map(cloneQueuedPrompt),
            queueHeld: session.queueHeld,
            ...(this.offersSteering(session) ? { activeSteering: true } : {}),
        };
    }

    private broadcastQueueState(session: LiveSdkSession): void {
        const payload: SdkSessionQueueChangedEvent = {
            sessionId: session.sessionId,
            generation: session.generation,
            ...this.buildQueueState(session),
        };
        const wsEvent: WsEvent = {
            type: MSG.SDK_SESSION_QUEUE_CHANGED,
            payload,
        };
        for (const [clientId, subscriber] of [...session.subscribers.entries()]) {
            if (subscriber.principal === "mobile") {
                const pairingOk =
                    subscriber.mobileSessionId !== undefined &&
                    this.isMobilePairingActive(subscriber.mobileSessionId);
                if (!pairingOk || !this.isMobileOwnerEligibleSync(session.sessionId)) {
                    session.subscribers.delete(clientId);
                    continue;
                }
            }
            this.deps.sendToClient(clientId, wsEvent, { sdkSessionId: session.sessionId });
        }
    }

    private commitQueueChange(
        session: LiveSdkSession,
        computeNext: (current: {
            queuedPrompts: SdkQueuedPrompt[];
            queueHeld: boolean;
            activeSteering: boolean;
        }) => {
            queuedPrompts: SdkQueuedPrompt[];
            queueHeld: boolean;
            activeSteering?: boolean;
        },
        opts?: {
            bypassAdmissionCap?: boolean;
            allowNonGrowingOverCap?: boolean;
            commitInMemoryOnPersistFailure?: boolean;
            skipIfUnchanged?: boolean;
            updatePromptImages?: { promptId: string; images: SdkPromptImage[] };
            callerCtx?: ClientContext;
            setDispatchingQueuePromptId?: string | null;
            silentLive?: boolean;
            /** This change puts the queue on hold; reported before it is saved. */
            wantsHold?: boolean;
            /** Where to save if the chat's owner is no longer registered. */
            lastKnownOwner?: SessionOwnerRef | null;
        },
    ): Promise<void> {
        const buildDiskRecord = (
            prompts: readonly SdkQueuedPrompt[],
            held: boolean,
            inFlightId: string | null,
        ): PersistedSdkQueueRecord => {
            const hasInFlight = inFlightId !== null && prompts.some((p) => p.id === inFlightId);
            const diskPrompts = hasInFlight
                ? prompts.map((p) =>
                      p.id === inFlightId
                          ? { ...cloneQueuedPrompt(p), deliveryState: "uncertain" as const }
                          : cloneQueuedPrompt(p),
                  )
                : prompts.map(cloneQueuedPrompt);
            return {
                v: 1,
                timestamp: new Date().toISOString(),
                kind: "queue.checkpoint",
                queuedPrompts: diskPrompts,
                queueHeld: hasInFlight ? true : held,
            };
        };
        const ownerNow = () =>
            this.deps.getLiveOrStartingOwner(session.sessionId) ?? opts?.lastKnownOwner ?? null;
        session.pendingQueueMutations += 1;
        if (opts?.wantsHold) session.pendingQueueHolds += 1;
        const run = async (): Promise<void> => {
            if (
                session.closed ||
                session.ingestionClosed ||
                this.liveSessions.get(session.sessionId) !== session
            ) {
                throw new Error(`SDK session is not running: ${session.sessionId}`);
            }
            const next = computeNext({
                queuedPrompts: session.queuedPrompts.map(cloneQueuedPrompt),
                queueHeld: session.queueHeld,
                activeSteering: session.activeSteering,
            });
            const nextPrompts = next.queuedPrompts.map(cloneQueuedPrompt);
            const nextHeld = nextPrompts.length === 0 ? false : next.queueHeld;
            const nextActiveSteering = next.activeSteering ?? session.activeSteering;

            if (
                opts?.skipIfUnchanged &&
                nextPrompts.length === 0 &&
                session.queuedPrompts.length === 0 &&
                nextHeld === session.queueHeld &&
                nextActiveSteering === session.activeSteering
            ) {
                return;
            }

            let mustFit = opts?.bypassAdmissionCap === true;
            if (!mustFit) {
                const currentCount = session.queuedPrompts.length;
                const currentBytes = jsonByteLength({
                    queuedPrompts: session.queuedPrompts,
                    queueHeld: session.queueHeld,
                });
                const nextBytes = jsonByteLength({
                    queuedPrompts: nextPrompts,
                    queueHeld: nextHeld,
                });
                const allowNonGrowing =
                    opts?.allowNonGrowingOverCap === true &&
                    nextPrompts.length <= currentCount &&
                    nextBytes <= currentBytes;
                if (nextPrompts.length > SDK_MAX_QUEUED_PROMPTS && !allowNonGrowing) {
                    throw new QueueFullError(
                        `Queue is full (up to ${SDK_MAX_QUEUED_PROMPTS} messages)`,
                    );
                }
                if (nextBytes > SDK_MAX_QUEUE_BYTES && !allowNonGrowing) {
                    throw new QueueFullError("Queued messages exceed the maximum queue size");
                }
                mustFit = allowNonGrowing;
            }

            const nextDispatchingId =
                opts?.setDispatchingQueuePromptId !== undefined
                    ? opts.setDispatchingQueuePromptId
                    : session.dispatchingQueuePromptId;
            const line = JSON.stringify(buildDiskRecord(nextPrompts, nextHeld, nextDispatchingId));
            const maxBytes = mustFit
                ? SDK_MAX_RECOVERY_QUEUE_BYTES
                : SDK_MAX_LIVE_EVENT_BYTES - 4096;
            if (Buffer.byteLength(line, "utf-8") > maxBytes) {
                throw new QueueFullError("Queued messages exceed the maximum queue size");
            }

            const applyLive = () => {
                if (
                    session.closed ||
                    session.ingestionClosed ||
                    this.liveSessions.get(session.sessionId) !== session
                ) {
                    return;
                }
                session.dispatchingQueuePromptId = nextDispatchingId;
                if (opts?.silentLive) {
                    return;
                }
                session.queuedPrompts = nextPrompts;
                session.queueHeld = nextHeld;
                session.activeSteering = nextActiveSteering;
                session.queueRevision += 1;
                if (opts?.updatePromptImages) {
                    if (opts.updatePromptImages.images.length > 0) {
                        session.promptImagesById.set(
                            opts.updatePromptImages.promptId,
                            opts.updatePromptImages.images,
                        );
                    } else {
                        session.promptImagesById.delete(opts.updatePromptImages.promptId);
                    }
                }
                const retainedIds = new Set(nextPrompts.map((p) => p.id));
                for (const id of [...session.promptImagesById.keys()]) {
                    if (!retainedIds.has(id)) {
                        session.promptImagesById.delete(id);
                    }
                }
                this.broadcastQueueState(session);
            };

            try {
                await this.deps.sessionQueue.run(session.sessionId, async () => {
                    if (opts?.callerCtx?.principal === "mobile") {
                        this.assertMobileMutationSync(session.sessionId, opts.callerCtx);
                    }
                    const owner = ownerNow();
                    if (!owner) return;
                    await this.deps.taskStore.appendSdkSessionEvents(
                        ownerIdOf(owner),
                        session.sessionId,
                        [line],
                    );
                });
            } catch (err) {
                if (
                    opts?.commitInMemoryOnPersistFailure &&
                    !(err instanceof MobileAuthorizationError)
                ) {
                    // Driver already accepted delivery: remove in memory so it is NEVER re-sent,
                    // and schedule one background checkpoint retry without re-dispatching.
                    applyLive();
                    void this.deps.sessionQueue
                        .run(session.sessionId, async () => {
                            const owner = ownerNow();
                            if (!owner) return;
                            const retryLine = JSON.stringify(
                                buildDiskRecord(
                                    session.queuedPrompts,
                                    session.queueHeld,
                                    session.dispatchingQueuePromptId,
                                ),
                            );
                            await this.deps.taskStore.appendSdkSessionEvents(
                                ownerIdOf(owner),
                                session.sessionId,
                                [retryLine],
                            );
                        })
                        .catch(() => undefined);
                }
                throw err;
            }

            applyLive();
        };

        const chained = session.queueMutationChain.then(run, run).finally(() => {
            session.pendingQueueMutations = Math.max(0, session.pendingQueueMutations - 1);
            if (opts?.wantsHold) session.pendingQueueHolds -= 1;
            if (session.pendingQueueMutations === 0) {
                this.scheduleQueueDrain(session);
            }
        });
        session.queueMutationChain = chained.then(
            () => undefined,
            () => undefined,
        );
        return chained;
    }

    private holdQueueAfterFailedTurn(session: LiveSdkSession, status: string): void {
        // Also when it is held already: a pending change may be about to release it.
        const needed =
            session.pendingQueueMutations > 0 ||
            (session.queuedPrompts.length > 0 && !session.queueHeld);
        if (!needed) return;
        void this.commitQueueChange(
            session,
            (cur) => ({
                queuedPrompts: cur.queuedPrompts,
                queueHeld: cur.queuedPrompts.length > 0 ? true : cur.queueHeld,
            }),
            {
                wantsHold: true,
                bypassAdmissionCap: true,
                commitInMemoryOnPersistFailure: true,
                skipIfUnchanged: true,
            },
        ).catch((err: unknown) => {
            console.error(
                `[sdk] Failed to persist queue hold after ${status} turn for ${session.sessionId}:`,
                err,
            );
        });
    }

    /** Nothing runs, is being saved or waits for the owner: a new turn can start. */
    private isIdle(session: LiveSdkSession): boolean {
        return (
            !this.isHeld(session) &&
            !session.recoveryHold &&
            !session.closed &&
            !session.ingestionClosed &&
            !this.closingSessionIds.has(session.sessionId) &&
            this.liveSessions.get(session.sessionId) === session &&
            session.stoppingCount === 0 &&
            session.pendingQueueMutations === 0 &&
            session.pendingSecretChanges === 0 &&
            !session.dispatchingPrompt &&
            session.steeringPromptCount === 0 &&
            session.inFlightQueueOp === null &&
            session.activeTurnId === null &&
            session.pendingRequests.size === 0
        );
    }

    private canAutoDrain(session: LiveSdkSession): boolean {
        return (
            this.isIdle(session) &&
            !session.queueHeld &&
            session.queuedPrompts.length > 0 &&
            session.queuedPrompts[0].deliveryState !== "uncertain"
        );
    }

    private canSteerNow(
        session: LiveSdkSession,
        text: string,
        opts?: {
            ignoreReservationForPromptId?: string;
            /** The message goes past the queue, so a queue on hold doesn't matter. */
            ahead?: boolean;
        },
    ): boolean {
        const reservationOk =
            session.inFlightQueueOp === null ||
            (opts?.ignoreReservationForPromptId !== undefined &&
                session.inFlightQueueOp.promptId === opts.ignoreReservationForPromptId);
        return (
            !this.isHeld(session) &&
            !session.recoveryHold &&
            session.activeSteering &&
            session.handle.steeringPaused?.() !== true &&
            typeof session.handle.steerPrompt === "function" &&
            session.activeTurnId !== null &&
            !session.dispatchingPrompt &&
            session.steeringPromptCount === 0 &&
            reservationOk &&
            session.stoppingCount === 0 &&
            session.pendingRequests.size === 0 &&
            (opts?.ahead === true ? !this.isBehindEarlierAhead(session) : !session.queueHeld) &&
            !isSdkSlashCommandPrompt(text)
        );
    }

    /** An earlier message that went before the queue is about to go out: the next one waits for it. */
    private isBehindEarlierAhead(session: LiveSdkSession): boolean {
        return !session.queueHeld && countAhead(session.queuedPrompts) > 0;
    }

    private filterUnreferencedAttachments(
        session: LiveSdkSession,
        candidateIds: readonly string[],
    ): string[] {
        if (candidateIds.length === 0) return [];
        const referenced = new Set<string>();
        for (const prompt of session.queuedPrompts) {
            for (const att of prompt.attachments ?? []) referenced.add(att.id);
        }
        for (const item of session.items) {
            if (item.kind === "user_message") {
                for (const att of item.attachments ?? []) referenced.add(att.id);
            }
        }
        return [...new Set(candidateIds)].filter((id) => !referenced.has(id));
    }

    private reclaimUnreferencedQueuedAttachments(
        session: LiveSdkSession,
        candidateIds: readonly string[],
    ): void {
        const discard = this.deps.discardClaimedAttachments;
        if (!discard || candidateIds.length === 0) return;
        const orphanIds = this.filterUnreferencedAttachments(session, candidateIds);
        if (orphanIds.length === 0) return;
        void discard(session.sessionId, orphanIds).catch(() => undefined);
    }

    private restoreOrReclaimAttachments(
        session: LiveSdkSession,
        candidateIds: readonly string[],
    ): void {
        const orphanIds = this.filterUnreferencedAttachments(session, candidateIds);
        if (orphanIds.length === 0) return;
        if (this.deps.restorePendingAttachments) {
            void this.deps.restorePendingAttachments(session.sessionId, orphanIds).catch(() => {
                this.reclaimUnreferencedQueuedAttachments(session, orphanIds);
            });
            return;
        }
        this.reclaimUnreferencedQueuedAttachments(session, orphanIds);
    }

    private persistPreDispatchUncertainCheckpoint(
        session: LiveSdkSession,
        promptId: string,
        callerCtx?: ClientContext,
    ): Promise<void> {
        return this.commitQueueChange(
            session,
            (cur) => ({
                queuedPrompts: cur.queuedPrompts,
                queueHeld: cur.queueHeld,
            }),
            {
                bypassAdmissionCap: true,
                setDispatchingQueuePromptId: promptId,
                silentLive: true,
                callerCtx,
            },
        );
    }

    /** Sends what is next, if the chat is idle: a late answer first, then the queue. */
    private scheduleQueueDrain(session: LiveSdkSession): void {
        if (this.deliverSecretAnswer(session)) return;
        if (
            !this.isHeld(session) &&
            !session.closed &&
            !session.ingestionClosed &&
            !this.closingSessionIds.has(session.sessionId) &&
            this.liveSessions.get(session.sessionId) === session &&
            session.stoppingCount === 0 &&
            session.pendingQueueMutations === 0 &&
            !session.dispatchingPrompt &&
            session.steeringPromptCount === 0 &&
            session.inFlightQueueOp === null &&
            session.activeTurnId === null &&
            !session.queueHeld &&
            session.pendingRequests.size === 0 &&
            session.queuedPrompts.length > 0 &&
            session.queuedPrompts[0].deliveryState === "uncertain"
        ) {
            void this.commitQueueChange(
                session,
                (cur) => ({
                    queuedPrompts: cur.queuedPrompts,
                    queueHeld: cur.queuedPrompts.length > 0,
                }),
                {
                    bypassAdmissionCap: true,
                    commitInMemoryOnPersistFailure: true,
                    wantsHold: true,
                },
            ).catch(() => undefined);
            return;
        }
        if (!this.canAutoDrain(session) || session.drainScheduled) return;
        session.drainScheduled = true;
        queueMicrotask(() => {
            session.drainScheduled = false;
            void this.drainNextQueuedPrompt(session);
        });
    }

    private async resolveQueuedImages(
        session: LiveSdkSession,
        prompt: SdkQueuedPrompt,
    ): Promise<SdkPromptImage[]> {
        if (!prompt.attachments || prompt.attachments.length === 0) return [];
        const cached = session.promptImagesById.get(prompt.id);
        if (
            cached &&
            cached.length === prompt.attachments.length &&
            cached.every((img, idx) => img.id === prompt.attachments?.[idx]?.id)
        ) {
            return cached;
        }
        const resolve = this.deps.resolveClaimedAttachments;
        if (!resolve) {
            throw new SdkDefinitivePreDeliveryError("Image attachments are not available");
        }
        try {
            const resolved = await resolve(
                session.sessionId,
                prompt.attachments.map((att) => att.id),
            );
            session.promptImagesById.set(prompt.id, resolved);
            return resolved;
        } catch (err) {
            throw new SdkDefinitivePreDeliveryError(
                err instanceof Error ? err.message : String(err),
                { cause: err },
            );
        }
    }

    private async drainNextQueuedPrompt(
        session: LiveSdkSession,
        opts?: { reservedPromptId?: string; throwOnError?: boolean; callerCtx?: ClientContext },
    ): Promise<void> {
        let head: SdkQueuedPrompt | undefined;
        let reservedStopGen: number;

        if (opts?.reservedPromptId !== undefined) {
            const reservation = session.inFlightQueueOp;
            head = session.queuedPrompts[0];
            if (
                !reservation ||
                reservation.promptId !== opts.reservedPromptId ||
                !head ||
                head.id !== opts.reservedPromptId ||
                head.revision !== reservation.revision
            ) {
                session.inFlightQueueOp = null;
                return;
            }
            reservedStopGen = reservation.stopGeneration;
        } else {
            if (!this.canAutoDrain(session)) return;
            head = session.queuedPrompts[0];
            if (!head) return;
            reservedStopGen = session.stopGeneration;
            session.inFlightQueueOp = {
                promptId: head.id,
                revision: head.revision,
                kind: "drain",
                stopGeneration: reservedStopGen,
            };
        }

        const promptId = head.id;
        const promptRevision = head.revision;
        const promptText = withSenderLine(head.sender, head.text);

        try {
            let images: SdkPromptImage[];
            try {
                images = await this.resolveQueuedImages(session, head);
            } catch (err) {
                const message = err instanceof Error ? err.message : String(err);
                await this.commitQueueChange(
                    session,
                    (cur) => ({
                        queuedPrompts: cur.queuedPrompts,
                        queueHeld: cur.queuedPrompts.length > 0,
                    }),
                    {
                        wantsHold: true,
                        bypassAdmissionCap: true,
                        commitInMemoryOnPersistFailure: true,
                    },
                ).catch(() => undefined);
                if (opts?.throwOnError) throw err;
                this.reportSessionError(session.sessionId, message);
                return;
            }

            const currentHead = session.queuedPrompts[0];
            const stillLive =
                !session.closed &&
                !session.ingestionClosed &&
                !this.closingSessionIds.has(session.sessionId) &&
                this.liveSessions.get(session.sessionId) === session;

            if (!stillLive) return;
            if (session.stoppingCount > 0 || session.stopGeneration !== reservedStopGen) {
                await this.commitQueueChange(
                    session,
                    (cur) => ({
                        queuedPrompts: cur.queuedPrompts,
                        queueHeld: cur.queuedPrompts.length > 0,
                    }),
                    {
                        wantsHold: true,
                        bypassAdmissionCap: true,
                        commitInMemoryOnPersistFailure: true,
                    },
                ).catch(() => undefined);
                return;
            }
            if (
                session.activeTurnId !== null ||
                session.queueHeld ||
                session.pendingRequests.size > 0 ||
                !currentHead ||
                currentHead.id !== promptId ||
                currentHead.revision !== promptRevision
            ) {
                return;
            }

            try {
                session.handle.validatePrompt?.(promptText, images);
            } catch (err) {
                const message = err instanceof Error ? err.message : String(err);
                await this.commitQueueChange(
                    session,
                    (cur) => ({
                        queuedPrompts: cur.queuedPrompts,
                        queueHeld: cur.queuedPrompts.length > 0,
                    }),
                    {
                        wantsHold: true,
                        bypassAdmissionCap: true,
                        commitInMemoryOnPersistFailure: true,
                    },
                ).catch(() => undefined);
                if (opts?.throwOnError) throw err;
                this.reportSessionError(session.sessionId, message);
                return;
            }

            try {
                await this.persistPreDispatchUncertainCheckpoint(
                    session,
                    promptId,
                    opts?.callerCtx,
                );
            } catch (err) {
                const isAuthError = err instanceof MobileAuthorizationError;
                const message = err instanceof Error ? err.message : String(err);
                await this.commitQueueChange(
                    session,
                    (cur) => ({
                        queuedPrompts: cur.queuedPrompts,
                        queueHeld: cur.queuedPrompts.length > 0,
                    }),
                    {
                        wantsHold: true,
                        bypassAdmissionCap: true,
                        commitInMemoryOnPersistFailure: true,
                        setDispatchingQueuePromptId: null,
                    },
                ).catch(() => undefined);
                if (opts?.throwOnError) throw err;
                if (!isAuthError) {
                    this.reportSessionError(session.sessionId, message);
                }
                return;
            }

            // Synchronously recheck mobile access, Stop, liveness, and head reservation right
            // after the pre-dispatch checkpoint lands, immediately before calling the driver.
            const headAfterPreDispatch = session.queuedPrompts[0];
            const stillLiveAfterPreDispatch =
                !session.closed &&
                !session.ingestionClosed &&
                !this.closingSessionIds.has(session.sessionId) &&
                this.liveSessions.get(session.sessionId) === session;
            if (!stillLiveAfterPreDispatch) return;
            if (opts?.callerCtx?.principal === "mobile") {
                try {
                    this.assertMobileMutationSync(session.sessionId, opts.callerCtx);
                } catch (authErr) {
                    await this.commitQueueChange(
                        session,
                        (cur) => ({
                            queuedPrompts: cur.queuedPrompts,
                            queueHeld: cur.queuedPrompts.length > 0,
                        }),
                        {
                            wantsHold: true,
                            bypassAdmissionCap: true,
                            commitInMemoryOnPersistFailure: true,
                            setDispatchingQueuePromptId: null,
                        },
                    ).catch(() => undefined);
                    if (opts.throwOnError) throw authErr;
                    return;
                }
            }
            if (session.stoppingCount > 0 || session.stopGeneration !== reservedStopGen) {
                await this.commitQueueChange(
                    session,
                    (cur) => ({
                        queuedPrompts: cur.queuedPrompts,
                        queueHeld: cur.queuedPrompts.length > 0,
                    }),
                    {
                        wantsHold: true,
                        bypassAdmissionCap: true,
                        commitInMemoryOnPersistFailure: true,
                        setDispatchingQueuePromptId: null,
                    },
                ).catch(() => undefined);
                if (opts?.throwOnError) {
                    throw new Error("Session was interrupted before message could be sent");
                }
                return;
            }
            if (
                this.stopping ||
                session.activeTurnId !== null ||
                session.queueHeld ||
                session.pendingQueueHolds > 0 ||
                session.pendingRequests.size > 0 ||
                // An answer goes first, unless the owner sends this message by hand.
                (opts?.reservedPromptId === undefined &&
                    (session.pendingSecretChanges > 0 || this.nextSecretAnswer(session))) ||
                !headAfterPreDispatch ||
                headAfterPreDispatch.id !== promptId ||
                headAfterPreDispatch.revision !== promptRevision
            ) {
                await this.commitQueueChange(
                    session,
                    (cur) => ({
                        queuedPrompts: cur.queuedPrompts,
                        queueHeld: cur.queueHeld,
                    }),
                    {
                        bypassAdmissionCap: true,
                        commitInMemoryOnPersistFailure: true,
                        setDispatchingQueuePromptId: null,
                        silentLive: true,
                    },
                ).catch(() => undefined);
                return;
            }

            session.dispatchingPrompt = true;
            try {
                await session.handle.sendPrompt(promptText, images);
            } catch (err) {
                const definitive = err instanceof SdkDefinitivePreDeliveryError;
                const message = definitive
                    ? err.message
                    : unconfirmedDeliveryMessage("queued message", err);
                await this.commitQueueChange(
                    session,
                    (cur) => ({
                        queuedPrompts: cur.queuedPrompts.map((entry) =>
                            entry.id === promptId && !definitive
                                ? { ...entry, deliveryState: "uncertain" as const }
                                : entry,
                        ),
                        queueHeld: cur.queuedPrompts.length > 0,
                    }),
                    {
                        wantsHold: true,
                        bypassAdmissionCap: true,
                        commitInMemoryOnPersistFailure: true,
                        setDispatchingQueuePromptId: null,
                    },
                ).catch(() => undefined);
                if (opts?.throwOnError) {
                    throw definitive ? err : new Error(message, { cause: err });
                }
                this.reportSessionError(session.sessionId, message);
                return;
            } finally {
                session.dispatchingPrompt = false;
            }

            // Definitive handoff succeeded: persist removal from the queue.
            // Commit in memory even if disk append fails so the accepted prompt is NEVER re-sent.
            await this.commitQueueChange(
                session,
                (cur) => ({
                    queuedPrompts: cur.queuedPrompts.filter((entry) => entry.id !== promptId),
                    queueHeld: cur.queueHeld,
                }),
                {
                    bypassAdmissionCap: true,
                    commitInMemoryOnPersistFailure: true,
                    setDispatchingQueuePromptId: null,
                },
            ).catch((err: unknown) => {
                console.error(
                    `[sdk] Failed to persist queue removal after dispatch for ${session.sessionId}:`,
                    err,
                );
            });
        } finally {
            if (session.dispatchingQueuePromptId === promptId) {
                session.dispatchingQueuePromptId = null;
            }
            if (session.inFlightQueueOp?.promptId === promptId) {
                session.inFlightQueueOp = null;
            }
            this.scheduleQueueDrain(session);
        }
    }

    private buildSnapshot(
        session: SdkSessionState,
        cursor: { generation: string; lastSequence: number },
        imageInput = false,
        activeSteering = false,
        backgroundWork = NO_BACKGROUND_WORK,
    ): SdkSessionSnapshot {
        // Cap pendingRequests and turns metadata so the full serialized snapshot
        // always stays strictly within SDK_MAX_SNAPSHOT_BYTES (1 MiB).
        const maxPendingBudget = Math.floor(SDK_MAX_SNAPSHOT_BYTES / 4);
        const pendingRequests: SdkPendingRequest[] = [];
        let pendingBytes = 2;
        const perRequestCap = Math.max(
            2048,
            Math.floor(maxPendingBudget / Math.max(1, session.pendingRequests.size)),
        );
        for (const req of session.pendingRequests.values()) {
            const budgetedReq = fitPendingRequestToBudget(req, perRequestCap);
            const reqBytes = jsonByteLength(budgetedReq) + 1;
            if (pendingBytes + reqBytes > maxPendingBudget && pendingRequests.length > 0) {
                break;
            }
            pendingRequests.push(budgetedReq);
            pendingBytes += reqBytes;
        }

        const maxTurnsBudget = Math.floor(SDK_MAX_SNAPSHOT_BYTES / 4);
        const turnsReversed: SdkTurnSummary[] = [];
        let turnsBytes = 2;
        for (let i = session.turns.length - 1; i >= 0; i -= 1) {
            const turn = session.turns[i];
            const copy: SdkTurnSummary = {
                ...turn,
                ...(turn.error !== undefined
                    ? { error: truncateUtf8(turn.error, 4096).value }
                    : {}),
            };
            const turnBytes = jsonByteLength(copy) + 1;
            if (turnsBytes + turnBytes > maxTurnsBudget && turnsReversed.length > 0) {
                break;
            }
            turnsReversed.push(copy);
            turnsBytes += turnBytes;
        }
        turnsReversed.reverse();

        const budgetedConfig = session.config
            ? fitSessionConfigToBudget(session.config, Math.floor(SDK_MAX_SNAPSHOT_BYTES / 8))
            : undefined;
        const openSecretRequests = [...session.unsettledSecretRequests.values()].filter(
            isOpenSecretRequest,
        );
        const baseSnapshot: SdkSessionSnapshot = {
            sessionId: session.sessionId,
            generation: cursor.generation,
            lastSequence: cursor.lastSequence,
            status: session.status,
            activeTurnId: session.activeTurnId,
            turns: turnsReversed,
            items: [],
            pendingRequests,
            // Whole: their number and size are limited where they are made.
            ...(openSecretRequests.length > 0 ? { openSecretRequests } : {}),
            hasMoreHistory: true,
            historyCursor: String(session.items.length),
            ...(session.usage ? { usage: { ...session.usage } } : {}),
            ...(budgetedConfig ? { config: budgetedConfig } : {}),
            ...(session.error ? { error: truncateUtf8(session.error, 4096).value } : {}),
            ...(imageInput ? { imageInput: true } : {}),
            ...(activeSteering ? { activeSteering: true } : {}),
            ...(hasBackgroundWork(backgroundWork) ? { backgroundWork } : {}),
            ...(session.queuedPrompts.length > 0
                ? { queuedPrompts: session.queuedPrompts.map(cloneQueuedPrompt) }
                : {}),
            ...(session.queueHeld ? { queueHeld: true } : {}),
            ...(session.queueRevision > 0 ? { queueRevision: session.queueRevision } : {}),
        };

        const baseBytes = jsonByteLength(baseSnapshot);
        const remainingBudget = Math.max(
            1024,
            Math.min(
                SDK_ITEM_WINDOW_BYTES,
                SDK_MAX_SNAPSHOT_BYTES - baseBytes - SDK_FRAME_ENVELOPE_RESERVE_BYTES,
            ),
        );

        const includedReversed: SdkTurnItem[] = [];
        let usedBytes = 0;
        let startIdx = session.items.length;

        for (let i = session.items.length - 1; i >= 0; i -= 1) {
            const maxForItem = Math.min(SDK_MAX_LIVE_EVENT_BYTES, remainingBudget - usedBytes);
            if (maxForItem < 256 && includedReversed.length > 0) {
                break;
            }
            const budgeted = fitItemToBudget(
                previewOutput(session.items[i]),
                Math.max(
                    256,
                    includedReversed.length === 0
                        ? Math.min(SDK_MAX_LIVE_EVENT_BYTES, remainingBudget)
                        : maxForItem,
                ),
            );
            const itemBytes = jsonByteLength(budgeted) + 1;
            if (usedBytes + itemBytes > remainingBudget && includedReversed.length > 0) {
                break;
            }
            includedReversed.push(budgeted);
            usedBytes += itemBytes;
            startIdx = i;
        }

        includedReversed.reverse();
        const hasMoreHistory = startIdx > 0;
        const snapshot: SdkSessionSnapshot = {
            ...baseSnapshot,
            items: includedReversed,
            hasMoreHistory,
            ...(hasMoreHistory ? { historyCursor: String(startIdx) } : {}),
        };
        if (!hasMoreHistory) {
            delete snapshot.historyCursor;
        }
        return snapshot;
    }

    /** Read-only snapshot of a non-live session's persisted transcript. */
    async getTranscript(
        sessionId: string,
        callerCtx?: ClientContext,
    ): Promise<SdkSessionTranscriptResponse> {
        const snapshot = await this.readTranscript(sessionId, callerCtx, (state) =>
            this.buildSnapshot(state, { generation: SDK_TRANSCRIPT_GENERATION, lastSequence: 0 }),
        );
        return { snapshot };
    }

    async getHistoryPage(
        sessionId: string,
        cursor: string,
        limitBytes?: number,
        callerCtx?: ClientContext,
        imageCandidatesOnly = false,
    ): Promise<SdkSessionHistoryPageResponse> {
        // Payloads are untyped JSON at runtime; reject anything but a digit string.
        const rawCursor: unknown = cursor;
        if (typeof rawCursor !== "string" || !/^\d+$/.test(rawCursor)) {
            throw new Error(`Invalid history cursor: ${JSON.stringify(rawCursor)}`);
        }
        const requested =
            typeof limitBytes === "number" && Number.isFinite(limitBytes) && limitBytes > 0
                ? limitBytes
                : SDK_ITEM_WINDOW_BYTES;
        const budget = Math.min(
            Math.max(1024, requested),
            SDK_MAX_SNAPSHOT_BYTES - SDK_FRAME_ENVELOPE_RESERVE_BYTES,
        );
        const endIdx = Number.parseInt(cursor, 10);
        return this.readLiveOrTranscript(sessionId, callerCtx, (state) =>
            buildHistoryPage(state, endIdx, budget, imageCandidatesOnly),
        );
    }

    /** The newest messages of a chat, or those before the message `before`, without tool calls. */
    async readMessages(
        sessionId: string,
        { before, limit = AGENT_CHAT_PAGE }: { before?: string; limit?: number },
    ): Promise<AgentChatMessages> {
        const count = Math.min(Math.max(1, limit), AGENT_CHAT_PAGE_MAX);
        return this.readLiveOrTranscript(sessionId, undefined, ({ items }) => {
            const all = items.filter(isChatMessage);
            const end =
                before === undefined ? all.length : all.findIndex(({ id }) => id === before);
            if (end < 0) throw new NotFoundError(`There is no message ${before} in this chat.`);
            const start = Math.max(0, end - count);
            return {
                messages: all.slice(start, end).map(toAgentChatMessage),
                olderBefore: start > 0 ? all[start].id : null,
            };
        });
    }

    async getItemDetail(
        sessionId: string,
        itemId: string,
        field: SdkItemDeltaField,
        offset = 0,
        limit = SDK_DEFAULT_ITEM_DETAIL_LIMIT,
        callerCtx?: ClientContext,
    ): Promise<SdkSessionItemDetailResponse> {
        return this.readLiveOrTranscript(sessionId, callerCtx, (state) =>
            readItemDetail(state, itemId, field, offset, limit),
        );
    }

    /** The commands and skills a live session's agent can run right now. */
    async listCommands(
        sessionId: string,
        callerCtx?: ClientContext,
    ): Promise<SdkSessionCommandsResponse> {
        const requireLive = (): LiveSdkSession => {
            const live = this.publishedLiveSession(sessionId);
            if (!live || live.closed || this.closingSessionIds.has(sessionId)) {
                throw new Error(`SDK session not found: ${sessionId}`);
            }
            return live;
        };
        const session = requireLive();
        await this.assertMobileReadEligible(sessionId, callerCtx);
        const commands = (await session.handle.listCommands?.()) ?? [];
        await this.assertMobileReadEligible(sessionId, callerCtx);
        // The session may have closed or restarted while its agent was answering.
        if (requireLive() !== session) throw new Error(`SDK session not found: ${sessionId}`);
        return { commands };
    }

    /**
     * Runs a read against the published live session, or against the persisted transcript
     * when the session is not live. A session that goes live while its transcript is being
     * loaded (resume publication) is read live instead.
     */
    private async readLiveOrTranscript<T>(
        sessionId: string,
        callerCtx: ClientContext | undefined,
        read: (state: SdkSessionState) => T,
    ): Promise<T> {
        const readLive = async (session: LiveSdkSession): Promise<T> => {
            await this.assertMobileReadEligible(sessionId, callerCtx);
            const result = read(session);
            await this.assertMobileReadEligible(sessionId, callerCtx);
            return result;
        };
        const live = this.publishedLiveSession(sessionId);
        if (live) return readLive(live);
        try {
            return await this.readTranscript(sessionId, callerCtx, read);
        } catch (error) {
            const nowLive =
                error instanceof SdkSessionLiveError && this.publishedLiveSession(sessionId);
            if (nowLive) return readLive(nowLive);
            throw error;
        }
    }

    private publishedLiveSession(sessionId: string): LiveSdkSession | undefined {
        const session = this.liveSessions.get(sessionId);
        return session?.published ? session : undefined;
    }

    private async readTranscript<T>(
        sessionId: string,
        callerCtx: ClientContext | undefined,
        read: (state: SdkSessionState) => T,
    ): Promise<T> {
        const load = this.deps.loadTranscript;
        if (!load) {
            throw new Error(`SDK session not found: ${sessionId}`);
        }
        return load(sessionId, callerCtx, async (source) =>
            read(await this.hydrateTranscript(sessionId, source)),
        );
    }

    private async hydrateTranscript(
        sessionId: string,
        source: SdkTranscriptSource,
    ): Promise<SdkSessionState> {
        const now = Date.now();
        for (const [key, entry] of [...this.transcriptCache.entries()]) {
            if (entry.expiresAt <= now) this.transcriptCache.delete(key);
        }
        const cached = this.transcriptCache.get(sessionId);
        if (cached && cached.version === source.version) {
            return cached.state;
        }
        const state = createSessionState(sessionId, source.agentType);
        this.hydrateFromPersistedLines(state, await source.readRecords());
        // Nothing runs while the session is not live. Hydration keeps unresolved Claude
        // commands running for resume to reconcile; the read-only view shows them as stopped
        // so their retained output can be opened.
        for (const item of state.items) {
            if ("status" in item && item.status === "running") {
                item.status = "failed";
            }
        }
        this.transcriptCache.delete(sessionId);
        this.transcriptCache.set(sessionId, {
            version: source.version,
            state,
            expiresAt: now + SDK_TRANSCRIPT_CACHE_TTL_MS,
        });
        while (this.transcriptCache.size > SDK_TRANSCRIPT_CACHE_MAX_ENTRIES) {
            const oldest = this.transcriptCache.keys().next().value;
            if (oldest === undefined) break;
            this.transcriptCache.delete(oldest);
        }
        return state;
    }

    /** The sessions whose status this principal may see: published, live, not closing or internal. */
    private *reportedSessions(principal: WsPrincipal): Generator<[string, LiveSdkSession]> {
        for (const [sessionId, session] of this.liveSessions) {
            if (!session.published || session.closed || this.closingSessionIds.has(sessionId)) {
                continue;
            }
            if (this.isInternal(sessionId)) continue;
            if (principal === "mobile" && !this.isMobileOwnerEligibleSync(sessionId)) continue;
            yield [sessionId, session];
        }
    }

    getPendingRequestCounts(principal: WsPrincipal = "local"): Record<string, number> {
        const counts: Record<string, number> = {};
        for (const [sessionId, session] of this.reportedSessions(principal)) {
            const { count } = this.pendingSummary(session);
            if (count > 0) counts[sessionId] = count;
        }
        return counts;
    }

    getPendingRequestKinds(
        principal: WsPrincipal = "local",
    ): Record<string, SdkPendingAttentionKind> {
        const kinds: Record<string, SdkPendingAttentionKind> = {};
        for (const [sessionId, session] of this.reportedSessions(principal)) {
            const { kind } = this.pendingSummary(session);
            if (kind) kinds[sessionId] = kind;
        }
        return kinds;
    }

    /** When each session's oldest open request opened. */
    getPendingRequestTimes(principal: WsPrincipal = "local"): Record<string, string> {
        const times: Record<string, string> = {};
        for (const [sessionId, session] of this.reportedSessions(principal)) {
            const { since } = this.pendingSummary(session);
            if (since) times[sessionId] = since;
        }
        return times;
    }

    /** Each session's oldest open request, when a list can show all of it with its buttons. */
    getPendingApprovals(
        principal: WsPrincipal = "local",
    ): Record<string, SdkPendingApprovalRequest> {
        const approvals: Record<string, SdkPendingApprovalRequest> = {};
        for (const [sessionId, session] of this.reportedSessions(principal)) {
            const { approval } = this.pendingSummary(session);
            if (approval) approvals[sessionId] = approval;
        }
        return approvals;
    }

    /**
     * What the owner has to do in this chat. A request for a key counts as a question: apps in
     * use don't know another kind. `kind`, `since` and `approval` are the oldest request's:
     * `undefined`, so absent on the wire, without one.
     */
    private pendingSummary(
        session: LiveSdkSession,
    ): Pick<SdkPendingRequestsChangedEvent, "count" | "kind" | "since" | "approval"> {
        const secrets = [...session.unsettledSecretRequests.values()].filter(isOpenSecretRequest);
        const [oldestSecret] = secrets;
        const [oldestRequest] = session.pendingRequests.values();
        const secretIsOldest =
            secrets.length > 0 &&
            (session.pendingRequests.size === 0 ||
                Date.parse(oldestSecret.createdAt) < Date.parse(oldestRequest.createdAt));
        return {
            count: session.pendingRequests.size + secrets.length,
            kind: secretIsOldest
                ? "question"
                : (summarizePendingKind(session.pendingRequests.values()) ?? undefined),
            since: secretIsOldest ? oldestSecret.createdAt : oldestRequest?.createdAt,
            approval:
                !secretIsOldest && oldestRequest && isListableApproval(oldestRequest)
                    ? oldestRequest
                    : undefined,
        };
    }

    getGlobalSessionStatuses(principal: WsPrincipal = "local"): Record<string, SessionStatus> {
        const statuses: Record<string, SessionStatus> = {};
        for (const [sessionId] of this.reportedSessions(principal)) {
            const status = this.getGlobalSessionStatus(sessionId);
            if (status !== null) statuses[sessionId] = status;
        }
        return statuses;
    }

    /** Sessions with an unseen outcome, by outcome id. */
    getUnseenOutcomes(principal: WsPrincipal = "local"): Record<string, string> {
        const outcomes: Record<string, string> = {};
        for (const [sessionId, { unseenOutcome }] of this.reportedSessions(principal)) {
            if (unseenOutcome) outcomes[sessionId] = unseenOutcome.id;
        }
        return outcomes;
    }

    /** When each unseen outcome was recorded, where that is known. */
    getUnseenOutcomeTimes(principal: WsPrincipal = "local"): Record<string, string> {
        const times: Record<string, string> = {};
        for (const [sessionId, { unseenOutcome }] of this.reportedSessions(principal)) {
            if (unseenOutcome?.at) times[sessionId] = unseenOutcome.at;
        }
        return times;
    }

    // --- Interactive session controls ---

    private requireMutableSession(sessionId: string): LiveSdkSession {
        if (this.closingSessionIds.has(sessionId)) {
            throw new Error(`SDK session is closing: ${sessionId}`);
        }
        const session = this.liveSessions.get(sessionId);
        if (!session || session.closed || !session.published) {
            throw new Error(`SDK session is not running: ${sessionId}`);
        }
        return session;
    }

    /** The last turn was stopped and none has started since. */
    isStopped(sessionId: string): boolean {
        const session = this.liveSessions.get(sessionId);
        return (
            session !== undefined &&
            !session.closed &&
            session.turns.at(-1)?.status === "interrupted" &&
            // Until a new turn is reported, the stopped one is still the last.
            session.activeTurnId === null &&
            !session.dispatchingPrompt &&
            session.inFlightQueueOp === null &&
            !session.recoveryHold &&
            session.pendingRequests.size === 0
        );
    }

    async sendPrompt(
        sessionId: string,
        text: string,
        callerCtx?: ClientContext,
        opts?: {
            skipAsyncEligibilityCheck?: boolean;
            attachments?: string[];
            mode?: SdkPromptFollowUpMode;
            clientMessageId?: string;
            /** With "steer": goes before everything that is queued, also when the queue is on hold. */
            ahead?: boolean;
            /**
             * The agent that wrote it. Unlike the owner's messages, it starts nothing in a chat
             * the owner stopped, and leaves a tool call that waits for a key alone.
             */
            sender?: SdkMessageSender;
        },
    ): Promise<SdkSessionPromptResponse> {
        const attachmentIds = opts?.attachments ?? [];
        const ahead = opts?.ahead === true;
        const sender = opts?.sender;
        const wireText = withSenderLine(sender, text);
        if (text.trim().length === 0 && attachmentIds.length === 0) {
            throw new Error("Prompt is empty");
        }
        const session = this.requireMutableSession(sessionId);
        const entryStopGen = session.stopGeneration;
        if (attachmentIds.length > 0 && session.handle.imageInput !== true) {
            throw new Error("This agent can't take images");
        }
        if (callerCtx?.principal === "mobile" && !opts?.skipAsyncEligibilityCheck) {
            await this.assertMobileReadEligible(sessionId, callerCtx);
        }
        const isLegacyWsClient =
            callerCtx !== undefined &&
            opts?.mode === undefined &&
            opts?.clientMessageId === undefined;
        const preStopRaced = session.stoppingCount > 0 || session.stopGeneration !== entryStopGen;
        const preBusy =
            preStopRaced ||
            session.activeTurnId !== null ||
            session.dispatchingPrompt ||
            session.inFlightQueueOp !== null ||
            session.pendingQueueMutations > 0;
        if (isLegacyWsClient && preBusy && !this.isHeld(session)) {
            throw new Error(
                "This session is busy. Wait for the current turn to finish or update the app to queue follow-up messages.",
            );
        }
        const canSteer = (): boolean =>
            opts?.mode === "steer" &&
            !(sender && this.deps.secretRequests?.isWaiting(sessionId)) &&
            this.canSteerNow(session, wireText, { ahead });
        /** The owner stopped the chat, and this message must not start it again. */
        const isStoppedForSender = (): boolean => sender !== undefined && this.isStopped(sessionId);
        // Pre-check queue admission before claiming pending image uploads so a rejected send
        // leaves pending uploads intact and retryable once queue space is freed.
        const willSteerPre = !preStopRaced && canSteer();
        const preQueuePaused =
            session.queueHeld || session.queuedPrompts[0]?.deliveryState === "uncertain";
        const willQueuePre =
            !willSteerPre &&
            (this.isHeld(session) ||
                preBusy ||
                isStoppedForSender() ||
                (preQueuePaused ? !isLegacyWsClient : session.queuedPrompts.length > 0));
        if (willQueuePre && !ahead) {
            if (session.queuedPrompts.length >= SDK_MAX_QUEUED_PROMPTS) {
                throw new QueueFullError(
                    `Queue is full (up to ${SDK_MAX_QUEUED_PROMPTS} messages)`,
                );
            }
            const currentQueueBytes = jsonByteLength({
                queuedPrompts: session.queuedPrompts,
                queueHeld: session.queueHeld,
            });
            const estEntryBytes =
                jsonByteLength({
                    id: "00000000-0000-0000-0000-000000000000",
                    revision: 1,
                    text,
                    createdAt: "2026-01-01T00:00:00.000Z",
                    ...(opts?.clientMessageId ? { clientMessageId: opts.clientMessageId } : {}),
                    ...(sender ? { sender } : {}),
                }) +
                attachmentIds.length * 512;
            if (currentQueueBytes + estEntryBytes > SDK_MAX_QUEUE_BYTES) {
                throw new QueueFullError("Queued messages exceed the maximum queue size");
            }
        }
        let images: SdkPromptImage[] | undefined;
        if (attachmentIds.length > 0) {
            const claim = this.deps.claimAttachments;
            if (!claim) throw new Error("Image attachments are not available");
            images = await claim(sessionId, attachmentIds);
        }
        // Synchronous critical section right before invoking the driver or enqueueing.
        const restoreImages = () => {
            if (images && images.length > 0) {
                this.restoreOrReclaimAttachments(
                    session,
                    images.map((i) => i.id),
                );
            }
        };
        let current: LiveSdkSession;
        try {
            current = this.requireMutableSession(sessionId);
        } catch (err) {
            restoreImages();
            throw err;
        }
        if (current !== session) {
            if (images && images.length > 0) {
                this.reclaimUnreferencedQueuedAttachments(
                    session,
                    images.map((i) => i.id),
                );
            }
            throw new Error(`SDK session restarted: ${sessionId}`);
        }
        try {
            this.assertAndBindMobileMutationSync(sessionId, callerCtx);
            session.handle.validatePrompt?.(wireText, images);
        } catch (err) {
            restoreImages();
            throw err;
        }

        const stopRaced = session.stoppingCount > 0 || session.stopGeneration !== entryStopGen;
        const promptAttachments =
            images && images.length > 0 ? images.map(promptImageAttachment) : undefined;

        const buildEntry = (deliveryState?: "uncertain"): SdkQueuedPrompt => ({
            id: randomUUID(),
            revision: 1,
            text,
            createdAt: new Date().toISOString(),
            ...(promptAttachments ? { attachments: promptAttachments } : {}),
            ...(opts?.clientMessageId ? { clientMessageId: opts.clientMessageId } : {}),
            ...(deliveryState ? { deliveryState } : {}),
            ...(sender ? { sender } : {}),
        });

        const enqueuePrompt = async (extraOpts?: {
            deliveryState?: "uncertain";
            forceHold?: boolean;
            bypassAdmissionCap?: boolean;
            commitInMemoryOnPersistFailure?: boolean;
        }): Promise<SdkSessionPromptResponse> => {
            const entry = buildEntry(extraOpts?.deliveryState);
            const { id } = entry;
            const goesFirst = ahead && extraOpts?.deliveryState !== "uncertain";
            if (goesFirst) entry.ahead = true;
            try {
                await this.commitQueueChange(
                    session,
                    (cur) => ({
                        queuedPrompts: goesFirst
                            ? insertAhead(cur.queuedPrompts, entry)
                            : [...cur.queuedPrompts, entry],
                        queueHeld:
                            cur.queueHeld ||
                            extraOpts?.forceHold === true ||
                            session.stoppingCount > 0 ||
                            session.stopGeneration !== entryStopGen,
                    }),
                    {
                        bypassAdmissionCap: goesFirst || extraOpts?.bypassAdmissionCap,
                        commitInMemoryOnPersistFailure: extraOpts?.commitInMemoryOnPersistFailure,
                        wantsHold: extraOpts?.forceHold,
                        callerCtx,
                        ...(images && images.length > 0
                            ? { updatePromptImages: { promptId: id, images } }
                            : {}),
                    },
                );
            } catch (err) {
                if (
                    images &&
                    images.length > 0 &&
                    extraOpts?.deliveryState !== "uncertain" &&
                    !extraOpts?.commitInMemoryOnPersistFailure
                ) {
                    this.restoreOrReclaimAttachments(
                        session,
                        images.map((i) => i.id),
                    );
                }
                throw err;
            }
            if (!sender && session.activeTurnId !== null) {
                this.deps.secretRequests?.messageSent(sessionId);
            }
            this.scheduleQueueDrain(session);
            return {
                success: true,
                disposition: "queued",
                queuedPromptId: id,
                queueRevision: session.queueRevision,
            };
        };

        const startImmediately = async (): Promise<SdkSessionPromptResponse> => {
            if (
                session.closed ||
                session.ingestionClosed ||
                this.liveSessions.get(sessionId) !== session
            ) {
                restoreImages();
                throw new Error(`SDK session is not running: ${sessionId}`);
            }
            try {
                this.assertMobileMutationSync(sessionId, callerCtx);
            } catch (err) {
                restoreImages();
                throw err;
            }
            session.dispatchingPrompt = true;
            try {
                await this.sendDirect(session, buildEntry("uncertain"), "first", () =>
                    session.handle.sendPrompt(wireText, images),
                );
            } catch (err) {
                if (err instanceof SdkDefinitivePreDeliveryError) {
                    restoreImages();
                }
                throw err;
            } finally {
                session.dispatchingPrompt = false;
                this.scheduleQueueDrain(session);
            }
            return {
                success: true,
                disposition: "started",
                queueRevision: session.queueRevision,
            };
        };

        /** The turn a steer was meant for is over, and nothing else goes first. */
        const canStartInstead = (): boolean =>
            !this.isHeld(session) &&
            !isStoppedForSender() &&
            session.activeTurnId === null &&
            !session.dispatchingPrompt &&
            session.inFlightQueueOp === null &&
            session.pendingQueueMutations === 0 &&
            session.stoppingCount === 0 &&
            session.stopGeneration === entryStopGen &&
            (ahead || (!session.queueHeld && session.queuedPrompts.length === 0));

        /** The chat is going away: another agent must hear that its message didn't arrive. */
        const isLostForSender = (): boolean =>
            sender !== undefined &&
            (session.closed || session.ingestionClosed || this.closingSessionIds.has(sessionId));

        // Steer into active turn when explicitly requested and eligible.
        if (!stopRaced && canSteer()) {
            const { steerPrompt } = session.handle;
            if (typeof steerPrompt === "function") {
                const steerEntry = buildEntry("uncertain");
                const recoveryCheckRecord: PersistedSdkQueueRecord = {
                    v: 1,
                    timestamp: new Date().toISOString(),
                    kind: "queue.checkpoint",
                    queuedPrompts: [...session.queuedPrompts, steerEntry],
                    queueHeld: true,
                };
                if (
                    Buffer.byteLength(JSON.stringify(recoveryCheckRecord), "utf-8") >
                    SDK_MAX_LIVE_EVENT_BYTES - 4096
                ) {
                    if (images && images.length > 0) {
                        this.restoreOrReclaimAttachments(
                            session,
                            images.map((i) => i.id),
                        );
                    }
                    throw new QueueFullError("Message exceeds the maximum steer recovery size");
                }
                const steerOwnerSnapshot = this.deps.getLiveOrStartingOwner(sessionId);
                session.steeringPromptCount += 1;
                // Otherwise the message would wait behind a tool call that waits for a key.
                if (!sender) this.deps.secretRequests?.messageSent(sessionId);
                try {
                    await this.sendDirect(session, steerEntry, "last", () =>
                        steerPrompt.call(session.handle, wireText, images, { readNow: !sender }),
                    );
                    return {
                        success: true,
                        disposition: "steered",
                        queueRevision: session.queueRevision,
                    };
                } catch (err) {
                    if (err instanceof SendCutOffError) throw err;
                    if (err instanceof SdkSteerUnsupportedError) {
                        await this.commitQueueChange(
                            session,
                            (cur) => ({
                                queuedPrompts: cur.queuedPrompts,
                                queueHeld: cur.queueHeld,
                                activeSteering: false,
                            }),
                            { bypassAdmissionCap: true },
                        ).catch(() => undefined);
                        if (isLostForSender()) {
                            restoreImages();
                            throw err;
                        }
                        if (canStartInstead()) return await startImmediately();
                        return await enqueuePrompt({ forceHold: isStoppedForSender() });
                    }
                    if (err instanceof SdkDefinitivePreDeliveryError) {
                        if (isLostForSender()) {
                            restoreImages();
                            throw err;
                        }
                        if (canStartInstead()) return await startImmediately();
                        // Nobody is there to send another agent's message again.
                        if (sender) {
                            return await enqueuePrompt({ forceHold: isStoppedForSender() });
                        }
                        if (ahead || this.isHeld(session)) return await enqueuePrompt();
                        restoreImages();
                        throw err;
                    }
                    // Uncertain steer failure: record as uncertain + held so it's neither lost
                    // nor auto-retried. If the driver exited while steer was in flight, fall back
                    // to appending the checkpoint directly to disk so it survives resume.
                    try {
                        await enqueuePrompt({
                            deliveryState: "uncertain",
                            forceHold: true,
                            bypassAdmissionCap: true,
                            commitInMemoryOnPersistFailure: true,
                        });
                    } catch {
                        // Only write a direct disk fallback when the session exited/closed during
                        // the steer (so `commitQueueChange` did NOT apply live or schedule a retry).
                        const sessionEnded =
                            session.closed ||
                            session.ingestionClosed ||
                            this.liveSessions.get(sessionId) !== session;
                        const fallbackOwner =
                            this.deps.getLiveOrStartingOwner(sessionId) ?? steerOwnerSnapshot;
                        if (sessionEnded && fallbackOwner) {
                            const fallbackRecord: PersistedSdkQueueRecord = {
                                v: 1,
                                timestamp: new Date().toISOString(),
                                kind: "queue.checkpoint",
                                queuedPrompts: [
                                    ...session.queuedPrompts.map(cloneQueuedPrompt),
                                    steerEntry,
                                ],
                                queueHeld: true,
                            };
                            const isKept = await this.deps.sessionQueue
                                .run(sessionId, async () => {
                                    await this.deps.taskStore.appendSdkSessionEvents(
                                        ownerIdOf(fallbackOwner),
                                        sessionId,
                                        [JSON.stringify(fallbackRecord)],
                                    );
                                    return true;
                                })
                                .catch(() => false);
                            if (isKept) throw new SendCutOffError(err, true);
                        }
                    }
                    throw new UnconfirmedDeliveryError("steered message", err);
                } finally {
                    session.steeringPromptCount = Math.max(0, session.steeringPromptCount - 1);
                    this.scheduleQueueDrain(session);
                }
            }
        }

        // Legacy WebSocket clients (neither `mode` nor `clientMessageId`) have no queue UI
        // or Resume control: reject mid-turn sends so prompts are never stranded in an unseen
        // paused queue, and when idle start immediately even if another client left the queue held.
        const postBusy =
            stopRaced ||
            session.activeTurnId !== null ||
            session.dispatchingPrompt ||
            session.inFlightQueueOp !== null ||
            session.pendingQueueMutations > 0;
        if (isLegacyWsClient && postBusy && !this.isHeld(session)) {
            if (images && images.length > 0) {
                this.restoreOrReclaimAttachments(
                    session,
                    images.map((i) => i.id),
                );
            }
            throw new Error(
                "This session is busy. Wait for the current turn to finish or update the app to queue follow-up messages.",
            );
        }
        const isLegacyClient = opts?.mode === undefined && opts?.clientMessageId === undefined;
        const queuePaused =
            session.queueHeld || session.queuedPrompts[0]?.deliveryState === "uncertain";
        const isStopped = isStoppedForSender();
        const shouldQueue =
            this.isHeld(session) ||
            postBusy ||
            isStopped ||
            (ahead
                ? this.isBehindEarlierAhead(session)
                : queuePaused
                  ? !isLegacyClient
                  : session.queuedPrompts.length > 0);

        if (shouldQueue) {
            return enqueuePrompt({ forceHold: stopRaced || isStopped });
        }

        return startImmediately();
    }

    /**
     * Hands a message to the driver without a queue entry. If the chat is stopped before the
     * driver answers, `keepCutOffSends` keeps `entry` and this rejects with `SendCutOffError`.
     */
    private async sendDirect(
        session: LiveSdkSession,
        entry: SdkQueuedPrompt,
        position: DirectSend["position"],
        call: () => Promise<void>,
    ): Promise<void> {
        const kept = Promise.withResolvers<boolean>();
        const send: DirectSend = {
            entry,
            position,
            takenByStop: false,
            cutOff: kept.resolve,
        };
        session.directSends.add(send);
        try {
            const isCutOff = await Promise.race([
                call().then(() => false),
                kept.promise.then(() => true),
            ]);
            if (isCutOff) throw new Error("The chat was stopped");
        } catch (err) {
            const stopping =
                this.stopping ||
                session.stopPromise !== null ||
                this.closingSessionIds.has(session.sessionId);
            if (send.takenByStop || (stopping && !(err instanceof SdkDefinitivePreDeliveryError))) {
                throw new SendCutOffError(
                    err,
                    await this.isKeptByStop(session, send, kept.promise),
                );
            }
            session.directSends.delete(send);
            throw err;
        }
        session.directSends.delete(send);
    }

    /** Whether the stop under way saves a message. A stop never waits for a send. */
    private async isKeptByStop(
        session: LiveSdkSession,
        send: DirectSend,
        kept: Promise<boolean>,
    ): Promise<boolean> {
        // On a shutdown, every chat is stopped. A chat that only closes loses its draft anyway,
        // and closing can be given up before the stop.
        if (!session.stopPromise) return send.takenByStop || this.stopping ? kept : true;
        const ended = session.stopPromise.then(
            () => false,
            () => false,
        );
        return Promise.race([kept, ended]);
    }

    /**
     * Lets a chat that was resumed after a restart go on: hands `message` to the agent ahead
     * of the queue, then releases the queue. "paused" means nothing was sent or released,
     * because of `mayHandOff` or because sending is held for the next restart. In a chat that
     * is busy again, the message becomes the first one in the queue.
     */
    async continueAfterRestart(
        sessionId: string,
        opts: ContinueOptions,
    ): Promise<"done" | "paused"> {
        let result: "done" | "paused" = "done";
        try {
            result = await this.handOverAfterRestart(sessionId, opts);
            return result;
        } finally {
            if (result === "done") this.stopWaitingToContinue(sessionId);
        }
    }

    /** The message of `continueAfterRestart` is out or never comes: late answers may follow. */
    stopWaitingToContinue(sessionId: string): void {
        const session = this.liveSessions.get(sessionId);
        if (!session) return;
        session.awaitsContinue = false;
        this.scheduleQueueDrain(session);
    }

    private async handOverAfterRestart(
        sessionId: string,
        opts: ContinueOptions,
    ): Promise<"done" | "paused"> {
        const session = this.requireMutableSession(sessionId);
        while (session.pendingQueueMutations > 0) {
            await session.queueMutationChain;
        }
        if (this.requireMutableSession(sessionId) !== session) {
            throw new Error(`SDK session restarted: ${sessionId}`);
        }

        // No `await` from here until the driver call.
        if (this.isHeld(session) || !opts.mayHandOff()) return "paused";
        // The owner pressed Stop since the resume.
        if (session.stopGeneration > 0) return "done";
        if (opts.unread && !session.newerActivity) {
            session.unseenOutcome = newOutcome(opts.unreadSince);
            session.restoredOutcomeId = session.unseenOutcome.id;
            this.publishStatus(session);
        }
        const releases =
            opts.releaseQueue &&
            session.queueHeld &&
            !session.turnFailed &&
            session.queuedPrompts[0]?.deliveryState !== "uncertain";
        const { message } = opts;
        if (message === null && !releases) return "done";

        if (message !== null && this.activityOf(sessionId).state !== null) {
            // The owner is already using the chat. Codex would take the message now, but keep it
            // to itself until the turn ends, and lose it in a stop.
            await this.commitQueueChange(
                session,
                (cur) => ({
                    queuedPrompts: [
                        {
                            id: randomUUID(),
                            revision: 1,
                            text: message,
                            createdAt: new Date().toISOString(),
                        },
                        ...cur.queuedPrompts,
                    ],
                    queueHeld: cur.queueHeld && !(releases && session.stopGeneration === 0),
                }),
                { bypassAdmissionCap: true },
            );
            return "done";
        }

        // Released in memory only, so a Stop or a failed turn from now on sets the hold again.
        // Nothing needs saving first: after a crash the queue comes back on hold anyway.
        session.recoveryHold = true;
        if (releases) session.queueHeld = false;
        try {
            if (message !== null) {
                session.dispatchingPrompt = true;
                try {
                    await session.handle.sendPrompt(message);
                } catch (err) {
                    await this.commitQueueChange(
                        session,
                        (cur) => ({
                            queuedPrompts: cur.queuedPrompts,
                            queueHeld: cur.queuedPrompts.length > 0,
                        }),
                        {
                            wantsHold: true,
                            bypassAdmissionCap: true,
                            commitInMemoryOnPersistFailure: true,
                            skipIfUnchanged: true,
                        },
                    ).catch(() => undefined);
                    throw err;
                } finally {
                    session.dispatchingPrompt = false;
                }
            }
        } finally {
            if (releases) {
                await this.commitQueueChange(session, (cur) => cur, {
                    bypassAdmissionCap: true,
                    commitInMemoryOnPersistFailure: true,
                    skipIfUnchanged: true,
                }).catch((err: unknown) => {
                    console.error(`[sdk] Failed to save the queue of ${sessionId}:`, err);
                });
            }
            session.recoveryHold = false;
            session.awaitsContinue = false;
            this.scheduleQueueDrain(session);
        }
        return "done";
    }

    async editQueuedPrompt(
        sessionId: string,
        payload: Omit<SdkSessionQueueEditPayload, "sessionId">,
        callerCtx?: ClientContext,
    ): Promise<SdkSessionQueueEditResponse> {
        const session = this.requireMutableSession(sessionId);
        const entryStopGen = session.stopGeneration;
        if (callerCtx?.principal === "mobile") {
            await this.assertMobileReadEligible(sessionId, callerCtx);
        }
        const currentBefore = this.requireMutableSession(sessionId);
        if (currentBefore !== session) {
            throw new Error(`SDK session restarted: ${sessionId}`);
        }
        this.assertAndBindMobileMutationSync(sessionId, callerCtx);

        if (session.inFlightQueueOp?.promptId === payload.promptId) {
            throw new Error("Queued message is already being sent");
        }
        const existing = session.queuedPrompts.find((p) => p.id === payload.promptId);
        if (!existing) {
            throw new Error("Queued message is no longer in the queue");
        }
        if (
            payload.expectedRevision !== undefined &&
            existing.revision !== payload.expectedRevision
        ) {
            throw new Error("Queued message was modified by another edit");
        }
        const initialRevision = existing.revision;
        const existingAttachments = existing.attachments ?? [];

        let keptIds: string[];
        if (payload.keepAttachmentIds === undefined) {
            keptIds = existingAttachments.map((a) => a.id);
        } else {
            if (new Set(payload.keepAttachmentIds).size !== payload.keepAttachmentIds.length) {
                throw new Error("Duplicate attachment");
            }
            const existingIdSet = new Set(existingAttachments.map((a) => a.id));
            for (const id of payload.keepAttachmentIds) {
                if (!existingIdSet.has(id)) {
                    throw new Error(`Attachment not found on queued message: ${id}`);
                }
            }
            keptIds = [...payload.keepAttachmentIds];
        }

        const newPendingIds = payload.attachments ?? [];
        if (
            payload.text.trim().length === 0 &&
            keptIds.length === 0 &&
            newPendingIds.length === 0
        ) {
            throw new Error("Prompt is empty");
        }
        if (newPendingIds.length > 0 && session.handle.imageInput !== true) {
            throw new Error("This agent can't take images");
        }
        if (keptIds.length + newPendingIds.length > MEDIA_LIMITS.maxAttachments) {
            throw new Error("Too many attachments");
        }

        // Resolve retained attachments from authoritative disk manifests (and fallback cache).
        let retainedImages: SdkPromptImage[] = [];
        if (keptIds.length > 0) {
            const resolve = this.deps.resolveClaimedAttachments;
            if (resolve) {
                retainedImages = await resolve(sessionId, keptIds);
            } else {
                const cached = session.promptImagesById.get(payload.promptId) ?? [];
                const byId = new Map(cached.map((img) => [img.id, img]));
                for (const id of keptIds) {
                    const hit = byId.get(id);
                    if (!hit) throw new Error(`Attachment not found: ${id}`);
                    retainedImages.push(hit);
                }
            }
        }

        const retainedBytes = retainedImages.reduce((sum, img) => sum + img.sizeBytes, 0);
        if (retainedBytes > MEDIA_LIMITS.maxAttachmentBytesPerMessage) {
            throw new Error("Attachments are too large");
        }

        let newlyClaimed: SdkPromptImage[] = [];
        if (newPendingIds.length > 0) {
            const claim = this.deps.claimAttachments;
            if (!claim) throw new Error("Image attachments are not available");
            newlyClaimed = await claim(sessionId, newPendingIds, {
                existingCount: retainedImages.length,
                existingBytes: retainedBytes,
                existingIds: new Set(retainedImages.map((img) => img.id)),
            });
        }

        // Wait for any in-flight queue checkpoint mutations to settle before checking live state
        // or reserving `inFlightQueueOp` for promote.
        while (session.pendingQueueMutations > 0) {
            await session.queueMutationChain;
        }

        const reclaimNewlyClaimed = () => {
            if (newlyClaimed.length > 0) {
                this.restoreOrReclaimAttachments(
                    session,
                    newlyClaimed.map((img) => img.id),
                );
            }
        };

        let nextRevision = initialRevision + 1;
        let combinedImages: SdkPromptImage[] = [];
        let nextAttachments: SdkImageAttachment[] | undefined;
        let wantsPromote = false;
        let promoteStoppedByInterrupt = false;
        let promoteStoppedByRestart = false;
        let canPromoteIdle = false;

        try {
            // Synchronous critical section after all async attachment checks.
            const current = this.requireMutableSession(sessionId);
            if (current !== session) {
                throw new Error(`SDK session restarted: ${sessionId}`);
            }
            this.assertAndBindMobileMutationSync(sessionId, callerCtx);

            if (session.inFlightQueueOp?.promptId === payload.promptId) {
                throw new Error("Queued message is already being sent");
            }
            const liveEntry = session.queuedPrompts.find((p) => p.id === payload.promptId);
            if (!liveEntry || liveEntry.revision !== initialRevision) {
                throw new Error("Queued message is no longer available to edit");
            }

            combinedImages = [...retainedImages, ...newlyClaimed];
            const combinedIdSet = new Set(combinedImages.map((img) => img.id));
            if (combinedIdSet.size !== combinedImages.length) {
                throw new Error("Duplicate attachment");
            }
            if (combinedImages.length > MEDIA_LIMITS.maxAttachments) {
                throw new Error("Too many attachments");
            }
            const combinedBytes = combinedImages.reduce((sum, img) => sum + img.sizeBytes, 0);
            if (combinedBytes > MEDIA_LIMITS.maxAttachmentBytesPerMessage) {
                throw new Error("Attachments are too large");
            }
            session.handle.validatePrompt?.(payload.text, combinedImages);

            nextRevision = initialRevision + 1;
            nextAttachments =
                combinedImages.length > 0 ? combinedImages.map(promptImageAttachment) : undefined;
            const stopRaced = session.stoppingCount > 0 || session.stopGeneration !== entryStopGen;
            promoteStoppedByInterrupt = payload.promote === true && stopRaced;
            promoteStoppedByRestart =
                payload.promote === true && !stopRaced && this.isHeld(session);
            wantsPromote = payload.promote === true && !stopRaced && !this.isHeld(session);
            canPromoteIdle =
                session.activeTurnId === null &&
                !session.dispatchingPrompt &&
                session.stoppingCount === 0;

            if (wantsPromote) {
                if (session.inFlightQueueOp !== null) {
                    throw new Error("Another queued message is currently being sent");
                }
                if (!canPromoteIdle && !this.canSteerNow(session, payload.text)) {
                    throw new Error("Cannot send this message into the active turn right now");
                }
                session.inFlightQueueOp = {
                    promptId: payload.promptId,
                    revision: nextRevision,
                    kind: canPromoteIdle ? "drain" : "promote",
                    stopGeneration: entryStopGen,
                };
            }
        } catch (err) {
            reclaimNewlyClaimed();
            throw err;
        }

        const droppedAttachmentIds = existingAttachments
            .map((a) => a.id)
            .filter((id) => !keptIds.includes(id));

        try {
            try {
                await this.commitQueueChange(
                    session,
                    (cur) => {
                        if (
                            !wantsPromote &&
                            session.inFlightQueueOp?.promptId === payload.promptId
                        ) {
                            throw new Error("Queued message is already being sent");
                        }
                        const idx = cur.queuedPrompts.findIndex((p) => p.id === payload.promptId);
                        if (idx < 0 || cur.queuedPrompts[idx].revision !== initialRevision) {
                            throw new Error("Queued message is no longer available to edit");
                        }
                        const updated: SdkQueuedPrompt = {
                            ...cur.queuedPrompts[idx],
                            revision: nextRevision,
                            text: payload.text,
                            ...(nextAttachments ? { attachments: nextAttachments } : {}),
                        };
                        if (!nextAttachments) delete updated.attachments;
                        delete updated.deliveryState;
                        // The words are the owner's now.
                        delete updated.sender;
                        const nextList = [...cur.queuedPrompts];
                        if (wantsPromote && canPromoteIdle) {
                            nextList.splice(idx, 1);
                            nextList.unshift(updated);
                        } else {
                            nextList[idx] = updated;
                        }
                        return {
                            queuedPrompts: nextList,
                            queueHeld: promoteStoppedByInterrupt
                                ? true
                                : wantsPromote && canPromoteIdle
                                  ? false
                                  : cur.queueHeld,
                        };
                    },
                    {
                        allowNonGrowingOverCap: true,
                        callerCtx,
                        updatePromptImages: {
                            promptId: payload.promptId,
                            images: combinedImages,
                        },
                        wantsHold: promoteStoppedByInterrupt,
                    },
                );
            } catch (err) {
                reclaimNewlyClaimed();
                throw err;
            }

            if (droppedAttachmentIds.length > 0) {
                this.reclaimUnreferencedQueuedAttachments(session, droppedAttachmentIds);
            }

            if (promoteStoppedByInterrupt) {
                return {
                    success: true,
                    committedRevision: nextRevision,
                    promoteError: "Session was interrupted before message could be sent",
                };
            }

            if (!wantsPromote) {
                return {
                    success: true,
                    committedRevision: nextRevision,
                    ...(promoteStoppedByRestart ? { promoteError: SENDING_HELD_MESSAGE } : {}),
                };
            }

            try {
                if (canPromoteIdle) {
                    await this.drainNextQueuedPrompt(session, {
                        reservedPromptId: payload.promptId,
                        throwOnError: true,
                        callerCtx,
                    });
                } else {
                    await this.executeReservedSteerPromote(
                        session,
                        payload.promptId,
                        combinedImages,
                        callerCtx,
                    );
                }
            } catch (err) {
                if (err instanceof MobileAuthorizationError) throw err;
                return {
                    success: true,
                    committedRevision: nextRevision,
                    promoteError: err instanceof Error ? err.message : String(err),
                };
            }
            return { success: true, committedRevision: nextRevision };
        } finally {
            if (wantsPromote && session.inFlightQueueOp?.promptId === payload.promptId) {
                session.inFlightQueueOp = null;
                this.scheduleQueueDrain(session);
            }
        }
    }

    async removeQueuedPrompt(
        sessionId: string,
        promptId: string,
        callerCtx?: ClientContext,
    ): Promise<void> {
        const session = this.requireMutableSession(sessionId);
        if (callerCtx?.principal === "mobile") {
            await this.assertMobileReadEligible(sessionId, callerCtx);
        }
        const current = this.requireMutableSession(sessionId);
        if (current !== session) {
            throw new Error(`SDK session restarted: ${sessionId}`);
        }
        this.assertAndBindMobileMutationSync(sessionId, callerCtx);

        if (session.inFlightQueueOp?.promptId === promptId) {
            throw new Error("Queued message is already being sent");
        }
        let removedAttachmentIds: string[] = [];
        await this.commitQueueChange(
            session,
            (cur) => {
                if (session.inFlightQueueOp?.promptId === promptId) {
                    throw new Error("Queued message is already being sent");
                }
                const target = cur.queuedPrompts.find((p) => p.id === promptId);
                removedAttachmentIds = target?.attachments?.map((a) => a.id) ?? [];
                const nextPrompts = cur.queuedPrompts.filter((p) => p.id !== promptId);
                return {
                    queuedPrompts: nextPrompts,
                    queueHeld: nextPrompts.length === 0 ? false : cur.queueHeld,
                };
            },
            { bypassAdmissionCap: true, callerCtx },
        );
        if (removedAttachmentIds.length > 0) {
            this.reclaimUnreferencedQueuedAttachments(session, removedAttachmentIds);
        }
    }

    async reorderQueuedPrompt(
        sessionId: string,
        promptId: string,
        beforePromptId: string | null,
        callerCtx?: ClientContext,
    ): Promise<void> {
        const session = this.requireMutableSession(sessionId);
        if (callerCtx?.principal === "mobile") {
            await this.assertMobileReadEligible(sessionId, callerCtx);
        }
        const current = this.requireMutableSession(sessionId);
        if (current !== session) {
            throw new Error(`SDK session restarted: ${sessionId}`);
        }
        this.assertAndBindMobileMutationSync(sessionId, callerCtx);

        if (
            session.inFlightQueueOp?.promptId === promptId ||
            (beforePromptId !== null && session.inFlightQueueOp?.promptId === beforePromptId)
        ) {
            throw new Error("Queued message is already being sent");
        }
        if (beforePromptId === promptId) return;

        await this.commitQueueChange(
            session,
            (cur) => {
                if (
                    session.inFlightQueueOp?.promptId === promptId ||
                    (beforePromptId !== null &&
                        session.inFlightQueueOp?.promptId === beforePromptId)
                ) {
                    throw new Error("Queued message is already being sent");
                }
                const fromIndex = cur.queuedPrompts.findIndex((p) => p.id === promptId);
                if (fromIndex < 0) {
                    throw new Error("Queued message is no longer in the queue");
                }
                const next = [...cur.queuedPrompts];
                const [moved] = next.splice(fromIndex, 1);
                if (beforePromptId === null) {
                    next.push(moved);
                } else {
                    const targetIndex = next.findIndex((p) => p.id === beforePromptId);
                    if (targetIndex < 0) {
                        throw new Error("Target queued message is no longer in the queue");
                    }
                    next.splice(targetIndex, 0, moved);
                }
                return {
                    queuedPrompts: next,
                    queueHeld: cur.queueHeld,
                };
            },
            { bypassAdmissionCap: true, callerCtx },
        );
    }

    async resumeQueue(
        sessionId: string,
        promptId?: string,
        callerCtx?: ClientContext,
    ): Promise<void> {
        const session = this.requireMutableSession(sessionId);
        const entryStopGen = session.stopGeneration;
        if (callerCtx?.principal === "mobile") {
            await this.assertMobileReadEligible(sessionId, callerCtx);
        }
        while (session.pendingQueueMutations > 0) {
            await session.queueMutationChain;
        }
        const current = this.requireMutableSession(sessionId);
        if (current !== session) {
            throw new Error(`SDK session restarted: ${sessionId}`);
        }
        this.assertAndBindMobileMutationSync(sessionId, callerCtx);
        this.assertSendingNotHeld(session);

        if (session.stoppingCount > 0 || session.stopGeneration !== entryStopGen) {
            throw new Error("Session was interrupted");
        }
        if (
            session.activeTurnId !== null ||
            session.dispatchingPrompt ||
            session.inFlightQueueOp !== null
        ) {
            throw new Error("Session is currently busy");
        }

        if (session.queuedPrompts.length === 0) {
            if (promptId !== undefined) {
                throw new Error("Queued message is no longer in the queue");
            }
            if (session.queueHeld) {
                await this.commitQueueChange(
                    session,
                    (cur) => ({
                        queuedPrompts: cur.queuedPrompts,
                        queueHeld: false,
                    }),
                    { bypassAdmissionCap: true, callerCtx },
                );
            }
            return;
        }

        const target =
            promptId !== undefined
                ? session.queuedPrompts.find((p) => p.id === promptId)
                : session.queuedPrompts[0];
        if (!target) {
            throw new Error("Queued message is no longer in the queue");
        }
        if (promptId === undefined && target.deliveryState === "uncertain") {
            throw new Error(
                "The next queued message has unconfirmed delivery. Review the transcript and click Send now on that message to retry, or remove it.",
            );
        }

        const reservedStopGen = session.stopGeneration;
        session.inFlightQueueOp = {
            promptId: target.id,
            revision: target.revision,
            kind: "drain",
            stopGeneration: reservedStopGen,
        };

        try {
            await this.commitQueueChange(
                session,
                (cur) => {
                    const idx = cur.queuedPrompts.findIndex((p) => p.id === target.id);
                    if (idx < 0) {
                        throw new Error("Queued message is no longer in the queue");
                    }
                    const next = [...cur.queuedPrompts];
                    const [picked] = next.splice(idx, 1);
                    const cleaned = { ...picked };
                    delete cleaned.deliveryState;
                    next.unshift(cleaned);
                    return {
                        queuedPrompts: next,
                        queueHeld: false,
                    };
                },
                { bypassAdmissionCap: true, callerCtx },
            );

            await this.drainNextQueuedPrompt(session, {
                reservedPromptId: target.id,
                throwOnError: true,
                callerCtx,
            });
        } finally {
            if (session.inFlightQueueOp?.promptId === target.id) {
                session.inFlightQueueOp = null;
                this.scheduleQueueDrain(session);
            }
        }
    }

    private async executeReservedSteerPromote(
        session: LiveSdkSession,
        promptId: string,
        preResolvedImages?: SdkPromptImage[],
        callerCtx?: ClientContext,
    ): Promise<void> {
        const reservation = session.inFlightQueueOp;
        const target = session.queuedPrompts.find((p) => p.id === promptId);
        if (!reservation || reservation.promptId !== promptId || !target) {
            throw new Error("Queued message is no longer in the queue");
        }
        const reservedStopGen = reservation.stopGeneration;
        const images = preResolvedImages ?? (await this.resolveQueuedImages(session, target));

        if (
            session.closed ||
            session.ingestionClosed ||
            this.liveSessions.get(session.sessionId) !== session
        ) {
            throw new Error(`SDK session is not running: ${session.sessionId}`);
        }
        if (callerCtx?.principal === "mobile") {
            this.assertMobileMutationSync(session.sessionId, callerCtx);
        }
        if (session.stoppingCount > 0 || session.stopGeneration !== reservedStopGen) {
            throw new Error("Session was interrupted before message could be steered");
        }
        const currentTarget = session.queuedPrompts.find((p) => p.id === promptId);
        if (!currentTarget || currentTarget.revision !== reservation.revision) {
            throw new Error("Queued message changed while being sent");
        }
        if (
            !this.canSteerNow(session, withSenderLine(currentTarget.sender, currentTarget.text), {
                ignoreReservationForPromptId: promptId,
            })
        ) {
            throw new Error("Cannot steer into the active turn right now");
        }
        if (typeof session.handle.steerPrompt !== "function") {
            throw new Error("This agent does not support mid-turn steering");
        }

        await this.persistPreDispatchUncertainCheckpoint(session, promptId, callerCtx);

        try {
            const clearPreDispatchAndAbort = async (holdQueue: boolean, message: string) => {
                await this.commitQueueChange(
                    session,
                    (cur) => ({
                        queuedPrompts: cur.queuedPrompts,
                        queueHeld: holdQueue ? cur.queuedPrompts.length > 0 : cur.queueHeld,
                    }),
                    {
                        bypassAdmissionCap: true,
                        commitInMemoryOnPersistFailure: true,
                        setDispatchingQueuePromptId: null,
                        silentLive: !holdQueue,
                        wantsHold: holdQueue,
                    },
                ).catch(() => undefined);
                throw new Error(message);
            };

            // Synchronously recheck mobile access, Stop, liveness, and steering eligibility right
            // after the pre-dispatch checkpoint lands, immediately before calling the driver.
            if (
                session.closed ||
                session.ingestionClosed ||
                this.liveSessions.get(session.sessionId) !== session
            ) {
                throw new Error(`SDK session is not running: ${session.sessionId}`);
            }
            if (callerCtx?.principal === "mobile") {
                try {
                    this.assertMobileMutationSync(session.sessionId, callerCtx);
                } catch (authErr) {
                    await this.commitQueueChange(
                        session,
                        (cur) => ({
                            queuedPrompts: cur.queuedPrompts,
                            queueHeld: cur.queueHeld,
                        }),
                        {
                            bypassAdmissionCap: true,
                            commitInMemoryOnPersistFailure: true,
                            setDispatchingQueuePromptId: null,
                            silentLive: true,
                        },
                    ).catch(() => undefined);
                    throw authErr;
                }
            }
            if (session.stoppingCount > 0 || session.stopGeneration !== reservedStopGen) {
                await clearPreDispatchAndAbort(
                    true,
                    "Session was interrupted before message could be steered",
                );
            }
            const targetAfterPreDispatch = session.queuedPrompts.find((p) => p.id === promptId);
            if (
                !targetAfterPreDispatch ||
                targetAfterPreDispatch.revision !== reservation.revision
            ) {
                await clearPreDispatchAndAbort(false, "Queued message changed while being sent");
            }
            const wireText = withSenderLine(currentTarget.sender, currentTarget.text);
            if (
                !targetAfterPreDispatch ||
                !this.canSteerNow(session, wireText, { ignoreReservationForPromptId: promptId })
            ) {
                await clearPreDispatchAndAbort(
                    false,
                    "Cannot steer into the active turn right now",
                );
            }

            try {
                session.steeringPromptCount += 1;
                this.deps.secretRequests?.messageSent(session.sessionId);
                try {
                    // Also another agent's message: the owner chose to send it now.
                    await session.handle.steerPrompt(wireText, images, { readNow: true });
                } finally {
                    session.steeringPromptCount -= 1;
                }
            } catch (err) {
                if (err instanceof SdkSteerUnsupportedError) {
                    await this.commitQueueChange(
                        session,
                        (cur) => ({
                            queuedPrompts: cur.queuedPrompts,
                            queueHeld: cur.queueHeld,
                            activeSteering: false,
                        }),
                        {
                            bypassAdmissionCap: true,
                            setDispatchingQueuePromptId: null,
                        },
                    ).catch(() => undefined);
                    throw new Error(
                        "This agent version does not support mid-turn steering; message remains queued",
                        { cause: err },
                    );
                }
                if (err instanceof SdkDefinitivePreDeliveryError) {
                    await this.commitQueueChange(
                        session,
                        (cur) => ({
                            queuedPrompts: cur.queuedPrompts,
                            queueHeld: cur.queueHeld,
                        }),
                        {
                            bypassAdmissionCap: true,
                            setDispatchingQueuePromptId: null,
                        },
                    ).catch(() => undefined);
                    throw err;
                }
                await this.commitQueueChange(
                    session,
                    (cur) => ({
                        queuedPrompts: cur.queuedPrompts.map((entry) =>
                            entry.id === promptId
                                ? { ...entry, deliveryState: "uncertain" as const }
                                : entry,
                        ),
                        queueHeld: cur.queuedPrompts.length > 0,
                    }),
                    {
                        wantsHold: true,
                        bypassAdmissionCap: true,
                        commitInMemoryOnPersistFailure: true,
                        setDispatchingQueuePromptId: null,
                    },
                ).catch(() => undefined);
                throw new UnconfirmedDeliveryError("steered message", err);
            }

            await this.commitQueueChange(
                session,
                (cur) => ({
                    queuedPrompts: cur.queuedPrompts.filter((entry) => entry.id !== promptId),
                    queueHeld: cur.queueHeld,
                }),
                {
                    bypassAdmissionCap: true,
                    commitInMemoryOnPersistFailure: true,
                    setDispatchingQueuePromptId: null,
                },
            ).catch((err: unknown) => {
                console.error(
                    `[sdk] Failed to persist queue removal after steer for ${session.sessionId}:`,
                    err,
                );
            });
        } finally {
            if (session.dispatchingQueuePromptId === promptId) {
                session.dispatchingQueuePromptId = null;
            }
        }
    }

    async promoteQueuedPrompt(
        sessionId: string,
        promptId: string,
        callerCtx?: ClientContext,
    ): Promise<void> {
        const session = this.requireMutableSession(sessionId);
        const entryStopGen = session.stopGeneration;
        if (callerCtx?.principal === "mobile") {
            await this.assertMobileReadEligible(sessionId, callerCtx);
        }
        while (session.pendingQueueMutations > 0) {
            await session.queueMutationChain;
        }
        const current = this.requireMutableSession(sessionId);
        if (current !== session) {
            throw new Error(`SDK session restarted: ${sessionId}`);
        }
        this.assertAndBindMobileMutationSync(sessionId, callerCtx);
        this.assertSendingNotHeld(session);

        if (session.stoppingCount > 0 || session.stopGeneration !== entryStopGen) {
            throw new Error("Session was interrupted");
        }

        if (session.inFlightQueueOp !== null) {
            throw new Error("A queued message is already being sent");
        }
        const target = session.queuedPrompts.find((p) => p.id === promptId);
        if (!target) {
            throw new Error("Queued message is no longer in the queue");
        }

        if (
            session.activeTurnId === null &&
            !session.dispatchingPrompt &&
            session.stoppingCount === 0
        ) {
            await this.resumeQueue(sessionId, promptId, callerCtx);
            return;
        }

        if (!this.canSteerNow(session, withSenderLine(target.sender, target.text))) {
            throw new Error("Cannot steer into the active turn right now");
        }

        session.inFlightQueueOp = {
            promptId: target.id,
            revision: target.revision,
            kind: "promote",
            stopGeneration: session.stopGeneration,
        };
        try {
            await this.executeReservedSteerPromote(session, target.id, undefined, callerCtx);
        } finally {
            if (session.inFlightQueueOp?.promptId === target.id) {
                session.inFlightQueueOp = null;
            }
            this.scheduleQueueDrain(session);
        }
    }

    /**
     * The live generation when `principal` could send the session a prompt now (the checks
     * `sendPrompt` makes before dispatch, without binding the pairing); null otherwise.
     */
    async uploadGeneration(sessionId: string, principal: MintPrincipal): Promise<string | null> {
        const callerCtx: ClientContext | undefined =
            principal.kind === "mobile"
                ? {
                      clientId: "media-upload",
                      principal: "mobile",
                      mobileSessionId: principal.mobileSessionId,
                  }
                : undefined;
        try {
            const session = this.requireMutableSession(sessionId);
            if (session.handle.imageInput !== true) return null;
            await this.assertMobileReadEligible(sessionId, callerCtx);
            if (this.requireMutableSession(sessionId) !== session) return null;
            this.assertMobileMutationSync(sessionId, callerCtx);
            return session.generation;
        } catch {
            return null;
        }
    }

    /** Sync: the session's live or starting owner lets a phone send it prompts. */
    mobileEligibleSync(sessionId: string): boolean {
        return this.isMobileOwnerEligibleSync(sessionId);
    }

    /** The live, published, not-closed, not-closing session's generation; null otherwise. */
    agentTypeOf(sessionId: string): SdkAgentType | null {
        return this.liveSessions.get(sessionId)?.agentType ?? null;
    }

    liveGeneration(sessionId: string): string | null {
        if (this.closingSessionIds.has(sessionId)) return null;
        const session = this.liveSessions.get(sessionId);
        return session && !session.closed && session.published ? session.generation : null;
    }

    reportSessionError(sessionId: string, error: string): void {
        if (this.closingSessionIds.has(sessionId)) return;
        const session = this.liveSessions.get(sessionId);
        if (!session || session.closed) return;
        this.handleDriverEvent(session, {
            type: "session.status",
            status: "error",
            error,
        });
    }

    async interrupt(
        sessionId: string,
        opts?: { force?: boolean; turnId?: string },
        callerCtx?: ClientContext,
    ): Promise<void> {
        const session = this.requireMutableSession(sessionId);
        if (callerCtx?.principal === "mobile") {
            await this.assertMobileReadEligible(sessionId, callerCtx);
        }
        const current = this.requireMutableSession(sessionId);
        if (current !== session) {
            throw new Error(`SDK session restarted: ${sessionId}`);
        }
        this.assertAndBindMobileMutationSync(sessionId, callerCtx);
        if (opts?.turnId && session.activeTurnId !== opts.turnId) {
            return;
        }

        session.stoppingCount += 1;
        session.stopGeneration += 1;
        this.holdSecretAnswers(session);
        try {
            // Also when it is held already: a pending change may be about to release it.
            if (
                session.pendingQueueMutations > 0 ||
                (session.queuedPrompts.length > 0 && !session.queueHeld)
            ) {
                const isHeld = session.queueHeld;
                const holding = this.commitQueueChange(
                    session,
                    (cur) => ({
                        queuedPrompts: cur.queuedPrompts,
                        queueHeld: cur.queuedPrompts.length > 0,
                    }),
                    {
                        wantsHold: true,
                        bypassAdmissionCap: true,
                        commitInMemoryOnPersistFailure: true,
                        skipIfUnchanged: true,
                        callerCtx,
                    },
                ).catch((err: unknown) => {
                    if (err instanceof MobileAuthorizationError && !isHeld) throw err;
                    console.error(
                        `[sdk] Failed to persist queue hold on interrupt for ${sessionId}:`,
                        err,
                    );
                });
                // The hold counts from now on, so a held queue needn't delay the stop.
                if (!isHeld) await holding;
            }
            if (callerCtx?.principal === "mobile") {
                this.assertMobileMutationSync(sessionId, callerCtx);
            }
            if (opts?.turnId && session.activeTurnId !== opts.turnId) {
                return;
            }
            this.deps.secretRequests?.stopRequested(sessionId);
            if (opts?.force) {
                if (session.handle.managesProcessTree) {
                    // Driver captures and stops the full process tree itself; await its
                    // authoritative result (bounded by managedStopTimeoutMs) rather than
                    // racing a fallback stopProcess(pid) that can miss reparented descendants.
                    const interruptPromise = session.handle.interrupt(opts);
                    let timer: ReturnType<typeof setTimeout> | undefined;
                    try {
                        const outcome = await Promise.race([
                            interruptPromise.then(() => "ok" as const),
                            new Promise<"timeout">((resolve) => {
                                timer = setTimeout(
                                    () => resolve("timeout"),
                                    this.managedStopTimeoutMs,
                                );
                            }),
                        ]);
                        if (outcome === "timeout") {
                            void interruptPromise.catch(() => undefined);
                            throw new Error(
                                `Forced SDK process-tree interrupt timed out after ${this.managedStopTimeoutMs}ms`,
                            );
                        }
                    } finally {
                        clearTimeout(timer);
                    }
                    return;
                }
                const pid = session.childPid ?? session.handle.getPid?.() ?? null;
                const startedAt = session.childStartedAt ?? new Date().toISOString();
                // Do not let a rejected or hung driver interrupt block forced process termination.
                let interruptFailure: string | null = null;
                const driverInterruptPromise = session.handle
                    .interrupt(opts)
                    .then(() => "ok" as const)
                    .catch((err: unknown) => {
                        interruptFailure = err instanceof Error ? err.message : String(err);
                        return "failed" as const;
                    });
                let timer: ReturnType<typeof setTimeout> | undefined;
                let outcome: "ok" | "failed" | "timeout";
                try {
                    outcome = await Promise.race([
                        driverInterruptPromise,
                        new Promise<"timeout">((resolve) => {
                            timer = setTimeout(
                                () => resolve("timeout"),
                                Math.min(this.stopTimeoutMs, 250),
                            );
                        }),
                    ]);
                } finally {
                    clearTimeout(timer);
                }
                if (pid !== null && pid > 0) {
                    const stopOutcome = await this.stopProcess(pid, startedAt);
                    if (stopOutcome.status === "failed") {
                        throw new Error(stopOutcome.error);
                    }
                    if (stopOutcome.status !== "stopped") {
                        if (outcome === "timeout") {
                            // Parent already exited while the driver's original tree stop may still
                            // be finishing descendants: wait for the original interrupt result.
                            let graceTimer: ReturnType<typeof setTimeout> | undefined;
                            try {
                                const finalOutcome = await Promise.race([
                                    driverInterruptPromise,
                                    new Promise<"timeout">((resolve) => {
                                        graceTimer = setTimeout(
                                            () => resolve("timeout"),
                                            this.stopTimeoutMs,
                                        );
                                    }),
                                ]);
                                if (finalOutcome === "failed") {
                                    throw new Error(
                                        interruptFailure ??
                                            `SDK driver interrupt failed for session ${sessionId}`,
                                    );
                                }
                                if (finalOutcome === "timeout") {
                                    throw new Error(
                                        `SDK driver interrupt timed out for session ${sessionId}`,
                                    );
                                }
                            } finally {
                                clearTimeout(graceTimer);
                            }
                        } else if (outcome === "failed" && interruptFailure !== null) {
                            throw new Error(interruptFailure);
                        }
                    }
                    return;
                }
                if (outcome === "timeout") {
                    throw new Error(`SDK driver interrupt timed out for session ${sessionId}`);
                }
                if (interruptFailure !== null) {
                    throw new Error(interruptFailure);
                }
                return;
            }
            await session.handle.interrupt(opts);
        } finally {
            session.stoppingCount = Math.max(0, session.stoppingCount - 1);
            // The owner may have answered a card since.
            this.scheduleQueueDrain(session);
        }
    }

    async forceStopPid(pid: number, startedAt?: string): Promise<void> {
        if (pid <= 0) return;
        await this.stopProcess(pid, startedAt ?? new Date().toISOString()).catch(() => undefined);
    }

    async respondRequest(
        sessionId: string,
        payload: Omit<SdkSessionRespondRequestPayload, "sessionId">,
        callerCtx?: ClientContext,
    ): Promise<void> {
        this.requireMutableSession(sessionId);
        if (callerCtx?.principal === "mobile") {
            await this.assertMobileReadEligible(sessionId, callerCtx);
        }
        // Synchronous critical section right before invoking the driver.
        const session = this.requireMutableSession(sessionId);
        this.assertMobileMutationSync(sessionId, callerCtx);
        const pending = session.pendingRequests.get(payload.requestId);
        if (!pending) {
            throw new Error(`Pending request not found: ${payload.requestId}`);
        }
        if (payload.decision !== "deny" && isCutApproval(pending)) {
            throw new Error("Cannot approve a request whose details exceeded the display budget");
        }
        // Only now: an answer that comes too late must not tie the chat to the phone.
        this.assertAndBindMobileMutationSync(sessionId, callerCtx);
        await session.handle.respondRequest(payload);
    }

    // --- Requests for a key ---

    /** Adds a pending item to the running turn (or the last one). Rejects when the chat isn't live or has 5 unsettled. */
    async openSecretRequest(
        sessionId: string,
        requestId: string,
        details: SecretRequestDetails,
    ): Promise<SdkSecretRequestItem> {
        const session = this.requireMutableSession(sessionId);
        if (this.isInternal(sessionId)) {
            throw new Error(
                "Nobody can answer here, because this chat runs in the background. Go on without it and say what is missing.",
            );
        }
        const item = await this.writeSecretRequest(session, () => {
            this.requireMutableSession(sessionId);
            if (session.unsettledSecretRequests.size >= MAX_UNSETTLED_SECRET_REQUESTS) {
                throw new Error(
                    `This chat already has ${MAX_UNSETTLED_SECRET_REQUESTS} open requests. Wait until the owner has answered one.`,
                );
            }
            return {
                ...details,
                id: requestId,
                turnId: session.activeTurnId ?? session.turns.at(-1)?.turnId ?? "",
                createdAt: new Date().toISOString(),
                kind: "secret_request",
                status: "pending",
            };
        });
        if (!item) throw new Error(`Couldn't open the request in ${sessionId}`);
        return item;
    }

    /** Counts from the click: a stop first saves that the queue is on hold. */
    stopState(sessionId: string): { count: number; stopping: boolean } {
        const session = this.liveSessions.get(sessionId);
        return {
            count: session?.stopGeneration ?? 0,
            stopping: session !== undefined && session.stoppingCount > 0,
        };
    }

    getSecretRequest(sessionId: string, requestId: string): SdkSecretRequestItem | null {
        const session = this.liveSessions.get(sessionId);
        return session ? this.secretRequestOf(session, requestId) : null;
    }

    private secretRequestOf(
        session: SdkSessionState,
        requestId: string,
    ): SdkSecretRequestItem | null {
        const item = session.itemsById.get(requestId);
        return item?.kind === "secret_request" ? item : null;
    }

    /**
     * The only way to change a request. `change` runs right before the write, with the newest
     * item; null leaves it alone. Resolves with the changed item, or null.
     */
    async changeSecretRequest(
        sessionId: string,
        requestId: string,
        change: (current: SdkSecretRequestItem) => SdkSecretRequestItem | null,
        callerCtx?: ClientContext,
    ): Promise<SdkSecretRequestItem | null> {
        const session = this.requireMutableSession(sessionId);
        return this.writeSecretRequest(session, () => {
            this.requireMutableSession(sessionId);
            this.assertAndBindMobileMutationSync(sessionId, callerCtx);
            const current = this.secretRequestOf(session, requestId);
            return current && change(current);
        });
    }

    /**
     * One change in the chat's queue: written first, shown second, so a crash can't leave a card
     * that disagrees with its answer. `compute` runs right before the write and may throw; it
     * also decides whether the chat still has to be live. `then` runs right after it and may ask
     * for one more change, before anything else in the queue: a closing chat waits for both.
     */
    private writeSecretRequest(
        session: LiveSdkSession,
        compute: () => SdkSecretRequestItem | null,
        then?: (written: SdkSecretRequestItem) => SdkSecretRequestItem | null,
    ): Promise<SdkSecretRequestItem | null> {
        const { sessionId } = session;
        session.pendingSecretChanges += 1;
        return this.deps.sessionQueue
            .run(sessionId, async () => {
                // A chat that has just closed still saves what became of an answer, like the rest
                // of its last output. One that was resumed since has moved on.
                const live = this.liveSessions.get(sessionId);
                if ((live && live !== session) || this.startingSessionIds.has(sessionId)) {
                    throw new Error(`SDK session restarted: ${sessionId}`);
                }
                const next = compute();
                if (!next) return null;
                await this.saveSecretRequest(session, next);
                const last = then?.(next);
                if (!last) return next;
                await this.saveSecretRequest(session, last);
                return last;
            })
            .finally(() => {
                session.pendingSecretChanges -= 1;
                if (session.pendingSecretChanges === 0) this.scheduleQueueDrain(session);
            });
    }

    /** The caller holds the chat's queue. */
    private async saveSecretRequest(
        session: LiveSdkSession,
        next: SdkSecretRequestItem,
    ): Promise<void> {
        const { sessionId } = session;
        try {
            await this.appendSecretRequest(session, next);
        } catch (error) {
            const before = session.unsettledSecretRequests.get(next.id)?.delivery;
            // What became of an answer is a fact, and a Stop must count: they apply in memory
            // even so. After a crash the older record says nothing wrong.
            const applies =
                before === "sending" || (before === "queued" && next.delivery === "unconfirmed");
            if (!applies) throw error;
            void this.deps.sessionQueue
                .run(sessionId, async () => {
                    const newest = this.secretRequestOf(session, next.id);
                    if (newest) await this.appendSecretRequest(session, newest);
                })
                .catch((retryError: unknown) => {
                    console.error(
                        `[sdk] Failed to save a key request of ${sessionId}:`,
                        retryError,
                    );
                });
        }
        this.showSecretRequest(session, next);
    }

    /** Moves an answer on, if it is where the caller thinks. Also works while the chat closes. */
    private async moveSecretAnswer(
        session: LiveSdkSession,
        requestId: string,
        from: SecretAnswerDelivery,
        to: SecretAnswerDelivery,
    ): Promise<SdkSecretRequestItem | null> {
        return this.writeSecretRequest(session, () => {
            const current = this.secretRequestOf(session, requestId);
            return current?.delivery === from ? { ...current, delivery: to } : null;
        });
    }

    /**
     * After a Stop or a failed turn no answer starts a turn by itself: the owner decides on the
     * card. It asks for every request, because an answer may just be being written.
     */
    private holdSecretAnswers(session: LiveSdkSession): void {
        for (const requestId of session.unsettledSecretRequests.keys()) {
            this.moveSecretAnswer(session, requestId, "queued", "unconfirmed").catch(
                (error: unknown) => {
                    console.error(`[sdk] Failed to hold an answer of ${session.sessionId}:`, error);
                },
            );
        }
    }

    /** The oldest answer that waits for its turn. */
    private nextSecretAnswer(session: LiveSdkSession): SdkSecretRequestItem | undefined {
        if (!session.published || session.awaitsContinue) return undefined;
        return [...session.unsettledSecretRequests.values()].find(
            (request) => request.delivery === "queued",
        );
    }

    /**
     * Starts a turn with a late answer if the chat is idle; true means one is on its way. It is
     * never steered: Codex keeps a steer to itself until the turn ends and loses it in a Stop.
     * A queue on hold stays on hold.
     */
    private deliverSecretAnswer(session: LiveSdkSession): boolean {
        const request = this.nextSecretAnswer(session);
        if (!request || !this.isIdle(session)) return false;
        // Reserved before the first `await`: other messages queue up behind it.
        session.dispatchingPrompt = true;
        void this.sendSecretAnswer(session, request, session.stopGeneration)
            .catch(async (error: unknown) => {
                console.error(`[sdk] Failed to send an answer of ${session.sessionId}:`, error);
                // Left in line, it would be tried again at once and without end. A closed chat
                // tries nothing: there it waits for the resume.
                if (session.closed) return;
                await this.moveSecretAnswer(session, request.id, "queued", "unconfirmed").catch(
                    () => undefined,
                );
            })
            .finally(() => {
                session.dispatchingPrompt = false;
                this.scheduleQueueDrain(session);
            });
        return true;
    }

    private async sendSecretAnswer(
        session: LiveSdkSession,
        { id, files }: SdkSecretRequestItem,
        stopGeneration: number,
    ): Promise<void> {
        if (files && (await this.deps.secretRequests?.filesExist(files)) === false) {
            await this.writeSecretRequest(session, () => {
                const current = this.secretRequestOf(session, id);
                if (session.closed || current?.delivery !== "queued") return null;
                const { files: _files, delivery: _delivery, ...asked } = current;
                return { ...asked, status: "pending" };
            });
            return;
        }
        let sending: Promise<void> | undefined;
        const mayStart = () =>
            !session.closed &&
            !this.closingSessionIds.has(session.sessionId) &&
            !this.isHeld(session) &&
            session.activeTurnId === null &&
            session.pendingRequests.size === 0;
        await this.writeSecretRequest(
            session,
            () => {
                const current = this.secretRequestOf(session, id);
                return current?.delivery === "queued" && mayStart()
                    ? { ...current, delivery: "sending" }
                    : null;
            },
            // In the same step of the queue as the write, so that nothing gets in between.
            (request) => {
                if (session.stoppingCount > 0 || session.stopGeneration !== stopGeneration) {
                    return { ...request, delivery: "unconfirmed" };
                }
                if (!mayStart()) return { ...request, delivery: "queued" };
                sending = this.handOverSecretAnswer(session, request);
                return null;
            },
        );
        await sending;
    }

    private async handOverSecretAnswer(
        session: LiveSdkSession,
        request: SdkSecretRequestItem,
    ): Promise<void> {
        const answer: SecretAnswerInFlight = { requestId: request.id, turnId: null };
        session.secretAnswerInFlight = answer;
        try {
            await session.handle.sendPrompt(secretAnswerMessage(request));
        } catch (error) {
            console.error(`[sdk] ${session.sessionId} didn't take an answer:`, error);
            this.settleSecretAnswer(session, answer, "unconfirmed");
        }
    }

    /** The agent has an answer once it puts something out in the turn that the answer started. */
    private trackSecretAnswer(session: LiveSdkSession, event: SdkStreamEvent): void {
        const answer = session.secretAnswerInFlight;
        if (!answer) return;
        switch (event.type) {
            case "turn.started":
                answer.turnId ??= event.turnId;
                break;
            case "turn.completed":
                if (answer.turnId !== null && answer.turnId !== event.turnId) break;
                this.settleSecretAnswer(
                    session,
                    answer,
                    event.status === "completed" ? "sent" : "unconfirmed",
                );
                break;
            case "item.delta":
                if (event.turnId === answer.turnId)
                    this.settleSecretAnswer(session, answer, "sent");
                break;
            case "item.upsert": {
                const { item } = event;
                if (item.kind === "secret_answer") {
                    if (item.requestId === answer.requestId) answer.turnId = item.turnId;
                } else if (
                    item.turnId === answer.turnId &&
                    item.kind !== "user_message" &&
                    item.kind !== "error"
                ) {
                    this.settleSecretAnswer(session, answer, "sent");
                }
                break;
            }
        }
    }

    private settleSecretAnswer(
        session: LiveSdkSession,
        answer: SecretAnswerInFlight,
        outcome: "sent" | "unconfirmed",
    ): void {
        if (session.secretAnswerInFlight !== answer) return;
        session.secretAnswerInFlight = null;
        this.moveSecretAnswer(session, answer.requestId, "sending", outcome).catch(
            (error: unknown) => {
                console.error(
                    `[sdk] Failed to save what became of an answer of ${session.sessionId}:`,
                    error,
                );
            },
        );
    }

    /** The caller holds the chat's queue. */
    private async appendSecretRequest(
        session: LiveSdkSession,
        item: SdkSecretRequestItem,
    ): Promise<void> {
        const owner = this.deps.getLiveOrStartingOwner(session.sessionId);
        if (!owner) throw new Error(`The chat has no owner: ${session.sessionId}`);
        await this.deps.taskStore.appendSdkSessionEvents(ownerIdOf(owner), session.sessionId, [
            secretRequestRecord(item),
        ]);
    }

    private showSecretRequest(session: LiveSdkSession, item: SdkSecretRequestItem): void {
        const before = session.unsettledSecretRequests.get(item.id);
        const wasOpen = before !== undefined && isOpenSecretRequest(before);
        const isOpen = isOpenSecretRequest(item);
        const timestamp = new Date().toISOString();
        const event: SdkStreamEvent = { type: "item.upsert", item };
        session.coalescer.flush();
        this.applyEventToState(session, event, timestamp, false);
        this.emitLiveEvent(session, event, timestamp);
        if (wasOpen === isOpen || session.closed || this.closingSessionIds.has(session.sessionId)) {
            return;
        }
        this.announce(
            session,
            this.pendingSummaryEvent(
                session,
                isOpen ? { openedKind: "question", openedRequestId: item.id } : undefined,
            ),
        );
        if (isOpen) this.reportRequest(session, item.id, "question");
        this.publishStatus(session);
    }

    async setConfig(
        sessionId: string,
        payload: Omit<SdkSessionSetConfigPayload, "sessionId">,
        callerCtx?: ClientContext,
    ): Promise<void> {
        const session = this.requireMutableSession(sessionId);
        if (callerCtx?.principal === "mobile") {
            await this.assertMobileReadEligible(sessionId, callerCtx);
        }
        // Synchronous critical section right before invoking the driver.
        this.requireMutableSession(sessionId);
        this.assertAndBindMobileMutationSync(sessionId, callerCtx);
        if (!session.handle.setConfig) {
            throw new Error(`Driver for ${session.agentType} does not support live config updates`);
        }
        await session.handle.setConfig(payload);
        // Claude may settle on another mode than the one asked for.
        const mode = session.agentType === "claude" ? session.config?.permissionMode : undefined;
        this.deps.onConfigChosen?.(sessionId, {
            ...payload,
            ...(payload.permissionMode !== undefined && mode ? { permissionMode: mode } : {}),
        });
    }

    /** Claude enters and leaves plan mode without the owner's `setConfig`, as when a plan is approved. */
    private notePlanMode(session: LiveSdkSession, before: string | undefined): void {
        const mode = session.config?.permissionMode;
        if (session.agentType !== "claude" || !mode || !before || mode === before) return;
        if (mode !== "plan" && before !== "plan") return;
        this.deps.onConfigChosen?.(session.sessionId, { permissionMode: mode });
    }

    // --- Shutdown & teardown ---

    markClosing(sessionId: string): void {
        this.closingSessionIds.add(sessionId);
        this.revokeAgentToken(sessionId);
        const session = this.liveSessions.get(sessionId);
        if (session) {
            this.deps.secretRequests?.closing(sessionId);
            this.cancelSecretRequests(session);
            this.cancelPendingRequests(session);
            this.enterClosing(session);
        }
    }

    isClosing(sessionId: string): boolean {
        return this.closingSessionIds.has(sessionId);
    }

    clearClosing(sessionId: string): void {
        this.closingSessionIds.delete(sessionId);
    }

    /**
     * The owner closes the chat, and its cards with it. An answer that hasn't reached the agent
     * stays as it is: a restore brings it back. The caller holds the chat's queue.
     */
    private cancelSecretRequests(session: LiveSdkSession): void {
        const pending = [...session.unsettledSecretRequests.values()].filter(
            (request) => request.status === "pending",
        );
        if (pending.length === 0) return;
        for (const request of pending) {
            const event: SdkStreamEvent = {
                type: "item.upsert",
                item: { ...request, status: "cancelled" },
            };
            const timestamp = new Date().toISOString();
            this.applyEventToState(session, event, timestamp, false);
            this.enqueuePersistRecord(session, event, timestamp);
            this.emitLiveEvent(session, event, timestamp);
        }
        this.announceNoRequests(session);
    }

    private announceNoRequests(session: LiveSdkSession): void {
        this.announce(session, {
            type: MSG.SDK_PENDING_REQUESTS_CHANGED,
            payload: { sessionId: session.sessionId, count: 0 },
        });
    }

    /** Requests for a key stay open on disk, but nobody can answer them in a stopped chat. */
    private cancelPendingRequests(session: LiveSdkSession): void {
        if (this.pendingSummary(session).count === 0) return;
        const openIds = [...session.pendingRequests.keys()];
        for (const requestId of openIds) {
            session.pendingRequests.delete(requestId);
            this.emitLiveEvent(session, {
                type: "request.resolved",
                requestId,
                decision: "deny",
            });
        }
        this.announceNoRequests(session);
    }

    /**
     * Idempotent, awaited shutdown of a live SDK session:
     * marks closing (refusing new prompts), revokes `sdk-agent` token,
     * cancels open pending requests, awaits `handle.close()` (escalating to
     * `process-stopper.ts` if needed), and drains `.sdk.jsonl` writes.
     */
    async stopSession(sessionId: string): Promise<void> {
        const session = this.liveSessions.get(sessionId);
        if (!session) {
            this.closingSessionIds.add(sessionId);
            this.revokeAgentToken(sessionId);
            this.startingSessionIds.delete(sessionId);
            this.forgetLaunchLinks(sessionId);
            this.deps.trayStateTracker.clearSession(sessionId);
            try {
                await this.deps.sessionQueue.run(sessionId, async () => {});
            } finally {
                this.closingSessionIds.delete(sessionId);
            }
            return;
        }
        if (session.stopPromise) {
            return session.stopPromise;
        }

        const runStop = async () => {
            this.closingSessionIds.add(sessionId);
            const owner = this.deps.getLiveOrStartingOwner(sessionId);
            // From here on, a queued message that is reserved but not with the driver stays put.
            const sendNotIssued =
                session.inFlightQueueOp !== null &&
                !session.dispatchingPrompt &&
                session.steeringPromptCount === 0;
            this.revokeAgentToken(sessionId);
            session.coalescer.flush();
            this.flushUnpersistedDeltas(session, new Date().toISOString());
            this.cancelPendingRequests(session);
            this.enterClosing(session);

            let terminationError: string | null = null;
            if (session.handle.managesProcessTree) {
                // Driver owns full process-tree capture and teardown; await it directly
                // with a bounded deadline so a stalled OS query never hangs close/shutdown
                // forever, while retaining the session for retry on timeout or failure.
                let closeFailureError: string | null = null;
                const handleClosePromise = session.handle
                    .close()
                    .then(() => "closed" as const)
                    .catch((err: unknown) => {
                        closeFailureError = err instanceof Error ? err.message : String(err);
                        console.error(`[sdk] handle.close() failed for session ${sessionId}:`, err);
                        return "failed" as const;
                    });
                let timer: ReturnType<typeof setTimeout> | undefined;
                try {
                    const closeResult = await Promise.race([
                        handleClosePromise,
                        new Promise<"timeout">((resolve) => {
                            timer = setTimeout(() => resolve("timeout"), this.managedStopTimeoutMs);
                        }),
                    ]);
                    if (closeResult === "timeout") {
                        await session.handle.waitForPendingSignals?.().catch(() => undefined);
                        terminationError = `SDK process-tree teardown timed out after ${this.managedStopTimeoutMs}ms`;
                    } else if (closeResult === "failed") {
                        terminationError = closeFailureError ?? "SDK handle.close() failed";
                    }
                } finally {
                    clearTimeout(timer);
                }
            } else {
                let closeFailureError: string | null = null;
                const handleClosePromise = session.handle
                    .close()
                    .then(() => "closed" as const)
                    .catch((err: unknown) => {
                        closeFailureError = err instanceof Error ? err.message : String(err);
                        console.error(`[sdk] handle.close() failed for session ${sessionId}:`, err);
                        return "failed" as const;
                    });
                let closeResult: "closed" | "failed" | "timeout";
                let timer: ReturnType<typeof setTimeout> | undefined;
                try {
                    closeResult = await Promise.race([
                        handleClosePromise,
                        new Promise<"timeout">((resolve) => {
                            timer = setTimeout(() => resolve("timeout"), this.stopTimeoutMs);
                        }),
                    ]);
                } finally {
                    clearTimeout(timer);
                }

                if (closeResult !== "closed") {
                    const pid = session.childPid ?? session.handle.getPid?.() ?? null;
                    if (pid !== null && pid > 0) {
                        const escalateController = new AbortController();
                        this.activeFallbackEscalateControllers.add(escalateController);

                        let discoveryBarrierResolve: (() => void) | null = null;
                        const discoveryBarrierPromise = new Promise<void>((resolve) => {
                            discoveryBarrierResolve = resolve;
                        });
                        this.pendingFallbackDiscoveryBarriers.add(discoveryBarrierPromise);
                        const releaseDiscoveryBarrier = () => {
                            if (discoveryBarrierResolve) {
                                const resolve = discoveryBarrierResolve;
                                discoveryBarrierResolve = null;
                                this.pendingFallbackDiscoveryBarriers.delete(
                                    discoveryBarrierPromise,
                                );
                                resolve();
                            }
                        };

                        let forceEscalationResolve: (() => void) | null = null;
                        let forceEscalationPromise: Promise<void> | null = null;
                        const ensureForceEscalationBarrier = () => {
                            if (!forceEscalationResolve) {
                                forceEscalationPromise = new Promise<void>((resolve) => {
                                    forceEscalationResolve = resolve;
                                });
                                this.pendingFallbackForceEscalationBarriers.add(
                                    forceEscalationPromise,
                                );
                            }
                        };
                        const releaseForceEscalationBarrier = () => {
                            if (forceEscalationResolve) {
                                const resolve = forceEscalationResolve;
                                forceEscalationResolve = null;
                                if (forceEscalationPromise) {
                                    this.pendingFallbackForceEscalationBarriers.delete(
                                        forceEscalationPromise,
                                    );
                                    forceEscalationPromise = null;
                                }
                                resolve();
                            }
                        };

                        let activeBarrierResolve: (() => void) | null = null;
                        let activeBarrierPromise: Promise<void> | null = null;
                        const releaseActiveBarrier = () => {
                            if (activeBarrierResolve) {
                                const resolve = activeBarrierResolve;
                                activeBarrierResolve = null;
                                if (activeBarrierPromise) {
                                    this.pendingFallbackSignalBarriers.delete(activeBarrierPromise);
                                    activeBarrierPromise = null;
                                }
                                resolve();
                            }
                        };
                        const stopOptions: StopCallOptions = {
                            escalateSignal: escalateController.signal,
                            onSignalStart: (force) => {
                                releaseActiveBarrier();
                                activeBarrierPromise = new Promise<void>((resolve) => {
                                    activeBarrierResolve = resolve;
                                });
                                this.pendingFallbackSignalBarriers.add(activeBarrierPromise);
                                if (force) {
                                    releaseForceEscalationBarrier();
                                } else {
                                    ensureForceEscalationBarrier();
                                }
                                releaseDiscoveryBarrier();
                            },
                            onSignaled: () => {
                                releaseActiveBarrier();
                            },
                        };
                        try {
                            const outcome = await this.stopProcess(
                                pid,
                                session.childStartedAt ?? new Date().toISOString(),
                                stopOptions,
                            );
                            if (outcome.status === "failed") {
                                terminationError = outcome.error;
                            } else if (outcome.status !== "stopped") {
                                if (closeResult === "timeout") {
                                    // Parent exited while handle.close() was still running: wait for
                                    // handle.close() to confirm descendants stopped rather than treating
                                    // fallback "gone" as success.
                                    let graceTimer: ReturnType<typeof setTimeout> | undefined;
                                    try {
                                        const finalClose = await Promise.race([
                                            handleClosePromise,
                                            new Promise<"timeout">((resolve) => {
                                                graceTimer = setTimeout(
                                                    () => resolve("timeout"),
                                                    this.stopTimeoutMs,
                                                );
                                            }),
                                        ]);
                                        if (finalClose === "failed") {
                                            terminationError =
                                                closeFailureError ??
                                                `Failed to close SDK session ${sessionId}`;
                                        } else if (finalClose === "timeout") {
                                            terminationError = `Timed out waiting for SDK session ${sessionId} process tree to stop`;
                                        }
                                    } finally {
                                        clearTimeout(graceTimer);
                                    }
                                } else if (closeFailureError !== null) {
                                    terminationError = closeFailureError;
                                }
                            }
                        } catch (err) {
                            terminationError = err instanceof Error ? err.message : String(err);
                        } finally {
                            this.activeFallbackEscalateControllers.delete(escalateController);
                            releaseDiscoveryBarrier();
                            releaseForceEscalationBarrier();
                            releaseActiveBarrier();
                        }
                    } else {
                        terminationError =
                            closeFailureError ??
                            `Failed to close SDK session ${sessionId} and no child PID is available`;
                    }
                }
            }

            await this.keepCutOffSends(session, owner, sendNotIssued);

            // Flush any final output or turn-completion events emitted during handle.close().
            session.coalescer.flush();
            this.flushUnpersistedDeltas(session, new Date().toISOString());
            this.cancelPendingRequests(session);
            session.closed = true;
            session.drainScheduled = false;

            // Settle any in-flight queue checkpoint writes before the final sessionQueue barrier.
            await session.queueMutationChain.catch(() => undefined);

            // Drain any pending `.sdk.jsonl` writes queued for this session, and what a failed
            // hand-over of an answer adds meanwhile.
            do {
                await this.deps.sessionQueue.run(sessionId, async () => {});
            } while (session.pendingSecretChanges > 0);

            if (terminationError !== null) {
                // Retain the session entry (closed to client mutations, token revoked,
                // pending requests cancelled) while keeping driver event ingestion open so
                // a subsequent teardown retry can persist its terminal tool/turn updates.
                session.error = terminationError;
                session.stopPromise = null;
                this.closingSessionIds.delete(sessionId);
                throw new Error(terminationError);
            }

            session.ingestionClosed = true;
            session.coalescer.dispose();
            this.liveSessions.delete(sessionId);
            this.forgetLaunchLinks(sessionId);
            session.subscribers.clear();
            this.deps.trayStateTracker.clearSession(sessionId);
            this.closingSessionIds.delete(sessionId);
        };

        session.stopPromise = runStop();
        return session.stopPromise;
    }

    /**
     * Called when a driver exits on its own (process exit or stream end).
     * Does NOT block on `sessionQueue` directly (caller schedules ref/log cleanup).
     * When `generation` is provided, ignores stale exits from superseded launches.
     */
    handleNaturalExit(sessionId: string, generation?: string): void {
        const session = this.liveSessions.get(sessionId);
        if (generation !== undefined) {
            if (!session) {
                // Startup exit before registerLiveSession: revoke only if this startup
                // generation owns the current token (never revoking a later retry's token).
                if (this.agentTokenGenerationBySession.get(sessionId) === generation) {
                    this.revokeAgentToken(sessionId);
                    this.forgetLaunchLinks(sessionId);
                }
                return;
            }
            if (session.generation !== generation) {
                return;
            }
        }
        this.revokeAgentToken(sessionId);
        if (!session) {
            this.forgetLaunchLinks(sessionId);
            return;
        }
        if (session.stopPromise || this.closingSessionIds.has(sessionId)) {
            // Teardown via stopSession() is already in progress: keep the session entry,
            // stopPromise, and event ingestion intact until handle.close() and transcript
            // writes finish so concurrent stop calls await teardown and final events persist.
            return;
        }
        if (this.stopping && session.published) {
            // The chat is resumed later: take the way out that keeps its messages.
            void this.stopSession(sessionId).catch((err: unknown) => {
                console.error(`[sdk] Failed to close exited session ${sessionId}:`, err);
            });
            return;
        }
        session.coalescer.flush();
        this.flushUnpersistedDeltas(session, new Date().toISOString());
        this.cancelPendingRequests(session);
        this.clearWakeTimer(session);
        session.closed = true;
        session.ingestionClosed = true;
        session.coalescer.dispose();
        this.forgetLaunchLinks(sessionId);
        session.subscribers.clear();
        if (!session.published) {
            // Keep the unpublished session entry registered so publication rollback's
            // stopSession() still runs handle.close() and child process teardown.
            return;
        }
        this.liveSessions.delete(sessionId);
    }

    hasPendingSignals(): boolean {
        if (
            this.pendingFallbackDiscoveryBarriers.size > 0 ||
            this.pendingFallbackForceEscalationBarriers.size > 0 ||
            this.pendingFallbackSignalBarriers.size > 0
        ) {
            return true;
        }
        for (const driver of this.drivers.values()) {
            if (driver.hasPendingSignals?.()) {
                return true;
            }
        }
        for (const session of this.liveSessions.values()) {
            if (session.handle.hasPendingSignals?.()) {
                return true;
            }
        }
        return false;
    }

    /**
     * The chat is stopping and the driver never confirmed these messages: keep them in the
     * queue, on hold and `uncertain`, so they are neither lost nor sent twice. With
     * `sendNotIssued`, a queued message was marked `uncertain` on disk for a send that never
     * began; saving the queue again takes that back.
     */
    private async keepCutOffSends(
        session: LiveSdkSession,
        owner: SessionOwnerRef | null,
        sendNotIssued: boolean,
    ): Promise<void> {
        const sends = [...session.directSends];
        if (sends.length === 0 && !sendNotIssued) return;
        for (const send of sends) {
            send.takenByStop = true;
        }
        session.directSends.clear();
        const entriesAt = (position: DirectSend["position"]) =>
            sends.filter((send) => send.position === position).map((send) => send.entry);
        const save = () =>
            this.commitQueueChange(
                session,
                (cur) => ({
                    queuedPrompts: [
                        ...entriesAt("first"),
                        ...cur.queuedPrompts,
                        ...entriesAt("last"),
                    ],
                    queueHeld: sends.length > 0 || cur.queueHeld,
                }),
                {
                    bypassAdmissionCap: true,
                    wantsHold: sends.length > 0,
                    setDispatchingQueuePromptId: null,
                    lastKnownOwner: owner,
                },
            );
        // Tried twice here, not in the background: the senders must hear how it ended.
        const isKept = await save()
            .catch(save)
            .then(
                () => true,
                (err: unknown) => {
                    console.error(
                        `[sdk] Failed to save the queue of ${session.sessionId} while closing it:`,
                        err,
                    );
                    return false;
                },
            );
        for (const send of sends) send.cutOff(isKept);
    }

    async stopAllSessions(budgetMs?: number): Promise<void> {
        this.beginStopping();
        const effectiveBudgetMs =
            budgetMs ?? Math.min(8_000, Math.max(this.managedStopTimeoutMs * 2, 100));
        const deadline = Date.now() + Math.max(0, effectiveBudgetMs);
        let attempted = false;
        for (;;) {
            const remainingMs = deadline - Date.now();
            if (attempted && remainingMs <= 0) break;
            const ids = [
                ...new Set([
                    ...this.startingSessionIds,
                    ...this.liveSessions.keys(),
                    ...this.closingSessionIds,
                ]),
            ];
            if (ids.length === 0) break;
            attempted = true;
            const batchPromise = Promise.allSettled(ids.map((id) => this.stopSession(id)));
            let timer: ReturnType<typeof setTimeout> | undefined;
            const raced = await Promise.race([
                batchPromise,
                new Promise<"timeout">((resolve) => {
                    timer = setTimeout(() => resolve("timeout"), Math.max(0, remainingMs));
                }),
            ]).finally(() => {
                clearTimeout(timer);
            });
            if (raced === "timeout") {
                void batchPromise.catch(() => undefined);
                // Reserve discovery and termination signaling (including SIGKILL escalation
                // for processes ignoring SIGTERM) across captured descendants before returning
                // to shutdown/restart, applying the budget to exit verification.
                for (const controller of this.activeFallbackEscalateControllers) {
                    controller.abort();
                }
                const signalWaits: Array<Promise<void>> = [];
                if (
                    this.pendingFallbackDiscoveryBarriers.size > 0 ||
                    this.pendingFallbackForceEscalationBarriers.size > 0 ||
                    this.pendingFallbackSignalBarriers.size > 0
                ) {
                    signalWaits.push(
                        (async () => {
                            if (this.pendingFallbackDiscoveryBarriers.size > 0) {
                                let discoveryTimer: ReturnType<typeof setTimeout> | undefined;
                                await Promise.race([
                                    Promise.allSettled([...this.pendingFallbackDiscoveryBarriers]),
                                    new Promise<void>((resolve) => {
                                        discoveryTimer = setTimeout(
                                            resolve,
                                            this.managedStopTimeoutMs,
                                        );
                                    }),
                                ]).finally(() => {
                                    clearTimeout(discoveryTimer);
                                });
                            }
                            if (this.pendingFallbackForceEscalationBarriers.size > 0) {
                                let escalationTimer: ReturnType<typeof setTimeout> | undefined;
                                await Promise.race([
                                    Promise.allSettled([
                                        ...this.pendingFallbackForceEscalationBarriers,
                                    ]),
                                    new Promise<void>((resolve) => {
                                        escalationTimer = setTimeout(
                                            resolve,
                                            this.managedStopTimeoutMs,
                                        );
                                    }),
                                ]).finally(() => {
                                    clearTimeout(escalationTimer);
                                });
                            }
                            if (this.pendingFallbackSignalBarriers.size > 0) {
                                await Promise.allSettled([...this.pendingFallbackSignalBarriers]);
                            }
                        })(),
                    );
                }
                for (const id of ids) {
                    const wait = this.liveSessions.get(id)?.handle.waitForPendingSignals?.();
                    if (wait) signalWaits.push(wait);
                }
                if (signalWaits.length > 0) {
                    await Promise.allSettled(signalWaits);
                }
                break;
            }
            const anyFailed = raced.some((r) => r.status === "rejected");
            if (!anyFailed || this.liveSessions.size === 0 || Date.now() >= deadline) {
                break;
            }
            const sleepMs = Math.min(100, Math.max(0, deadline - Date.now()));
            if (sleepMs <= 0) break;
            await Bun.sleep(sleepMs);
        }
    }
}
