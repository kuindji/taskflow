import type {
    AgentLaunchOptions,
    SdkAgentType,
    SdkSessionRespondRequestPayload,
    SdkSessionSetConfigPayload,
    SdkStreamEvent,
} from "@taskflow/shared";

export interface SdkDriverStartContext {
    sessionId: string;
    agentType: SdkAgentType;
    cwd: string;
    env: Record<string, string>;
    agentOptions?: AgentLaunchOptions;
    accountHomeDir?: string;
    systemPrompt: string;
    skillPath: string;
    resumeNativeSessionId?: string;
    /**
     * When resuming an existing SDK session, indicates whether Taskflow's persisted
     * `.sdk.jsonl` transcript contains at least one prior turn/item. When explicitly
     * `false`, drivers whose backend defers native thread persistence until the first
     * turn (e.g. Codex) may recover from a missing native rollout by starting a fresh thread.
     */
    resumeHasPriorTurns?: boolean;
    initialNativeSessionId?: string;
    /** Aborted when owner removal or shutdown cancels startup before `start()` resolves. */
    signal?: AbortSignal;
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

export interface SdkDriverHandle {
    /**
     * When true, `interrupt({ force: true })` and `close()` own full process-tree
     * teardown, so `SdkSessionManager` awaits them directly rather than racing a
     * second fallback `stopProcess(pid)` call that could miss reparented descendants.
     */
    readonly managesProcessTree?: boolean;
    sendPrompt(text: string): Promise<void>;
    interrupt(opts?: { force?: boolean }): Promise<void>;
    respondRequest(payload: Omit<SdkSessionRespondRequestPayload, "sessionId">): Promise<void>;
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
