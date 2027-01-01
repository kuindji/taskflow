import type { HtmlRenderTakeQuery } from "../html-render/render-ledger";
import type { SdkHtmlRender } from "@taskflow/shared";
import type {
    AgentLaunchOptions,
    SdkAgentType,
    SdkBackgroundWork,
    SdkCommand,
    SdkImageAttachment,
    SdkOutputImage,
    SdkSessionConfig,
    SdkSessionRespondRequestPayload,
    SdkSessionSetConfigPayload,
    SdkStreamEvent,
    SdkUsageTotals,
} from "@taskflow/shared";
import type { ClientContext } from "../../ws/router";

export type SdkResumedProposedPlan =
    | {
          kind?: "proposed_plan";
          planId: string;
          itemId: string;
          turnId: string;
          createdAt: string;
          markdown: string;
      }
    | {
          kind: "todo_list";
          planId: string;
          itemId: string;
          turnId: string;
          createdAt: string;
      };

/** Where a driver stores the images a tool returned. One per session. */
export interface SdkMediaSink {
    claimHtmlPreviewImage?(
        itemId: string,
        previewId: string,
    ): { image: SdkOutputImage; digest: string } | null;
    /**
     * Decodes, sniffs and writes synchronously, so a tool completion is never published
     * after its turn settles. Null when over limits, over the session budget, or not a
     * sendable image. Saving an index already stored returns the stored entry. A previewId
     * lets index zero adopt the matching staged PNG without a second budget reservation.
     */
    saveToolImage(
        itemId: string,
        index: number,
        base64: string,
        claimedMime: string | undefined,
        previewId?: string,
    ): SdkOutputImage | null;
}

export interface SdkDriverStartContext {
    sessionId: string;
    agentType: SdkAgentType;
    cwd: string;
    env: Record<string, string>;
    agentOptions?: AgentLaunchOptions;
    accountHomeDir?: string;
    /** Codex only: Claude takes its limit from `env`. */
    autoCompactTokens?: number;
    systemPrompt: string;
    skillPath: string;
    resumeNativeSessionId?: string;
    /**
     * When resuming an existing SDK session, indicates whether Taskflow's persisted
     * `.sdk.jsonl` transcript contains at least one prior turn/item. When explicitly
     * `false`, drivers whose backend defers native thread persistence until the first
     * turn start a fresh thread: Codex when the native rollout is missing, Claude always
     * (under the same id).
     */
    resumeHasPriorTurns?: boolean;
    /**
     * When resuming an existing SDK session, indicates whether Taskflow's persisted
     * `.sdk.jsonl` transcript contains at least one prior non-slash `user_message`
     * sent to the model. Drivers that rely on a first-prompt `<taskflow-context>`
     * fallback keep the fallback armed when this is `false` (e.g. slash-only history).
     */
    resumeHasPriorModelPrompt?: boolean;
    /**
     * When resuming an existing SDK session, the last effective `SdkSessionConfig`
     * observed in `.sdk.jsonl` so drivers restore mid-session policy/mode/model overrides
     * rather than silently reverting to initial launch options.
     */
    resumeConfig?: SdkSessionConfig;
    /**
     * When resuming an existing SDK session, the last cumulative `SdkUsageTotals`
     * observed in `.sdk.jsonl` so drivers seed their session-usage accumulator rather
     * than resetting session token totals to zero on resumed turns.
     */
    resumeUsage?: SdkUsageTotals;
    /**
     * When resuming an existing SDK session, open (`status: "proposed"`) plan items
     * recovered from retained `.sdk.jsonl` records so subsequent protocol withdrawal
     * notifications (e.g. ACP v2 `plan_removed`) update the existing card in place.
     */
    resumeProposedPlans?: SdkResumedProposedPlan[];
    initialNativeSessionId?: string;
    media: SdkMediaSink;
    mcp: { url: string; authorization: string };
    htmlRenders: { take(query: HtmlRenderTakeQuery): SdkHtmlRender | null };
    /** Aborted when owner removal or shutdown cancels startup before `start()` resolves. */
    signal?: AbortSignal;
    /** How long each step of the start may take, instead of the driver's own limit. */
    startTimeoutMs?: number;
}

export interface SdkDriverCallbacks {
    onEvent(event: SdkStreamEvent): void;
    onNativeSessionId(nativeSessionId: string): void;
    onChildPid?(pid: number, startedAt?: string): void;
    /**
     * Fired as soon as the agent process/stream ends, even before descendant teardown
     * confirms, so the host can revoke the scoped `sdk-agent` token immediately while
     * keeping the session retained for teardown retries.
     */
    onProcessExit?(): void;
    onExit(exitCode: number, error?: string): void;
}

/** A claimed attachment handed to a driver: `file` is its absolute path in the media store. */
export interface SdkPromptImage extends SdkImageAttachment {
    file: string;
}

/** The wire attachment of a prompt image: everything but its media-store `file`. */
export function promptImageAttachment(image: SdkPromptImage): SdkImageAttachment {
    const { file: _file, ...attachment } = image;
    return attachment;
}

/** Signals that a driver rejected a prompt/steer BEFORE handing it off to the agent peer. */
export class SdkDefinitivePreDeliveryError extends Error {
    constructor(message: string, options?: ErrorOptions) {
        super(message, options);
        this.name = "SdkDefinitivePreDeliveryError";
    }
}

/** Signals that the live agent peer confirmed mid-turn steering is unsupported. */
export class SdkSteerUnsupportedError extends SdkDefinitivePreDeliveryError {
    constructor(message: string, options?: ErrorOptions) {
        super(message, options);
        this.name = "SdkSteerUnsupportedError";
    }
}

export interface SdkSteerOptions {
    /**
     * The owner sent it: work that the agent waits for goes on in the background, so that the agent
     * reads the message now. Only an agent that can do so does.
     */
    readNow?: boolean;
}

export interface SdkDriverHandle {
    /**
     * When true, `interrupt({ force: true })` and `close()` own full process-tree
     * teardown, so `SdkSessionManager` awaits them directly rather than racing a
     * second fallback `stopProcess(pid)` call that could miss reparented descendants.
     */
    readonly managesProcessTree?: boolean;
    /** The agent accepts image attachments in prompts (ACP: `promptCapabilities.image`). Absent = no. */
    readonly imageInput?: boolean;
    /** The driver supports injecting a user message into an actively running turn. */
    readonly activeSteering?: boolean;
    /** True while the running or starting turn is one that takes no steering. Absent = never. */
    steeringPaused?(): boolean;
    /** Optional synchronous pre-enqueue / pre-edit validation (throws `SdkDefinitivePreDeliveryError`). */
    validatePrompt?(text: string, images?: SdkPromptImage[]): void;
    /**
     * `images` are claimed attachments (files in the session's media store). The driver's own
     * canonical user item carries them as `attachments`; `text` may be empty when images are given.
     */
    sendPrompt(text: string, images?: SdkPromptImage[]): Promise<void>;
    /** Injects a user message into the currently active turn without starting a new turn. */
    steerPrompt?(text: string, images?: SdkPromptImage[], opts?: SdkSteerOptions): Promise<void>;
    interrupt(opts?: { force?: boolean }): Promise<void>;
    respondRequest(payload: Omit<SdkSessionRespondRequestPayload, "sessionId">): Promise<void>;
    /** What the agent can run right now when a prompt starts with `/name`. Absent = nothing to offer. */
    listCommands?(): Promise<SdkCommand[]>;
    setConfig?(payload: Omit<SdkSessionSetConfigPayload, "sessionId">): Promise<void>;
    close(): Promise<void>;
    /**
     * Resolves once any in-flight OS termination-signal pass (e.g. Windows per-PID
     * `taskkill` loop across captured descendants) has finished, even if exit
     * verification itself timed out.
     */
    waitForPendingSignals?(): Promise<void>;
    /** Returns true while process-tree discovery or termination signaling is actively in flight. */
    hasPendingSignals?(): boolean;
    getPid?(): number | null;
    /**
     * Background work running right now, dev servers included. Absent = the agent can't tell.
     * A driver that has it sends `session.background` whenever it changes.
     */
    backgroundWork?(): SdkBackgroundWork;
}

export interface SdkSessionDriver {
    readonly supportedAgents: readonly SdkAgentType[];
    /**
     * When true, `start()` honors `ctx.signal` by stopping its own child process tree
     * before rejecting, so `session-lifecycle.ts` awaits `start()` cleanup on cancellation
     * instead of racing a separate `forceStopPid()` check.
     */
    readonly managesProcessTree?: boolean;
    /** Returns true while any session owned by this driver (including aborted startup) is actively discovering or signaling descendants. */
    hasPendingSignals?(): boolean;
    start(ctx: SdkDriverStartContext, callbacks: SdkDriverCallbacks): Promise<SdkDriverHandle>;
}

/** A non-live SDK session's persisted transcript, handed to a transcript read. */
export interface SdkTranscriptSource {
    agentType: SdkAgentType;
    /** Changes whenever the persisted log does (owner, size, mtime). */
    version: string;
    readRecords: () => Promise<string[]>;
}

/**
 * Resolves and authorizes a non-live SDK session and runs `build` over its persisted
 * transcript, serialized with that session's appends, moves, close, and resume commit.
 * Throws `SdkSessionLiveError` when the session is published live.
 */
export type SdkTranscriptLoader = <T>(
    sessionId: string,
    callerCtx: ClientContext | undefined,
    build: (source: SdkTranscriptSource) => Promise<T>,
) => Promise<T>;
