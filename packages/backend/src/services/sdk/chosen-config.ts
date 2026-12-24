import type {
    AgentLaunchOptions,
    AgentType,
    ClaudeLaunchOptions,
    CodexLaunchOptions,
    SdkSessionSetConfigPayload,
} from "@taskflow/shared";
import { isClaudeEffortLevel, isClaudePermissionMode } from "../claude-options";
import {
    isCodexApprovalPolicy,
    isCodexReasoningEffort,
    isCodexSandboxMode,
} from "../codex-option-guards";

/** What the owner chose in a chat, or the agent moved to, after its launch. */
export type SdkConfigChoice = Omit<SdkSessionSetConfigPayload, "sessionId">;

/** A model or effort as launch options name it: absent for "the agent's own". */
function named(value: string): string | undefined {
    const trimmed = value.trim();
    return trimmed === "" || trimmed === "default" ? undefined : trimmed;
}

function withoutUndefined<T extends object>(options: T): T {
    return Object.fromEntries(
        Object.entries(options).filter(([, value]) => value !== undefined),
    ) as T;
}

function chooseClaude(saved: ClaudeLaunchOptions, choice: SdkConfigChoice): ClaudeLaunchOptions {
    const next = { ...saved };
    if (choice.model !== undefined) next.model = named(choice.model);
    if (isClaudeEffortLevel(choice.effort)) next.effort = choice.effort;
    // Claude's word for the mode that launch options call "manual".
    const mode = choice.permissionMode === "default" ? "manual" : choice.permissionMode;
    if (isClaudePermissionMode(mode)) {
        next.permissionMode = mode;
        if (saved.permissionMode === "bypassPermissions" && mode !== saved.permissionMode) {
            next.allowBypass = true;
        }
    }
    return withoutUndefined(next);
}

function chooseCodex(saved: CodexLaunchOptions, choice: SdkConfigChoice): CodexLaunchOptions {
    const next = { ...saved };
    if (choice.model !== undefined) next.model = named(choice.model);
    const effort = choice.effort ?? choice.options?.reasoningEffort;
    if (typeof effort === "string") {
        const level = named(effort);
        if (level === undefined || isCodexReasoningEffort(level)) next.reasoningEffort = level;
    }
    const { approvalPolicy, sandbox } = choice;
    if (isCodexApprovalPolicy(approvalPolicy) || isCodexSandboxMode(sandbox)) {
        if (saved.dangerouslyBypassApprovalsAndSandbox) {
            // The one flag stands for both; the half that wasn't chosen stays as it was.
            next.dangerouslyBypassApprovalsAndSandbox = undefined;
            next.approvalPolicy = "never";
            next.sandbox = "danger-full-access";
        }
        if (isCodexApprovalPolicy(approvalPolicy)) next.approvalPolicy = approvalPolicy;
        if (isCodexSandboxMode(sandbox)) next.sandbox = sandbox;
    }
    return withoutUndefined(next);
}

/**
 * A chat's launch options with what was chosen in it since, for its next resume. Agents
 * other than Claude and Codex take that from the transcript instead (`resumeConfig`).
 */
export function withChosenConfig(
    type: AgentType,
    saved: AgentLaunchOptions | undefined,
    choice: SdkConfigChoice,
): AgentLaunchOptions | undefined {
    if (type === "claude") {
        return chooseClaude(saved?.type === "claude" ? saved : { type: "claude" }, choice);
    }
    if (type === "codex") {
        return chooseCodex(saved?.type === "codex" ? saved : { type: "codex" }, choice);
    }
    return saved;
}
