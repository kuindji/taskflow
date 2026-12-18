import { randomBytes, randomUUID, timingSafeEqual } from "crypto";
import {
    MSG,
    SDK_TRANSCRIPT_GENERATION,
    pendingKindOf,
    summarizePendingKind,
    type SdkAgentType,
    type SdkFileSearchMatch,
    type SdkItemDeltaField,
    type SdkPendingAttentionKind,
    type SdkPendingRequest,
    type SdkSessionConfig,
    type SdkSessionHistoryPageResponse,
    type SdkSessionItemDetailResponse,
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
    type SessionOwnerRef,
    type SessionStatus,
    type WsEvent,
} from "@taskflow/shared";
import type { ClientContext, WsPrincipal } from "../../ws/router";
import type { SendToClientOptions } from "../../ws/server";
import type { TaskStore } from "../task-store";
import type { TrayStateTracker } from "../tray-state-tracker";
import type { KeyedQueue } from "../keyed-queue";
import type { MintPrincipal } from "../media/media-access";
import { ownerIdOf } from "../session-owner";
import { createProcessStopper, type StopCallOptions, type StopProcess } from "../process-stopper";
import { MAX_DELTA_CHUNK_BYTES, splitUtf8Chunks, TextDeltaCoalescer } from "./delta-coalescer";
import { parseStructuredSearchOutputText } from "./acp-protocol";
import type {
    SdkDriverHandle,
    SdkPromptImage,
    SdkSessionDriver,
    SdkTranscriptLoader,
    SdkTranscriptSource,
} from "./types";

export const SDK_MAX_FIELD_BYTES = 64 * 1024;
export const SDK_MAX_LIVE_EVENT_BYTES = 256 * 1024;
export const SDK_MAX_SNAPSHOT_BYTES = 1024 * 1024;
export const SDK_DEFAULT_ITEM_DETAIL_LIMIT = 128 * 1024;
export const SDK_MAX_RING_EVENTS = 128;
export const SDK_MAX_RING_BYTES = 512 * 1024;
const PERSIST_DELTA_CHECKPOINT_BYTES = 4096;
/** Room left in a 1 MiB snapshot/page for the WS response envelope around it. */
const SDK_FRAME_ENVELOPE_RESERVE_BYTES = 4096;
const SDK_DEFAULT_HISTORY_PAGE_BYTES = 512 * 1024;
const SDK_TRANSCRIPT_CACHE_MAX_ENTRIES = 2;
const SDK_TRANSCRIPT_CACHE_TTL_MS = 30_000;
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
    fileSearchFullOutputByItemId: Map<string, string>;
    fileSearchAwaitingAppendNewline: Set<string>;
    unpersistedDeltas: Map<string, PendingPersistDelta>;
    pendingRequests: Map<string, SdkPendingRequest>;
    usage?: SdkUsageTotals;
    config?: SdkSessionConfig;
    error?: string;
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
    /**
     * A finished turn or an error nobody has viewed yet, under an id unique across
     * generations; a client's `SDK_SESSION_VISIT` for this id marks it seen.
     */
    unseenOutcomeId: string | null;
    /** The last status published to all clients, so unchanged statuses aren't re-sent. */
    lastPublished: PublishedSdkStatus | undefined;
}

interface PublishedSdkStatus {
    status: SessionStatus | null;
    outcome: string | null;
}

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
    stopProcess?: StopProcess;
    coalesceWindowMs?: number;
    stopTimeoutMs?: number;
    managedStopTimeoutMs?: number;
    drivers?: Iterable<SdkSessionDriver>;
    /** Claims pending image uploads for a prompt (the attachment store's `claim`). */
    claimAttachments?: (sessionId: string, ids: string[]) => Promise<SdkPromptImage[]>;
}

interface PersistedSdkRecord {
    v: 1;
    timestamp: string;
    event: SdkStreamEvent;
    replaceFileSearchOutput?: boolean;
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
        fileSearchFullOutputByItemId: new Map(),
        fileSearchAwaitingAppendNewline: new Set(),
        unpersistedDeltas: new Map(),
        pendingRequests: new Map(),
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

/** Older items ending before `endIdx`, newest-first filled up to `budget` bytes. */
function buildHistoryPage(
    state: SdkSessionState,
    endIdx: number,
    budget: number,
): SdkSessionHistoryPageResponse {
    const end = Math.min(state.items.length, endIdx);
    const pageReversed: SdkTurnItem[] = [];
    let usedBytes = 0;
    let startIdx = end;
    for (let i = end - 1; i >= 0; i -= 1) {
        const budgeted = fitItemToBudget(
            state.items[i],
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

    listLiveSessionIds(): string[] {
        return [...this.liveSessions.keys()];
    }

    /**
     * The session's status for dots and the tray. Open requests are `attention` (clients show
     * them as input); an outcome is `attention` only until someone views the session.
     */
    getGlobalSessionStatus(sessionId: string): SessionStatus | null {
        const session = this.liveSessions.get(sessionId);
        if (!session) return "initializing";
        if (session.pendingRequests.size > 0) return "attention";
        if (session.activeTurnId !== null || session.status === "working") {
            return "working";
        }
        if (session.unseenOutcomeId !== null) return "attention";
        if (session.turns.length === 0 && session.status !== "error") return "initializing";
        return null;
    }

    getUnseenOutcomeId(sessionId: string): string | null {
        return this.liveSessions.get(sessionId)?.unseenOutcomeId ?? null;
    }

    // --- Launch tracking & scoped sdk-agent tokens ---

    beginSessionLaunch(sessionId: string, opts?: { mobileSessionId?: string }): void {
        this.startingSessionIds.add(sessionId);
        if (opts?.mobileSessionId) {
            this.recordAssociatedMobileSession(sessionId, opts.mobileSessionId);
        }
    }

    endSessionLaunch(sessionId: string, opts?: { cleanupToken?: boolean }): void {
        this.startingSessionIds.delete(sessionId);
        if (opts?.cleanupToken && !this.liveSessions.has(sessionId)) {
            this.revokeAgentToken(sessionId);
            this.associatedMobileSessionIds.delete(sessionId);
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
     * Revoke the scoped `sdk-agent` token without removing a live session that may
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
            unseenOutcomeId: null,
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
            },
        };
    }

    private hydrateFromPersistedLines(session: SdkSessionState, lines: string[]): string[] {
        const appendedFileSearchIds = new Set<string>();
        for (const line of lines) {
            try {
                const parsed = JSON.parse(line) as Partial<PersistedSdkRecord> & {
                    event?: SdkStreamEvent;
                };
                if (!parsed.event || typeof parsed.event.type !== "string") continue;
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
        const abandonedPlanRequestTurnIds = new Set<string>();
        for (const req of session.pendingRequests.values()) {
            if (
                (req.kind === "approval" && req.requestKind === "plan") ||
                (session.agentType === "kimi" && req.kind === "user_input")
            ) {
                abandonedPlanRequestTurnIds.add(req.turnId);
            }
        }
        for (const item of session.items) {
            if ("streaming" in item && item.streaming) {
                item.streaming = false;
            }
            if (isAcpSession && "status" in item && item.status === "running") {
                item.status = "failed";
            }
            if (
                isAcpSession &&
                item.kind === "proposed_plan" &&
                item.status === "proposed" &&
                (abandonedPlanRequestTurnIds.has(item.turnId) ||
                    (session.agentType === "kimi" &&
                        turnStatusById.get(item.turnId) !== "completed"))
            ) {
                item.status = "rejected";
            }
        }
        session.activeTurnId = null;
        session.pendingRequests.clear();
        session.status = "idle";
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

        if (event.type === "item.delta") {
            const isNewItem = !session.itemsById.has(event.itemId);
            this.applyDeltaToState(session, event, timestamp);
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
        this.applyEventToState(session, effectiveEvent, timestamp, false);
        this.trackOutcome(session, effectiveEvent);
        this.enqueuePersistRecord(session, effectiveEvent, timestamp);
        this.emitLiveEvent(session, effectiveEvent, timestamp);
        this.updateStatusAndPendingBroadcasts(session, effectiveEvent);
    }

    /**
     * When a resumed driver reconciles a previously-hydrated tool/command item
     * by ID alone (`command === ""`), merge into the stored record without
     * overwriting its kind, command, toolName, or turn metadata.
     */
    private normalizeUpsertEvent(
        session: SdkSessionState,
        event: SdkStreamEvent,
    ): SdkStreamEvent | null {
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
                    session.usage = event.usage;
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
                const existingIdx = session.items.findIndex((i) => i.id === copy.id);
                if (existingIdx >= 0) {
                    session.items[existingIdx] = copy;
                } else {
                    session.items.push(copy);
                }
                session.itemsById.set(copy.id, copy);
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

    private updateStatusAndPendingBroadcasts(session: LiveSdkSession, event: SdkStreamEvent): void {
        const { sessionId } = session;
        // A closing session's requests were cancelled; teardown already cleared its status.
        if (session.closed || this.closingSessionIds.has(sessionId)) return;
        if (event.type === "request.opened") {
            this.deps.broadcast({
                type: MSG.SDK_PENDING_REQUESTS_CHANGED,
                payload: {
                    sessionId,
                    count: session.pendingRequests.size,
                    kind: this.oldestPendingKind(session),
                    openedKind: pendingKindOf(event.request),
                    openedRequestId: event.request.requestId,
                },
            });
        } else if (event.type === "request.resolved") {
            this.deps.broadcast({
                type: MSG.SDK_PENDING_REQUESTS_CHANGED,
                payload: {
                    sessionId,
                    count: session.pendingRequests.size,
                    kind: this.oldestPendingKind(session),
                },
            });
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
            session.unseenOutcomeId = null;
        } else if (event.type === "turn.completed") {
            // A user stop is not news; t3code doesn't flag interrupted runs either.
            if (event.status !== "interrupted") session.unseenOutcomeId = randomUUID();
        } else if (
            event.type === "session.status" &&
            (event.status === "error" || event.status === "attention")
        ) {
            session.unseenOutcomeId = randomUUID();
        }
    }

    private currentStatus(session: LiveSdkSession): PublishedSdkStatus {
        return {
            status: this.getGlobalSessionStatus(session.sessionId),
            outcome: session.unseenOutcomeId,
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
                outcome: current.outcome,
            },
        };
    }

    private pendingSummaryEvent(session: LiveSdkSession): WsEvent {
        return {
            type: MSG.SDK_PENDING_REQUESTS_CHANGED,
            payload: {
                sessionId: session.sessionId,
                count: session.pendingRequests.size,
                kind: this.oldestPendingKind(session),
            },
        };
    }

    private setTrayStatus(sessionId: string, status: SessionStatus | null): void {
        this.deps.trayStateTracker.setExactSessionStatus(
            sessionId,
            status === "initializing" ? null : status,
        );
    }

    /** Broadcasts the status when it (or its unseen outcome) changed since the last one. */
    private publishStatus(session: LiveSdkSession): void {
        if (!this.canPublishStatus(session)) return;
        const current = this.currentStatus(session);
        const last = session.lastPublished;
        if (last && last.status === current.status && last.outcome === current.outcome) return;
        session.lastPublished = current;
        this.setTrayStatus(session.sessionId, current.status);
        this.deps.broadcast(this.statusEvent(session, current));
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
            session.lastPublished = current;
            this.setTrayStatus(sessionId, current.status);
            this.deps.broadcast(this.statusEvent(session, current));
            this.deps.broadcast(this.pendingSummaryEvent(session));
            return;
        }
        this.deps.sendToClient(target.clientId, this.statusEvent(session, current));
        this.deps.sendToClient(target.clientId, this.pendingSummaryEvent(session));
    }

    /** Teardown has begun: nothing is unseen or answerable any more. */
    private enterClosing(session: LiveSdkSession): void {
        session.unseenOutcomeId = null;
        this.deps.trayStateTracker.setExactSessionStatus(session.sessionId, null);
        if (!session.published) return;
        const last = session.lastPublished;
        if (last && last.status === null && last.outcome === null) return;
        const cleared: PublishedSdkStatus = { status: null, outcome: null };
        session.lastPublished = cleared;
        this.deps.broadcast(this.statusEvent(session, cleared));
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
        if (session.unseenOutcomeId === outcome) {
            session.unseenOutcomeId = null;
            this.publishStatus(session);
        }
        this.publishCurrentStatus(sessionId, { clientId: ctx.clientId });
        return { ok: true };
    }

    // --- Mobile eligibility helpers ---

    private isMobileOwnerEligibleSync(sessionId: string): boolean {
        const owner = this.deps.getLiveOrStartingOwner(sessionId);
        if (!owner || owner.master) return false;
        if (this.deps.isSessionMobileEligibleSync) {
            return this.deps.isSessionMobileEligibleSync(sessionId);
        }
        return Boolean(owner.taskId || owner.projectId);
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
            // so a revocation or move to master while awaiting cannot leak transcript data.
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
            throw new Error("Mobile session has been revoked");
        }
        if (!this.isMobileOwnerEligibleSync(sessionId)) {
            throw new Error("Session is not accessible from mobile");
        }
    }

    private assertAndBindMobileMutationSync(sessionId: string, callerCtx?: ClientContext): void {
        this.assertMobileMutationSync(sessionId, callerCtx);
        if (callerCtx?.principal === "mobile" && callerCtx.mobileSessionId) {
            this.recordAssociatedMobileSession(sessionId, callerCtx.mobileSessionId);
        }
    }

    /**
     * Called by `moveSession` once the new owner is committed. Immediately
     * unsubscribes every mobile client if the new owner is `master` or otherwise
     * ineligible for mobile.
     */
    onSessionOwnerChanged(sessionId: string, newOwner: SessionOwnerRef): void {
        const session = this.liveSessions.get(sessionId);
        if (!session) return;
        if (newOwner.master || !this.isMobileOwnerEligibleSync(sessionId)) {
            for (const [clientId, subscriber] of [...session.subscribers.entries()]) {
                if (subscriber.principal === "mobile") {
                    session.subscribers.delete(clientId);
                }
            }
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
                    };
                }
            }

            return {
                kind: "snapshot",
                snapshot: this.buildSnapshot(session, session, session.handle.imageInput === true),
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

    private buildSnapshot(
        session: SdkSessionState,
        cursor: { generation: string; lastSequence: number },
        imageInput = false,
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
        const baseSnapshot: SdkSessionSnapshot = {
            sessionId: session.sessionId,
            generation: cursor.generation,
            lastSequence: cursor.lastSequence,
            status: session.status,
            activeTurnId: session.activeTurnId,
            turns: turnsReversed,
            items: [],
            pendingRequests,
            hasMoreHistory: true,
            historyCursor: String(session.items.length),
            ...(session.usage ? { usage: { ...session.usage } } : {}),
            ...(budgetedConfig ? { config: budgetedConfig } : {}),
            ...(session.error ? { error: truncateUtf8(session.error, 4096).value } : {}),
            ...(imageInput ? { imageInput: true } : {}),
        };

        const baseBytes = jsonByteLength(baseSnapshot);
        const remainingBudget = Math.max(
            1024,
            SDK_MAX_SNAPSHOT_BYTES - baseBytes - SDK_FRAME_ENVELOPE_RESERVE_BYTES,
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
                session.items[i],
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
    ): Promise<SdkSessionHistoryPageResponse> {
        // Payloads are untyped JSON at runtime; reject anything but a digit string.
        const rawCursor: unknown = cursor;
        if (typeof rawCursor !== "string" || !/^\d+$/.test(rawCursor)) {
            throw new Error(`Invalid history cursor: ${JSON.stringify(rawCursor)}`);
        }
        const requested =
            typeof limitBytes === "number" && Number.isFinite(limitBytes) && limitBytes > 0
                ? limitBytes
                : SDK_DEFAULT_HISTORY_PAGE_BYTES;
        const budget = Math.min(
            Math.max(1024, requested),
            SDK_MAX_SNAPSHOT_BYTES - SDK_FRAME_ENVELOPE_RESERVE_BYTES,
        );
        const endIdx = Number.parseInt(cursor, 10);
        return this.readLiveOrTranscript(sessionId, callerCtx, (state) =>
            buildHistoryPage(state, endIdx, budget),
        );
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

    getPendingRequestCounts(principal: WsPrincipal = "local"): Record<string, number> {
        const counts: Record<string, number> = {};
        for (const [sessionId, session] of this.liveSessions) {
            if (!session.published || session.closed || this.closingSessionIds.has(sessionId)) {
                continue;
            }
            if (session.pendingRequests.size === 0) continue;
            if (principal === "mobile" && !this.isMobileOwnerEligibleSync(sessionId)) continue;
            counts[sessionId] = session.pendingRequests.size;
        }
        return counts;
    }

    getPendingRequestKinds(
        principal: WsPrincipal = "local",
    ): Record<string, SdkPendingAttentionKind> {
        const kinds: Record<string, SdkPendingAttentionKind> = {};
        for (const [sessionId, session] of this.liveSessions) {
            if (!session.published || session.closed || this.closingSessionIds.has(sessionId)) {
                continue;
            }
            const kind = this.oldestPendingKind(session);
            if (!kind) continue;
            if (principal === "mobile" && !this.isMobileOwnerEligibleSync(sessionId)) continue;
            kinds[sessionId] = kind;
        }
        return kinds;
    }

    /** `undefined` (so absent on the wire) when nothing is pending. */
    private oldestPendingKind(session: LiveSdkSession): SdkPendingAttentionKind | undefined {
        return summarizePendingKind(session.pendingRequests.values()) ?? undefined;
    }

    getGlobalSessionStatuses(principal: WsPrincipal = "local"): Record<string, SessionStatus> {
        const statuses: Record<string, SessionStatus> = {};
        for (const [sessionId, session] of this.liveSessions) {
            if (!session.published || session.closed || this.closingSessionIds.has(sessionId)) {
                continue;
            }
            if (principal === "mobile" && !this.isMobileOwnerEligibleSync(sessionId)) continue;
            const status = this.getGlobalSessionStatus(sessionId);
            if (status !== null) statuses[sessionId] = status;
        }
        return statuses;
    }

    /** Sessions with an unseen outcome, by outcome id (same filtering as the statuses). */
    getUnseenOutcomes(principal: WsPrincipal = "local"): Record<string, string> {
        const outcomes: Record<string, string> = {};
        for (const [sessionId, session] of this.liveSessions) {
            if (!session.published || session.closed || this.closingSessionIds.has(sessionId)) {
                continue;
            }
            if (session.unseenOutcomeId === null) continue;
            if (principal === "mobile" && !this.isMobileOwnerEligibleSync(sessionId)) continue;
            outcomes[sessionId] = session.unseenOutcomeId;
        }
        return outcomes;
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

    async sendPrompt(
        sessionId: string,
        text: string,
        callerCtx?: ClientContext,
        opts?: { skipAsyncEligibilityCheck?: boolean; attachments?: string[] },
    ): Promise<void> {
        const attachmentIds = opts?.attachments ?? [];
        if (text.trim().length === 0 && attachmentIds.length === 0) {
            throw new Error("Prompt is empty");
        }
        const session = this.requireMutableSession(sessionId);
        if (attachmentIds.length > 0 && session.handle.imageInput !== true) {
            throw new Error("This agent can't take images");
        }
        if (callerCtx?.principal === "mobile" && !opts?.skipAsyncEligibilityCheck) {
            await this.assertMobileReadEligible(sessionId, callerCtx);
        }
        let images: SdkPromptImage[] | undefined;
        if (attachmentIds.length > 0) {
            const claim = this.deps.claimAttachments;
            if (!claim) throw new Error("Image attachments are not available");
            images = await claim(sessionId, attachmentIds);
        }
        // Synchronous critical section right before invoking the driver.
        const current = this.requireMutableSession(sessionId);
        if (current !== session) {
            throw new Error(`SDK session restarted: ${sessionId}`);
        }
        this.assertAndBindMobileMutationSync(sessionId, callerCtx);
        await session.handle.sendPrompt(text, images);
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
        opts?: { force?: boolean },
        callerCtx?: ClientContext,
    ): Promise<void> {
        const session = this.requireMutableSession(sessionId);
        if (callerCtx?.principal === "mobile") {
            await this.assertMobileReadEligible(sessionId, callerCtx);
        }
        this.assertAndBindMobileMutationSync(sessionId, callerCtx);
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
                            timer = setTimeout(() => resolve("timeout"), this.managedStopTimeoutMs);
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
        const session = this.requireMutableSession(sessionId);
        if (callerCtx?.principal === "mobile") {
            await this.assertMobileReadEligible(sessionId, callerCtx);
        }
        // Synchronous critical section right before invoking the driver.
        this.requireMutableSession(sessionId);
        this.assertAndBindMobileMutationSync(sessionId, callerCtx);
        const pending = session.pendingRequests.get(payload.requestId);
        if (!pending) {
            throw new Error(`Pending request not found: ${payload.requestId}`);
        }
        if (pending.kind === "approval" && payload.decision !== "deny") {
            const budgeted = fitPendingRequestToBudget(pending, SDK_MAX_LIVE_EVENT_BYTES);
            if (budgeted.kind === "approval" && budgeted.detailTruncated) {
                throw new Error(
                    "Cannot approve a request whose details exceeded the display budget",
                );
            }
        }
        await session.handle.respondRequest(payload);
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
    }

    // --- Shutdown & teardown ---

    markClosing(sessionId: string): void {
        this.closingSessionIds.add(sessionId);
        this.revokeAgentToken(sessionId);
        const session = this.liveSessions.get(sessionId);
        if (session) {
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

    private cancelPendingRequests(session: LiveSdkSession): void {
        if (session.pendingRequests.size === 0) return;
        const openIds = [...session.pendingRequests.keys()];
        for (const requestId of openIds) {
            session.pendingRequests.delete(requestId);
            this.emitLiveEvent(session, {
                type: "request.resolved",
                requestId,
                decision: "deny",
            });
        }
        this.deps.broadcast({
            type: MSG.SDK_PENDING_REQUESTS_CHANGED,
            payload: { sessionId: session.sessionId, count: 0 },
        });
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
            this.associatedMobileSessionIds.delete(sessionId);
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

            // Flush any final output or turn-completion events emitted during handle.close().
            session.coalescer.flush();
            this.flushUnpersistedDeltas(session, new Date().toISOString());
            this.cancelPendingRequests(session);
            session.closed = true;

            // Drain any pending `.sdk.jsonl` writes queued for this session.
            await this.deps.sessionQueue.run(sessionId, async () => {});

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
            this.associatedMobileSessionIds.delete(sessionId);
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
                    this.associatedMobileSessionIds.delete(sessionId);
                }
                return;
            }
            if (session.generation !== generation) {
                return;
            }
        }
        this.revokeAgentToken(sessionId);
        if (!session) {
            this.associatedMobileSessionIds.delete(sessionId);
            return;
        }
        if (session.stopPromise || this.closingSessionIds.has(sessionId)) {
            // Teardown via stopSession() is already in progress: keep the session entry,
            // stopPromise, and event ingestion intact until handle.close() and transcript
            // writes finish so concurrent stop calls await teardown and final events persist.
            return;
        }
        session.coalescer.flush();
        this.flushUnpersistedDeltas(session, new Date().toISOString());
        this.cancelPendingRequests(session);
        session.closed = true;
        session.ingestionClosed = true;
        session.coalescer.dispose();
        this.associatedMobileSessionIds.delete(sessionId);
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

    async stopAllSessions(budgetMs?: number): Promise<void> {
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
