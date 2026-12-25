import type {
    SdkAgentType,
    SdkBackgroundWork,
    SdkSessionConfig,
    SdkSessionRuntimeStatus,
    SdkTurnStatus,
    SdkUsageTotals,
    WsEvent,
} from "@taskflow/shared";

export interface SdkTransport {
    /** `timeoutMs`: for a request that may take longer than the host's usual limit. */
    sendRequest<TRes>(type: string, payload: unknown, timeoutMs?: number): Promise<TRes>;
    subscribeEvents(handler: (event: WsEvent) => void): () => void;
    onReconnect?(handler: () => void): () => void;
}

/** What the host knows about its backend's chat media support, from the `SYSTEM_INFO` handshake. */
export interface SdkSessionMedia {
    /** The backend's HTTP origin; minted media URLs are relative to it. */
    origin: string;
    /** The backend advertises `SystemInfo.media`: media URLs can be minted. */
    readSupported: boolean;
    /** The backend takes image uploads with prompts. */
    attachmentsSupported: boolean;
    htmlRenderSupported: boolean;
}

/** A file or folder on the chat's machine. */
export interface FoundFile {
    /** Absolute. */
    path: string;
    isDirectory: boolean;
}

export interface SdkSessionHostCallbacks {
    onOpenFile?: (path: string, line?: number) => void;
    /**
     * The file or folder that a path in a message names: looked for in the session's folder, then
     * in `folders` (as the message spells them). Null when there is none. Without it only links
     * open files, not paths in inline code.
     */
    findFile?: (path: string, folders: readonly string[]) => Promise<FoundFile | null>;
    /** Shows a folder that `findFile` found. */
    onOpenFolder?: (path: string) => void;
    onOpenDiff?: (path: string) => void;
    /**
     * Downloads a minted media URL (absolute, on this chat's backend, served as an attachment)
     * as a streaming download, never through a renderer blob.
     */
    onDownloadMedia?: (url: string) => void;
    /** Opens a clicked web link inside the app; outside it when absent. */
    onOpenUrl?: (url: string) => void;
    /** Opens a web URL outside the app (the system browser); a new tab when absent. */
    onOpenExternalUrl?: (url: string) => void;
    /** Opens another chat of this machine; null when it isn't open any more. Absent: names are plain text. */
    chatOpener?: (sessionId: string) => (() => void) | null;
    /**
     * The text that names these files to the agent, for the ones it can't take as images; null
     * when it can't reach them. Without it only images can be added.
     */
    filePathText?: (files: File[]) => string | null;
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
    /** The live driver supports mid-turn steering. */
    activeSteering?: boolean;
    /** What the agent waits for between turns. */
    backgroundWork?: SdkBackgroundWork;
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
