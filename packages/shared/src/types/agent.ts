type AgentType = "claude" | "codex" | "opencode" | "pi" | "kimi" | "antigravity";

type SessionMode = "cli" | "sdk";

/** A mode saved on an action, flow step or schedule; "default" follows the machine's setting. */
type SavedSessionMode = SessionMode | "default";

const ALL_AGENT_TYPES: AgentType[] = ["claude", "codex", "opencode", "pi", "kimi", "antigravity"];

const SDK_SUPPORTED_AGENT_TYPES = ["claude", "codex", "opencode", "kimi", "antigravity"] as const;

type SdkAgentType = (typeof SDK_SUPPORTED_AGENT_TYPES)[number];

const ALL_SESSION_MODES: readonly SessionMode[] = ["cli", "sdk"];

const SESSION_MODE_LABELS: Record<SessionMode, string> = {
    cli: "CLI (Terminal)",
    sdk: "SDK (Chat)",
};

function isSessionMode(value: unknown): value is SessionMode {
    return value === "cli" || value === "sdk";
}

function isSavedSessionMode(value: unknown): value is SavedSessionMode {
    return value === "default" || isSessionMode(value);
}

function supportsSdkMode(value: unknown): value is SdkAgentType {
    return (
        typeof value === "string" &&
        (SDK_SUPPORTED_AGENT_TYPES as readonly string[]).includes(value)
    );
}

// Persisted stores may still contain removed agent types (e.g. "gemini", "cursor");
// use this guard at load/render/spawn boundaries instead of casting.
function isAgentType(value: unknown): value is AgentType {
    return typeof value === "string" && (ALL_AGENT_TYPES as readonly string[]).includes(value);
}

const AGENT_DISPLAY_NAMES: Record<AgentType, string> = {
    claude: "Claude",
    codex: "Codex",
    opencode: "OpenCode",
    pi: "Pi",
    kimi: "Kimi",
    antigravity: "Antigravity",
};

const ACCOUNT_AGENT_TYPES = ["claude", "codex"] as const;

type AccountAgentType = (typeof ACCOUNT_AGENT_TYPES)[number];

function isAccountAgentType(value: unknown): value is AccountAgentType {
    return (ACCOUNT_AGENT_TYPES as readonly unknown[]).includes(value);
}

/** Built-in account: Taskflow sets no home-dir variable for the agent. */
const DEFAULT_AGENT_ACCOUNT_ID = "default";
/** UI/CLI value meaning "no override at this level". Never stored. */
const INHERIT_AGENT_ACCOUNT = "inherit";

interface AgentAccount {
    id: string;
    name: string;
    /** Absolute path on the backend machine; becomes CLAUDE_CONFIG_DIR / CODEX_HOME. */
    homeDir: string;
}

const CLAUDE_PERMISSION_MODES = [
    "manual",
    "acceptEdits",
    "bypassPermissions",
    "dontAsk",
    "plan",
    "auto",
] as const;
const CLAUDE_EFFORT_LEVELS = ["low", "medium", "high", "xhigh", "max", "ultracode"] as const;

type ClaudePermissionMode = (typeof CLAUDE_PERMISSION_MODES)[number];
type ClaudeEffortLevel = (typeof CLAUDE_EFFORT_LEVELS)[number];

interface ClaudeLaunchOptions {
    type: Extract<AgentType, "claude">;
    permissionMode?: ClaudePermissionMode;
    /** An SDK chat launched in bypass mode is in another mode now, and may return to bypass. */
    allowBypass?: boolean;
    model?: string;
    effort?: ClaudeEffortLevel;
    /** Account id, unique account name, or "default". Undefined inherits. */
    account?: string;
}

const CODEX_SANDBOX_MODES = ["read-only", "workspace-write", "danger-full-access"] as const;
const CODEX_APPROVAL_POLICIES = ["untrusted", "on-request", "never"] as const;
const CODEX_REASONING_EFFORTS = [
    "minimal",
    "low",
    "medium",
    "high",
    "xhigh",
    "max",
    "ultra",
] as const;

type CodexSandboxMode = (typeof CODEX_SANDBOX_MODES)[number];
type CodexApprovalPolicy = (typeof CODEX_APPROVAL_POLICIES)[number];
type CodexReasoningEffort = (typeof CODEX_REASONING_EFFORTS)[number];

interface CodexLaunchOptions {
    type: Extract<AgentType, "codex">;
    model?: string;
    reasoningEffort?: CodexReasoningEffort;
    sandbox?: CodexSandboxMode;
    approvalPolicy?: CodexApprovalPolicy;
    dangerouslyBypassApprovalsAndSandbox?: boolean;
    /** Account id, unique account name, or "default". Undefined inherits. */
    account?: string;
}

interface CodexReasoningEffortInfo {
    reasoningEffort: CodexReasoningEffort;
    description: string;
}

type CodexAccountStatus =
    { state: "signed-in"; label: string } | { state: "signed-out" } | { state: "unknown" };

interface CodexModelInfo {
    id: string;
    model: string;
    displayName: string;
    description: string;
    hidden: boolean;
    supportedReasoningEfforts: CodexReasoningEffortInfo[];
    defaultReasoningEffort: CodexReasoningEffort;
    inputModalities: string[];
    isDefault: boolean;
}

interface OpenCodeLaunchOptions {
    type: Extract<AgentType, "opencode">;
    model?: string;
    autoApprove?: boolean;
}

interface OpenCodeModelInfo {
    id: string;
    provider: string;
}

type PiThinkingLevel = "off" | "minimal" | "low" | "medium" | "high" | "xhigh";

interface PiLaunchOptions {
    type: Extract<AgentType, "pi">;
    /** Assembled as `${provider}/${id}` — passed verbatim to `--model`. */
    model?: string;
    thinking?: PiThinkingLevel;
    /** Comma-separated tool list; empty/undefined omits the `--tools` flag. */
    tools?: string;
}

interface PiModelInfo {
    provider: string;
    id: string;
    /** Display-only string, e.g. "272K". */
    contextWindow: string;
    /** Display-only string, e.g. "128K". */
    maxOutput: string;
    supportsXhigh?: boolean;
    supportsThinking: boolean;
    supportsImages: boolean;
}

const KIMI_PERMISSION_MODES = ["manual", "auto", "yolo"] as const;

type KimiPermissionMode = (typeof KIMI_PERMISSION_MODES)[number];

interface KimiLaunchOptions {
    type: Extract<AgentType, "kimi">;
    /** Model alias key from `kimi provider list --json`, e.g. "kimi-code/k3" — passed to `--model`. */
    model?: string;
    /** "manual" omits flags; "auto" → `--auto`; "yolo" → `--yolo` (CLI rejects both together). */
    permissionMode?: KimiPermissionMode;
}

interface KimiModelInfo {
    /** Alias key, e.g. "kimi-code/k3". */
    id: string;
    /** e.g. "K3". */
    displayName: string;
    /** Display-only string derived from maxContextSize, e.g. "256K". */
    contextWindow: string;
}

const ANTIGRAVITY_MODES = ["manual", "accept-edits", "auto", "plan"] as const;
const ANTIGRAVITY_EFFORT_LEVELS = ["low", "medium", "high", "xhigh", "max"] as const;

type AntigravityMode = (typeof ANTIGRAVITY_MODES)[number];
type AntigravityEffortLevel = (typeof ANTIGRAVITY_EFFORT_LEVELS)[number];

interface AntigravityLaunchOptions {
    type: Extract<AgentType, "antigravity">;
    /** Model ID from `agy models`, e.g. "gemini-4-neon-high" — passed to `--model`. */
    model?: string;
    /** Reasoning effort — passed to `--effort`. */
    effort?: AntigravityEffortLevel;
    /** "manual" passes `--settings '{"agentMode":""}'`; others pass `--mode <value>`. */
    mode?: AntigravityMode;
    /** `true` passes `--sandbox`; `false` overrides `enableTerminalSandbox: false` via `--settings`. */
    sandbox?: boolean;
    /** Auto-approve all tool permission requests (`--dangerously-skip-permissions`). */
    dangerouslySkipPermissions?: boolean;
    /** Create a remote connection for the CLI session on startup (`--remote-control`). */
    remoteControl?: boolean;
}

interface AntigravityModelInfo {
    /** Model ID, e.g. "gemini-4-neon-high". */
    id: string;
    /** Display name, e.g. "Gemini 4 Neon (High)". */
    displayName: string;
}

type AgentLaunchOptions =
    | ClaudeLaunchOptions
    | CodexLaunchOptions
    | OpenCodeLaunchOptions
    | PiLaunchOptions
    | KimiLaunchOptions
    | AntigravityLaunchOptions;

interface AgentAvailability {
    type: AgentType;
    available: boolean;
    path: string;
    version: string;
}

export {
    ALL_AGENT_TYPES,
    SDK_SUPPORTED_AGENT_TYPES,
    AGENT_DISPLAY_NAMES,
    isAgentType,
    supportsSdkMode,
    isSessionMode,
    isSavedSessionMode,
    ALL_SESSION_MODES,
    SESSION_MODE_LABELS,
    ACCOUNT_AGENT_TYPES,
    isAccountAgentType,
    DEFAULT_AGENT_ACCOUNT_ID,
    INHERIT_AGENT_ACCOUNT,
    CLAUDE_PERMISSION_MODES,
    CLAUDE_EFFORT_LEVELS,
    CODEX_SANDBOX_MODES,
    CODEX_APPROVAL_POLICIES,
    CODEX_REASONING_EFFORTS,
    KIMI_PERMISSION_MODES,
    ANTIGRAVITY_MODES,
    ANTIGRAVITY_EFFORT_LEVELS,
};

export type {
    AgentType,
    SessionMode,
    SavedSessionMode,
    SdkAgentType,
    AccountAgentType,
    AgentAccount,
    ClaudePermissionMode,
    ClaudeEffortLevel,
    ClaudeLaunchOptions,
    CodexLaunchOptions,
    CodexSandboxMode,
    CodexApprovalPolicy,
    CodexReasoningEffort,
    CodexReasoningEffortInfo,
    CodexModelInfo,
    CodexAccountStatus,
    OpenCodeLaunchOptions,
    PiThinkingLevel,
    PiLaunchOptions,
    PiModelInfo,
    KimiPermissionMode,
    KimiLaunchOptions,
    KimiModelInfo,
    AntigravityMode,
    AntigravityEffortLevel,
    AntigravityLaunchOptions,
    AntigravityModelInfo,
    AgentLaunchOptions,
    AgentAvailability,
    OpenCodeModelInfo,
};
