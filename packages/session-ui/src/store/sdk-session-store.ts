import { create } from "zustand";
import {
    MSG,
    SDK_TRANSCRIPT_GENERATION,
    type ChatDraftSource,
    type SdkAgentType,
    type SdkCommand,
    type SdkImageAttachment,
    type SdkItemDeltaField,
    type SdkPendingRequest,
    type SdkPromptFollowUpMode,
    type SdkQueuedPrompt,
    type SdkSecretRequestItem,
    type SdkSessionAnswerSecretPayload,
    type SdkSessionCommandsPayload,
    type SdkSessionCommandsResponse,
    type SdkSessionConfig,
    type SdkSessionHistoryPagePayload,
    type SdkSessionHistoryPageResponse,
    type SdkSessionInterruptPayload,
    type SdkSessionItemDetailPayload,
    type SdkSessionItemDetailResponse,
    type SdkSessionPromptPayload,
    type SdkSessionPromptResponse,
    type SdkSessionQueueChangedEvent,
    type SdkSessionQueueEditPayload,
    type SdkSessionQueueEditResponse,
    type SdkSessionQueuePromotePayload,
    type SdkSessionQueueRemovePayload,
    type SdkSessionQueueReorderPayload,
    type SdkSessionQueueResumePayload,
    type SdkSessionQueueState,
    type SdkSessionRespondRequestPayload,
    type SdkSessionResyncEvent,
    type SdkSessionSetConfigPayload,
    type SdkSessionSnapshot,
    type SdkSessionSubscribePayload,
    type SdkSessionSubscribeResponse,
    type SdkSessionTranscriptPayload,
    type SdkSessionTranscriptResponse,
    type SdkSessionUnsubscribePayload,
    type SdkStreamEnvelope,
    type SdkStreamEvent,
    type SdkTurnItem,
    type SdkTurnStatus,
    type WsEvent,
    isOpenSecretRequest,
    pickSdkContextUsage,
} from "@taskflow/shared";
import type { SdkSessionMeta, SdkTransport } from "../types";
import type { DraftSyncRecord } from "./draft-merge";

export const SDK_ITEM_DETAIL_CHUNK_LIMIT = 128 * 1024;

export type SdkConnectionState = "loading" | "ready" | "error";

export interface SdkOptimisticQueuedPreview {
    id: string;
    name: string;
    previewUrl: string;
}

export interface SdkOptimisticQueuedPrompt {
    clientMessageId: string;
    text: string;
    previewImages?: SdkOptimisticQueuedPreview[];
    createdAt: string;
    ackRevision?: number;
}

/** What is needed to find a message again whose answer was lost. */
export interface SdkSentMessage {
    text: string;
    /** The stored images sent with it. */
    imageIds: string[];
    /** All the images the message then has, as the backend knows them. */
    attachmentIds: string[];
    /** The chat's last item when it was sent. */
    afterItemId: string | null;
}

export interface SdkQueuedEditDraft {
    promptId: string;
    promptRevision: number;
    editRevision: number;
    text: string;
    existingAttachments: SdkImageAttachment[];
    originalText: string;
    originalAttachmentIds: string[];
    /** The last save: still open, or its answer was lost. */
    saved?: SdkSentMessage & { open: boolean };
    /** Loaded from storage and not yet compared with the chat's queue. */
    restored?: boolean;
}

/** The last message sent from the chat's draft, until the backend confirmed it. */
export interface SdkSubmittedDraft extends SdkSentMessage {
    clientMessageId: string;
    /** `unknown`: the connection broke or the app closed before the answer. */
    answer: "open" | "failed" | "unknown";
    /** Paths of files added since. While the answer is open, the draft doesn't have them yet. */
    laterPaths?: string;
}

function joinWords(...words: Array<string | undefined>): string {
    return words.flatMap((word) => word?.trim() || []).join(" ");
}

/** What a draft that still has the sent text keeps for the next message; null when it was edited. */
export function draftAfterSent(draft: string, sent: SdkSubmittedDraft): string | null {
    if (draft.trim() === sent.text) return "";
    const { laterPaths } = sent;
    return laterPaths && draft.trim() === joinWords(sent.text, laterPaths)
        ? `${laterPaths} `
        : null;
}

/**
 * What a draft keeps once `sent` went out, for text typed meanwhile: locking the input would close
 * the keyboard. Null when the draft no longer starts with what was sent.
 */
export function draftTypedSince(draft: string, sent: string): string | null {
    return sent !== "" && draft.startsWith(sent) ? draft.slice(sent.length).trimStart() : null;
}

/** What stays of a draft once its message turned out to have arrived. */
export function textAfterArrival(draft: string, sent: SdkSubmittedDraft): string {
    // The apps trim what they send, but not the draft.
    return draftAfterSent(draft, sent) ?? draftTypedSince(draft.trimStart(), sent.text) ?? draft;
}

/** How sending a message or saving an edit ended. */
export type SdkSubmitOutcome = "taken" | "failed" | "unknown";

/** What a chat's composer holds, as it is kept while the chat itself isn't in memory. */
export interface SdkStoredDrafts {
    drafts: Record<string, string>;
    queuedEdits: Record<string, SdkStoredQueuedEdit>;
    submitted: Record<string, SdkSubmittedDraft>;
    syncs?: Record<string, DraftSyncRecord>;
}

type SdkStoredQueuedEdit = Omit<SdkQueuedEditDraft, "editRevision" | "restored">;

export interface SdkSendPromptOptions {
    mode?: SdkPromptFollowUpMode;
    sessionKey?: string;
    clientMessageId?: string;
    previewImages?: SdkOptimisticQueuedPreview[];
}

export interface SdkSessionState {
    backendId: string;
    sessionId: string;
    connectionState: SdkConnectionState;
    /**
     * True while a (re)subscribe is fetching its snapshot or delta: a `ready` transcript on
     * screen may still be the one from before, so it doesn't yet show the latest turn.
     */
    syncing?: boolean;
    error?: string;
    generation: string | null;
    snapshotEpoch: number;
    lastSequence: number;
    hasMoreHistory: boolean;
    historyCursor?: string;
    loadingHistory: boolean;
    /** The last older page asked for couldn't be read. */
    historyFailed?: boolean;
    snapshotMeta: SdkSessionMeta;
    itemOrder: string[];
    itemsById: Record<string, SdkTurnItem>;
    itemDetailLoading: Record<string, boolean>;
    fileSearchFullOutputByItemId: Record<string, string>;
    fileSearchStreamOutputByItemId: Record<string, string>;
    pendingRequests: SdkPendingRequest[];
    /** An agent's requests for a key that need the owner, oldest first. They never block sending. */
    openSecretRequests: SdkSecretRequestItem[];
    queuedPrompts: SdkQueuedPrompt[];
    queueHeld: boolean;
    queueRevision: number;
    optimisticQueuedPrompts: SdkOptimisticQueuedPrompt[];
}

export interface SdkCommandsState {
    status: "loading" | "ready" | "failed";
    /** While loading, the list from before; empty once a load failed. */
    commands: SdkCommand[];
}

export interface SdkSubscribeOptions {
    agentType?: SdkAgentType;
    /**
     * Default true: the store resyncs the session when the transport reconnects. False when the
     * caller subscribes again on reconnect itself, so the backend isn't asked twice.
     */
    resyncOnReconnect?: boolean;
}

export interface SdkSessionStoreState {
    sessions: Record<string, SdkSessionState>;
    draftsBySession: Record<string, string>;
    draftRevisionsBySession: Record<string, number>;
    queuedEditsBySession: Record<string, SdkQueuedEditDraft>;
    submittedBySession: Record<string, SdkSubmittedDraft>;
    /** What this device knows of the draft the backend keeps for each chat. */
    draftSyncBySession: Record<string, DraftSyncRecord>;
    /** ISO time of the last edit of each unsent answer the backend lists. */
    unsentSinceBySession: Record<string, string>;
    /** What each session's agent can run, once its `/` menu has been opened. */
    commandsBySession: Record<string, SdkCommandsState>;
    setDraft: (key: string, text: string) => void;
    /** The text from another device; not an edit. */
    applyRemoteDraft: (key: string, text: string, record: DraftSyncRecord) => void;
    setDraftSync: (key: string, record: DraftSyncRecord) => void;
    setUnsentSince: (key: string, since: string | null) => void;
    /** Adds file paths to the draft; those that come while it is being sent once that has ended. */
    addPathsToDraft: (key: string, paths: string) => void;
    /** Answers with the id to send the message with. */
    beginSubmit: (key: string, sent: Omit<SdkSentMessage, "afterItemId">) => string;
    endSubmit: (key: string, clientMessageId: string, outcome: SdkSubmitOutcome) => void;
    beginEditSave: (key: string, sent: Omit<SdkSentMessage, "afterItemId">) => void;
    endEditSave: (key: string, promptId: string, outcome: SdkSubmitOutcome) => void;
    clearDraftIfRevision: (key: string, expectedRevision: number) => void;
    beginQueuedEdit: (key: string, prompt: SdkQueuedPrompt) => void;
    reconcileQueuedEdit: (key: string, prompt: SdkQueuedPrompt) => void;
    updateQueuedEditText: (key: string, text: string) => void;
    removeQueuedEditAttachment: (key: string, attachmentId: string) => void;
    cancelQueuedEdit: (key: string) => void;
    /** Adds stored drafts; what is already in the store is newer and stays. */
    restoreDrafts: (stored: SdkStoredDrafts) => void;
    /** The restored edit's message is still in the queue. */
    confirmRestoredEdit: (key: string) => void;
    /** Ends the edit; a changed text is added to the chat's draft. */
    moveQueuedEditToDraft: (key: string) => void;
    clearQueuedEditIfMatch: (key: string, promptId: string, editRevision: number) => void;
    subscribe: (
        backendId: string,
        sessionId: string,
        transport: SdkTransport,
        options?: SdkSubscribeOptions,
    ) => Promise<void>;
    unsubscribe: (key: string, transport?: SdkTransport, sessionId?: string) => void;
    clearBackend: (backendId: string) => void;
    /** Drops one session's transcript, draft, and stream, e.g. once it is closed for good. */
    forgetSession: (backendId: string, sessionId: string) => void;
    /**
     * Loads a non-live session's persisted transcript, read-only. Ignored while the
     * session is subscribed; a later `subscribe` replaces it with a full live snapshot.
     */
    loadTranscript: (
        backendId: string,
        sessionId: string,
        transport: SdkTransport,
        options?: SdkSubscribeOptions,
    ) => Promise<void>;
    loadOlderHistory: (key: string, transport: SdkTransport, sessionId: string) => Promise<void>;
    /** `attachments`: pending upload ids, sent only when non-empty. */
    sendPrompt: (
        transport: SdkTransport,
        sessionId: string,
        text: string,
        attachments?: string[],
        options?: SdkSendPromptOptions,
    ) => Promise<SdkSessionPromptResponse | undefined>;
    editQueuedPrompt: (
        transport: SdkTransport,
        payload: SdkSessionQueueEditPayload,
    ) => Promise<SdkSessionQueueEditResponse | undefined>;
    removeQueuedPrompt: (
        transport: SdkTransport,
        sessionId: string,
        promptId: string,
    ) => Promise<void>;
    reorderQueuedPrompt: (
        transport: SdkTransport,
        sessionId: string,
        promptId: string,
        beforePromptId: string | null,
    ) => Promise<void>;
    resumeQueue: (transport: SdkTransport, sessionId: string, promptId?: string) => Promise<void>;
    promoteQueuedPrompt: (
        transport: SdkTransport,
        sessionId: string,
        promptId: string,
    ) => Promise<void>;
    interrupt: (
        transport: SdkTransport,
        sessionId: string,
        force?: boolean,
        turnId?: string,
    ) => Promise<void>;
    respondRequest: (
        transport: SdkTransport,
        payload: SdkSessionRespondRequestPayload,
    ) => Promise<void>;
    /** The payload may hold a key: it is sent, and never kept. */
    answerSecretRequest: (
        transport: SdkTransport,
        payload: SdkSessionAnswerSecretPayload,
    ) => Promise<void>;
    setConfig: (transport: SdkTransport, payload: SdkSessionSetConfigPayload) => Promise<void>;
    loadItemDetail: (
        key: string,
        transport: SdkTransport,
        sessionId: string,
        itemId: string,
        field: SdkItemDeltaField,
    ) => Promise<void>;
    /** Never rejects: a failure is the entry's `failed` status. */
    loadCommands: (key: string, transport: SdkTransport, sessionId: string) => Promise<void>;
}

interface SessionRuntime {
    key: string;
    backendId: string;
    sessionId: string;
    transport: SdkTransport;
    syncing: boolean;
    syncEpoch: number;
    pendingBuffer: SdkStreamEnvelope[];
    pendingQueueEvents: SdkSessionQueueChangedEvent[];
    disposed: boolean;
    inFlightSubscribe?: Promise<void>;
    unsubscribeEvents: () => void;
    unsubscribeReconnect?: () => void;
}

const runtimes = new Map<string, SessionRuntime>();
/** Latest transcript load per session key; a stale or superseded response is dropped. */
const transcriptLoadTokens = new Map<string, number>();
let nextTranscriptLoadToken = 0;
let nextDetailLoadToken = 0;
const activeDetailLoadTokens = new Map<string, number>();
/** The commands request in flight per session key; an answer to any other one is dropped. */
const commandLoads = new Map<string, Promise<void>>();

export function makeSdkSessionKey(backendId: string, sessionId: string): string {
    return `${backendId}:${sessionId}`;
}

export function parseSdkSessionKey(key: string): { backendId: string; sessionId: string } {
    const colon = key.lastIndexOf(":");
    return { backendId: key.slice(0, Math.max(0, colon)), sessionId: key.slice(colon + 1) };
}

/** Names the draft a chat's message is sent from; null when its backend keeps none. */
type DraftSourceProvider = (sessionKey: string) => ChatDraftSource | null;

let draftSourceProvider: DraftSourceProvider | null = null;

/** The draft sync registers this; `sendPrompt` asks it. */
export function setDraftSourceProvider(provider: DraftSourceProvider | null): void {
    draftSourceProvider = provider;
}

function makeDetailTokenKey(sessionKey: string, loadKey: string): string {
    return `${sessionKey}\u0000${loadKey}`;
}

function makeDetailLoadingKey(itemId: string, field: SdkItemDeltaField): string {
    return `${itemId}:${field}`;
}

let nextOptimisticClientId = 0;
let nextQueuedEditRevision = 0;

export function makeClientId(prefix: "cm" | "save"): string {
    if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
        return `${prefix}_${crypto.randomUUID().replace(/-/g, "")}`;
    }
    return `${prefix}_${Date.now().toString(36)}_${(++nextOptimisticClientId).toString(36)}`;
}

function revokeOptimisticPreviews(entries: readonly SdkOptimisticQueuedPrompt[]): void {
    if (typeof URL === "undefined" || typeof URL.revokeObjectURL !== "function") return;
    for (const entry of entries) {
        for (const img of entry.previewImages ?? []) {
            if (img.previewUrl.startsWith("blob:")) {
                URL.revokeObjectURL(img.previewUrl);
            }
        }
    }
}

function pruneReconciledOptimistic(
    optimistic: readonly SdkOptimisticQueuedPrompt[],
    queuedPrompts: readonly SdkQueuedPrompt[],
    queueRevision: number,
): SdkOptimisticQueuedPrompt[] {
    if (optimistic.length === 0) return [];
    const serverClientIds = new Set<string>();
    for (const prompt of queuedPrompts) {
        if (prompt.clientMessageId) serverClientIds.add(prompt.clientMessageId);
    }
    const kept: SdkOptimisticQueuedPrompt[] = [];
    const dropped: SdkOptimisticQueuedPrompt[] = [];
    for (const entry of optimistic) {
        const matchedServer = serverClientIds.has(entry.clientMessageId);
        const caughtUpAfterAck =
            entry.ackRevision !== undefined && queueRevision >= entry.ackRevision;
        if (matchedServer || caughtUpAfterAck) {
            dropped.push(entry);
        } else {
            kept.push(entry);
        }
    }
    if (dropped.length > 0) revokeOptimisticPreviews(dropped);
    return dropped.length === 0 ? (optimistic as SdkOptimisticQueuedPrompt[]) : kept;
}

function applyQueueStateToSession(
    session: SdkSessionState,
    queueState: SdkSessionQueueState,
): SdkSessionState {
    if (queueState.revision < session.queueRevision) return session;
    const nextQueued = queueState.queuedPrompts.map((p) => ({
        ...p,
        ...(p.attachments ? { attachments: p.attachments.map((a) => ({ ...a })) } : {}),
    }));
    const nextOptimistic = pruneReconciledOptimistic(
        session.optimisticQueuedPrompts,
        nextQueued,
        queueState.revision,
    );
    const nextActiveSteering = queueState.activeSteering === true ? true : undefined;
    const metaChanged = session.snapshotMeta.activeSteering !== nextActiveSteering;
    const nextMeta = metaChanged
        ? {
              ...session.snapshotMeta,
              ...(nextActiveSteering ? { activeSteering: true } : {}),
          }
        : session.snapshotMeta;
    if (metaChanged && !nextActiveSteering) {
        delete nextMeta.activeSteering;
    }
    return {
        ...session,
        queuedPrompts: nextQueued,
        queueHeld: queueState.queueHeld,
        queueRevision: queueState.revision,
        optimisticQueuedPrompts: nextOptimistic,
        snapshotMeta: nextMeta,
    };
}

function isQueueChangedEvent(payload: unknown): payload is SdkSessionQueueChangedEvent {
    if (!payload || typeof payload !== "object") return false;
    const candidate = payload as Partial<SdkSessionQueueChangedEvent>;
    return (
        typeof candidate.sessionId === "string" &&
        typeof candidate.generation === "string" &&
        typeof candidate.revision === "number" &&
        Array.isArray(candidate.queuedPrompts) &&
        typeof candidate.queueHeld === "boolean"
    );
}

function omitRecordKey<T>(record: Record<string, T>, keyToOmit: string): Record<string, T> {
    const next: Record<string, T> = {};
    for (const [k, v] of Object.entries(record)) {
        if (k !== keyToOmit) {
            next[k] = v;
        }
    }
    return next;
}

function deriveTurnStatus(snapshot: SdkSessionSnapshot): SdkTurnStatus | null {
    if (snapshot.activeTurnId) return "running";
    const lastTurn = snapshot.turns[snapshot.turns.length - 1];
    return lastTurn ? lastTurn.status : null;
}

function isItemActivelyStreaming(item: SdkTurnItem): boolean {
    if (
        item.kind === "assistant_message" ||
        item.kind === "reasoning" ||
        item.kind === "proposed_plan"
    ) {
        return item.streaming;
    }
    if (
        item.kind === "command_execution" ||
        item.kind === "file_change" ||
        item.kind === "file_read" ||
        item.kind === "file_search" ||
        item.kind === "tool_call"
    ) {
        return item.status === "running";
    }
    return false;
}

function buildSnapshotMeta(snapshot: SdkSessionSnapshot, agentType?: SdkAgentType): SdkSessionMeta {
    const config = snapshot.config;
    const lastTurn = snapshot.turns[snapshot.turns.length - 1];
    const derivedError =
        snapshot.error ?? (lastTurn?.status === "failed" ? lastTurn.error : undefined);
    return {
        agentType,
        state: snapshot.status,
        turnStatus: deriveTurnStatus(snapshot),
        activeTurnId: snapshot.activeTurnId,
        model: config?.model,
        effort: config?.effort,
        permissionMode: config?.permissionMode,
        approvalPolicy: config?.approvalPolicy,
        sandbox: config?.sandbox,
        mode: config?.mode,
        config,
        usage: snapshot.usage,
        error: derivedError,
        ...(snapshot.imageInput ? { imageInput: true } : {}),
        ...(snapshot.activeSteering ? { activeSteering: true } : {}),
        ...(snapshot.backgroundWork ? { backgroundWork: snapshot.backgroundWork } : {}),
    };
}

function createInitialSessionState(
    backendId: string,
    sessionId: string,
    agentType?: SdkAgentType,
): SdkSessionState {
    return {
        backendId,
        sessionId,
        connectionState: "loading",
        generation: null,
        snapshotEpoch: 0,
        lastSequence: 0,
        hasMoreHistory: false,
        loadingHistory: false,
        snapshotMeta: {
            agentType,
            state: "initializing",
            turnStatus: null,
            activeTurnId: null,
        },
        itemOrder: [],
        itemsById: {},
        itemDetailLoading: {},
        fileSearchFullOutputByItemId: {},
        fileSearchStreamOutputByItemId: {},
        pendingRequests: [],
        openSecretRequests: [],
        queuedPrompts: [],
        queueHeld: false,
        queueRevision: 0,
        optimisticQueuedPrompts: [],
    };
}

/** A snapshot carries a preview of a finished output; one already loaded in full stays. */
function keepFullOutput(item: SdkTurnItem, prev: SdkTurnItem | undefined): SdkTurnItem {
    if (item.kind !== "command_execution" && item.kind !== "tool_call") return item;
    if (!item.outputTruncated || item.output === undefined || prev?.kind !== item.kind) return item;
    if (prev.outputTruncated || !prev.output?.startsWith(item.output)) return item;
    // Still running when last seen: the rest of its output may have been missed.
    if (prev.status === "running") return item;
    return { ...item, output: prev.output, outputTruncated: false, outputDeferred: false };
}

function applySnapshotToState(
    prev: SdkSessionState | undefined,
    backendId: string,
    snapshot: SdkSessionSnapshot,
    agentType?: SdkAgentType,
): SdkSessionState {
    const itemOrder: string[] = [];
    const itemsById: Record<string, SdkTurnItem> = {};
    for (const item of snapshot.items) {
        if (!(item.id in itemsById)) {
            itemOrder.push(item.id);
        }
        itemsById[item.id] = keepFullOutput(item, prev?.itemsById[item.id]);
    }

    const queuedPrompts = snapshot.queuedPrompts
        ? snapshot.queuedPrompts.map((p) => ({
              ...p,
              ...(p.attachments ? { attachments: p.attachments.map((a) => ({ ...a })) } : {}),
          }))
        : [];
    const queueRevision = snapshot.queueRevision ?? 0;
    const prevOptimistic =
        prev && prev.generation === snapshot.generation
            ? pruneReconciledOptimistic(prev.optimisticQueuedPrompts, queuedPrompts, queueRevision)
            : [];
    if (
        prev &&
        prev.generation !== snapshot.generation &&
        prev.optimisticQueuedPrompts.length > 0
    ) {
        revokeOptimisticPreviews(prev.optimisticQueuedPrompts);
    }

    return {
        backendId,
        sessionId: snapshot.sessionId,
        connectionState: "ready",
        error: undefined,
        generation: snapshot.generation,
        snapshotEpoch: (prev?.snapshotEpoch ?? 0) + 1,
        lastSequence: snapshot.lastSequence,
        hasMoreHistory: snapshot.hasMoreHistory,
        historyCursor: snapshot.historyCursor,
        loadingHistory: false,
        snapshotMeta: buildSnapshotMeta(snapshot, agentType ?? prev?.snapshotMeta.agentType),
        itemOrder,
        itemsById,
        itemDetailLoading: {},
        fileSearchFullOutputByItemId: {},
        fileSearchStreamOutputByItemId: {},
        pendingRequests: [...snapshot.pendingRequests],
        openSecretRequests: [...(snapshot.openSecretRequests ?? [])],
        queuedPrompts,
        queueHeld: snapshot.queueHeld === true,
        queueRevision,
        optimisticQueuedPrompts: prevOptimistic,
    };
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

function appendDeltaToItem(
    item: SdkTurnItem,
    field: SdkItemDeltaField,
    delta: string,
): SdkTurnItem {
    // Never splice live deltas directly onto a prefix that was already truncated by a
    // snapshot/upsert budget; the delta starts after the backend's full value, so appending
    // here would join text across a missing region. Keep the truncated prefix intact until
    // the full field is loaded via SDK_SESSION_ITEM_DETAIL.
    switch (field) {
        case "text":
            if (
                item.kind === "user_message" ||
                item.kind === "assistant_message" ||
                item.kind === "reasoning"
            ) {
                if (item.textTruncated) return item;
                return { ...item, text: item.text + delta };
            }
            return item;
        case "output":
            if (item.kind === "command_execution") {
                if (item.outputTruncated) return item;
                return { ...item, output: item.output + delta };
            }
            if (item.kind === "tool_call") {
                if (item.outputTruncated) return item;
                return { ...item, output: (item.output ?? "") + delta };
            }
            return item;
        case "diff":
            if (item.kind === "file_change") {
                if (item.diffTruncated) return item;
                return { ...item, diff: (item.diff ?? "") + delta };
            }
            return item;
        case "content":
            if (item.kind === "file_read") {
                if (item.contentTruncated) return item;
                return { ...item, content: (item.content ?? "") + delta };
            }
            return item;
        case "markdown":
            if (item.kind === "proposed_plan") {
                if (item.markdownTruncated) return item;
                return { ...item, markdown: item.markdown + delta };
            }
            return item;
    }
}

function patchFullFieldOnItem(
    item: SdkTurnItem,
    field: SdkItemDeltaField,
    fullValue: string,
): SdkTurnItem {
    switch (field) {
        case "text":
            if (
                item.kind === "user_message" ||
                item.kind === "assistant_message" ||
                item.kind === "reasoning"
            ) {
                return { ...item, text: fullValue, textTruncated: false };
            }
            return item;
        case "output":
            if (item.kind === "command_execution" || item.kind === "tool_call") {
                return {
                    ...item,
                    output: fullValue,
                    outputTruncated: false,
                    outputDeferred: false,
                };
            }
            return item;
        case "diff":
            if (item.kind === "file_change") {
                return { ...item, diff: fullValue, diffTruncated: false };
            }
            return item;
        case "content":
            if (item.kind === "file_read") {
                return { ...item, content: fullValue, contentTruncated: false };
            }
            return item;
        case "markdown":
            if (item.kind === "proposed_plan") {
                return { ...item, markdown: fullValue, markdownTruncated: false };
            }
            return item;
    }
}

function pruneClearedConfig(config: SdkSessionConfig): SdkSessionConfig {
    const cleaned: SdkSessionConfig = {};
    if (config.model !== undefined && config.model !== "") cleaned.model = config.model;
    if (config.effort !== undefined && config.effort !== "") cleaned.effort = config.effort;
    if (config.permissionMode !== undefined && config.permissionMode !== "") {
        cleaned.permissionMode = config.permissionMode;
    }
    if (config.approvalPolicy !== undefined && config.approvalPolicy !== "") {
        cleaned.approvalPolicy = config.approvalPolicy;
    }
    if (config.sandbox !== undefined && config.sandbox !== "") cleaned.sandbox = config.sandbox;
    if (config.mode !== undefined && config.mode !== "") cleaned.mode = config.mode;
    if (config.options !== undefined) cleaned.options = config.options;
    return cleaned;
}

function mergeConfigIntoMeta(meta: SdkSessionMeta, config: SdkSessionConfig): SdkSessionMeta {
    const mergedConfig = pruneClearedConfig({
        ...meta.config,
        ...config,
    });
    return {
        ...meta,
        config: mergedConfig,
        model: mergedConfig.model,
        effort: mergedConfig.effort,
        permissionMode: mergedConfig.permissionMode,
        approvalPolicy: mergedConfig.approvalPolicy,
        sandbox: mergedConfig.sandbox,
        mode: mergedConfig.mode,
    };
}

function withSecretRequest(
    open: SdkSecretRequestItem[],
    item: SdkSecretRequestItem,
): SdkSecretRequestItem[] {
    const others = open.filter(({ id }) => id !== item.id);
    if (!isOpenSecretRequest(item)) return others;
    return [...others, item].sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
}

function applyStreamEvent(
    state: SdkSessionState,
    event: SdkStreamEvent,
    sequence: number,
    timestamp: string,
): SdkSessionState {
    switch (event.type) {
        case "turn.started":
            return {
                ...state,
                lastSequence: sequence,
                snapshotMeta: {
                    ...state.snapshotMeta,
                    activeTurnId: event.turnId,
                    turnStatus: "running",
                    state: "working",
                    error: undefined,
                },
            };
        case "turn.completed": {
            const nextActiveTurnId =
                state.snapshotMeta.activeTurnId === event.turnId
                    ? null
                    : state.snapshotMeta.activeTurnId;
            const nextStatus =
                event.status === "failed"
                    ? "error"
                    : state.pendingRequests.length > 0
                      ? "attention"
                      : nextActiveTurnId !== null
                        ? "working"
                        : "idle";
            return {
                ...state,
                lastSequence: sequence,
                snapshotMeta: {
                    ...state.snapshotMeta,
                    state: nextStatus,
                    activeTurnId: nextActiveTurnId,
                    turnStatus: event.status,
                    usage: event.usage
                        ? { ...pickSdkContextUsage(state.snapshotMeta.usage), ...event.usage }
                        : state.snapshotMeta.usage,
                    error: event.error ?? state.snapshotMeta.error,
                },
            };
        }
        case "item.upsert": {
            const exists = event.item.id in state.itemsById;
            const nextFileSearchOutput =
                event.item.id in state.fileSearchFullOutputByItemId
                    ? omitRecordKey(state.fileSearchFullOutputByItemId, event.item.id)
                    : state.fileSearchFullOutputByItemId;
            const nextFileSearchStream =
                event.item.id in state.fileSearchStreamOutputByItemId
                    ? omitRecordKey(state.fileSearchStreamOutputByItemId, event.item.id)
                    : state.fileSearchStreamOutputByItemId;
            return {
                ...state,
                lastSequence: sequence,
                itemOrder: exists ? state.itemOrder : [...state.itemOrder, event.item.id],
                itemsById: {
                    ...state.itemsById,
                    [event.item.id]: event.item,
                },
                fileSearchFullOutputByItemId: nextFileSearchOutput,
                fileSearchStreamOutputByItemId: nextFileSearchStream,
                ...(event.item.kind === "secret_request"
                    ? {
                          openSecretRequests: withSecretRequest(
                              state.openSecretRequests,
                              event.item,
                          ),
                      }
                    : {}),
            };
        }
        case "item.delta": {
            const existing = state.itemsById[event.itemId];
            if (existing) {
                if (existing.kind === "file_search" && event.field === "output") {
                    if (existing.outputTruncated) {
                        return {
                            ...state,
                            lastSequence: sequence,
                        };
                    }
                    const prevStream = state.fileSearchStreamOutputByItemId[event.itemId] ?? "";
                    return {
                        ...state,
                        lastSequence: sequence,
                        fileSearchStreamOutputByItemId: {
                            ...state.fileSearchStreamOutputByItemId,
                            [event.itemId]: prevStream + event.delta,
                        },
                    };
                }
                const updated = appendDeltaToItem(existing, event.field, event.delta);
                return {
                    ...state,
                    lastSequence: sequence,
                    itemsById: {
                        ...state.itemsById,
                        [event.itemId]: updated,
                    },
                };
            }
            const placeholder = createPlaceholderItemForDelta(
                event.turnId,
                event.itemId,
                event.field,
                event.delta,
                timestamp,
            );
            return {
                ...state,
                lastSequence: sequence,
                itemOrder: [...state.itemOrder, event.itemId],
                itemsById: {
                    ...state.itemsById,
                    [event.itemId]: placeholder,
                },
            };
        }
        case "request.opened": {
            const filtered = state.pendingRequests.filter(
                (req) => req.requestId !== event.request.requestId,
            );
            return {
                ...state,
                lastSequence: sequence,
                snapshotMeta: {
                    ...state.snapshotMeta,
                    state: "attention",
                },
                pendingRequests: [...filtered, event.request],
            };
        }
        case "request.resolved": {
            const remaining = state.pendingRequests.filter(
                (req) => req.requestId !== event.requestId,
            );
            const nextStatus =
                remaining.length > 0
                    ? "attention"
                    : state.snapshotMeta.activeTurnId !== null
                      ? "working"
                      : "idle";
            return {
                ...state,
                lastSequence: sequence,
                snapshotMeta: {
                    ...state.snapshotMeta,
                    state: nextStatus,
                },
                pendingRequests: remaining,
            };
        }
        case "session.status":
            return {
                ...state,
                lastSequence: sequence,
                snapshotMeta: {
                    ...state.snapshotMeta,
                    state: event.status,
                    error: event.error,
                },
            };
        case "session.config":
            return {
                ...state,
                lastSequence: sequence,
                snapshotMeta: mergeConfigIntoMeta(state.snapshotMeta, event.config),
            };
        case "session.usage":
            return {
                ...state,
                lastSequence: sequence,
                snapshotMeta: {
                    ...state.snapshotMeta,
                    usage: { ...state.snapshotMeta.usage, ...event.usage },
                },
            };
        case "session.background":
            return {
                ...state,
                lastSequence: sequence,
                snapshotMeta: { ...state.snapshotMeta, backgroundWork: event.work },
            };
        default:
            return {
                ...state,
                lastSequence: sequence,
            };
    }
}

function isStreamEnvelope(payload: unknown): payload is SdkStreamEnvelope {
    if (!payload || typeof payload !== "object") return false;
    const candidate = payload as Partial<SdkStreamEnvelope>;
    return (
        typeof candidate.sessionId === "string" &&
        typeof candidate.generation === "string" &&
        typeof candidate.sequence === "number" &&
        typeof candidate.timestamp === "string" &&
        Boolean(candidate.event && typeof candidate.event === "object")
    );
}

function isResyncEvent(payload: unknown): payload is SdkSessionResyncEvent {
    if (!payload || typeof payload !== "object") return false;
    const candidate = payload as Partial<SdkSessionResyncEvent>;
    return Array.isArray(candidate.sessionIds);
}

type DraftSlices = Pick<SdkSessionStoreState, "draftsBySession" | "draftRevisionsBySession">;

function withDraft(state: SdkSessionStoreState, key: string, text: string): DraftSlices {
    const { draftsBySession, draftRevisionsBySession } = state;
    if ((draftsBySession[key] ?? "") === text) return { draftsBySession, draftRevisionsBySession };
    return {
        draftsBySession:
            text.length === 0
                ? omitRecordKey(draftsBySession, key)
                : { ...draftsBySession, [key]: text },
        draftRevisionsBySession: {
            ...draftRevisionsBySession,
            [key]: (draftRevisionsBySession[key] ?? 0) + 1,
        },
    };
}

function disposeRuntime(key: string): SessionRuntime | undefined {
    const existing = runtimes.get(key);
    if (!existing) return undefined;
    existing.disposed = true;
    existing.syncEpoch += 1;
    existing.pendingBuffer = [];
    existing.unsubscribeEvents();
    existing.unsubscribeReconnect?.();
    runtimes.delete(key);
    return existing;
}

export const useSdkSessionStore = create<SdkSessionStoreState>((set, get) => {
    /** Disposes and drops every session (and draft) whose key `shouldEvict` selects. */
    const evictSessions = (shouldEvict: (key: string, keyBackendId: string) => boolean) => {
        for (const [key, runtime] of [...runtimes.entries()]) {
            if (shouldEvict(key, runtime.backendId)) {
                disposeRuntime(key);
            }
        }
        const backendOfKey = (key: string) => parseSdkSessionKey(key).backendId;
        const evictedKeys = new Set<string>();
        set((state) => {
            const nextSessions: Record<string, SdkSessionState> = {};
            let sessionsChanged = false;
            for (const [key, session] of Object.entries(state.sessions)) {
                if (shouldEvict(key, session.backendId)) {
                    sessionsChanged = true;
                    evictedKeys.add(key);
                    if (session.optimisticQueuedPrompts.length > 0) {
                        revokeOptimisticPreviews(session.optimisticQueuedPrompts);
                    }
                    continue;
                }
                nextSessions[key] = session;
            }
            const nextDrafts: Record<string, string> = {};
            let draftsChanged = false;
            for (const [key, draft] of Object.entries(state.draftsBySession)) {
                if (evictedKeys.has(key) || shouldEvict(key, backendOfKey(key))) {
                    draftsChanged = true;
                    continue;
                }
                nextDrafts[key] = draft;
            }
            const nextRevisions: Record<string, number> = {};
            let revisionsChanged = false;
            for (const [key, rev] of Object.entries(state.draftRevisionsBySession)) {
                if (evictedKeys.has(key) || shouldEvict(key, backendOfKey(key))) {
                    revisionsChanged = true;
                    continue;
                }
                nextRevisions[key] = rev;
            }
            const nextSubmitted: Record<string, SdkSubmittedDraft> = {};
            let submittedChanged = false;
            for (const [key, submitted] of Object.entries(state.submittedBySession)) {
                if (evictedKeys.has(key) || shouldEvict(key, backendOfKey(key))) {
                    submittedChanged = true;
                    continue;
                }
                nextSubmitted[key] = submitted;
            }
            /** The same record when nothing goes from it. */
            const withoutEvicted = <T>(record: Record<string, T>): Record<string, T> => {
                const kept = Object.entries(record).filter(
                    ([key]) => !evictedKeys.has(key) && !shouldEvict(key, backendOfKey(key)),
                );
                return kept.length === Object.keys(record).length
                    ? record
                    : Object.fromEntries(kept);
            };
            const draftSyncBySession = withoutEvicted(state.draftSyncBySession);
            const unsentSinceBySession = withoutEvicted(state.unsentSinceBySession);
            const nextQueuedEdits: Record<string, SdkQueuedEditDraft> = {};
            let queuedEditsChanged = false;
            for (const [key, edit] of Object.entries(state.queuedEditsBySession)) {
                if (evictedKeys.has(key) || shouldEvict(key, backendOfKey(key))) {
                    queuedEditsChanged = true;
                    continue;
                }
                nextQueuedEdits[key] = edit;
            }
            const nextCommands: Record<string, SdkCommandsState> = {};
            let commandsChanged = false;
            for (const [key, commands] of Object.entries(state.commandsBySession)) {
                if (evictedKeys.has(key) || shouldEvict(key, backendOfKey(key))) {
                    commandsChanged = true;
                    commandLoads.delete(key);
                    continue;
                }
                nextCommands[key] = commands;
            }
            if (
                !sessionsChanged &&
                !draftsChanged &&
                !revisionsChanged &&
                !submittedChanged &&
                draftSyncBySession === state.draftSyncBySession &&
                unsentSinceBySession === state.unsentSinceBySession &&
                !queuedEditsChanged &&
                !commandsChanged
            ) {
                return state;
            }
            return {
                draftSyncBySession,
                unsentSinceBySession,
                ...(sessionsChanged ? { sessions: nextSessions } : {}),
                ...(draftsChanged ? { draftsBySession: nextDrafts } : {}),
                ...(revisionsChanged ? { draftRevisionsBySession: nextRevisions } : {}),
                ...(submittedChanged ? { submittedBySession: nextSubmitted } : {}),
                ...(queuedEditsChanged ? { queuedEditsBySession: nextQueuedEdits } : {}),
                ...(commandsChanged ? { commandsBySession: nextCommands } : {}),
            };
        });
        for (const key of evictedKeys) {
            transcriptLoadTokens.delete(key);
        }
        for (const tokenKey of [...activeDetailLoadTokens.keys()]) {
            const sepIdx = tokenKey.indexOf("\u0000");
            const sessionKey = sepIdx >= 0 ? tokenKey.slice(0, sepIdx) : tokenKey;
            if (evictedKeys.has(sessionKey)) {
                activeDetailLoadTokens.delete(tokenKey);
            }
        }
    };

    const runSync = async (
        runtime: SessionRuntime,
        options: { forceFullSnapshot: boolean; agentType?: SdkAgentType },
    ): Promise<void> => {
        if (runtime.disposed) return;

        const epoch = runtime.syncEpoch + 1;
        runtime.syncEpoch = epoch;
        runtime.syncing = true;
        runtime.pendingBuffer = [];
        runtime.pendingQueueEvents = [];

        const prevSession = get().sessions[runtime.key];
        const prevGeneration = prevSession?.generation ?? null;
        const canResumeDelta =
            !options.forceFullSnapshot &&
            prevSession !== undefined &&
            prevSession.connectionState === "ready" &&
            prevGeneration !== null &&
            prevGeneration !== SDK_TRANSCRIPT_GENERATION;

        if (!prevSession) {
            set((state) => ({
                sessions: {
                    ...state.sessions,
                    [runtime.key]: createInitialSessionState(
                        runtime.backendId,
                        runtime.sessionId,
                        options.agentType,
                    ),
                },
            }));
        } else if (options.agentType && prevSession.snapshotMeta.agentType !== options.agentType) {
            set((state) => {
                const current = state.sessions[runtime.key];
                if (!current) return state;
                return {
                    sessions: {
                        ...state.sessions,
                        [runtime.key]: {
                            ...current,
                            snapshotMeta: {
                                ...current.snapshotMeta,
                                agentType: options.agentType,
                            },
                        },
                    },
                };
            });
        }

        set((state) => {
            const current = state.sessions[runtime.key];
            if (!current) return state;
            const resetError = current.connectionState === "error";
            if (current.syncing && !resetError) return state;
            return {
                sessions: {
                    ...state.sessions,
                    [runtime.key]: {
                        ...current,
                        syncing: true,
                        ...(resetError
                            ? { connectionState: "loading" as const, error: undefined }
                            : {}),
                    },
                },
            };
        });

        const payload: SdkSessionSubscribePayload = canResumeDelta
            ? {
                  sessionId: runtime.sessionId,
                  afterGeneration: prevGeneration,
                  afterSequence: prevSession.lastSequence,
              }
            : {
                  sessionId: runtime.sessionId,
              };

        let response: SdkSessionSubscribeResponse;
        const rpcPromise = runtime.transport.sendRequest<SdkSessionSubscribeResponse>(
            MSG.SDK_SESSION_SUBSCRIBE,
            payload,
        );
        const settledSignal = rpcPromise.then(
            () => undefined,
            () => undefined,
        );
        runtime.inFlightSubscribe = settledSignal;
        try {
            response = await rpcPromise;
        } catch (err) {
            if (runtime.inFlightSubscribe === settledSignal) {
                runtime.inFlightSubscribe = undefined;
            }
            if (runtime.disposed || runtime.syncEpoch !== epoch) return;
            runtime.syncing = false;
            runtime.pendingBuffer = [];
            const message = err instanceof Error ? err.message : String(err);
            set((state) => {
                const current =
                    state.sessions[runtime.key] ??
                    createInitialSessionState(
                        runtime.backendId,
                        runtime.sessionId,
                        options.agentType,
                    );
                return {
                    sessions: {
                        ...state.sessions,
                        [runtime.key]: {
                            ...current,
                            connectionState: "error",
                            error: message,
                            syncing: false,
                        },
                    },
                };
            });
            return;
        }

        if (runtime.inFlightSubscribe === settledSignal) {
            runtime.inFlightSubscribe = undefined;
        }
        if (runtime.disposed || runtime.syncEpoch !== epoch) return;

        let nextSession: SdkSessionState;
        let gapDetected = false;

        if (response.kind === "snapshot") {
            const current = get().sessions[runtime.key];
            nextSession = applySnapshotToState(
                current,
                runtime.backendId,
                response.snapshot,
                options.agentType,
            );
        } else {
            const current = get().sessions[runtime.key];
            if (!current || current.generation !== response.generation) {
                runtime.pendingBuffer = [];
                await runSync(runtime, { forceFullSnapshot: true, agentType: options.agentType });
                return;
            }
            nextSession = {
                ...current,
                connectionState: "ready",
                error: undefined,
            };
            const sortedDelta = [...response.events].sort((a, b) => a.sequence - b.sequence);
            for (const envelope of sortedDelta) {
                if (envelope.generation !== response.generation) {
                    gapDetected = true;
                    break;
                }
                if (envelope.sequence <= nextSession.lastSequence) {
                    continue;
                }
                if (envelope.sequence === nextSession.lastSequence + 1) {
                    nextSession = applyStreamEvent(
                        nextSession,
                        envelope.event,
                        envelope.sequence,
                        envelope.timestamp,
                    );
                } else {
                    gapDetected = true;
                    break;
                }
            }
            if (!gapDetected && nextSession.lastSequence < response.lastSequence) {
                gapDetected = true;
            }
            if (!gapDetected && response.queueState) {
                nextSession = applyQueueStateToSession(nextSession, response.queueState);
            }
        }

        if (gapDetected) {
            runtime.pendingBuffer = [];
            runtime.pendingQueueEvents = [];
            await runSync(runtime, { forceFullSnapshot: true, agentType: options.agentType });
            return;
        }

        // Drain buffered events strictly in contiguous sequence order.
        const buffered = runtime.pendingBuffer;
        runtime.pendingBuffer = [];
        const bufferedQueueEvents = runtime.pendingQueueEvents;
        runtime.pendingQueueEvents = [];

        const matchingGen: SdkStreamEnvelope[] = [];
        let foreignGenerationDetected = false;

        for (const envelope of buffered) {
            if (envelope.generation === nextSession.generation) {
                matchingGen.push(envelope);
            } else if (prevGeneration !== null && envelope.generation === prevGeneration) {
                // Event belonged to the superseded generation prior to this snapshot.
                continue;
            } else {
                foreignGenerationDetected = true;
            }
        }

        if (foreignGenerationDetected) {
            set((state) => ({
                sessions: {
                    ...state.sessions,
                    [runtime.key]: nextSession,
                },
            }));
            await runSync(runtime, { forceFullSnapshot: true, agentType: options.agentType });
            return;
        }

        matchingGen.sort((a, b) => a.sequence - b.sequence);
        for (const envelope of matchingGen) {
            if (envelope.sequence <= nextSession.lastSequence) {
                continue;
            }
            if (envelope.sequence === nextSession.lastSequence + 1) {
                nextSession = applyStreamEvent(
                    nextSession,
                    envelope.event,
                    envelope.sequence,
                    envelope.timestamp,
                );
            } else {
                gapDetected = true;
                break;
            }
        }

        if (!gapDetected && bufferedQueueEvents.length > 0) {
            const matchingQueueEvents = bufferedQueueEvents
                .filter((ev) => ev.generation === nextSession.generation)
                .sort((a, b) => a.revision - b.revision);
            for (const qEv of matchingQueueEvents) {
                if (qEv.revision > nextSession.queueRevision) {
                    nextSession = applyQueueStateToSession(nextSession, qEv);
                }
            }
        }

        set((state) => ({
            sessions: {
                ...state.sessions,
                [runtime.key]: { ...nextSession, syncing: gapDetected },
            },
        }));

        if (gapDetected) {
            await runSync(runtime, { forceFullSnapshot: true, agentType: options.agentType });
            return;
        }

        runtime.syncing = false;
    };

    const handleLiveEvent = (runtime: SessionRuntime, wsEvent: WsEvent): void => {
        if (runtime.disposed) return;

        if (wsEvent.type === MSG.SDK_SESSION_RESYNC && isResyncEvent(wsEvent.payload)) {
            if (wsEvent.payload.sessionIds.includes(runtime.sessionId)) {
                runtime.pendingBuffer = [];
                runtime.pendingQueueEvents = [];
                void runSync(runtime, { forceFullSnapshot: true });
            }
            return;
        }

        if (
            wsEvent.type === MSG.SDK_SESSION_QUEUE_CHANGED &&
            isQueueChangedEvent(wsEvent.payload)
        ) {
            const qEvent = wsEvent.payload;
            if (qEvent.sessionId !== runtime.sessionId) return;
            if (runtime.syncing) {
                runtime.pendingQueueEvents.push(qEvent);
                return;
            }
            const current = get().sessions[runtime.key];
            if (!current || current.connectionState === "error") return;
            if (current.generation === null) {
                runtime.pendingQueueEvents.push(qEvent);
                return;
            }
            if (qEvent.generation !== current.generation) {
                runtime.pendingBuffer = [];
                runtime.pendingQueueEvents = [];
                void runSync(runtime, { forceFullSnapshot: true });
                return;
            }
            if (qEvent.revision < current.queueRevision) return;
            const updated = applyQueueStateToSession(current, qEvent);
            set((state) => ({
                sessions: {
                    ...state.sessions,
                    [runtime.key]: updated,
                },
            }));
            return;
        }

        if (wsEvent.type !== MSG.SDK_SESSION_EVENT || !isStreamEnvelope(wsEvent.payload)) {
            return;
        }

        const envelope = wsEvent.payload;
        if (envelope.sessionId !== runtime.sessionId) {
            return;
        }

        if (runtime.syncing) {
            runtime.pendingBuffer.push(envelope);
            return;
        }

        const current = get().sessions[runtime.key];
        if (!current || current.connectionState === "error") {
            return;
        }
        if (current.generation === null) {
            runtime.pendingBuffer.push(envelope);
            return;
        }

        if (envelope.generation !== current.generation) {
            runtime.pendingBuffer = [];
            void runSync(runtime, { forceFullSnapshot: true });
            return;
        }

        if (envelope.sequence <= current.lastSequence) {
            return;
        }

        if (envelope.sequence > current.lastSequence + 1) {
            // Sequence gap detected: do NOT advance lastSequence. Request fresh full snapshot.
            void runSync(runtime, { forceFullSnapshot: true });
            return;
        }

        const updated = applyStreamEvent(
            current,
            envelope.event,
            envelope.sequence,
            envelope.timestamp,
        );
        set((state) => ({
            sessions: {
                ...state.sessions,
                [runtime.key]: updated,
            },
        }));
    };

    return {
        sessions: {},
        draftsBySession: {},
        draftRevisionsBySession: {},
        queuedEditsBySession: {},
        submittedBySession: {},
        draftSyncBySession: {},
        unsentSinceBySession: {},
        commandsBySession: {},

        beginSubmit(key, sent) {
            const last = get().submittedBySession[key];
            // Sent again after a lost answer: the first one may have arrived, and must be found.
            const retried =
                last?.answer === "unknown" &&
                last.text === sent.text &&
                last.attachmentIds.join() === sent.attachmentIds.join()
                    ? last
                    : null;
            const clientMessageId = retried?.clientMessageId ?? makeClientId("cm");
            set((state) => ({
                submittedBySession: {
                    ...state.submittedBySession,
                    [key]: {
                        ...sent,
                        clientMessageId,
                        afterItemId: retried
                            ? retried.afterItemId
                            : (state.sessions[key]?.itemOrder.at(-1) ?? null),
                        answer: "open",
                    },
                },
            }));
            return clientMessageId;
        },

        endSubmit(key, clientMessageId, outcome) {
            const ended = get().submittedBySession[key];
            set((state) => {
                const submitted = state.submittedBySession[key];
                if (submitted?.clientMessageId !== clientMessageId) return state;
                return {
                    submittedBySession:
                        outcome === "taken"
                            ? omitRecordKey(state.submittedBySession, key)
                            : {
                                  ...state.submittedBySession,
                                  [key]: { ...submitted, answer: outcome },
                              },
                };
            });
            if (ended?.clientMessageId !== clientMessageId || ended.answer !== "open") return;
            if (!ended.laterPaths) return;
            get().setDraft(key, `${joinWords(get().draftsBySession[key], ended.laterPaths)} `);
        },

        beginEditSave(key, sent) {
            set((state) => {
                const edit = state.queuedEditsBySession[key];
                if (!edit) return state;
                return {
                    queuedEditsBySession: {
                        ...state.queuedEditsBySession,
                        [key]: {
                            ...edit,
                            saved: {
                                ...sent,
                                afterItemId: state.sessions[key]?.itemOrder.at(-1) ?? null,
                                open: true,
                            },
                        },
                    },
                };
            });
        },

        endEditSave(key, promptId, outcome) {
            set((state) => {
                const edit = state.queuedEditsBySession[key];
                if (edit?.promptId !== promptId || !edit.saved) return state;
                return {
                    queuedEditsBySession: {
                        ...state.queuedEditsBySession,
                        [key]: {
                            ...edit,
                            saved:
                                outcome === "unknown" ? { ...edit.saved, open: false } : undefined,
                        },
                    },
                };
            });
        },

        beginQueuedEdit(key, prompt) {
            set((state) => {
                const nextEditRevision = ++nextQueuedEditRevision;
                const existingAttachments = (prompt.attachments ?? []).map((a) => ({ ...a }));
                return {
                    queuedEditsBySession: {
                        ...state.queuedEditsBySession,
                        [key]: {
                            promptId: prompt.id,
                            promptRevision: prompt.revision,
                            editRevision: nextEditRevision,
                            text: prompt.text,
                            existingAttachments,
                            originalText: prompt.text,
                            originalAttachmentIds: existingAttachments.map((a) => a.id),
                        },
                    },
                };
            });
        },

        reconcileQueuedEdit(key, prompt) {
            set((state) => {
                const prev = state.queuedEditsBySession[key];
                if (!prev || prev.promptId !== prompt.id) return state;
                const serverAttachments = (prompt.attachments ?? []).map((a) => ({ ...a }));
                // Preserve any existing-attachment removals the user made in their newer draft.
                const prevCurrentIds = new Set(prev.existingAttachments.map((a) => a.id));
                const userRemovedIds = new Set(
                    prev.originalAttachmentIds.filter((id) => !prevCurrentIds.has(id)),
                );
                const mergedAttachments = serverAttachments.filter(
                    (a) => !userRemovedIds.has(a.id),
                );
                return {
                    queuedEditsBySession: {
                        ...state.queuedEditsBySession,
                        [key]: {
                            ...prev,
                            promptRevision: prompt.revision,
                            existingAttachments: mergedAttachments,
                            originalText: prompt.text,
                            originalAttachmentIds: serverAttachments.map((a) => a.id),
                        },
                    },
                };
            });
        },

        updateQueuedEditText(key, text) {
            set((state) => {
                const prev = state.queuedEditsBySession[key];
                if (!prev || prev.text === text) return state;
                return {
                    queuedEditsBySession: {
                        ...state.queuedEditsBySession,
                        [key]: {
                            ...prev,
                            text,
                            editRevision: ++nextQueuedEditRevision,
                        },
                    },
                };
            });
        },

        removeQueuedEditAttachment(key, attachmentId) {
            set((state) => {
                const prev = state.queuedEditsBySession[key];
                if (!prev) return state;
                const nextAttachments = prev.existingAttachments.filter(
                    (a) => a.id !== attachmentId,
                );
                if (nextAttachments.length === prev.existingAttachments.length) return state;
                return {
                    queuedEditsBySession: {
                        ...state.queuedEditsBySession,
                        [key]: {
                            ...prev,
                            existingAttachments: nextAttachments,
                            editRevision: ++nextQueuedEditRevision,
                        },
                    },
                };
            });
        },

        cancelQueuedEdit(key) {
            set((state) => {
                if (!(key in state.queuedEditsBySession)) return state;
                return {
                    queuedEditsBySession: omitRecordKey(state.queuedEditsBySession, key),
                };
            });
        },

        restoreDrafts({ drafts, queuedEdits, submitted, syncs }) {
            const stored = { ...drafts };
            for (const [key, { answer, laterPaths }] of Object.entries(submitted)) {
                // They waited for an answer that won't come now, unless the message is still here.
                if (answer !== "open" || !laterPaths || key in get().submittedBySession) continue;
                stored[key] = `${joinWords(stored[key], laterPaths)} `;
            }
            set((state) => ({
                draftsBySession: { ...stored, ...state.draftsBySession },
                draftSyncBySession: { ...syncs, ...state.draftSyncBySession },
                queuedEditsBySession: {
                    ...Object.fromEntries(
                        Object.entries(queuedEdits).map(([key, edit]) => [
                            key,
                            {
                                ...edit,
                                editRevision: ++nextQueuedEditRevision,
                                restored: true,
                                ...(edit.saved && { saved: { ...edit.saved, open: false } }),
                            },
                        ]),
                    ),
                    ...state.queuedEditsBySession,
                },
                submittedBySession: {
                    ...Object.fromEntries(
                        Object.entries(submitted).map(([key, sent]) => [
                            key,
                            { ...sent, answer: sent.answer === "failed" ? "failed" : "unknown" },
                        ]),
                    ),
                    ...state.submittedBySession,
                },
            }));
        },

        confirmRestoredEdit(key) {
            set((state) => {
                const edit = state.queuedEditsBySession[key];
                if (!edit?.restored) return state;
                return {
                    queuedEditsBySession: {
                        ...state.queuedEditsBySession,
                        [key]: { ...edit, restored: false },
                    },
                };
            });
        },

        moveQueuedEditToDraft(key) {
            const edit = get().queuedEditsBySession[key];
            if (!edit) return;
            if (edit.text !== edit.originalText && edit.text.trim().length > 0) {
                const draft = get().draftsBySession[key];
                get().setDraft(key, draft ? `${draft}\n\n${edit.text}` : edit.text);
            }
            get().cancelQueuedEdit(key);
        },

        clearQueuedEditIfMatch(key, promptId, editRevision) {
            set((state) => {
                const prev = state.queuedEditsBySession[key];
                if (!prev || prev.promptId !== promptId || prev.editRevision !== editRevision) {
                    return state;
                }
                return {
                    queuedEditsBySession: omitRecordKey(state.queuedEditsBySession, key),
                };
            });
        },

        setDraft(key, text) {
            set((state) =>
                (state.draftsBySession[key] ?? "") === text ? state : withDraft(state, key, text),
            );
        },

        applyRemoteDraft(key, text, record) {
            set((state) => ({
                ...withDraft(state, key, text),
                draftSyncBySession: { ...state.draftSyncBySession, [key]: record },
            }));
        },

        setDraftSync(key, record) {
            set((state) => ({
                draftSyncBySession: { ...state.draftSyncBySession, [key]: record },
            }));
        },

        setUnsentSince(key, since) {
            set((state) => {
                if (state.unsentSinceBySession[key] === (since ?? undefined)) return state;
                return {
                    unsentSinceBySession: since
                        ? { ...state.unsentSinceBySession, [key]: since }
                        : omitRecordKey(state.unsentSinceBySession, key),
                };
            });
        },

        addPathsToDraft(key, paths) {
            const submitted = get().submittedBySession[key];
            if (submitted && submitted.answer !== "failed") {
                const laterPaths = joinWords(submitted.laterPaths, paths);
                set((state) => ({
                    submittedBySession: {
                        ...state.submittedBySession,
                        [key]: { ...submitted, laterPaths },
                    },
                }));
                if (submitted.answer === "open") return;
            }
            get().setDraft(key, `${joinWords(get().draftsBySession[key], paths)} `);
        },

        clearDraftIfRevision(key, expectedRevision) {
            set((state) => {
                if ((state.draftRevisionsBySession[key] ?? 0) !== expectedRevision) {
                    return state;
                }
                if (!(key in state.draftsBySession)) {
                    return state;
                }
                return {
                    draftsBySession: omitRecordKey(state.draftsBySession, key),
                    draftRevisionsBySession: {
                        ...state.draftRevisionsBySession,
                        [key]: expectedRevision + 1,
                    },
                };
            });
        },

        async subscribe(backendId, sessionId, transport, options) {
            const key = makeSdkSessionKey(backendId, sessionId);
            disposeRuntime(key);
            transcriptLoadTokens.delete(key);

            const runtime: SessionRuntime = {
                key,
                backendId,
                sessionId,
                transport,
                syncing: true,
                syncEpoch: 0,
                pendingBuffer: [],
                pendingQueueEvents: [],
                disposed: false,
                unsubscribeEvents: () => {},
            };
            runtimes.set(key, runtime);

            // Attach event listener BEFORE calling MSG.SDK_SESSION_SUBSCRIBE so live
            // events arriving while the subscribe RPC is in flight are buffered and merged.
            runtime.unsubscribeEvents = transport.subscribeEvents((event) => {
                handleLiveEvent(runtime, event);
            });

            if (transport.onReconnect && options?.resyncOnReconnect !== false) {
                runtime.unsubscribeReconnect = transport.onReconnect(() => {
                    if (runtime.disposed) return;
                    void runSync(runtime, {
                        forceFullSnapshot: false,
                        agentType: options?.agentType,
                    });
                });
            }

            await runSync(runtime, {
                forceFullSnapshot: false,
                agentType: options?.agentType,
            });
        },

        unsubscribe(key, transport, sessionId) {
            const removed = disposeRuntime(key);
            const targetTransport = transport ?? removed?.transport;
            const targetSessionId = sessionId ?? removed?.sessionId;
            if (!targetTransport || !targetSessionId) return;

            const sendUnsubscribeIfUnused = () => {
                const active = runtimes.get(key);
                if (active && !active.disposed && active.transport === targetTransport) {
                    return;
                }
                const payload: SdkSessionUnsubscribePayload = { sessionId: targetSessionId };
                void targetTransport
                    .sendRequest(MSG.SDK_SESSION_UNSUBSCRIBE, payload)
                    .catch(() => {});
            };

            if (removed?.inFlightSubscribe) {
                void removed.inFlightSubscribe.finally(sendUnsubscribeIfUnused);
            } else {
                sendUnsubscribeIfUnused();
            }
        },

        clearBackend(backendId) {
            evictSessions((_key, keyBackendId) => keyBackendId === backendId);
        },

        forgetSession(backendId, sessionId) {
            const target = makeSdkSessionKey(backendId, sessionId);
            evictSessions((key) => key === target);
        },

        async loadTranscript(backendId, sessionId, transport, options) {
            const key = makeSdkSessionKey(backendId, sessionId);
            if (runtimes.has(key)) return;
            const token = ++nextTranscriptLoadToken;
            transcriptLoadTokens.set(key, token);
            const isCurrent = () => transcriptLoadTokens.get(key) === token && !runtimes.has(key);
            const existing = get().sessions[key];
            if (!existing) {
                set((state) => ({
                    sessions: {
                        ...state.sessions,
                        [key]: createInitialSessionState(backendId, sessionId, options?.agentType),
                    },
                }));
            } else if (existing.connectionState === "error") {
                set((state) => {
                    const current = state.sessions[key];
                    if (!current || current.connectionState !== "error") return state;
                    return {
                        sessions: {
                            ...state.sessions,
                            [key]: {
                                ...current,
                                connectionState: "loading",
                                error: undefined,
                            },
                        },
                    };
                });
            }
            try {
                const payload: SdkSessionTranscriptPayload = { sessionId };
                const response = await transport.sendRequest<SdkSessionTranscriptResponse>(
                    MSG.SDK_SESSION_TRANSCRIPT,
                    payload,
                );
                if (!isCurrent()) return;
                set((state) => ({
                    sessions: {
                        ...state.sessions,
                        [key]: applySnapshotToState(
                            state.sessions[key],
                            backendId,
                            response.snapshot,
                            options?.agentType,
                        ),
                    },
                }));
            } catch (err) {
                if (!isCurrent()) return;
                const message = err instanceof Error ? err.message : String(err);
                set((state) => ({
                    sessions: {
                        ...state.sessions,
                        [key]: {
                            ...(state.sessions[key] ??
                                createInitialSessionState(
                                    backendId,
                                    sessionId,
                                    options?.agentType,
                                )),
                            connectionState: "error",
                            error: message,
                        },
                    },
                }));
            } finally {
                if (transcriptLoadTokens.get(key) === token) {
                    transcriptLoadTokens.delete(key);
                }
            }
        },

        async loadOlderHistory(key, transport, sessionId) {
            const current = get().sessions[key];
            if (
                !current ||
                !current.hasMoreHistory ||
                !current.historyCursor ||
                current.loadingHistory
            ) {
                return;
            }
            const expectedGeneration = current.generation;
            const expectedSnapshotEpoch = current.snapshotEpoch;
            const cursor = current.historyCursor;

            set((state) => {
                const target = state.sessions[key];
                if (!target) return state;
                return {
                    sessions: {
                        ...state.sessions,
                        [key]: {
                            ...target,
                            loadingHistory: true,
                            historyFailed: false,
                        },
                    },
                };
            });

            try {
                const payload: SdkSessionHistoryPagePayload = { sessionId, cursor };
                const response = await transport.sendRequest<SdkSessionHistoryPageResponse>(
                    MSG.SDK_SESSION_HISTORY_PAGE,
                    payload,
                );

                set((state) => {
                    const target = state.sessions[key];
                    if (
                        !target ||
                        target.generation !== expectedGeneration ||
                        target.snapshotEpoch !== expectedSnapshotEpoch ||
                        target.historyCursor !== cursor ||
                        !target.loadingHistory
                    ) {
                        return state;
                    }
                    const pageIds: string[] = [];
                    const pageIdSet = new Set<string>();
                    let nextItemsById = target.itemsById;

                    for (const item of response.items) {
                        if (!pageIdSet.has(item.id)) {
                            pageIdSet.add(item.id);
                            pageIds.push(item.id);
                        }
                        if (!(item.id in target.itemsById)) {
                            if (nextItemsById === target.itemsById) {
                                nextItemsById = { ...target.itemsById };
                            }
                            nextItemsById[item.id] = item;
                        }
                    }

                    const nextItemOrder =
                        pageIds.length > 0
                            ? [...pageIds, ...target.itemOrder.filter((id) => !pageIdSet.has(id))]
                            : target.itemOrder;

                    return {
                        sessions: {
                            ...state.sessions,
                            [key]: {
                                ...target,
                                itemOrder: nextItemOrder,
                                itemsById: nextItemsById,
                                hasMoreHistory: response.hasMore,
                                historyCursor: response.nextCursor ?? undefined,
                                loadingHistory: false,
                            },
                        },
                    };
                });
            } catch (error) {
                set((state) => {
                    const target = state.sessions[key];
                    if (
                        !target ||
                        target.generation !== expectedGeneration ||
                        target.snapshotEpoch !== expectedSnapshotEpoch ||
                        target.historyCursor !== cursor
                    ) {
                        return state;
                    }
                    return {
                        sessions: {
                            ...state.sessions,
                            [key]: {
                                ...target,
                                loadingHistory: false,
                                historyFailed: true,
                            },
                        },
                    };
                });
                throw error;
            }
        },

        async sendPrompt(transport, sessionId, text, attachments, options) {
            const sessionKey = options?.sessionKey;
            const currentSession = sessionKey ? get().sessions[sessionKey] : undefined;
            const willLikelyQueue =
                currentSession !== undefined &&
                options?.mode !== "steer" &&
                (currentSession.snapshotMeta.state === "working" ||
                    currentSession.snapshotMeta.activeTurnId != null ||
                    currentSession.queueHeld ||
                    currentSession.queuedPrompts.length > 0);
            // Always stamp a `clientMessageId` when invoked from a session-scoped composer so
            // the backend recognizes a queue-capable client even when the composer appears idle
            // (e.g. another device started a turn right before this prompt arrived). Keep the
            // optimistic queued row conditional on predicted queueing.
            const clientMessageId =
                options?.clientMessageId ?? (sessionKey ? makeClientId("cm") : undefined);

            const optimisticEntry: SdkOptimisticQueuedPrompt | null =
                sessionKey && clientMessageId && willLikelyQueue
                    ? {
                          clientMessageId,
                          text,
                          ...(options?.previewImages && options.previewImages.length > 0
                              ? { previewImages: options.previewImages }
                              : {}),
                          createdAt: new Date().toISOString(),
                      }
                    : null;

            const removeOptimistic = () => {
                if (!sessionKey || !optimisticEntry) return;
                const removed: SdkOptimisticQueuedPrompt[] = [];
                set((state) => {
                    const target = state.sessions[sessionKey];
                    if (!target) return state;
                    const kept: SdkOptimisticQueuedPrompt[] = [];
                    for (const item of target.optimisticQueuedPrompts) {
                        if (item.clientMessageId === optimisticEntry.clientMessageId) {
                            removed.push(item);
                        } else {
                            kept.push(item);
                        }
                    }
                    if (removed.length === 0) return state;
                    return {
                        sessions: {
                            ...state.sessions,
                            [sessionKey]: {
                                ...target,
                                optimisticQueuedPrompts: kept,
                            },
                        },
                    };
                });
                if (removed.length > 0) revokeOptimisticPreviews(removed);
            };

            let storedOptimistic = false;
            if (sessionKey && optimisticEntry) {
                set((state) => {
                    const target = state.sessions[sessionKey];
                    if (!target) return state;
                    storedOptimistic = true;
                    return {
                        sessions: {
                            ...state.sessions,
                            [sessionKey]: {
                                ...target,
                                optimisticQueuedPrompts: [
                                    ...target.optimisticQueuedPrompts,
                                    optimisticEntry,
                                ],
                            },
                        },
                    };
                });
            }
            if (!storedOptimistic && options?.previewImages && options.previewImages.length > 0) {
                revokeOptimisticPreviews([
                    {
                        clientMessageId: clientMessageId ?? "",
                        text,
                        previewImages: options.previewImages,
                        createdAt: "",
                    },
                ]);
            }

            const isDraft =
                sessionKey !== undefined &&
                clientMessageId !== undefined &&
                get().submittedBySession[sessionKey]?.clientMessageId === clientMessageId;
            const draft = isDraft ? draftSourceProvider?.(sessionKey) : null;
            const payload: SdkSessionPromptPayload = {
                sessionId,
                text,
                ...(attachments && attachments.length > 0 ? { attachments } : {}),
                ...(options?.mode ? { mode: options.mode } : {}),
                ...(clientMessageId ? { clientMessageId } : {}),
                ...(draft ? { draft } : {}),
            };
            try {
                const response = await transport.sendRequest<SdkSessionPromptResponse | undefined>(
                    MSG.SDK_SESSION_PROMPT,
                    payload,
                );
                if (sessionKey && optimisticEntry) {
                    if (response?.disposition === "queued") {
                        const ackRevision = response.queueRevision;
                        set((state) => {
                            const target = state.sessions[sessionKey];
                            if (!target) return state;
                            const updatedOptimistic = target.optimisticQueuedPrompts.map((item) =>
                                item.clientMessageId === optimisticEntry.clientMessageId
                                    ? { ...item, ackRevision }
                                    : item,
                            );
                            const pruned = pruneReconciledOptimistic(
                                updatedOptimistic,
                                target.queuedPrompts,
                                target.queueRevision,
                            );
                            return {
                                sessions: {
                                    ...state.sessions,
                                    [sessionKey]: {
                                        ...target,
                                        optimisticQueuedPrompts: pruned,
                                    },
                                },
                            };
                        });
                    } else {
                        removeOptimistic();
                    }
                }
                return response;
            } catch (err) {
                removeOptimistic();
                throw err;
            }
        },

        async editQueuedPrompt(transport, payload) {
            return transport.sendRequest<SdkSessionQueueEditResponse | undefined>(
                MSG.SDK_SESSION_QUEUE_EDIT,
                payload,
            );
        },

        async removeQueuedPrompt(transport, sessionId, promptId) {
            const payload: SdkSessionQueueRemovePayload = { sessionId, promptId };
            await transport.sendRequest(MSG.SDK_SESSION_QUEUE_REMOVE, payload);
        },

        async reorderQueuedPrompt(transport, sessionId, promptId, beforePromptId) {
            const payload: SdkSessionQueueReorderPayload = {
                sessionId,
                promptId,
                beforePromptId,
            };
            await transport.sendRequest(MSG.SDK_SESSION_QUEUE_REORDER, payload);
        },

        async resumeQueue(transport, sessionId, promptId) {
            const payload: SdkSessionQueueResumePayload =
                promptId !== undefined ? { sessionId, promptId } : { sessionId };
            await transport.sendRequest(MSG.SDK_SESSION_QUEUE_RESUME, payload);
        },

        async promoteQueuedPrompt(transport, sessionId, promptId) {
            const payload: SdkSessionQueuePromotePayload = { sessionId, promptId };
            await transport.sendRequest(MSG.SDK_SESSION_QUEUE_PROMOTE, payload);
        },

        async interrupt(transport, sessionId, force, turnId) {
            const payload: SdkSessionInterruptPayload = {
                sessionId,
                ...(force !== undefined ? { force } : {}),
                ...(turnId ? { turnId } : {}),
            };
            await transport.sendRequest(MSG.SDK_SESSION_INTERRUPT, payload);
        },

        async respondRequest(transport, payload) {
            await transport.sendRequest(MSG.SDK_SESSION_RESPOND_REQUEST, payload);
        },

        async answerSecretRequest(transport, payload) {
            await transport.sendRequest(MSG.SDK_SESSION_ANSWER_SECRET, payload);
        },

        async setConfig(transport, payload) {
            await transport.sendRequest(MSG.SDK_SESSION_SET_CONFIG, payload);
        },

        async loadItemDetail(key, transport, sessionId, itemId, field) {
            const current = get().sessions[key];
            const initialItem = current?.itemsById[itemId];
            if (!current || !initialItem || isItemActivelyStreaming(initialItem)) {
                return;
            }
            const loadKey = makeDetailLoadingKey(itemId, field);
            if (current.itemDetailLoading[loadKey]) {
                return;
            }
            const expectedGeneration = current.generation;
            const expectedSnapshotEpoch = current.snapshotEpoch;
            const tokenKey = makeDetailTokenKey(key, loadKey);
            const myToken = ++nextDetailLoadToken;
            activeDetailLoadTokens.set(tokenKey, myToken);

            const isStillCurrent = (): boolean => {
                const live = get().sessions[key];
                return (
                    live !== undefined &&
                    live.generation === expectedGeneration &&
                    live.snapshotEpoch === expectedSnapshotEpoch &&
                    activeDetailLoadTokens.get(tokenKey) === myToken
                );
            };

            set((state) => {
                const target = state.sessions[key];
                if (!target) return state;
                return {
                    sessions: {
                        ...state.sessions,
                        [key]: {
                            ...target,
                            itemDetailLoading: {
                                ...target.itemDetailLoading,
                                [loadKey]: true,
                            },
                        },
                    },
                };
            });

            try {
                let offset = 0;
                const chunks: string[] = [];
                while (true) {
                    if (!isStillCurrent()) return;
                    const payload: SdkSessionItemDetailPayload = {
                        sessionId,
                        itemId,
                        field,
                        offset,
                        limit: SDK_ITEM_DETAIL_CHUNK_LIMIT,
                    };
                    const response = await transport.sendRequest<SdkSessionItemDetailResponse>(
                        MSG.SDK_SESSION_ITEM_DETAIL,
                        payload,
                    );
                    if (!isStillCurrent()) return;
                    chunks.push(response.chunk);
                    if (response.nextOffset === null || response.nextOffset <= offset) {
                        break;
                    }
                    offset = response.nextOffset;
                }

                const fullValue = chunks.join("");
                set((state) => {
                    const target = state.sessions[key];
                    if (
                        !target ||
                        target.generation !== expectedGeneration ||
                        target.snapshotEpoch !== expectedSnapshotEpoch ||
                        activeDetailLoadTokens.get(tokenKey) !== myToken
                    ) {
                        return state;
                    }
                    const nextLoading = omitRecordKey(target.itemDetailLoading, loadKey);
                    const existingItem = target.itemsById[itemId];
                    if (!existingItem || isItemActivelyStreaming(existingItem)) {
                        return {
                            sessions: {
                                ...state.sessions,
                                [key]: {
                                    ...target,
                                    itemDetailLoading: nextLoading,
                                },
                            },
                        };
                    }

                    if (existingItem.kind === "file_search" && field === "output") {
                        return {
                            sessions: {
                                ...state.sessions,
                                [key]: {
                                    ...target,
                                    itemDetailLoading: nextLoading,
                                    fileSearchFullOutputByItemId: {
                                        ...target.fileSearchFullOutputByItemId,
                                        [itemId]: fullValue,
                                    },
                                },
                            },
                        };
                    }

                    const patchedItem = patchFullFieldOnItem(existingItem, field, fullValue);
                    return {
                        sessions: {
                            ...state.sessions,
                            [key]: {
                                ...target,
                                itemDetailLoading: nextLoading,
                                itemsById: {
                                    ...target.itemsById,
                                    [itemId]: patchedItem,
                                },
                            },
                        },
                    };
                });
            } catch (error) {
                set((state) => {
                    const target = state.sessions[key];
                    if (
                        !target ||
                        target.generation !== expectedGeneration ||
                        target.snapshotEpoch !== expectedSnapshotEpoch ||
                        activeDetailLoadTokens.get(tokenKey) !== myToken
                    ) {
                        return state;
                    }
                    const nextLoading = omitRecordKey(target.itemDetailLoading, loadKey);
                    return {
                        sessions: {
                            ...state.sessions,
                            [key]: {
                                ...target,
                                itemDetailLoading: nextLoading,
                            },
                        },
                    };
                });
                throw error;
            } finally {
                if (activeDetailLoadTokens.get(tokenKey) === myToken) {
                    activeDetailLoadTokens.delete(tokenKey);
                }
            }
        },

        loadCommands(key, transport, sessionId) {
            const inFlight = commandLoads.get(key);
            if (inFlight) return inFlight;
            const setEntry = (entry: SdkCommandsState) => {
                set((state) => ({
                    commandsBySession: { ...state.commandsBySession, [key]: entry },
                }));
            };
            const payload: SdkSessionCommandsPayload = { sessionId };
            const finish = (entry: SdkCommandsState) => {
                if (commandLoads.get(key) !== load) return;
                commandLoads.delete(key);
                setEntry(entry);
            };
            const load: Promise<void> = transport
                .sendRequest<SdkSessionCommandsResponse>(MSG.SDK_SESSION_COMMANDS, payload)
                .then(
                    ({ commands }) => finish({ status: "ready", commands }),
                    () => finish({ status: "failed", commands: [] }),
                );
            commandLoads.set(key, load);
            setEntry({
                status: "loading",
                commands: get().commandsBySession[key]?.commands ?? [],
            });
            return load;
        },
    };
});
