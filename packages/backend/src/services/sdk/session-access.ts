import {
    CLAUDE_PERMISSION_MODES,
    CODEX_APPROVAL_POLICIES,
    CODEX_SANDBOX_MODES,
    type AgentLaunchOptions,
    type AgentType,
    type SdkSessionConfig,
} from "@taskflow/shared";
import { ForbiddenError } from "../errors";

/**
 * What an agent may do without asking: nothing, edit files, run commands inside a sandbox,
 * run most commands without one, everything.
 */
const ACCESS = { ask: 0, edit: 1, sandboxed: 2, auto: 3, full: 4 } as const;
type Access = (typeof ACCESS)[keyof typeof ACCESS];

interface RunningSessionAccess {
    agentType: AgentType;
    /** The session's current config; the user may have changed it since launch. */
    config: SdkSessionConfig;
}

/** Null when the mode is missing or unknown, so the agent's own config decides. */
function modeAccess(agentType: AgentType, mode: string | undefined): Access | null {
    switch (mode) {
        case "manual":
        case "default":
        case "plan":
        case "dontAsk":
            return ACCESS.ask;
        case "acceptEdits":
        case "accept-edits":
            return ACCESS.edit;
        case "auto":
            // The ACP agents still ask before every command, see `acp-driver.ts`.
            return agentType === "claude" ? ACCESS.auto : ACCESS.edit;
        case "bypassPermissions":
        case "yolo":
            return ACCESS.full;
        default:
            return null;
    }
}

function codexAccess(sandbox: string | undefined, approvalPolicy?: string): Access | null {
    if (approvalPolicy === "untrusted" || sandbox === "read-only") return ACCESS.ask;
    if (sandbox === "workspace-write") return ACCESS.sandboxed;
    if (sandbox === "danger-full-access") return ACCESS.full;
    return null;
}

function launchAccess(options: AgentLaunchOptions): Access | null {
    switch (options.type) {
        case "claude":
            return modeAccess("claude", options.permissionMode);
        case "codex":
            return options.dangerouslyBypassApprovalsAndSandbox
                ? ACCESS.full
                : codexAccess(options.sandbox, options.approvalPolicy);
        case "opencode":
            return options.autoApprove ? ACCESS.edit : ACCESS.ask;
        case "kimi":
            return modeAccess("kimi", options.permissionMode ?? "manual");
        case "antigravity":
            return options.dangerouslySkipPermissions
                ? ACCESS.full
                : modeAccess("antigravity", options.mode ?? "manual");
        case "pi":
            return null;
    }
}

function runningAccess({ agentType, config }: RunningSessionAccess): Access {
    const access =
        agentType === "codex"
            ? codexAccess(config.sandbox, config.approvalPolicy)
            : config.mode === "plan"
              ? ACCESS.ask
              : modeAccess(agentType, config.permissionMode);
    return access ?? ACCESS.ask;
}

/** Codex limits what it may touch and what it asks about separately, so neither may widen. */
function widensCodex(options: AgentLaunchOptions, { config }: RunningSessionAccess): boolean {
    if (options.type !== "codex") return false;
    const bypass = options.dangerouslyBypassApprovalsAndSandbox;
    const reach = (sandbox: string | undefined) =>
        CODEX_SANDBOX_MODES.findIndex((mode) => mode === sandbox);
    const sandboxReach = reach(bypass ? "danger-full-access" : options.sandbox);
    // Without a known sandbox Codex's own config decides, which may be any.
    if (sandboxReach === -1 ? config.sandbox : sandboxReach > reach(config.sandbox)) return true;
    const approval = oneOf(CODEX_APPROVAL_POLICIES, bypass ? "never" : options.approvalPolicy);
    const parentApproval = oneOf(CODEX_APPROVAL_POLICIES, config.approvalPolicy);
    if (!approval) return parentApproval !== undefined;
    // Without "untrusted" the sandbox alone decides what runs unasked.
    return approval !== "untrusted" && (!parentApproval || parentApproval === "untrusted");
}

/** Null when the launch asks to leave the sandbox the running Antigravity session is in. */
function withSandboxOf(
    options: AgentLaunchOptions,
    explicit: AgentLaunchOptions | undefined,
    { config }: RunningSessionAccess,
): AgentLaunchOptions | null {
    if (options.type !== "antigravity" || config.sandbox === "none") return options;
    if (explicit?.type === "antigravity" && explicit.sandbox === false) return null;
    return {
        ...options,
        sandbox: config.sandbox === "sandbox" || options.sandbox === true ? true : undefined,
    };
}

function choosesAccess(options: AgentLaunchOptions | undefined): boolean {
    switch (options?.type) {
        case "claude":
        case "kimi":
            return options.permissionMode !== undefined;
        case "codex":
            return (
                options.sandbox !== undefined ||
                options.approvalPolicy !== undefined ||
                options.dangerouslyBypassApprovalsAndSandbox !== undefined
            );
        case "opencode":
            return options.autoApprove !== undefined;
        case "antigravity":
            return options.mode !== undefined || options.dangerouslySkipPermissions !== undefined;
        default:
            return false;
    }
}

function oneOf<T extends string>(values: readonly T[], value: string | undefined): T | undefined {
    return values.find((candidate) => candidate === value);
}

/** `options` with the running session's access in place of the one from Settings. */
function withAccessOf(
    options: AgentLaunchOptions,
    parent: RunningSessionAccess,
): AgentLaunchOptions {
    const { config } = parent;
    const access = runningAccess(parent);
    switch (options.type) {
        case "claude":
            return {
                ...options,
                permissionMode:
                    oneOf(CLAUDE_PERMISSION_MODES, config.permissionMode) ??
                    (config.permissionMode === "default" ? "manual" : undefined),
            };
        case "codex":
            return {
                ...options,
                sandbox: oneOf(CODEX_SANDBOX_MODES, config.sandbox),
                approvalPolicy: oneOf(CODEX_APPROVAL_POLICIES, config.approvalPolicy),
                dangerouslyBypassApprovalsAndSandbox: undefined,
            };
        case "opencode":
            return { ...options, autoApprove: access >= ACCESS.edit };
        case "kimi":
            return {
                ...options,
                permissionMode:
                    access === ACCESS.full ? "yolo" : access === ACCESS.ask ? "manual" : "auto",
            };
        case "antigravity":
            return {
                ...options,
                mode: config.mode === "plan" ? "plan" : access === ACCESS.ask ? "manual" : "auto",
                dangerouslySkipPermissions: access === ACCESS.full,
            };
        case "pi":
            return options;
    }
}

/**
 * Launch options for a session started by a running SDK session. Its agent chose them, not the
 * user, so the new session may not ask for less approval than the one that starts it. With no
 * access named, the same agent carries on with the access it has now.
 *
 * `options` already include the defaults from Settings; `explicit` are the ones asked for.
 */
export function limitToStartingSession(
    options: AgentLaunchOptions,
    explicit: AgentLaunchOptions | undefined,
    parent: RunningSessionAccess,
): AgentLaunchOptions {
    const sameAgent = options.type === parent.agentType;
    const inherited =
        sameAgent && !choosesAccess(explicit) ? withAccessOf(options, parent) : options;
    const limited = sameAgent ? withSandboxOf(inherited, explicit, parent) : inherited;
    let allowed = runningAccess(parent);
    // Approving everything inside Antigravity's sandbox isn't full access outside it.
    if (!sameAgent && parent.agentType === "antigravity" && parent.config.sandbox !== "none") {
        allowed = allowed === ACCESS.full ? ACCESS.sandboxed : allowed;
    }
    if (
        !limited ||
        (launchAccess(limited) ?? ACCESS.full) > allowed ||
        (sameAgent && widensCodex(limited, parent))
    ) {
        throw new ForbiddenError(
            "The new session would ask for less approval than this one. Start it with stricter permission options, or ask the user to start it.",
        );
    }
    return limited;
}
