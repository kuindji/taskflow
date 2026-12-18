import type {
    SdkAgentType,
    SdkSessionConfig,
    SdkSessionRuntimeStatus,
    SdkTurnStatus,
    SdkUsageTotals,
    WsEvent,
} from "@taskflow/shared";

export interface SdkTransport {
    sendRequest<TRes>(type: string, payload: unknown): Promise<TRes>;
    subscribeEvents(handler: (event: WsEvent) => void): () => void;
    onReconnect?(handler: () => void): () => void;
}

export interface SdkSessionHostCallbacks {
    onOpenFile?: (path: string, line?: number) => void;
    onOpenDiff?: (path: string) => void;
}

export interface SdkSessionMeta {
    agentType?: SdkAgentType;
    state: SdkSessionRuntimeStatus;
    turnStatus: SdkTurnStatus | null;
    activeTurnId: string | null;
    model?: string;
    effort?: string;
    permissionMode?: string;
    approvalPolicy?: string;
    sandbox?: string;
    mode?: string;
    config?: SdkSessionConfig;
    usage?: SdkUsageTotals;
    error?: string;
    /** The agent takes images with a prompt. */
    imageInput?: boolean;
}

export interface SdkConfigOption {
    value: string;
    label: string;
}

export interface SdkComposerConfigOptions {
    models?: readonly SdkConfigOption[];
    efforts?: readonly SdkConfigOption[];
    permissionModes?: readonly SdkConfigOption[];
    permissionField?: "permissionMode" | "approvalPolicy" | "mode";
}
