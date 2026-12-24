import {
    CODEX_APPROVAL_POLICIES,
    CODEX_REASONING_EFFORTS,
    CODEX_SANDBOX_MODES,
} from "@taskflow/shared";
import type { CodexApprovalPolicy, CodexReasoningEffort, CodexSandboxMode } from "@taskflow/shared";

function isCodexApprovalPolicy(value: unknown): value is CodexApprovalPolicy {
    return (
        typeof value === "string" && (CODEX_APPROVAL_POLICIES as readonly string[]).includes(value)
    );
}

function isCodexSandboxMode(value: unknown): value is CodexSandboxMode {
    return typeof value === "string" && (CODEX_SANDBOX_MODES as readonly string[]).includes(value);
}

function isCodexReasoningEffort(value: unknown): value is CodexReasoningEffort {
    return (
        typeof value === "string" && (CODEX_REASONING_EFFORTS as readonly string[]).includes(value)
    );
}

export { isCodexApprovalPolicy, isCodexReasoningEffort, isCodexSandboxMode };
