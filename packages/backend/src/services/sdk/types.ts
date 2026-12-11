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
    initialNativeSessionId?: string;
    /** Aborted when owner removal or shutdown cancels startup before `start()` resolves. */
    signal?: AbortSignal;
}

export interface SdkDriverCallbacks {
    onEvent(event: SdkStreamEvent): void;
    onNativeSessionId(nativeSessionId: string): void;
    onChildPid?(pid: number, startedAt?: string): void;
    onExit(exitCode: number, error?: string): void;
}

export interface SdkDriverHandle {
    sendPrompt(text: string): Promise<void>;
    interrupt(opts?: { force?: boolean }): Promise<void>;
    respondRequest(payload: Omit<SdkSessionRespondRequestPayload, "sessionId">): Promise<void>;
    setConfig?(payload: Omit<SdkSessionSetConfigPayload, "sessionId">): Promise<void>;
    close(): Promise<void>;
    getPid?(): number | null;
}

export interface SdkSessionDriver {
    readonly supportedAgents: readonly SdkAgentType[];
    start(ctx: SdkDriverStartContext, callbacks: SdkDriverCallbacks): Promise<SdkDriverHandle>;
}
