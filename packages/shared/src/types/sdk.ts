import type { ChatDraftSource } from "./chat-draft";
import type { SdkHtmlRender } from "./html-render";
import type { SdkPendingAttentionKind } from "../utils/pending-kind";
import type { SdkImageAttachment, SdkOutputImage } from "./media";
import type { SdkSecretAnswerItem, SdkSecretRequestItem } from "./secret-request";
import type { SessionStatus } from "./task";

export type SdkTurnStatus = "running" | "completed" | "interrupted" | "failed";

export type SdkItemStatus = "running" | "completed" | "failed";

export type SdkItemDeltaField = "text" | "output" | "diff" | "content" | "markdown";

export interface SdkFileSearchMatch {
    path: string;
    line?: number;
    column?: number;
    preview?: string;
}

export interface SdkTurnItemBase {
    id: string;
    turnId: string;
    createdAt: string;
}

/** The agent that wrote a message. Absent: the owner did. */
export interface SdkMessageSender {
    sessionId: string;
    /** The sender's chat name when it wrote. */
    label: string;
    /** False for an agent in a terminal, which can't get an answer. */
    canReply: boolean;
}

/**
 * A message sent into a running turn. `sent`: the agent has read it, or can't tell when it does.
 * `waiting`: it reads the message once what it runs lets go. `unread`: the turn ended first.
 */
export const SDK_STEER_STATES = ["waiting", "sent", "unread"] as const;
export type SdkSteerState = (typeof SDK_STEER_STATES)[number];

export interface SdkUserMessageItem extends SdkTurnItemBase {
    kind: "user_message";
    text: string;
    textTruncated?: boolean;
    /** Images sent with the prompt (≤ `MEDIA_LIMITS.maxAttachments`). */
    attachments?: SdkImageAttachment[];
    sender?: SdkMessageSender;
    /** Absent: the message started its turn. */
    steer?: SdkSteerState;
}

type SdkAssistantMessagePhase = "commentary" | "final_answer";

export interface SdkAssistantMessageItem extends SdkTurnItemBase {
    kind: "assistant_message";
    text: string;
    textTruncated?: boolean;
    streaming: boolean;
    /** The provider's own mark for a note between steps or a reply (Codex, Claude); absent when unknown. */
    phase?: SdkAssistantMessagePhase;
    /** Images the agent generated (Codex), ≤ 8. Kept apart from `text` so truncation can't hide them. */
    generatedImages?: { path: string }[];
}

export interface SdkReasoningItem extends SdkTurnItemBase {
    kind: "reasoning";
    text: string;
    textTruncated?: boolean;
    streaming: boolean;
}

export interface SdkCommandExecutionItem extends SdkTurnItemBase {
    kind: "command_execution";
    command: string;
    cwd?: string;
    status: SdkItemStatus;
    output: string;
    outputTruncated?: boolean;
    /** Only a preview was sent, and the full output is short: load it when the row is opened. */
    outputDeferred?: boolean;
    exitCode?: number | null;
}

export interface SdkFileChangeItem extends SdkTurnItemBase {
    kind: "file_change";
    path: string;
    operation: "create" | "edit" | "delete" | "rename";
    additions?: number;
    deletions?: number;
    diff?: string;
    diffTruncated?: boolean;
    status: SdkItemStatus;
}

export interface SdkFileReadItem extends SdkTurnItemBase {
    kind: "file_read";
    path: string;
    startLine?: number;
    endLine?: number;
    content?: string;
    contentTruncated?: boolean;
    status: SdkItemStatus;
}

export interface SdkFileSearchItem extends SdkTurnItemBase {
    kind: "file_search";
    query: string;
    pattern?: string;
    matches?: SdkFileSearchMatch[];
    totalMatches?: number;
    outputTruncated?: boolean;
    status: SdkItemStatus;
}

export interface SdkToolCallItem extends SdkTurnItemBase {
    /** Set by the backend when an html_render call completes. */
    htmlRender?: SdkHtmlRender;
    kind: "tool_call";
    toolName: string;
    inputSummary?: string;
    inputJson?: string;
    output?: string;
    outputTruncated?: boolean;
    /** As for a command. */
    outputDeferred?: boolean;
    /** Images in the tool result, stored by the backend (≤ `MEDIA_LIMITS.maxOutputImages`). */
    outputImages?: SdkOutputImage[];
    status: SdkItemStatus;
}

export interface SdkProposedPlanItem extends SdkTurnItemBase {
    kind: "proposed_plan";
    markdown: string;
    markdownTruncated?: boolean;
    streaming: boolean;
    status: "proposed" | "approved" | "rejected";
}

export interface SdkTodoEntry {
    id?: string;
    text: string;
    status: "pending" | "in_progress" | "completed";
}

export interface SdkTodoListItem extends SdkTurnItemBase {
    kind: "todo_list";
    items: SdkTodoEntry[];
}

export interface SdkErrorItem extends SdkTurnItemBase {
    kind: "error";
    message: string;
    code?: string;
}

export type SdkTurnItem =
    | SdkUserMessageItem
    | SdkAssistantMessageItem
    | SdkReasoningItem
    | SdkCommandExecutionItem
    | SdkFileChangeItem
    | SdkFileReadItem
    | SdkFileSearchItem
    | SdkToolCallItem
    | SdkProposedPlanItem
    | SdkTodoListItem
    | SdkErrorItem
    | SdkSecretRequestItem
    | SdkSecretAnswerItem;

export type SdkApprovalDecision = "allow_once" | "allow_session" | "allow_always" | "deny";

export type SdkApprovalRequestKind =
    "command" | "file_change" | "file_read" | "tool" | "permission" | "plan";

export interface SdkPendingApprovalRequest {
    requestId: string;
    sessionId: string;
    turnId: string;
    kind: "approval";
    requestKind: SdkApprovalRequestKind;
    title: string;
    detail?: string;
    detailTruncated?: boolean;
    command?: string;
    filePath?: string;
    planItemId?: string;
    supportsFeedback?: boolean;
    createdAt: string;
    options: SdkApprovalDecision[];
}

export interface SdkUserInputOption {
    label: string;
    description?: string;
    value?: string;
}

export interface SdkUserInputQuestion {
    id: string;
    header?: string;
    question: string;
    multiSelect?: boolean;
    options?: SdkUserInputOption[];
    allowFreeText?: boolean;
    isSecret?: boolean;
    required?: boolean;
    allowEmpty?: boolean;
}

export interface SdkPendingUserInputRequest {
    requestId: string;
    sessionId: string;
    turnId: string;
    kind: "user_input";
    createdAt: string;
    questions: SdkUserInputQuestion[];
}

export type SdkPendingRequest = SdkPendingApprovalRequest | SdkPendingUserInputRequest;

/** How full the agent's context is after its latest model call; not a cumulative total. */
export interface SdkContextUsage {
    /** 0 when a reset or compaction left the size unknown until the next model call. */
    contextTokens?: number;
    /** The model's context limit; 0 or absent until the agent reports it for the current model. */
    contextWindowTokens?: number;
}

export interface SdkUsageTotals extends SdkContextUsage {
    inputTokens?: number;
    outputTokens?: number;
    cacheReadTokens?: number;
    cacheWriteTokens?: number;
    totalCostUsd?: number;
}

export interface SdkTurnSummary {
    turnId: string;
    status: SdkTurnStatus;
    startedAt: string;
    finishedAt?: string;
    usage?: SdkUsageTotals;
    error?: string;
}

export interface SdkSessionConfig {
    model?: string;
    effort?: string;
    permissionMode?: string;
    approvalPolicy?: string;
    sandbox?: string;
    mode?: string;
    options?: Record<string, unknown>;
}

export type SdkSessionRuntimeStatus =
    "initializing" | "idle" | "working" | "attention" | "closed" | "error";

/** Work an agent left running outside its turns. */
export interface SdkBackgroundWork {
    /** Shell commands. */
    commands: number;
    /** Everything else, such as background subagents. */
    other: number;
}

export type SdkPromptFollowUpMode = "queue" | "steer";

export interface SdkQueuedPrompt {
    id: string;
    revision: number;
    text: string;
    attachments?: SdkImageAttachment[];
    createdAt: string;
    /** Echoed client correlation id when submitted with `clientMessageId`. */
    clientMessageId?: string;
    /**
     * Set when dispatch or steer failed after the request may have reached the agent
     * without positive rejection. Held until the user sends again, edits, or removes it.
     */
    deliveryState?: "uncertain";
    /** Went before the queue. The next such message goes behind it, so they keep their order. */
    ahead?: true;
    sender?: SdkMessageSender;
}

export interface SdkSessionQueueState {
    revision: number;
    queuedPrompts: SdkQueuedPrompt[];
    queueHeld: boolean;
    activeSteering?: boolean;
}

export interface SdkSessionQueueChangedEvent extends SdkSessionQueueState {
    sessionId: string;
    generation: string;
}

export interface SdkSessionSnapshot {
    sessionId: string;
    generation: string;
    lastSequence: number;
    status: SdkSessionRuntimeStatus;
    activeTurnId: string | null;
    turns: SdkTurnSummary[];
    items: SdkTurnItem[];
    pendingRequests: SdkPendingRequest[];
    /** Requests for a key that need the owner (`isOpenSecretRequest`); absent when there are none. */
    openSecretRequests?: SdkSecretRequestItem[];
    hasMoreHistory: boolean;
    historyCursor?: string;
    usage?: SdkUsageTotals;
    config?: SdkSessionConfig;
    error?: string;
    /** The agent accepts image attachments in prompts. */
    imageInput?: boolean;
    /** The live driver supports mid-turn steering. */
    activeSteering?: boolean;
    queuedPrompts?: SdkQueuedPrompt[];
    queueHeld?: boolean;
    queueRevision?: number;
    /** What the agent waits for between turns; dev servers are left out. */
    backgroundWork?: SdkBackgroundWork;
}

export type SdkStreamEvent =
    | {
          type: "turn.started";
          turnId: string;
          startedAt: string;
      }
    | {
          type: "turn.completed";
          turnId: string;
          status: Exclude<SdkTurnStatus, "running">;
          finishedAt: string;
          usage?: SdkUsageTotals;
          error?: string;
      }
    | {
          type: "item.upsert";
          item: SdkTurnItem;
      }
    | {
          type: "item.delta";
          turnId: string;
          itemId: string;
          field: SdkItemDeltaField;
          delta: string;
      }
    | {
          type: "request.opened";
          request: SdkPendingRequest;
      }
    | {
          type: "request.resolved";
          requestId: string;
          decision?: SdkApprovalDecision;
          answers?: Record<string, string | string[]>;
      }
    | {
          type: "session.status";
          status: SdkSessionRuntimeStatus;
          error?: string;
      }
    | {
          type: "session.config";
          config: SdkSessionConfig;
      }
    | {
          type: "session.usage";
          usage: SdkUsageTotals;
      }
    | {
          /** Live only, never in the transcript. */
          type: "session.background";
          work: SdkBackgroundWork;
      };

export interface SdkStreamEnvelope {
    sessionId: string;
    generation: string;
    sequence: number;
    timestamp: string;
    event: SdkStreamEvent;
}

export interface SdkSessionSubscribePayload {
    sessionId: string;
    afterGeneration?: string;
    afterSequence?: number;
}

export type SdkSessionSubscribeResponse =
    | {
          kind: "snapshot";
          snapshot: SdkSessionSnapshot;
      }
    | {
          kind: "delta";
          sessionId: string;
          generation: string;
          events: SdkStreamEnvelope[];
          lastSequence: number;
          queueState?: SdkSessionQueueState;
      };

export interface SdkSessionUnsubscribePayload {
    sessionId: string;
}

export interface SdkSessionResyncEvent {
    sessionIds: string[];
}

/** `SdkSessionSnapshot.generation` of a read-only transcript; never a live generation. */
export const SDK_TRANSCRIPT_GENERATION = "transcript";

export interface SdkSessionTranscriptPayload {
    sessionId: string;
}

export interface SdkSessionTranscriptResponse {
    snapshot: SdkSessionSnapshot;
}

export interface SdkSessionHistoryPagePayload {
    sessionId: string;
    cursor: string;
    limitBytes?: number;
    /** Gallery lookup. Skip unrelated rows and large tool outputs, keeping transcript cursors. */
    imageCandidatesOnly?: boolean;
}

export interface SdkSessionHistoryPageResponse {
    items: SdkTurnItem[];
    nextCursor: string | null;
    hasMore: boolean;
}

export interface SdkSessionPromptPayload {
    sessionId: string;
    text: string;
    /** Ids of uploaded attachments (`AttachmentUploadCreateResponse.attachmentId`). */
    attachments?: string[];
    /** Follow-up delivery mode when a turn is already active (defaults to `"queue"`). */
    mode?: SdkPromptFollowUpMode;
    /** Optional client correlation id echoed on queued prompts for optimistic reconciliation. */
    clientMessageId?: string;
    /** The unsent text this message was; the backend then empties it. */
    draft?: ChatDraftSource;
}

export interface SdkSessionPromptResponse {
    success: true;
    disposition: "started" | "queued" | "steered";
    queuedPromptId?: string;
    queueRevision?: number;
}

export interface SdkBroadcastTargetsResponse {
    count: number;
}

export interface SdkBroadcastPayload {
    /** Chosen by the client and kept for a retry, so that no chat gets the message twice. */
    broadcastId: string;
    text: string;
}

interface SdkBroadcastChat {
    sessionId: string;
    label: string;
}

export interface SdkBroadcastResponse {
    /** Chats that have it. */
    sent: number;
    /** Chats that get it when their current turn ends. */
    queued: number;
    /** Taskflow is about to restart: what is `queued` goes out afterwards. */
    restarting: boolean;
    /** It waits in a queue that is on hold. */
    paused: SdkBroadcastChat[];
    failed: (SdkBroadcastChat & { error: string })[];
}

export interface SdkSessionQueueEditPayload {
    sessionId: string;
    promptId: string;
    expectedRevision?: number;
    text: string;
    /** Existing claimed attachment ids to retain; omitted keeps all current attachments. */
    keepAttachmentIds?: string[];
    /** Newly uploaded pending attachment ids to claim and append. */
    attachments?: string[];
    /** Atomically saves and promotes/steers this prompt in one backend operation. */
    promote?: boolean;
}

export interface SdkSessionQueueEditResponse {
    success: true;
    /** Authoritative revision committed by this edit. */
    committedRevision?: number;
    /** Set when the edit itself committed, but the follow-up promote/steer failed. */
    promoteError?: string;
}

export interface SdkSessionQueueRemovePayload {
    sessionId: string;
    promptId: string;
}

export interface SdkSessionQueueReorderPayload {
    sessionId: string;
    promptId: string;
    beforePromptId: string | null;
}

export interface SdkSessionQueueResumePayload {
    sessionId: string;
    promptId?: string;
}

export interface SdkSessionQueuePromotePayload {
    sessionId: string;
    promptId: string;
}

export interface SdkSessionInterruptPayload {
    sessionId: string;
    force?: boolean;
    /** Optional expected active turn id so a late interrupt does not stop a newer turn. */
    turnId?: string;
}

/** Marks an SDK session's unseen outcome seen: the user is looking at the session. */
export interface SdkSessionVisitPayload {
    sessionId: string;
    outcome: string;
}

export interface SdkSessionRespondRequestPayload {
    sessionId: string;
    requestId: string;
    decision?: SdkApprovalDecision;
    feedback?: string;
    answers?: Record<string, string | string[]>;
}

export interface SdkSessionSetConfigPayload {
    sessionId: string;
    model?: string;
    effort?: string;
    permissionMode?: string;
    approvalPolicy?: string;
    sandbox?: string;
    mode?: string;
    options?: Record<string, unknown>;
}

export interface SdkSessionItemDetailPayload {
    sessionId: string;
    itemId: string;
    field: SdkItemDeltaField;
    offset?: number;
    limit?: number;
}

export interface SdkSessionItemDetailResponse {
    chunk: string;
    nextOffset: number | null;
    totalBytes: number;
}

/** Something the agent can run when a prompt starts with `/name`. */
export interface SdkCommand {
    /** Without the leading slash. */
    name: string;
    description: string;
    argumentHint?: string;
    aliases?: string[];
    kind: "command" | "skill";
}

/** Opening messages from other chats in this chat's workspace, newest first. */
export interface SdkSessionStartersPayload {
    sessionId: string;
}

export interface SdkSessionStartersResponse {
    starters: string[];
}

export interface SdkSessionCommandsPayload {
    sessionId: string;
}

export interface SdkSessionCommandsResponse {
    commands: SdkCommand[];
}

export type SdkSessionEventBroadcast = SdkStreamEnvelope;

export interface SdkPendingRequestsChangedEvent {
    sessionId: string;
    count: number;
    /** The oldest open request's kind; absent when `count` is 0. */
    kind?: SdkPendingAttentionKind;
    /** When the oldest open request opened; absent when `count` is 0. */
    since?: string;
    /** The oldest open request, when a list can show all of it with its buttons. */
    approval?: SdkPendingApprovalRequest;
    /** Set only when this broadcast was caused by a request opening: that request's kind and id. */
    openedKind?: SdkPendingAttentionKind;
    openedRequestId?: string;
}

export interface SdkPendingRequestsListResponse {
    counts: Record<string, number>;
    statuses?: Record<string, SessionStatus>;
    kinds?: Record<string, SdkPendingAttentionKind>;
    /** SDK sessions with an unseen outcome, by id (see `SessionStatusEvent.outcome`). */
    outcomes?: Record<string, string>;
    /** When each session's oldest open request opened. */
    since?: Record<string, string>;
    /** See `SdkPendingRequestsChangedEvent.approval`. */
    approvals?: Record<string, SdkPendingApprovalRequest>;
    /** When each unseen outcome was recorded; a session whose time is unknown is absent. */
    outcomeTimes?: Record<string, string>;
}
