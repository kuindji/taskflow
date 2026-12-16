import {
    ANTIGRAVITY_EFFORT_LEVELS,
    ANTIGRAVITY_MODES,
    CLAUDE_EFFORT_LEVELS,
    CLAUDE_PERMISSION_MODES,
    CODEX_APPROVAL_POLICIES,
    CODEX_REASONING_EFFORTS,
    KIMI_PERMISSION_MODES,
    MSG,
    SDK_SUPPORTED_AGENT_TYPES,
    type AgentAvailability,
    type AntigravityModelsResponse,
    type CodexModelsResponse,
    type KimiModelsResponse,
    type OpenCodeModelsResponse,
    type SdkAgentType,
} from "@taskflow/shared";
import type {
    SdkComposerConfigOptions,
    SdkConfigOption,
    SdkTransport,
} from "@taskflow/session-ui/core";

export const CLAUDE_MODEL_OPTIONS: readonly SdkConfigOption[] = [
    { value: "fable", label: "Fable" },
    { value: "opus", label: "Opus" },
    { value: "sonnet", label: "Sonnet" },
    { value: "haiku", label: "Haiku" },
];

export const CLAUDE_PERMISSION_LABELS: Record<string, string> = {
    manual: "Manual",
    auto: "Auto",
    acceptEdits: "Accept Edits",
    bypassPermissions: "Bypass Permissions",
    dontAsk: "Don't Ask",
    plan: "Plan",
};

export const CODEX_APPROVAL_LABELS: Record<string, string> = {
    untrusted: "Untrusted",
    "on-request": "On Request",
    never: "Never",
};

export const CODEX_SANDBOX_LABELS: Record<string, string> = {
    "read-only": "Read Only",
    "workspace-write": "Workspace Write",
    "danger-full-access": "Full Access",
};

export const KIMI_PERMISSION_LABELS: Record<string, string> = {
    manual: "Manual",
    auto: "Auto",
    yolo: "Yolo",
};

export const ANTIGRAVITY_MODE_LABELS: Record<string, string> = {
    manual: "Manual",
    "accept-edits": "Accept Edits",
    auto: "Auto",
    plan: "Plan",
};

export function capitalizeLabel(value: string): string {
    return value
        .split(/[-_]/u)
        .filter(Boolean)
        .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
        .join(" ");
}

export function getInstalledSdkAgents(agents: readonly AgentAvailability[]): SdkAgentType[] {
    const installed = new Set(agents.filter((agent) => agent.available).map((agent) => agent.type));
    return SDK_SUPPORTED_AGENT_TYPES.filter((type) => installed.has(type));
}

export interface FetchAgentModelsResult {
    ok: boolean;
    models: SdkConfigOption[];
}

export async function fetchAgentModels(
    transport: SdkTransport,
    agentType: SdkAgentType,
    opts?: { account?: string; projectId?: string },
): Promise<FetchAgentModelsResult> {
    if (agentType === "claude") {
        return { ok: true, models: [...CLAUDE_MODEL_OPTIONS] };
    }
    try {
        if (agentType === "codex") {
            const res = await transport.sendRequest<CodexModelsResponse>(MSG.CODEX_MODELS, {
                ...(opts?.account && opts.account !== "inherit" ? { account: opts.account } : {}),
                ...(opts?.projectId ? { projectId: opts.projectId } : {}),
            });
            return {
                ok: true,
                models: (res.models ?? [])
                    .filter((m) => !m.hidden)
                    .map((m) => ({
                        value: m.model || m.id,
                        label: m.displayName || m.model || m.id,
                    })),
            };
        }
        if (agentType === "opencode") {
            const res = await transport.sendRequest<OpenCodeModelsResponse>(
                MSG.OPENCODE_MODELS,
                {},
            );
            return {
                ok: true,
                models: (res.models ?? []).map((m) => {
                    const value =
                        m.provider && !m.id.startsWith(`${m.provider}/`)
                            ? `${m.provider}/${m.id}`
                            : m.id;
                    return { value, label: value };
                }),
            };
        }
        if (agentType === "kimi") {
            const res = await transport.sendRequest<KimiModelsResponse>(MSG.KIMI_MODELS, {});
            return {
                ok: true,
                models: (res.models ?? []).map((m) => ({
                    value: m.id,
                    label: m.displayName ? `${m.displayName} (${m.id})` : m.id,
                })),
            };
        }
        if (agentType === "antigravity") {
            const res = await transport.sendRequest<AntigravityModelsResponse>(
                MSG.ANTIGRAVITY_MODELS,
                {},
            );
            return {
                ok: true,
                models: (res.models ?? []).map((m) => ({
                    value: m.id,
                    label: m.displayName || m.id,
                })),
            };
        }
    } catch {
        return { ok: false, models: [] };
    }
    return { ok: true, models: [] };
}

export function buildComposerConfigOptions(
    agentType: SdkAgentType | undefined,
    models: readonly SdkConfigOption[],
): SdkComposerConfigOptions | undefined {
    if (!agentType) return undefined;
    switch (agentType) {
        case "claude":
            return {
                models: models.length > 0 ? models : CLAUDE_MODEL_OPTIONS,
                efforts: CLAUDE_EFFORT_LEVELS.map((value) => ({
                    value,
                    label: capitalizeLabel(value),
                })),
                permissionModes: CLAUDE_PERMISSION_MODES.map((value) => ({
                    value,
                    label: CLAUDE_PERMISSION_LABELS[value] ?? value,
                })),
                permissionField: "permissionMode",
            };
        case "codex":
            return {
                models,
                efforts: CODEX_REASONING_EFFORTS.map((value) => ({
                    value,
                    label: capitalizeLabel(value),
                })),
                permissionModes: CODEX_APPROVAL_POLICIES.map((value) => ({
                    value,
                    label: CODEX_APPROVAL_LABELS[value] ?? value,
                })),
                permissionField: "approvalPolicy",
            };
        case "opencode":
            return {
                models,
            };
        case "kimi":
            return {
                models,
                permissionModes: KIMI_PERMISSION_MODES.map((value) => ({
                    value,
                    label: KIMI_PERMISSION_LABELS[value] ?? value,
                })),
                permissionField: "permissionMode",
            };
        case "antigravity":
            return {
                models,
                efforts: ANTIGRAVITY_EFFORT_LEVELS.map((value) => ({
                    value,
                    label: capitalizeLabel(value),
                })),
                permissionModes: ANTIGRAVITY_MODES.map((value) => ({
                    value,
                    label: ANTIGRAVITY_MODE_LABELS[value] ?? value,
                })),
                permissionField: "mode",
            };
    }
}
