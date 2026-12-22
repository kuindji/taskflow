import {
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

/** What a launch is held to: the running session that asks for it, or the user's Settings. */
interface AccessReference {
    agentType: AgentType;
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

function referenceAccess({ agentType, config }: AccessReference): Access {
    const access =
        agentType === "codex"
            ? codexAccess(config.sandbox, config.approvalPolicy)
            : config.mode === "plan"
              ? ACCESS.ask
              : modeAccess(agentType, config.permissionMode);
    return access ?? ACCESS.ask;
}

/** Codex limits what it may touch and what it asks about separately, so neither may widen. */
function widensCodex(options: AgentLaunchOptions, { config }: AccessReference): boolean {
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
            return (
                options.mode !== undefined ||
                options.sandbox !== undefined ||
                options.dangerouslySkipPermissions !== undefined
            );
        default:
            return false;
    }
}

function oneOf<T extends string>(values: readonly T[], value: string | undefined): T | undefined {
    return values.find((candidate) => candidate === value);
}

/** Settings in the shape a running session reports, so both can be compared the same way. */
function settingsReference(defaults: AgentLaunchOptions): AccessReference {
    const agentType = defaults.type;
    switch (defaults.type) {
        case "claude":
            return { agentType, config: { permissionMode: defaults.permissionMode } };
        case "codex":
            return {
                agentType,
                config: defaults.dangerouslyBypassApprovalsAndSandbox
                    ? { sandbox: "danger-full-access", approvalPolicy: "never" }
                    : { sandbox: defaults.sandbox, approvalPolicy: defaults.approvalPolicy },
            };
        case "opencode":
            return {
                agentType,
                config: { permissionMode: defaults.autoApprove ? "auto" : "manual" },
            };
        case "kimi":
            return { agentType, config: { permissionMode: defaults.permissionMode ?? "manual" } };
        case "antigravity":
            return {
                agentType,
                config: {
                    permissionMode: defaults.dangerouslySkipPermissions
                        ? "bypassPermissions"
                        : (defaults.mode ?? "manual"),
                    sandbox:
                        defaults.sandbox === undefined
                            ? undefined
                            : defaults.sandbox
                              ? "sandbox"
                              : "none",
                },
            };
        case "pi":
            return { agentType, config: {} };
    }
}

function isWithin(options: AgentLaunchOptions, reference: AccessReference): boolean {
    const { agentType, config } = reference;
    const sameAgent = options.type === agentType;
    const antigravitySandbox = agentType === "antigravity" && config.sandbox !== "none";
    let allowed = referenceAccess(reference);
    if (antigravitySandbox) {
        if (
            options.type === "antigravity" &&
            options.sandbox !== true &&
            (config.sandbox === "sandbox" || options.sandbox !== undefined)
        ) {
            return false;
        }
        // Approving everything inside Antigravity's sandbox isn't full access outside it.
        if (!sameAgent && allowed === ACCESS.full) allowed = ACCESS.sandboxed;
    }
    return (
        (launchAccess(options) ?? ACCESS.full) <= allowed &&
        !(sameAgent && widensCodex(options, reference))
    );
}

/**
 * Checks a session that a running SDK session starts. The user's Settings always apply as they
 * are. Access its agent asks for itself may not exceed both Settings and the running session.
 *
 * `options` are `explicit`, the ones asked for, merged over `defaults`, the ones from Settings.
 */
export function assertAccessAllowed(
    options: AgentLaunchOptions,
    explicit: AgentLaunchOptions | undefined,
    defaults: AgentLaunchOptions,
    startingSession: AccessReference,
): void {
    if (
        choosesAccess(explicit) &&
        !isWithin(options, settingsReference(defaults)) &&
        !isWithin(options, startingSession)
    ) {
        throw new ForbiddenError(
            "The new session would ask for less approval than Settings and this session allow. Leave out the permission options to use the ones from Settings.",
        );
    }
}
