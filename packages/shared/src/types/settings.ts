import type { SdkPromptFollowUpMode } from "./sdk";
import type {
    AgentType,
    AgentAccount,
    ClaudePermissionMode,
    ClaudeEffortLevel,
    CodexSandboxMode,
    CodexApprovalPolicy,
    CodexReasoningEffort,
    PiThinkingLevel,
    KimiPermissionMode,
    AntigravityEffortLevel,
    AntigravityMode,
    SessionMode,
} from "./agent";

export interface GeneralSettings {
    fontFamily: string;
    fontSize: number;
    defaultAgent: AgentType;
    /** How new interactive agent launches run when no mode is chosen. */
    defaultSessionMode: SessionMode;
    defaultRuntime: string;
    favoriteAgents: AgentType[];
    confirmBeforeExit: boolean;
}

export interface ClaudeSettings {
    defaultModel: string;
    defaultEffort: ClaudeEffortLevel | "default";
    permissionMode: ClaudePermissionMode | "default";
    accounts: AgentAccount[];
    /** Account id or "default". */
    defaultAccount: string;
    /** SDK sessions stay on the SDK this release was built with. */
    useBuiltInSdk: boolean;
    /** An SDK chat in bypass mode doesn't put the commands and file changes to the owner that Claude still asks about. */
    neverAskInBypass: boolean;
    /** Context size in tokens at which the agent compacts by itself. Unset: the CLI decides. */
    autoCompactTokens?: number;
}

export interface CodexSettings {
    defaultModel: string;
    defaultReasoningEffort: CodexReasoningEffort | "default";
    sandbox: CodexSandboxMode;
    approvalPolicy: CodexApprovalPolicy;
    dangerouslyBypassApprovalsAndSandbox: boolean;
    accounts: AgentAccount[];
    /** Account id or "default". */
    defaultAccount: string;
    /** Context size in tokens at which the agent compacts by itself. Unset: the CLI decides. */
    autoCompactTokens?: number;
}

export interface OpenCodeSettings {
    defaultModel: string;
    autoApprove: boolean;
}

export interface PiSettings {
    defaultModel: string;
    thinking: PiThinkingLevel;
    tools: string;
}

export interface KimiSettings {
    defaultModel: string;
    permissionMode: KimiPermissionMode;
}

export interface AntigravitySettings {
    defaultModel: string;
    defaultEffort: AntigravityEffortLevel | "default";
    mode: AntigravityMode;
    sandbox: boolean;
    dangerouslySkipPermissions: boolean;
    remoteControl: boolean;
}

export interface TerminalSettings {
    fontFamily: string;
    fontSize: number;
    defaultShell: string;
}

/** SDK chat display preferences. */
export interface ChatSettings {
    fontFamily: string;
    fontSize: number;
    /** Hide thinking steps, tool calls, and commands in SDK chat, showing only a working indicator. */
    hideWorkDetails: boolean;
    /** What happens when submitting a message while an SDK agent is working. */
    followUpBehavior: SdkPromptFollowUpMode;
}

export type MarkdownWidth = "narrow" | "medium" | "wide" | "full";

export interface EditorSettings {
    fontFamily: string;
    fontSize: number;
    wordWrap: boolean;
    internalEditor: string;
    externalEditor: string;
    markdownWidth: MarkdownWidth;
}

export interface WindowSettings {
    x?: number;
    y?: number;
    width: number;
    height: number;
    isMaximized: boolean;
}

export interface PanelSettings {
    sidebarWidth: number;
    fileExplorerWidth: number;
    taskInfoWidth: number;
    flowPanelWidth: number;
    compactSidebar: boolean;
    collapsedProjectIds: string[];
    wikiRailOpen: boolean;
    wikiRailWidth: number;
    markdownEditorPosition?: { x: number; y: number };
    markdownEditorSize?: { width: number; height: number };
}

export interface LayoutSettings {
    window: WindowSettings;
    panels: PanelSettings;
}

export interface RemoteAgentSettings {
    autoStart: boolean;
    appName: string;
    headless: boolean;
    permissionMode: ClaudePermissionMode | "default";
}

export interface AppearanceSettings {
    theme: string;
}

export interface NetworkSettings {
    /** Advertise this backend on the local network so other clients can find it. */
    discoverable: boolean;
    /** What other machines call this backend. Empty means use the hostname. */
    displayName: string;
}

export interface MobileAccessSettings {
    enabled: boolean;
    tailscalePort: number;
}

export interface AppSettings {
    general: GeneralSettings;
    terminal: TerminalSettings;
    editor: EditorSettings;
    chat: ChatSettings;
    layout: LayoutSettings;
    claude: ClaudeSettings;
    codex: CodexSettings;
    opencode: OpenCodeSettings;
    pi: PiSettings;
    kimi: KimiSettings;
    antigravity: AntigravitySettings;
    appearance: AppearanceSettings;
    remoteAgent: RemoteAgentSettings;
    network: NetworkSettings;
    mobileAccess: MobileAccessSettings;
}

type NullablePartial<T> = { [K in keyof T]?: T[K] | null };

/** The backend's data folder, as Settings shows and changes it. */
export interface DataDirInfo {
    dataDir: string;
    baseDir: string;
    isDefault: boolean;
    /** The target already holds Taskflow data and nothing changed; resend with a mode. */
    conflict?: boolean;
    /** The change is committed and the backend is restarting to use the new folder. */
    restarting?: boolean;
}

/** Broadcast after every settings write so each attached client drops stale defaults. */
export interface SettingsUpdatedEvent {
    settings: AppSettings;
}

export interface SettingsUpdatePayload {
    general?: NullablePartial<GeneralSettings>;
    terminal?: NullablePartial<TerminalSettings>;
    editor?: NullablePartial<EditorSettings>;
    chat?: NullablePartial<ChatSettings>;
    layout?: {
        window?: NullablePartial<WindowSettings>;
        panels?: NullablePartial<PanelSettings>;
    };
    claude?: NullablePartial<ClaudeSettings>;
    codex?: NullablePartial<CodexSettings>;
    opencode?: NullablePartial<OpenCodeSettings>;
    pi?: NullablePartial<PiSettings>;
    kimi?: NullablePartial<KimiSettings>;
    antigravity?: NullablePartial<AntigravitySettings>;
    appearance?: NullablePartial<AppearanceSettings>;
    remoteAgent?: NullablePartial<RemoteAgentSettings>;
    network?: NullablePartial<NetworkSettings>;
    mobileAccess?: NullablePartial<MobileAccessSettings>;
}
