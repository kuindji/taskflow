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
    type SdkSessionConfig,
    type SdkSessionSetConfigPayload,
} from "@taskflow/shared";
import type { SdkComposerConfigOptions, SdkConfigOption, SdkTransport } from "../types";

export const CLAUDE_MODEL_OPTIONS: readonly SdkConfigOption[] = [
    { value: "fable", label: "Fable" },
    { value: "opus", label: "Opus" },
    { value: "sonnet", label: "Sonnet" },
    { value: "haiku", label: "Haiku" },
];

const EFFORT_LABELS: Record<string, string> = {
    minimal: "Minimal",
    low: "Low",
    medium: "Medium",
    high: "High",
    xhigh: "Extra High",
    max: "Max",
    ultra: "Ultra",
    ultracode: "Ultracode",
};

export const CLAUDE_PERMISSION_LABELS: Record<string, string> = {
    default: "Manual",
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
    default: "Manual",
    manual: "Manual",
    "accept-edits": "Accept Edits",
    auto: "Auto",
    plan: "Plan",
};

const OPENCODE_PERMISSION_OPTIONS: readonly SdkConfigOption[] = [
    { value: "manual", label: "Manual" },
    { value: "auto", label: "Auto" },
];

export type SdkPermissionField = "permissionMode" | "approvalPolicy" | "mode";

export function capitalizeLabel(value: string): string {
    return value
        .split(/[-_]/u)
        .filter(Boolean)
        .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
        .join(" ");
}

function effortLabel(value: string): string {
    return EFFORT_LABELS[value] ?? capitalizeLabel(value);
}

export function getInstalledSdkAgents(agents: readonly AgentAvailability[]): SdkAgentType[] {
    const installed = new Set(agents.filter((agent) => agent.available).map((agent) => agent.type));
    return SDK_SUPPORTED_AGENT_TYPES.filter((type) => installed.has(type));
}

export function agentNeedsDynamicModels(agentType: SdkAgentType | undefined): boolean {
    return agentType !== undefined && agentType !== "claude";
}

export interface FetchAgentModelsResult {
    ok: boolean;
    models: SdkConfigOption[];
    /** Per-model reasoning efforts when the agent advertises them (Codex). */
    effortsByModel?: Record<string, readonly SdkConfigOption[]>;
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
            const visible = (res.models ?? []).filter((m) => !m.hidden);
            const effortsByModel: Record<string, readonly SdkConfigOption[]> = {};
            const models = visible.map((m) => {
                const value = m.model || m.id;
                const supported = (m.supportedReasoningEfforts ?? []).map((e) => ({
                    value: e.reasoningEffort,
                    label: effortLabel(e.reasoningEffort),
                }));
                if (supported.length > 0) {
                    effortsByModel[value] = supported;
                    if (m.id && m.id !== value) effortsByModel[m.id] = supported;
                }
                return {
                    value,
                    label: m.displayName || value,
                };
            });
            return {
                ok: true,
                models,
                effortsByModel,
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

export interface BuildComposerConfigOpts {
    currentModel?: string;
    effortsByModel?: Record<string, readonly SdkConfigOption[]>;
}

export function buildComposerConfigOptions(
    agentType: SdkAgentType | undefined,
    models: readonly SdkConfigOption[],
    opts?: BuildComposerConfigOpts,
): SdkComposerConfigOptions | undefined {
    if (!agentType) return undefined;
    switch (agentType) {
        case "claude":
            return {
                models: models.length > 0 ? models : CLAUDE_MODEL_OPTIONS,
                efforts: CLAUDE_EFFORT_LEVELS.map((value) => ({
                    value,
                    label: effortLabel(value),
                })),
                // Live Claude SDK reports "default" for manual mode; using "default" keeps
                // the Manual option selected without adding a duplicate "default" pill.
                permissionModes: CLAUDE_PERMISSION_MODES.map((value) => ({
                    value: value === "manual" ? "default" : value,
                    label: CLAUDE_PERMISSION_LABELS[value] ?? value,
                })),
                permissionField: "permissionMode",
            };
        case "codex": {
            const modelEfforts = opts?.currentModel
                ? opts.effortsByModel?.[opts.currentModel]
                : undefined;
            return {
                models,
                efforts:
                    modelEfforts && modelEfforts.length > 0
                        ? modelEfforts
                        : CODEX_REASONING_EFFORTS.map((value) => ({
                              value,
                              label: effortLabel(value),
                          })),
                permissionModes: CODEX_APPROVAL_POLICIES.map((value) => ({
                    value,
                    label: CODEX_APPROVAL_LABELS[value] ?? value,
                })),
                permissionField: "approvalPolicy",
            };
        }
        case "opencode":
            return {
                models,
                permissionModes: OPENCODE_PERMISSION_OPTIONS,
                permissionField: "permissionMode",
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
                    label: effortLabel(value),
                })),
                // Live Antigravity ACP reports "default" for manual mode; using "default"
                // keeps the Manual option selected without adding a duplicate "default" pill.
                permissionModes: ANTIGRAVITY_MODES.map((value) => ({
                    value: value === "manual" ? "default" : value,
                    label: ANTIGRAVITY_MODE_LABELS[value] ?? value,
                })),
                permissionField: "mode",
            };
    }
}

export function resolvePermissionFieldValue(
    config: SdkSessionConfig | undefined,
    field: SdkPermissionField,
    options?: readonly SdkConfigOption[],
): string | undefined {
    const raw =
        field === "approvalPolicy"
            ? config?.approvalPolicy
            : field === "mode"
              ? config?.mode
              : config?.permissionMode;
    if (!raw || !options || options.length === 0) return raw;
    if (options.some((opt) => opt.value === raw)) return raw;
    if (raw === "manual" && options.some((opt) => opt.value === "default")) return "default";
    if (raw === "default" && options.some((opt) => opt.value === "manual")) return "manual";
    return raw;
}

export function ensureConfigOptionPresent(
    options: readonly SdkConfigOption[] | undefined,
    currentValue: string | undefined,
): SdkConfigOption[] {
    const list = options ? [...options] : [];
    if (currentValue && !list.some((opt) => opt.value === currentValue)) {
        list.unshift({ value: currentValue, label: currentValue });
    }
    return list;
}

export function buildPermissionConfigPatch(
    field: SdkPermissionField,
    value: string,
): Omit<SdkSessionSetConfigPayload, "sessionId"> {
    if (field === "approvalPolicy") return { approvalPolicy: value };
    if (field === "mode") return { mode: value };
    return { permissionMode: value };
}
