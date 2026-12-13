// Adapted from t3code (MIT, https://github.com/pingdotgg/t3code, 33ee8713):
//   packages/effect-acp/src/compat.ts
//   packages/effect-acp/src/client.ts
//   packages/provider-acp/src/server/sessionConfig.ts
//   packages/provider-acp/src/server/runtimeModel.ts
import { resolve } from "path";
import type {
    SdkApprovalDecision,
    SdkApprovalRequestKind,
    SdkFileSearchMatch,
    SdkTodoEntry,
    SdkUsageTotals,
} from "@taskflow/shared";
import {
    ACP_RAW_INPUT_PATCH_KEYS,
    ACP_RAW_INPUT_PATH_KEYS,
    extractAcpPatchTextPaths,
    extractAcpToolCallPaths,
    mergeAcpChangedPaths,
    type AcpChangedPaths,
} from "./workspace-guard";

// Keep protocol text blocks unbounded so `SdkSessionManager` retains complete tool output for
// paginated `getItemDetail` reads while applying its own preview and persistence byte budgets.

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asString(value: unknown): string | undefined {
    return typeof value === "string" ? value : undefined;
}

function asNonEmptyString(value: unknown): string | undefined {
    return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}

function asNonBlankVerbatimString(value: unknown): string | undefined {
    return typeof value === "string" && value.trim().length > 0 ? value : undefined;
}

function asNumber(value: unknown): number | undefined {
    return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function boundedMetadata(value: unknown, maxLength: number): string {
    return typeof value === "string" ? value.trim().slice(0, maxLength) : "";
}

function boundedUri(value: unknown): string {
    const uri = boundedMetadata(value, 4_096);
    return uri.toLowerCase().startsWith("data:") ? "" : uri;
}

/**
 * Kimi 0.29.2 built-in ACP slash commands handled locally without running a model turn
 * (`runBuiltInCommand`). Installed skills advertised via `available_commands_update` outside
 * this set invoke `activateSkill` and DO run a model turn.
 */
export const KIMI_LOCAL_BUILTIN_COMMANDS = new Set([
    "compact",
    "status",
    "usage",
    "mcp",
    "tasks",
    "help",
]);

/**
 * Parses a Kimi 0.29.2 ACP slash command matching its `parseSlashInput`:
 * requires a raw leading `/` (no leading whitespace trim), trims after `/`,
 * splits on ASCII space `' '`, and rejects command names containing `/`.
 */
export function parseKimiSlashCommand(
    text: string,
): { commandName: string; hasArgs: boolean } | null {
    if (!text.startsWith("/")) return null;
    const afterSlash = text.slice(1).trim();
    if (afterSlash.length === 0) return null;
    const spaceIdx = afterSlash.indexOf(" ");
    const commandName = spaceIdx === -1 ? afterSlash : afterSlash.slice(0, spaceIdx);
    if (commandName.length === 0 || commandName.includes("/")) return null;
    return { commandName, hasArgs: spaceIdx !== -1 };
}

/**
 * Matches a leading ACP/CLI slash command (`/help`, `/compact`) on the exact text sent to the
 * peer (without trimming leading whitespace, matching Kimi 0.29.2's `parseSlashInput`) while
 * excluding pasted absolute filesystem paths (`/Users/me/repo`, `/etc/hosts`).
 */
export function isSlashCommandText(text: string): boolean {
    if (!text.startsWith("/")) return false;
    const firstToken = text.split(/\s/, 1)[0] ?? "";
    return firstToken.length > 1 && !firstToken.slice(1).includes("/");
}

export interface AcpInitializeParams {
    protocolVersion: number;
    info: { name: string; version: string };
    capabilities: Record<string, unknown>;
    clientInfo: { name: string; version: string };
    clientCapabilities: Record<string, unknown>;
}

/**
 * Dual-generation ACP handshake payload carrying both v2 (`info`, `capabilities`) and v1
 * (`clientInfo`, `clientCapabilities`) fields so v1 and v2 agents negotiate cleanly on one RPC.
 */
export function buildInitializeParams(appVersion: string): AcpInitializeParams {
    const version = appVersion.trim() || "0.0.0";
    const info = { name: "taskflow", version };
    return {
        protocolVersion: 2,
        info,
        capabilities: {
            elicitation: { form: {} },
        },
        clientInfo: info,
        clientCapabilities: {
            elicitation: { form: {} },
        },
    };
}

export interface AcpInitializeCapabilities {
    /** Detected wire generation based on response shape rather than protocolVersion number alone. */
    protocolGeneration: 1 | 2;
    rawProtocolVersion: number;
    agentName?: string;
    agentVersion?: string;
    /** True when the agent supports `session/resume` (v2 `capabilities.session` or v1 `sessionCapabilities.resume`). */
    supportsSessionResume: boolean;
    /** True when the agent supports v1 `session/load`. */
    supportsLoadSession: boolean;
    /** True when the agent supports v2 `session/resume` with optional `replayFrom` + `state_update`. */
    supportsV2Resume: boolean;
    /** True when Antigravity advertises `_meta.antigravity.systemPrompt.append === true`. */
    supportsAntigravitySystemPromptAppend: boolean;
    promptCapabilities: {
        image: boolean;
        audio: boolean;
        embeddedContext: boolean;
    };
}

/**
 * Parses `initialize` response inspecting BOTH v2 (`info`, `capabilities.session`) and v1
 * (`agentInfo`, `agentCapabilities.loadSession` / `sessionCapabilities`) capability paths
 * independently of the numeric `protocolVersion`.
 */
export function parseInitializeResult(raw: unknown): AcpInitializeCapabilities {
    if (!isRecord(raw)) {
        throw new Error("Invalid ACP initialize response: expected an object");
    }

    const rawProtocolVersion = asNumber(raw.protocolVersion) ?? 1;
    const v2Capabilities = isRecord(raw.capabilities) ? raw.capabilities : undefined;
    const v2Session = isRecord(v2Capabilities?.session) ? v2Capabilities.session : undefined;
    const v2Prompt = isRecord(v2Session?.prompt) ? v2Session.prompt : undefined;

    const hasV2Shape =
        v2Session !== undefined ||
        "info" in raw ||
        ("capabilities" in raw && !("agentCapabilities" in raw));
    const protocolGeneration: 1 | 2 = hasV2Shape ? 2 : 1;

    const v1Capabilities = isRecord(raw.agentCapabilities) ? raw.agentCapabilities : undefined;
    const v1SessionCaps = isRecord(v1Capabilities?.sessionCapabilities)
        ? v1Capabilities.sessionCapabilities
        : isRecord(v1Capabilities?.session_capabilities)
          ? v1Capabilities.session_capabilities
          : undefined;
    const v1Prompt = isRecord(v1Capabilities?.promptCapabilities)
        ? v1Capabilities.promptCapabilities
        : isRecord(v1Capabilities?.prompt_capabilities)
          ? v1Capabilities.prompt_capabilities
          : undefined;

    const info = isRecord(raw.info)
        ? raw.info
        : isRecord(raw.agentInfo)
          ? raw.agentInfo
          : undefined;

    const v1LoadSession =
        v1Capabilities?.loadSession === true ||
        v1Capabilities?.load_session === true ||
        v1SessionCaps?.load != null;
    const v1ResumeSession = v1SessionCaps?.resume != null;
    const v2ResumeSession = v2Session !== undefined;

    const meta = isRecord(v1Capabilities?._meta)
        ? v1Capabilities._meta
        : isRecord(v2Capabilities?._meta)
          ? v2Capabilities._meta
          : undefined;
    const antigravityMeta = isRecord(meta?.antigravity) ? meta.antigravity : undefined;
    const antigravitySysPrompt = isRecord(antigravityMeta?.systemPrompt)
        ? antigravityMeta.systemPrompt
        : undefined;

    return {
        protocolGeneration,
        rawProtocolVersion,
        agentName: asNonEmptyString(info?.name),
        agentVersion: asNonEmptyString(info?.version),
        supportsSessionResume: v2ResumeSession || v1ResumeSession,
        supportsLoadSession: v1LoadSession,
        supportsV2Resume: v2ResumeSession,
        supportsAntigravitySystemPromptAppend: antigravitySysPrompt?.append === true,
        promptCapabilities: {
            image: v2Prompt?.image != null || v1Prompt?.image === true,
            audio: v2Prompt?.audio != null || v1Prompt?.audio === true,
            embeddedContext:
                v2Prompt?.embeddedContext != null || v1Prompt?.embeddedContext === true,
        },
    };
}

export interface AcpConfigSelectChoice {
    value: string;
    name: string;
    description?: string;
}

export type AcpConfigOption =
    | {
          id: string;
          name: string;
          description?: string;
          category?: string;
          type: "select";
          currentValue: string;
          options: AcpConfigSelectChoice[];
      }
    | {
          id: string;
          name: string;
          description?: string;
          category?: string;
          type: "boolean";
          currentValue: boolean;
      };

export interface AcpSessionModeInfo {
    id: string;
    name: string;
    description?: string;
}

export interface AcpSessionModeState {
    currentModeId: string;
    availableModes: AcpSessionModeInfo[];
}

export interface AcpSessionModelInfo {
    modelId: string;
    name: string;
    description?: string;
}

export interface AcpSessionModelState {
    currentModelId: string;
    availableModels: AcpSessionModelInfo[];
}

export interface AcpSessionSetupState {
    sessionId?: string;
    configOptions: AcpConfigOption[];
    modes?: AcpSessionModeState;
    models?: AcpSessionModelState;
}

function flattenRawSelectChoices(rawOptions: unknown): AcpConfigSelectChoice[] {
    if (!Array.isArray(rawOptions)) return [];
    const result: AcpConfigSelectChoice[] = [];
    const pushOption = (entry: unknown): void => {
        if (!isRecord(entry)) return;
        const value = asString(entry.value);
        if (value === undefined) return;
        const name = asNonEmptyString(entry.name) ?? value;
        const description = asNonEmptyString(entry.description);
        result.push({
            value,
            name,
            ...(description !== undefined ? { description } : {}),
        });
    };
    for (const item of rawOptions) {
        if (!isRecord(item)) continue;
        if ("value" in item) {
            pushOption(item);
        } else if (Array.isArray(item.options)) {
            for (const nested of item.options) {
                pushOption(nested);
            }
        }
    }
    return result;
}

/** Normalizes both v1 (`id`) and v2 (`configId`) config option lists. */
export function normalizeConfigOptions(raw: unknown): AcpConfigOption[] {
    if (!Array.isArray(raw)) return [];
    const normalized: AcpConfigOption[] = [];
    for (const entry of raw) {
        if (!isRecord(entry)) continue;
        const id = asNonEmptyString(entry.id) ?? asNonEmptyString(entry.configId);
        if (!id) continue;
        const name = asNonEmptyString(entry.name) ?? id;
        const description = asNonEmptyString(entry.description);
        const category = asNonEmptyString(entry.category);
        if (entry.type === "boolean" && typeof entry.currentValue === "boolean") {
            normalized.push({
                id,
                name,
                ...(description !== undefined ? { description } : {}),
                ...(category !== undefined ? { category } : {}),
                type: "boolean",
                currentValue: entry.currentValue,
            });
            continue;
        }
        if (entry.type === "select" && typeof entry.currentValue === "string") {
            normalized.push({
                id,
                name,
                ...(description !== undefined ? { description } : {}),
                ...(category !== undefined ? { category } : {}),
                type: "select",
                currentValue: entry.currentValue,
                options: flattenRawSelectChoices(entry.options),
            });
        }
    }
    return normalized;
}

export function parseSessionSetupResponse(raw: unknown): AcpSessionSetupState {
    if (!isRecord(raw)) {
        return { configOptions: [] };
    }
    const sessionId = asNonEmptyString(raw.sessionId);
    const configOptions = normalizeConfigOptions(raw.configOptions);

    let modes: AcpSessionModeState | undefined;
    if (isRecord(raw.modes)) {
        const currentModeId = asString(raw.modes.currentModeId);
        const rawAvailable = Array.isArray(raw.modes.availableModes)
            ? raw.modes.availableModes
            : [];
        if (currentModeId !== undefined) {
            const availableModes: AcpSessionModeInfo[] = [];
            for (const entry of rawAvailable) {
                if (!isRecord(entry)) continue;
                const id = asNonEmptyString(entry.id);
                if (!id) continue;
                const name = asNonEmptyString(entry.name) ?? id;
                const description = asNonEmptyString(entry.description);
                availableModes.push({
                    id,
                    name,
                    ...(description !== undefined ? { description } : {}),
                });
            }
            modes = { currentModeId, availableModes };
        }
    }

    let models: AcpSessionModelState | undefined;
    if (isRecord(raw.models)) {
        const currentModelId = asString(raw.models.currentModelId);
        const rawAvailable = Array.isArray(raw.models.availableModels)
            ? raw.models.availableModels
            : [];
        if (currentModelId !== undefined) {
            const availableModels: AcpSessionModelInfo[] = [];
            for (const entry of rawAvailable) {
                if (!isRecord(entry)) continue;
                const modelId = asNonEmptyString(entry.modelId);
                if (!modelId) continue;
                const name = asNonEmptyString(entry.name) ?? modelId;
                const description = asNonEmptyString(entry.description);
                availableModels.push({
                    modelId,
                    name,
                    ...(description !== undefined ? { description } : {}),
                });
            }
            models = { currentModelId, availableModels };
        }
    }

    return {
        ...(sessionId !== undefined ? { sessionId } : {}),
        configOptions,
        ...(modes !== undefined ? { modes } : {}),
        ...(models !== undefined ? { models } : {}),
    };
}

export function findModelConfigOption(
    configOptions: readonly AcpConfigOption[],
): Extract<AcpConfigOption, { type: "select" }> | undefined {
    return (
        configOptions.find(
            (opt): opt is Extract<AcpConfigOption, { type: "select" }> =>
                opt.type === "select" && opt.category === "model",
        ) ??
        configOptions.find(
            (opt): opt is Extract<AcpConfigOption, { type: "select" }> =>
                opt.type === "select" && opt.id === "model",
        )
    );
}

export function findThoughtLevelConfigOption(
    configOptions: readonly AcpConfigOption[],
): Extract<AcpConfigOption, { type: "select" }> | undefined {
    return (
        configOptions.find(
            (opt): opt is Extract<AcpConfigOption, { type: "select" }> =>
                opt.type === "select" &&
                (opt.category === "thought_level" || opt.category === "thinking"),
        ) ??
        configOptions.find(
            (opt): opt is Extract<AcpConfigOption, { type: "select" }> =>
                opt.type === "select" &&
                (opt.id === "thought_level" || opt.id === "thinking" || opt.id === "effort"),
        )
    );
}

export function findModeConfigOption(
    configOptions: readonly AcpConfigOption[],
): Extract<AcpConfigOption, { type: "select" }> | undefined {
    return (
        configOptions.find(
            (opt): opt is Extract<AcpConfigOption, { type: "select" }> =>
                opt.type === "select" && opt.category === "mode",
        ) ??
        configOptions.find(
            (opt): opt is Extract<AcpConfigOption, { type: "select" }> =>
                opt.type === "select" && opt.id === "mode",
        )
    );
}

export interface AcpConfigSetterRpc {
    method: "session/set_config_option" | "session/set_model" | "session/set_mode";
    params: Record<string, unknown>;
}

/**
 * Capability-driven config setter selector: prefers `session/set_config_option` whenever the
 * session returned a matching config option ID (`model`, `thought_level`/`thinking`/`effort`,
 * `mode`, or explicit `configId`), falling back to legacy v1 `session/set_model` /
 * `session/set_mode` only when no matching config option exists.
 */
export function selectConfigSetterRpc(input: {
    sessionId: string;
    protocolGeneration: 1 | 2;
    allowLegacySetters?: boolean;
    configOptions: readonly AcpConfigOption[];
    kind: "model" | "effort" | "mode" | "custom";
    configId?: string;
    value: string | boolean;
}): AcpConfigSetterRpc | null {
    const allowLegacy = input.allowLegacySetters ?? input.protocolGeneration === 1;
    const useV2ConfigOptionShape = input.protocolGeneration === 2 && !allowLegacy;
    const buildConfigOptionCall = (
        configId: string,
        value: string | boolean,
    ): AcpConfigSetterRpc => ({
        method: "session/set_config_option",
        params: useV2ConfigOptionShape
            ? {
                  sessionId: input.sessionId,
                  configId,
                  type: typeof value === "boolean" ? "boolean" : "id",
                  value,
              }
            : {
                  sessionId: input.sessionId,
                  configId,
                  ...(typeof value === "boolean" ? { type: "boolean" } : {}),
                  value,
              },
    });

    if (input.kind === "custom") {
        const targetId = input.configId?.trim();
        if (!targetId) return null;
        const matched = input.configOptions.find((opt) => opt.id === targetId);
        if (!matched) return null;
        if (matched.type === "boolean" && typeof input.value !== "boolean") return null;
        if (matched.type === "select" && typeof input.value !== "string") return null;
        return buildConfigOptionCall(matched.id, input.value);
    }

    if (typeof input.value !== "string") return null;

    if (input.kind === "model") {
        const modelOpt = findModelConfigOption(input.configOptions);
        if (modelOpt) {
            return buildConfigOptionCall(modelOpt.id, input.value);
        }
        if (allowLegacy) {
            return {
                method: "session/set_model",
                params: {
                    sessionId: input.sessionId,
                    modelId: input.value,
                },
            };
        }
        return null;
    }

    if (input.kind === "effort") {
        const effortOpt = findThoughtLevelConfigOption(input.configOptions);
        if (effortOpt) {
            return buildConfigOptionCall(effortOpt.id, input.value);
        }
        return null;
    }

    const modeOpt = findModeConfigOption(input.configOptions);
    if (modeOpt) {
        return buildConfigOptionCall(modeOpt.id, input.value);
    }
    if (allowLegacy) {
        return {
            method: "session/set_mode",
            params: {
                sessionId: input.sessionId,
                modeId: input.value,
            },
        };
    }
    return null;
}

export function extractContentBlockText(block: unknown): string | undefined {
    if (!isRecord(block)) return undefined;
    switch (block.type) {
        case "text": {
            return asString(block.text);
        }
        case "resource_link": {
            const label =
                boundedMetadata(block.title, 512) || boundedMetadata(block.name, 512) || "resource";
            const description = boundedMetadata(block.description, 2_048);
            const uri = boundedUri(block.uri);
            return `${description ? `${label}: ${description}` : label}${uri ? `\n${uri}` : ""}`;
        }
        case "resource": {
            const res = isRecord(block.resource) ? block.resource : undefined;
            if (!res) return undefined;
            if (typeof res.text === "string") {
                return res.text;
            }
            const mimeType = boundedMetadata(res.mimeType, 256);
            const uri = boundedUri(res.uri);
            return `[ACP binary resource${mimeType ? ` (${mimeType})` : ""}${uri ? `: ${uri}` : ""}]`;
        }
        case "image": {
            const mimeType = boundedMetadata(block.mimeType, 256) || "unknown type";
            const uri = boundedUri(block.uri);
            return `[ACP image (${mimeType})${uri ? `: ${uri}` : ""}]`;
        }
        case "audio": {
            const mimeType = boundedMetadata(block.mimeType, 256) || "unknown type";
            return `[ACP audio (${mimeType})]`;
        }
        default: {
            const originalType = boundedMetadata(block.type, 128) || "unknown";
            return `[Unsupported ACP content: ${originalType}]`;
        }
    }
}

export function extractContentBlocksText(blocks: unknown): string {
    if (!Array.isArray(blocks)) return "";
    const parts: string[] = [];
    for (const block of blocks) {
        const text = extractContentBlockText(block);
        if (text) parts.push(text);
    }
    return parts.join("");
}

export interface AcpNormalizedToolDiff {
    path?: string;
    oldPath?: string;
    oldText?: string;
    newText?: string;
    operation?: "create" | "edit" | "delete" | "rename";
    patch?: string;
}

const explicitDiffOperations = new WeakSet<AcpNormalizedToolDiff>();

export function isExplicitDiffOperation(diff: AcpNormalizedToolDiff): boolean {
    return explicitDiffOperations.has(diff);
}

export function markExplicitDiffOperation(diff: AcpNormalizedToolDiff): void {
    explicitDiffOperations.add(diff);
}

export interface AcpNormalizedToolCall {
    toolCallId: string;
    name?: string;
    title?: string;
    kind?: string;
    status?: "pending" | "in_progress" | "completed" | "failed";
    explicitCommand?: string;
    command?: string;
    cwd?: string;
    outputText?: string;
    diffs: AcpNormalizedToolDiff[];
    locations: string[];
    changedPaths: AcpChangedPaths;
    rawInput?: unknown;
    rawOutput?: unknown;
}

function normalizeToolStatus(
    raw: unknown,
): "pending" | "in_progress" | "completed" | "failed" | undefined {
    switch (raw) {
        case "pending":
            return "pending";
        case "in_progress":
        case "inProgress":
        case "running":
            return "in_progress";
        case "completed":
            return "completed";
        case "failed":
        case "error":
        case "cancelled":
        case "canceled":
            return "failed";
        default:
            return undefined;
    }
}

function formatCommandArgv(argv: readonly string[]): string {
    return argv
        .map((arg) => {
            if (arg.length === 0) return "''";
            if (/^[A-Za-z0-9_./:@%+=,-]+$/.test(arg)) return arg;
            return `'${arg.replaceAll("'", "'\\''")}'`;
        })
        .join(" ");
}

function extractExplicitCommandFromObject(
    record: Record<string, unknown> | undefined,
    keys: readonly string[],
): string | undefined {
    if (!record) return undefined;
    const rawArgs =
        Array.isArray(record.args) &&
        record.args.every((part): part is string => typeof part === "string")
            ? record.args
            : undefined;
    for (const key of keys) {
        const val = record[key];
        if (typeof val === "string" && val.trim().length > 0) {
            if (rawArgs && rawArgs.length > 0) {
                return formatCommandArgv([val, ...rawArgs]);
            }
            return val;
        }
        if (
            Array.isArray(val) &&
            val.length > 0 &&
            val.every((part) => typeof part === "string") &&
            val.some((part) => part.trim().length > 0)
        ) {
            return formatCommandArgv(val);
        }
    }
    return undefined;
}

function extractExplicitCommandFromRawInput(rawInput: unknown): string | undefined {
    if (isRecord(rawInput)) {
        return extractExplicitCommandFromObject(rawInput, [
            "command",
            "CommandLine",
            "cmd",
            "script",
        ]);
    }
    return undefined;
}

const ACP_CWD_KEYS = [
    "cwd",
    "Cwd",
    "workdir",
    "workingDirectory",
    "working_directory",
    "directory",
    "dir",
] as const;

function extractCwdFromObject(record: Record<string, unknown> | undefined): string | undefined {
    if (!record) return undefined;
    for (const key of ACP_CWD_KEYS) {
        const val = asNonBlankVerbatimString(record[key]);
        if (val !== undefined) return val;
    }
    return undefined;
}

function extractCwdFromRawInput(rawInput: unknown): string | undefined {
    return isRecord(rawInput) ? extractCwdFromObject(rawInput) : undefined;
}

function extractCommandFromRawInput(
    rawInput: unknown,
    title?: string,
    kind?: string,
): string | undefined {
    const explicit = extractExplicitCommandFromRawInput(rawInput);
    if (explicit !== undefined) {
        return explicit;
    }
    if (kind === "execute" && title && title.trim().length > 0) {
        return title.trim();
    }
    return undefined;
}

function normalizeDeclaredChangePath(raw: string): string | undefined {
    if (raw.trim().length === 0 || raw === "/dev/null") return undefined;
    let value = raw.replace(/\\/g, "/");
    while (value.startsWith("./")) {
        value = value.slice(2);
    }
    return value.length > 0 ? value : undefined;
}

function normalizePatchHeaderPath(raw: string, stripGitPrefix?: "a" | "b"): string | undefined {
    // Strip optional timestamp suffix after a tab on unified diff `---` / `+++` headers
    // WITHOUT trimming significant leading/trailing filename whitespace before the tab.
    const tabIdx = raw.indexOf("\t");
    let value = tabIdx !== -1 ? raw.slice(0, tabIdx) : raw;
    if (value.trim().length === 0) return undefined;
    if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) {
        value = value.slice(1, -1);
    }
    if (value === "/dev/null" || value.trim().length === 0) return undefined;
    value = value.replace(/\\/g, "/");
    if (stripGitPrefix === "a" && value.startsWith("a/")) {
        value = value.slice(2);
    } else if (stripGitPrefix === "b" && value.startsWith("b/")) {
        value = value.slice(2);
    }
    while (value.startsWith("./")) {
        value = value.slice(2);
    }
    return value.trim().length > 0 ? value : undefined;
}

function isAbsolutePatchPath(value: string): boolean {
    return /^(?:\/|[A-Za-z]:\/)/.test(value);
}

function hasParentTraversal(value: string): boolean {
    return (
        value === ".." || value.startsWith("../") || value.includes("/../") || value.endsWith("/..")
    );
}

function resolveComparablePatchPath(value: string, workspaceRoot?: string): string {
    if (workspaceRoot && workspaceRoot.trim().length > 0) {
        return resolve(workspaceRoot, value).replace(/\\/g, "/");
    }
    return value;
}

interface PatchChangeIndex {
    readonly workspaceRoot?: string;
    readonly hasWorkspaceRoot: boolean;
    /** Exact normalized/resolved path -> unique change index, or `-1` when duplicated. */
    readonly exactByPath: Map<string, number>;
    /** Boundary suffixes of absolute change paths -> unique change index, or `-1` when ambiguous. */
    readonly absSuffixIndex: Map<string, number>;
    /** Clean relative change paths -> unique change index, or `-1` when duplicated. */
    readonly relByPath: Map<string, number>;
}

function indexUniquePath(map: Map<string, number>, key: string, index: number): void {
    const existing = map.get(key);
    if (existing === undefined) {
        map.set(key, index);
    } else if (existing !== index) {
        map.set(key, -1);
    }
}

function buildPatchChangeIndex(
    changePaths: readonly (string | undefined)[],
    workspaceRoot?: string,
): PatchChangeIndex {
    const hasWorkspaceRoot = workspaceRoot !== undefined && workspaceRoot.trim().length > 0;
    const exactByPath = new Map<string, number>();
    const absSuffixIndex = new Map<string, number>();
    const relByPath = new Map<string, number>();

    for (let i = 0; i < changePaths.length; i += 1) {
        const raw = changePaths[i];
        if (raw === undefined) continue;
        const normalized = normalizeDeclaredChangePath(raw);
        if (!normalized) continue;

        const comparable = resolveComparablePatchPath(normalized, workspaceRoot);
        indexUniquePath(exactByPath, comparable, i);

        if (!hasWorkspaceRoot) {
            if (isAbsolutePatchPath(normalized)) {
                let slashIdx = normalized.indexOf("/");
                while (slashIdx !== -1 && slashIdx + 1 < normalized.length) {
                    const suffix = normalized.slice(slashIdx + 1);
                    if (suffix.length > 0) {
                        indexUniquePath(absSuffixIndex, suffix, i);
                    }
                    slashIdx = normalized.indexOf("/", slashIdx + 1);
                }
            } else if (!hasParentTraversal(normalized)) {
                indexUniquePath(relByPath, normalized, i);
            }
        }
    }

    return {
        workspaceRoot,
        hasWorkspaceRoot,
        exactByPath,
        absSuffixIndex,
        relByPath,
    };
}

function matchPatchCandidatesToChangeIndex(
    candidates: readonly string[],
    index: PatchChangeIndex,
): number | null {
    for (const candidate of candidates) {
        if (candidate.length === 0) continue;
        const comparableCandidate = resolveComparablePatchPath(candidate, index.workspaceRoot);

        // 1. Exact normalized (or workspace-resolved) match (O(1), must be unique).
        const exactIdx = index.exactByPath.get(comparableCandidate);
        if (exactIdx !== undefined) {
            return exactIdx >= 0 ? exactIdx : null;
        }

        // 2. When `workspaceRoot` is absent, allow unique boundary suffix matching ONLY between
        // an absolute path and a non-escaping relative path (never between two relative paths).
        if (!index.hasWorkspaceRoot) {
            if (isAbsolutePatchPath(candidate)) {
                let matchedIdx: number | null = null;
                let ambiguous = false;
                let slashIdx = candidate.indexOf("/");
                while (slashIdx !== -1 && slashIdx + 1 < candidate.length) {
                    const suffix = candidate.slice(slashIdx + 1);
                    const relIdx = index.relByPath.get(suffix);
                    if (relIdx !== undefined) {
                        if (relIdx < 0 || (matchedIdx !== null && matchedIdx !== relIdx)) {
                            ambiguous = true;
                            break;
                        }
                        matchedIdx = relIdx;
                    }
                    slashIdx = candidate.indexOf("/", slashIdx + 1);
                }
                if (!ambiguous && matchedIdx !== null) {
                    return matchedIdx;
                }
            } else if (!hasParentTraversal(candidate)) {
                const absIdx = index.absSuffixIndex.get(candidate);
                if (absIdx !== undefined && absIdx >= 0) {
                    return absIdx;
                }
            }
        }
    }
    return null;
}

function isDevNullHeader(raw: string): boolean {
    const tabIdx = raw.indexOf("\t");
    const pathPart = tabIdx !== -1 ? raw.slice(0, tabIdx) : raw;
    return pathPart === "/dev/null" || pathPart === '"/dev/null"';
}

function extractCandidatesFromUnifiedSection(sectionLines: readonly string[]): string[] {
    const plusCandidates: string[] = [];
    const minusCandidates: string[] = [];
    const renameToCandidates: string[] = [];
    const renameFromCandidates: string[] = [];
    const gitHeaderPairs: Array<{ lhs?: string; rhs?: string }> = [];

    for (const line of sectionLines) {
        // Stop collecting file headers once the first hunk (or binary marker) begins so diff body
        // lines like `+++ notes.txt` (an added `++ notes.txt` line) cannot spoof file headers.
        if (line.startsWith("@@ ") || line === "@@" || line.startsWith("Binary files ")) {
            break;
        }
        if (line.startsWith("+++ ")) {
            plusCandidates.push(line.slice(4));
        } else if (line.startsWith("--- ")) {
            minusCandidates.push(line.slice(4));
        } else if (line.startsWith("rename to ")) {
            renameToCandidates.push(line.slice("rename to ".length));
        } else if (line.startsWith("rename from ")) {
            renameFromCandidates.push(line.slice("rename from ".length));
        } else if (line.startsWith("diff --git ")) {
            const match = /^diff --git\s+(?:"([^"]+)"|(\S+))\s+(?:"([^"]+)"|(\S+))$/.exec(line);
            if (match) {
                gitHeaderPairs.push({
                    lhs: match[1] ?? match[2],
                    rhs: match[3] ?? match[4],
                });
            }
        }
    }

    let usesGitABPrefix = false;
    if (gitHeaderPairs.length > 0) {
        const firstPair = gitHeaderPairs[0];
        const lhsRaw =
            firstPair.lhs !== undefined ? normalizePatchHeaderPath(firstPair.lhs) : undefined;
        const rhsRaw =
            firstPair.rhs !== undefined ? normalizePatchHeaderPath(firstPair.rhs) : undefined;
        usesGitABPrefix = Boolean(lhsRaw?.startsWith("a/") && rhsRaw?.startsWith("b/"));
    } else if (minusCandidates.length > 0 || plusCandidates.length > 0) {
        const firstMinusRaw =
            minusCandidates[0] !== undefined
                ? normalizePatchHeaderPath(minusCandidates[0])
                : undefined;
        const firstPlusRaw =
            plusCandidates[0] !== undefined
                ? normalizePatchHeaderPath(plusCandidates[0])
                : undefined;
        const firstPlusIsDevNull =
            plusCandidates[0] !== undefined && isDevNullHeader(plusCandidates[0]);
        usesGitABPrefix = Boolean(
            firstMinusRaw?.startsWith("a/") &&
            (firstPlusRaw?.startsWith("b/") || firstPlusIsDevNull),
        );
    }

    const validRenameTo = renameToCandidates
        .map((c) => normalizePatchHeaderPath(c))
        .filter((c): c is string => c !== undefined);
    if (validRenameTo.length > 0) return validRenameTo;

    const minusIsDevNull =
        gitHeaderPairs.length === 0 && minusCandidates.some((c) => isDevNullHeader(c));
    const validPlus: string[] = [];
    for (const rawPlus of plusCandidates) {
        if (usesGitABPrefix) {
            const stripped = normalizePatchHeaderPath(rawPlus, "b");
            if (stripped !== undefined) validPlus.push(stripped);
        } else {
            const literal = normalizePatchHeaderPath(rawPlus);
            if (literal !== undefined) validPlus.push(literal);
            if (minusIsDevNull && literal?.startsWith("b/")) {
                const stripped = normalizePatchHeaderPath(rawPlus, "b");
                if (stripped !== undefined && stripped !== literal) validPlus.push(stripped);
            }
        }
    }
    if (validPlus.length > 0) return validPlus;

    const validMinus = minusCandidates
        .map((c) => normalizePatchHeaderPath(c, usesGitABPrefix ? "a" : undefined))
        .filter((c): c is string => c !== undefined);
    if (validMinus.length > 0) return validMinus;

    const validRenameFrom = renameFromCandidates
        .map((c) => normalizePatchHeaderPath(c))
        .filter((c): c is string => c !== undefined);
    if (validRenameFrom.length > 0) return validRenameFrom;

    const gitHeaderCandidates: string[] = [];
    for (const pair of gitHeaderPairs) {
        if (pair.rhs !== undefined) {
            const rhs = normalizePatchHeaderPath(pair.rhs, usesGitABPrefix ? "b" : undefined);
            if (rhs !== undefined) gitHeaderCandidates.push(rhs);
        }
        if (pair.lhs !== undefined) {
            const lhs = normalizePatchHeaderPath(pair.lhs, usesGitABPrefix ? "a" : undefined);
            if (lhs !== undefined) gitHeaderCandidates.push(lhs);
        }
    }
    return gitHeaderCandidates;
}

function splitAggregatePatchByFile(
    patchText: string,
    changePaths: readonly (string | undefined)[],
    workspaceRoot?: string,
): Map<number, string> | null {
    const changeIndex = buildPatchChangeIndex(changePaths, workspaceRoot);
    const lines = patchText.split(/\r?\n/);

    const assignSections = (
        sections: readonly { candidates: readonly string[]; content: string }[],
    ): Map<number, string> | null => {
        if (sections.length === 0) return null;
        const result = new Map<number, string>();
        for (const section of sections) {
            const idx = matchPatchCandidatesToChangeIndex(section.candidates, changeIndex);
            if (idx === null) return null;
            const prev = result.get(idx);
            result.set(idx, prev !== undefined ? `${prev}\n${section.content}` : section.content);
        }
        return result;
    };

    // Format 1: `diff --git ...` sections.
    const gitHeaderIndices: number[] = [];
    for (let i = 0; i < lines.length; i += 1) {
        if (lines[i].startsWith("diff --git ")) {
            gitHeaderIndices.push(i);
        }
    }
    if (gitHeaderIndices.length > 0) {
        const preamble = lines.slice(0, gitHeaderIndices[0]).join("\n").trim();
        if (preamble.length > 0) return null;
        const sections: { candidates: string[]; content: string }[] = [];
        for (let s = 0; s < gitHeaderIndices.length; s += 1) {
            const start = gitHeaderIndices[s];
            const end = s + 1 < gitHeaderIndices.length ? gitHeaderIndices[s + 1] : lines.length;
            const slice = lines.slice(start, end);
            sections.push({
                candidates: extractCandidatesFromUnifiedSection(slice),
                content: slice.join("\n").replace(/\n+$/, ""),
            });
        }
        return assignSections(sections);
    }

    // Format 2: `*** (Update|Add|Delete) File: ...` (`apply_patch`) sections.
    const applyPatchIndices: number[] = [];
    for (let i = 0; i < lines.length; i += 1) {
        if (/^\*\*\* (?:Update|Add|Delete) File: (.+)$/.test(lines[i])) {
            applyPatchIndices.push(i);
        }
    }
    if (applyPatchIndices.length > 0) {
        for (let i = 0; i < applyPatchIndices[0]; i += 1) {
            const trimmed = lines[i].trim();
            if (trimmed.length > 0 && trimmed !== "*** Begin Patch") return null;
        }
        const sections: { candidates: string[]; content: string }[] = [];
        for (let s = 0; s < applyPatchIndices.length; s += 1) {
            const start = applyPatchIndices[s];
            const end = s + 1 < applyPatchIndices.length ? applyPatchIndices[s + 1] : lines.length;
            const slice = lines.slice(start, end).filter((line) => line.trim() !== "*** End Patch");
            const headerMatch = /^\*\*\* (?:Update|Add|Delete) File: (.+)$/.exec(slice[0] ?? "");
            const moveCandidates: string[] = [];
            for (let i = 1; i < slice.length; i += 1) {
                const line = slice[i];
                if (
                    line.startsWith("@@") ||
                    line.startsWith("+") ||
                    line.startsWith("-") ||
                    line.startsWith(" ")
                ) {
                    break;
                }
                const moveMatch = /^\*\*\* Move to: (.+)$/.exec(line);
                if (moveMatch?.[1]) {
                    const normalized = normalizeDeclaredChangePath(moveMatch[1]);
                    if (normalized) moveCandidates.push(normalized);
                }
            }
            const headerPath = headerMatch?.[1]
                ? normalizeDeclaredChangePath(headerMatch[1])
                : undefined;
            const candidates =
                moveCandidates.length > 0
                    ? moveCandidates
                    : headerPath !== undefined
                      ? [headerPath]
                      : [];
            sections.push({
                candidates,
                content: slice.join("\n").replace(/\n+$/, ""),
            });
        }
        return assignSections(sections);
    }

    // Format 3: plain unified diff `--- <old>\n+++ <new>` sections (tracking hunk line counts
    // so diff body lines starting with `-- ` / `++ ` cannot trigger false splits).
    const unifiedIndices: number[] = [];
    let remOld = 0;
    let remNew = 0;
    for (let i = 0; i < lines.length; i += 1) {
        const line = lines[i];
        if (remOld === 0 && remNew === 0) {
            if (
                line.startsWith("--- ") &&
                i + 1 < lines.length &&
                lines[i + 1].startsWith("+++ ")
            ) {
                unifiedIndices.push(i);
                i += 1;
                continue;
            }
            const hunkMatch = /^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@/.exec(line);
            if (hunkMatch) {
                remOld = hunkMatch[1] !== undefined ? Number(hunkMatch[1]) : 1;
                remNew = hunkMatch[2] !== undefined ? Number(hunkMatch[2]) : 1;
            }
        } else if (line.startsWith(" ")) {
            remOld = Math.max(0, remOld - 1);
            remNew = Math.max(0, remNew - 1);
        } else if (line.startsWith("-")) {
            remOld = Math.max(0, remOld - 1);
        } else if (line.startsWith("+")) {
            remNew = Math.max(0, remNew - 1);
        } else if (line.startsWith("\\ No newline")) {
            // Does not consume hunk lines.
        } else {
            remOld = 0;
            remNew = 0;
            const hunkMatch = /^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@/.exec(line);
            if (hunkMatch) {
                remOld = hunkMatch[1] !== undefined ? Number(hunkMatch[1]) : 1;
                remNew = hunkMatch[2] !== undefined ? Number(hunkMatch[2]) : 1;
            }
        }
    }
    if (unifiedIndices.length > 0) {
        const preamble = lines.slice(0, unifiedIndices[0]).join("\n").trim();
        if (preamble.length > 0) return null;
        const sections: { candidates: string[]; content: string }[] = [];
        for (let s = 0; s < unifiedIndices.length; s += 1) {
            const start = unifiedIndices[s];
            const end = s + 1 < unifiedIndices.length ? unifiedIndices[s + 1] : lines.length;
            const slice = lines.slice(start, end);
            sections.push({
                candidates: extractCandidatesFromUnifiedSection(slice),
                content: slice.join("\n").replace(/\n+$/, ""),
            });
        }
        return assignSections(sections);
    }

    return null;
}

function extractToolCallContentAndDiffs(
    rawContent: unknown,
    workspaceRoot?: string,
): {
    outputText?: string;
    diffs: AcpNormalizedToolDiff[];
} {
    if (!Array.isArray(rawContent)) {
        return { diffs: [] };
    }
    const textChunks: string[] = [];
    const diffs: AcpNormalizedToolDiff[] = [];

    for (const item of rawContent) {
        if (!isRecord(item)) continue;
        if (item.type === "content") {
            const text = extractContentBlockText(item.content);
            if (text && text.length > 0) textChunks.push(text);
        } else if (item.type === "diff") {
            if (Array.isArray(item.changes)) {
                const patchText =
                    isRecord(item.patch) && typeof item.patch.content === "string"
                        ? item.patch.content
                        : typeof item.patch === "string"
                          ? item.patch
                          : undefined;
                const parsedChanges: Array<{
                    path?: string;
                    oldPath?: string;
                    operation: "create" | "edit" | "delete" | "rename";
                }> = [];
                for (const change of item.changes) {
                    if (!isRecord(change)) continue;
                    const op =
                        change.operation === "add" || change.operation === "copy"
                            ? "create"
                            : change.operation === "delete"
                              ? "delete"
                              : change.operation === "move"
                                ? "rename"
                                : "edit";
                    const oldPath =
                        change.operation === "move" || change.operation === "copy"
                            ? asNonBlankVerbatimString(
                                  change.oldPath ??
                                      change.sourcePath ??
                                      change.from ??
                                      change.source,
                              )
                            : undefined;
                    parsedChanges.push({
                        path: asNonBlankVerbatimString(change.path),
                        ...(oldPath !== undefined ? { oldPath } : {}),
                        operation: op,
                    });
                }

                if (parsedChanges.length === 0) {
                    if (patchText !== undefined) {
                        diffs.push({ patch: patchText });
                    }
                } else if (patchText === undefined) {
                    for (const change of parsedChanges) {
                        const diffEntry: AcpNormalizedToolDiff = {
                            ...(change.path !== undefined ? { path: change.path } : {}),
                            ...(change.oldPath !== undefined ? { oldPath: change.oldPath } : {}),
                            operation: change.operation,
                        };
                        explicitDiffOperations.add(diffEntry);
                        diffs.push(diffEntry);
                    }
                } else {
                    const perFilePatches = splitAggregatePatchByFile(
                        patchText,
                        parsedChanges.map((c) => c.path),
                        workspaceRoot,
                    );
                    if (perFilePatches !== null) {
                        for (let idx = 0; idx < parsedChanges.length; idx += 1) {
                            const change = parsedChanges[idx];
                            const filePatch = perFilePatches.get(idx);
                            const diffEntry: AcpNormalizedToolDiff = {
                                ...(change.path !== undefined ? { path: change.path } : {}),
                                ...(change.oldPath !== undefined
                                    ? { oldPath: change.oldPath }
                                    : {}),
                                operation: change.operation,
                                ...(filePatch !== undefined ? { patch: filePatch } : {}),
                            };
                            explicitDiffOperations.add(diffEntry);
                            diffs.push(diffEntry);
                        }
                    } else {
                        // Could not cleanly attribute all patch sections to the declared file(s):
                        // keep per-file entries free of misleading hunks and emit the aggregate
                        // patch once as its own entry.
                        for (const change of parsedChanges) {
                            const diffEntry: AcpNormalizedToolDiff = {
                                ...(change.path !== undefined ? { path: change.path } : {}),
                                ...(change.oldPath !== undefined
                                    ? { oldPath: change.oldPath }
                                    : {}),
                                operation: change.operation,
                            };
                            explicitDiffOperations.add(diffEntry);
                            diffs.push(diffEntry);
                        }
                        diffs.push({ patch: patchText });
                    }
                }
            } else {
                const oldText = asString(item.oldText);
                const newText = asString(item.newText);
                diffs.push({
                    path: asNonBlankVerbatimString(item.path),
                    ...(oldText !== undefined ? { oldText } : {}),
                    ...(newText !== undefined ? { newText } : {}),
                    operation: oldText === undefined ? "create" : "edit",
                });
            }
        }
    }

    const joined = textChunks.length > 0 ? textChunks.join("\n") : undefined;
    return {
        ...(joined !== undefined ? { outputText: joined } : {}),
        diffs,
    };
}

function extractRawOutputText(rawOutput: unknown): string | undefined {
    if (typeof rawOutput === "string" && rawOutput.length > 0) {
        return rawOutput;
    }
    if (!isRecord(rawOutput)) return undefined;
    for (const key of ["output", "stdout", "content", "text", "stderr", "error"]) {
        const val = rawOutput[key];
        if (typeof val === "string" && val.length > 0) {
            return val;
        }
    }
    return undefined;
}

function normalizePatchPathKey(rawPath: string): string {
    return rawPath.replaceAll("\\", "/").replace(/^\.\//, "");
}

function extractPatchOperationsFromRawInput(
    rawInput: unknown,
): Map<string, "create" | "edit" | "delete" | "rename"> {
    const ops = new Map<string, "create" | "edit" | "delete" | "rename">();
    if (!isRecord(rawInput) || typeof rawInput.patchText !== "string") {
        return ops;
    }
    let lastUpdateKey: string | undefined;
    for (const line of rawInput.patchText.split(/\r?\n/)) {
        const deleteMatch = /^\*\*\* Delete File: (.+)$/.exec(line);
        if (deleteMatch?.[1]) {
            ops.set(normalizePatchPathKey(deleteMatch[1]), "delete");
            lastUpdateKey = undefined;
            continue;
        }
        const addMatch = /^\*\*\* Add File: (.+)$/.exec(line);
        if (addMatch?.[1]) {
            ops.set(normalizePatchPathKey(addMatch[1]), "create");
            lastUpdateKey = undefined;
            continue;
        }
        const updateMatch = /^\*\*\* Update File: (.+)$/.exec(line);
        if (updateMatch?.[1]) {
            const key = normalizePatchPathKey(updateMatch[1]);
            ops.set(key, "edit");
            lastUpdateKey = key;
            continue;
        }
        const moveMatch = /^\*\*\* Move to: (.+)$/.exec(line);
        if (moveMatch?.[1]) {
            const moveKey = normalizePatchPathKey(moveMatch[1]);
            ops.set(moveKey, "rename");
            if (lastUpdateKey) {
                ops.set(lastUpdateKey, "rename");
            }
            lastUpdateKey = undefined;
        }
    }
    return ops;
}

function lookupPatchOperation(
    ops: ReadonlyMap<string, "create" | "edit" | "delete" | "rename">,
    diffPath: string | undefined,
    workspaceRoot?: string,
    resolvedOps?: ReadonlyMap<string, "create" | "edit" | "delete" | "rename">,
): "create" | "edit" | "delete" | "rename" | undefined {
    if (!diffPath || ops.size === 0) return undefined;
    const normalized = normalizePatchPathKey(diffPath);
    const exact = ops.get(normalized);
    if (exact) return exact;
    if (workspaceRoot) {
        const resolvedDiff = normalizePatchPathKey(resolve(workspaceRoot, diffPath));
        if (resolvedOps) {
            return resolvedOps.get(resolvedDiff);
        }
        for (const [key, op] of ops.entries()) {
            if (normalizePatchPathKey(resolve(workspaceRoot, key)) === resolvedDiff) {
                return op;
            }
        }
        return undefined;
    }
    let bestKeyLength = -1;
    let bestOp: "create" | "edit" | "delete" | "rename" | undefined;
    for (const [key, op] of ops.entries()) {
        if (normalized.endsWith(`/${key}`) && key.length > bestKeyLength) {
            bestKeyLength = key.length;
            bestOp = op;
        }
    }
    return bestOp;
}

export interface AcpRawInputPatchOpIndex {
    readonly rawOps: ReadonlyMap<string, "create" | "edit" | "delete" | "rename">;
    readonly resolvedOps?: ReadonlyMap<string, "create" | "edit" | "delete" | "rename">;
    readonly workspaceRoot?: string;
}

export function buildRawInputPatchOpIndex(
    rawInput: unknown,
    workspaceRoot?: string,
): AcpRawInputPatchOpIndex {
    const rawOps = extractPatchOperationsFromRawInput(rawInput);
    let resolvedOps: Map<string, "create" | "edit" | "delete" | "rename"> | undefined;
    if (workspaceRoot && rawOps.size > 0) {
        resolvedOps = new Map();
        for (const [key, op] of rawOps.entries()) {
            const resolvedKey = normalizePatchPathKey(resolve(workspaceRoot, key));
            if (!resolvedOps.has(resolvedKey)) {
                resolvedOps.set(resolvedKey, op);
            }
        }
    }
    return {
        rawOps,
        ...(resolvedOps !== undefined ? { resolvedOps } : {}),
        ...(workspaceRoot !== undefined ? { workspaceRoot } : {}),
    };
}

/**
 * Refines v1 diff operations (`create`/`edit`/`delete`/`rename`) using `rawInput.patchText`
 * headers (e.g. OpenCode's `*** Delete File:` which emits `oldText` + empty `newText`) and
 * explicit tool kinds (`delete`/`move`).
 */
export function resolveDiffOperationsFromRawInput(
    diffs: readonly AcpNormalizedToolDiff[],
    rawInput: unknown,
    toolKind?: string,
    workspaceRoot?: string,
    precomputedIndex?: AcpRawInputPatchOpIndex,
): AcpNormalizedToolDiff[] {
    if (diffs.length === 0) return [];
    const index =
        precomputedIndex && precomputedIndex.workspaceRoot === workspaceRoot
            ? precomputedIndex
            : buildRawInputPatchOpIndex(rawInput, workspaceRoot);
    return diffs.map((diff) => {
        if (explicitDiffOperations.has(diff)) {
            return diff;
        }
        const patchOp = lookupPatchOperation(
            index.rawOps,
            diff.path,
            workspaceRoot,
            index.resolvedOps,
        );
        if (patchOp !== undefined && patchOp !== diff.operation) {
            return { ...diff, operation: patchOp };
        }
        if (toolKind === "delete" && diff.operation !== "delete") {
            return { ...diff, operation: "delete" };
        }
        if (toolKind === "move" && diff.operation !== "rename") {
            return { ...diff, operation: "rename" };
        }
        return diff;
    });
}

export function normalizeToolCallPayload(
    raw: Record<string, unknown>,
    fallbackToolCallId?: string,
    workspaceRoot?: string,
): AcpNormalizedToolCall | null {
    const toolCallId = asNonEmptyString(raw.toolCallId) ?? fallbackToolCallId;
    if (!toolCallId) return null;

    const name = asNonEmptyString(raw.name);
    const title = asNonEmptyString(raw.title);
    const kind = asNonEmptyString(raw.kind);
    const status = normalizeToolStatus(raw.status);
    const explicitCommand = extractExplicitCommandFromRawInput(raw.rawInput);
    const command = explicitCommand ?? extractCommandFromRawInput(undefined, title, kind);
    const cwd = extractCwdFromRawInput(raw.rawInput);
    const { outputText: contentOutput, diffs: rawDiffs } = extractToolCallContentAndDiffs(
        raw.content,
        workspaceRoot,
    );
    const diffs = resolveDiffOperationsFromRawInput(rawDiffs, raw.rawInput, kind, workspaceRoot);
    const outputText = contentOutput ?? extractRawOutputText(raw.rawOutput);

    const locations: string[] = [];
    const seenLocations = new Set<string>();
    if (Array.isArray(raw.locations)) {
        for (const loc of raw.locations) {
            if (isRecord(loc)) {
                const locPath = asNonBlankVerbatimString(loc.path);
                if (locPath && !seenLocations.has(locPath)) {
                    seenLocations.add(locPath);
                    locations.push(locPath);
                }
            }
        }
    }

    const changedPaths = extractAcpToolCallPaths({
        kind,
        locations: raw.locations,
        content: raw.content,
        rawInput: raw.rawInput,
    });

    return {
        toolCallId,
        ...(name !== undefined ? { name } : {}),
        ...(title !== undefined ? { title } : {}),
        ...(kind !== undefined ? { kind } : {}),
        ...(status !== undefined ? { status } : {}),
        ...(explicitCommand !== undefined ? { explicitCommand } : {}),
        ...(command !== undefined ? { command } : {}),
        ...(cwd !== undefined ? { cwd } : {}),
        ...(outputText !== undefined ? { outputText } : {}),
        diffs,
        locations,
        changedPaths,
        ...(raw.rawInput !== undefined ? { rawInput: raw.rawInput } : {}),
        ...(raw.rawOutput !== undefined ? { rawOutput: raw.rawOutput } : {}),
    };
}

export type AcpNormalizedUpdatePayload =
    | {
          kind: "agent_message_chunk";
          text: string;
          messageId?: string;
      }
    | {
          kind: "agent_thought_chunk";
          text: string;
          messageId?: string;
      }
    | {
          kind: "agent_message";
          text: string;
          messageId?: string;
      }
    | {
          kind: "agent_thought";
          text: string;
          messageId?: string;
      }
    | {
          kind: "tool_call";
          toolCall: AcpNormalizedToolCall;
      }
    | {
          kind: "tool_call_update";
          toolCall: AcpNormalizedToolCall;
      }
    | {
          kind: "tool_call_content_chunk";
          toolCallId: string;
          text?: string;
          diffs: AcpNormalizedToolDiff[];
          changedPaths: AcpChangedPaths;
      }
    | {
          kind: "plan";
          planId: string;
          entries?: SdkTodoEntry[];
          markdown?: string;
          removed?: boolean;
      }
    | {
          kind: "usage_update";
          usage?: SdkUsageTotals;
          turnUsage?: SdkUsageTotals;
      }
    | {
          kind: "current_mode_update";
          currentModeId: string;
      }
    | {
          kind: "config_option_update";
          configOptions: AcpConfigOption[];
      }
    | {
          kind: "available_commands_update";
          commandNames: string[];
      }
    | {
          kind: "state_update";
          state: "running" | "idle" | "requires_action";
          stopReason?: string;
          usage?: SdkUsageTotals;
          error?: string;
      }
    | {
          kind: "ignored";
          sessionUpdate: string;
      };

export interface AcpNormalizedSessionUpdate {
    sessionId: string;
    isReplay: boolean;
    update: AcpNormalizedUpdatePayload;
}

function normalizePlanEntryStatus(raw: unknown): SdkTodoEntry["status"] {
    switch (raw) {
        case "completed":
        case "done":
            return "completed";
        case "in_progress":
        case "inProgress":
        case "running":
            return "in_progress";
        default:
            return "pending";
    }
}

function extractUsageFromObject(raw: unknown): SdkUsageTotals | undefined {
    if (!isRecord(raw)) return undefined;
    // Do NOT fall back to `raw.used`: OpenCode `usage_update.used` is total context window
    // occupancy (input + output + reasoning + cache), not per-turn `inputTokens`.
    const inputTokens = asNumber(raw.inputTokens) ?? asNumber(raw.input_tokens);
    const outputTokens = asNumber(raw.outputTokens) ?? asNumber(raw.output_tokens);
    const cacheReadTokens =
        asNumber(raw.cachedReadTokens) ??
        asNumber(raw.cacheReadTokens) ??
        asNumber(raw.cached_read_tokens) ??
        asNumber(raw.cache_read_tokens);
    const cacheWriteTokens =
        asNumber(raw.cachedWriteTokens) ??
        asNumber(raw.cacheWriteTokens) ??
        asNumber(raw.cached_write_tokens) ??
        asNumber(raw.cache_write_tokens);
    const costObj = isRecord(raw.cost) ? raw.cost : undefined;
    const totalCostUsd =
        costObj && asString(costObj.currency)?.toUpperCase() === "USD"
            ? asNumber(costObj.amount)
            : asNumber(raw.totalCostUsd);

    const totals: SdkUsageTotals = {
        ...(inputTokens !== undefined ? { inputTokens } : {}),
        ...(outputTokens !== undefined ? { outputTokens } : {}),
        ...(cacheReadTokens !== undefined ? { cacheReadTokens } : {}),
        ...(cacheWriteTokens !== undefined ? { cacheWriteTokens } : {}),
        ...(totalCostUsd !== undefined ? { totalCostUsd } : {}),
    };
    return Object.keys(totals).length > 0 ? totals : undefined;
}

function extractErrorMessage(raw: unknown): string | undefined {
    if (typeof raw === "string" && raw.trim().length > 0) return raw.trim();
    if (isRecord(raw)) {
        const msg = asNonEmptyString(raw.message);
        if (msg) return msg;
    }
    return undefined;
}

/**
 * Normalizes a `session/update` notification across ACP v1 and v2 while preserving replay markers
 * (`_meta.isReplay === true`) so historical replay updates can be suppressed cleanly.
 */
export function normalizeSessionUpdate(
    params: unknown,
    opts?: { workspaceRoot?: string },
): AcpNormalizedSessionUpdate | null {
    if (!isRecord(params)) return null;
    const sessionId = asNonEmptyString(params.sessionId);
    const rawUpdate = isRecord(params.update) ? params.update : undefined;
    if (!sessionId || !rawUpdate) return null;

    const sessionUpdate = asNonEmptyString(rawUpdate.sessionUpdate);
    if (!sessionUpdate) return null;

    const meta = isRecord(params._meta) ? params._meta : undefined;
    const updateMeta = isRecord(rawUpdate._meta) ? rawUpdate._meta : undefined;
    const isReplay = meta?.isReplay === true || updateMeta?.isReplay === true;

    switch (sessionUpdate) {
        case "agent_message_chunk": {
            const text = extractContentBlockText(rawUpdate.content) ?? "";
            const messageId = asNonEmptyString(rawUpdate.messageId);
            return {
                sessionId,
                isReplay,
                update: {
                    kind: "agent_message_chunk",
                    text,
                    ...(messageId !== undefined ? { messageId } : {}),
                },
            };
        }
        case "agent_thought_chunk": {
            const text = extractContentBlockText(rawUpdate.content) ?? "";
            const messageId = asNonEmptyString(rawUpdate.messageId);
            return {
                sessionId,
                isReplay,
                update: {
                    kind: "agent_thought_chunk",
                    text,
                    ...(messageId !== undefined ? { messageId } : {}),
                },
            };
        }
        case "agent_message": {
            const text = extractContentBlocksText(rawUpdate.content);
            const messageId = asNonEmptyString(rawUpdate.messageId);
            return {
                sessionId,
                isReplay,
                update: {
                    kind: "agent_message",
                    text,
                    ...(messageId !== undefined ? { messageId } : {}),
                },
            };
        }
        case "agent_thought": {
            const text = extractContentBlocksText(rawUpdate.content);
            const messageId = asNonEmptyString(rawUpdate.messageId);
            return {
                sessionId,
                isReplay,
                update: {
                    kind: "agent_thought",
                    text,
                    ...(messageId !== undefined ? { messageId } : {}),
                },
            };
        }
        case "tool_call": {
            const toolCall = normalizeToolCallPayload(rawUpdate, undefined, opts?.workspaceRoot);
            if (!toolCall) return null;
            return {
                sessionId,
                isReplay,
                update: {
                    kind: "tool_call",
                    toolCall: {
                        ...toolCall,
                        status: toolCall.status ?? "pending",
                    },
                },
            };
        }
        case "tool_call_update": {
            const toolCall = normalizeToolCallPayload(rawUpdate, undefined, opts?.workspaceRoot);
            if (!toolCall) return null;
            return {
                sessionId,
                isReplay,
                update: {
                    kind: "tool_call_update",
                    toolCall,
                },
            };
        }
        case "tool_call_content_chunk": {
            const toolCallId = asNonEmptyString(rawUpdate.toolCallId);
            if (!toolCallId) return null;
            const wrappedContent = rawUpdate.content !== undefined ? [rawUpdate.content] : [];
            const { outputText, diffs } = extractToolCallContentAndDiffs(
                wrappedContent,
                opts?.workspaceRoot,
            );
            const changedPaths = extractAcpToolCallPaths({ content: wrappedContent });
            return {
                sessionId,
                isReplay,
                update: {
                    kind: "tool_call_content_chunk",
                    toolCallId,
                    ...(outputText !== undefined ? { text: outputText } : {}),
                    diffs,
                    changedPaths,
                },
            };
        }
        case "plan": {
            const rawEntries: unknown[] = Array.isArray(rawUpdate.entries) ? rawUpdate.entries : [];
            const entries: SdkTodoEntry[] = [];
            for (let i = 0; i < rawEntries.length; i += 1) {
                const entry: unknown = rawEntries[i];
                if (!isRecord(entry)) continue;
                const text = asNonEmptyString(entry.content) ?? `Step ${i + 1}`;
                entries.push({
                    text,
                    status: normalizePlanEntryStatus(entry.status),
                });
            }
            return {
                sessionId,
                isReplay,
                update: {
                    kind: "plan",
                    planId: "legacy",
                    entries,
                },
            };
        }
        case "plan_update": {
            const plan = isRecord(rawUpdate.plan) ? rawUpdate.plan : undefined;
            const planId =
                asNonEmptyString(plan?.planId) ?? asNonEmptyString(rawUpdate.planId) ?? "plan";
            if (!plan) return null;
            if (plan.type === "markdown" && typeof plan.content === "string") {
                return {
                    sessionId,
                    isReplay,
                    update: {
                        kind: "plan",
                        planId,
                        markdown: plan.content,
                    },
                };
            }
            if (plan.type === "items" && Array.isArray(plan.entries)) {
                const rawPlanEntries: unknown[] = plan.entries;
                const entries: SdkTodoEntry[] = [];
                for (let i = 0; i < rawPlanEntries.length; i += 1) {
                    const entry: unknown = rawPlanEntries[i];
                    if (!isRecord(entry)) continue;
                    const text = asNonEmptyString(entry.content) ?? `Step ${i + 1}`;
                    entries.push({
                        text,
                        status: normalizePlanEntryStatus(entry.status),
                    });
                }
                return {
                    sessionId,
                    isReplay,
                    update: {
                        kind: "plan",
                        planId,
                        entries,
                    },
                };
            }
            return {
                sessionId,
                isReplay,
                update: { kind: "ignored", sessionUpdate },
            };
        }
        case "plan_removed": {
            const planId = asNonEmptyString(rawUpdate.planId) ?? "plan";
            return {
                sessionId,
                isReplay,
                update: {
                    kind: "plan",
                    planId,
                    removed: true,
                },
            };
        }
        case "usage_update": {
            const usage = extractUsageFromObject(rawUpdate);
            const metaAntigravity =
                isRecord(rawUpdate._meta) && isRecord(rawUpdate._meta.antigravity)
                    ? rawUpdate._meta.antigravity
                    : undefined;
            const turnUsage = extractUsageFromObject(metaAntigravity?.turnUsage);
            if (!usage && !turnUsage) {
                return {
                    sessionId,
                    isReplay,
                    update: { kind: "ignored", sessionUpdate },
                };
            }
            return {
                sessionId,
                isReplay,
                update: {
                    kind: "usage_update",
                    ...(usage !== undefined ? { usage } : {}),
                    ...(turnUsage !== undefined ? { turnUsage } : {}),
                },
            };
        }
        case "current_mode_update": {
            const currentModeId = asString(rawUpdate.currentModeId);
            if (currentModeId === undefined) return null;
            return {
                sessionId,
                isReplay,
                update: {
                    kind: "current_mode_update",
                    currentModeId,
                },
            };
        }
        case "config_option_update": {
            return {
                sessionId,
                isReplay,
                update: {
                    kind: "config_option_update",
                    configOptions: normalizeConfigOptions(rawUpdate.configOptions),
                },
            };
        }
        case "available_commands_update": {
            const rawCommands = Array.isArray(rawUpdate.availableCommands)
                ? rawUpdate.availableCommands
                : [];
            const commandNames: string[] = [];
            for (const entry of rawCommands) {
                if (!isRecord(entry)) continue;
                const name = asNonEmptyString(entry.name);
                if (name) commandNames.push(name);
            }
            return {
                sessionId,
                isReplay,
                update: {
                    kind: "available_commands_update",
                    commandNames,
                },
            };
        }
        case "state_update": {
            const state = rawUpdate.state;
            if (state !== "running" && state !== "idle" && state !== "requires_action") {
                return null;
            }
            const stopReason = asNonEmptyString(rawUpdate.stopReason);
            const usage = extractUsageFromObject(rawUpdate.usage);
            const error = extractErrorMessage(rawUpdate.error);
            return {
                sessionId,
                isReplay,
                update: {
                    kind: "state_update",
                    state,
                    ...(stopReason !== undefined ? { stopReason } : {}),
                    ...(usage !== undefined ? { usage } : {}),
                    ...(error !== undefined ? { error } : {}),
                },
            };
        }
        default:
            return {
                sessionId,
                isReplay,
                update: { kind: "ignored", sessionUpdate },
            };
    }
}

export interface AcpPermissionUserInputOption {
    optionId: string;
    label: string;
    isApprove?: boolean;
}

export interface AcpPermissionUserInput {
    questionId: string;
    question: string;
    options: AcpPermissionUserInputOption[];
    cancelOptionId?: string;
}

export interface AcpNormalizedPermissionRequest {
    sessionId: string;
    toolCallId: string;
    toolKind: string;
    requestKind: SdkApprovalRequestKind;
    title: string;
    detail?: string;
    detailTruncated?: boolean;
    command?: string;
    cwd?: string;
    hasExplicitCommand: boolean;
    filePath?: string;
    changedPaths: AcpChangedPaths;
    /** Exact opaque `optionId` returned by the agent for each canonical `SdkApprovalDecision`. */
    optionIds: Map<SdkApprovalDecision, string>;
    /** Ordered decisions presented to the user (always includes `"deny"`). */
    decisions: SdkApprovalDecision[];
    /** Present when the agent bridged an `AskUserQuestion` / multi-choice / plan-review prompt over `session/request_permission`. */
    userInput?: AcpPermissionUserInput;
    /** Proposed plan markdown extracted from `ExitPlanMode` / plan-review tool content. */
    proposedPlanMarkdown?: string;
}

function mapToolKindToApprovalKind(toolKind: string): SdkApprovalRequestKind {
    switch (toolKind) {
        case "execute":
            return "command";
        case "edit":
        case "delete":
        case "move":
            return "file_change";
        case "read":
            return "file_read";
        default:
            return "tool";
    }
}

/**
 * Normalizes a v1 or v2 `session/request_permission` server request.
 * Preserves each agent's opaque `optionId`s in `optionIds`:
 * - `allow_once` -> `"allow_once"`
 * - `allow_always` -> `"allow_always"` (NEVER silently relabeled `"allow_session"`)
 * - `reject_once` / `reject_always` -> `"deny"` (preferring `reject_once` when both exist)
 */
export function normalizePermissionRequest(
    rawParams: unknown,
    fallbackRequestId: string,
    trackedToolCall?: AcpNormalizedToolCall,
    opts?: {
        agentType?: "opencode" | "kimi" | "antigravity";
        preferTrackedCommand?: boolean;
        preferTrackedCwd?: boolean;
        workspaceRoot?: string;
    },
): AcpNormalizedPermissionRequest {
    const params = isRecord(rawParams) ? rawParams : {};
    const sessionId = asNonEmptyString(params.sessionId) ?? "";
    const subject = isRecord(params.subject) ? params.subject : undefined;

    let rawToolCall: Record<string, unknown> | undefined;
    if (isRecord(params.toolCall)) {
        rawToolCall = params.toolCall;
    } else if (subject?.type === "tool_call" && isRecord(subject.toolCall)) {
        rawToolCall = subject.toolCall;
    }

    const parsedToolCall = rawToolCall
        ? normalizeToolCallPayload(rawToolCall, fallbackRequestId)
        : null;

    const toolCallId =
        parsedToolCall?.toolCallId ??
        (subject?.type === "command" ? asNonEmptyString(subject.toolCallId) : undefined) ??
        fallbackRequestId;

    const toolKind =
        subject?.type === "command"
            ? "execute"
            : (parsedToolCall?.kind ?? trackedToolCall?.kind ?? "other");

    const subjectCmd =
        subject?.type === "command"
            ? extractExplicitCommandFromObject(subject, ["command"])
            : undefined;
    const trackedExplicitCmd =
        trackedToolCall?.explicitCommand ??
        extractExplicitCommandFromRawInput(trackedToolCall?.rawInput);
    const parsedExplicitCmd =
        parsedToolCall?.explicitCommand ??
        extractExplicitCommandFromRawInput(parsedToolCall?.rawInput);
    const requestExplicitCmd = subjectCmd ?? parsedExplicitCmd;
    const hasExplicitCommand = requestExplicitCmd !== undefined || trackedExplicitCmd !== undefined;
    const command =
        (opts?.preferTrackedCommand
            ? (trackedExplicitCmd ?? requestExplicitCmd)
            : (requestExplicitCmd ?? trackedExplicitCmd)) ??
        (opts?.preferTrackedCommand
            ? (trackedToolCall?.command ?? parsedToolCall?.command)
            : (parsedToolCall?.command ?? trackedToolCall?.command));

    const subjectCwd = subject?.type === "command" ? extractCwdFromObject(subject) : undefined;
    const trackedCwd = trackedToolCall?.cwd ?? extractCwdFromRawInput(trackedToolCall?.rawInput);
    const parsedCwd = parsedToolCall?.cwd ?? extractCwdFromRawInput(parsedToolCall?.rawInput);
    const requestCwd = subjectCwd ?? parsedCwd;
    const cwd = opts?.preferTrackedCwd ? (trackedCwd ?? requestCwd) : (requestCwd ?? trackedCwd);

    const mergedMoveChangedPaths =
        toolKind === "move" &&
        trackedToolCall !== undefined &&
        trackedToolCall.changedPaths !== "unknown" &&
        rawToolCall !== undefined &&
        rawToolCall.rawInput === undefined &&
        rawToolCall.content === undefined
            ? extractAcpToolCallPaths({
                  kind: "move",
                  locations: rawToolCall.locations,
                  rawInput: trackedToolCall.rawInput,
              })
            : undefined;
    const changedPaths =
        mergedMoveChangedPaths !== undefined
            ? mergeAcpChangedPaths(trackedToolCall?.changedPaths, mergedMoveChangedPaths)
            : mergeAcpChangedPaths(trackedToolCall?.changedPaths, parsedToolCall?.changedPaths);

    const knownPathSet = new Set<string>();
    const addKnownToolPaths = (toolCall: AcpNormalizedToolCall | null | undefined): void => {
        if (!toolCall) return;
        for (const loc of toolCall.locations) {
            if (loc.length > 0) knownPathSet.add(loc);
        }
        for (const diff of toolCall.diffs) {
            if (diff.oldPath && diff.oldPath.length > 0) knownPathSet.add(diff.oldPath);
            if (diff.path && diff.path.length > 0) knownPathSet.add(diff.path);
            if (diff.patch && diff.patch.length > 0) {
                for (const patchPath of extractAcpPatchTextPaths(diff.patch)) {
                    if (patchPath.length > 0) knownPathSet.add(patchPath);
                }
            }
        }
        if (isRecord(toolCall.rawInput)) {
            for (const key of ACP_RAW_INPUT_PATH_KEYS) {
                const rawVal = asNonBlankVerbatimString(toolCall.rawInput[key]);
                if (rawVal) knownPathSet.add(rawVal);
            }
            for (const key of ACP_RAW_INPUT_PATCH_KEYS) {
                const rawPatch = toolCall.rawInput[key];
                if (typeof rawPatch === "string" && rawPatch.length > 0) {
                    for (const patchPath of extractAcpPatchTextPaths(rawPatch)) {
                        if (patchPath.length > 0) knownPathSet.add(patchPath);
                    }
                }
            }
        }
    };
    addKnownToolPaths(trackedToolCall);
    addKnownToolPaths(parsedToolCall);
    const deduplicateApprovalTargets = (paths: readonly string[]): string[] => {
        if (paths.length <= 1) return [...paths];
        const workspaceRoot = opts?.workspaceRoot;
        const isWinRoot = workspaceRoot !== undefined && /^[A-Za-z]:[/\\]/.test(workspaceRoot);
        const cleanPosixRoot =
            workspaceRoot && workspaceRoot.length > 0 && !isWinRoot
                ? workspaceRoot.replace(/\/+$/, "")
                : undefined;

        // Only deduplicate paths mathematically guaranteed to traverse the exact same directory
        // entries: never trim filenames (leading/trailing whitespace is significant on POSIX),
        // never lexically collapse `..` segments (symlinks/junctions), never treat Windows
        // drive-rooted (`\foo`, `/foo`), drive-relative (`C:foo`), or UNC (`\\host\share`) paths
        // as workspace-relative, and never guess absolute-vs-relative without `workspaceRoot`.
        const seen = new Set<string>();
        const deduped: string[] = [];
        for (const raw of paths) {
            const isWinDriveAbs = /^[A-Za-z]:[/\\]/.test(raw);
            const isWinDriveRel = /^[A-Za-z]:(?![/\\])/.test(raw);
            const isUncPath = /^[/\\]{2}/.test(raw);
            const isWinDriveRooted =
                isWinRoot && !isUncPath && (raw.startsWith("\\") || raw.startsWith("/"));
            const useWindowsStyle = isWinRoot || isWinDriveAbs;
            let key: string;
            if (
                raw.length === 0 ||
                isWinDriveRel ||
                isUncPath ||
                isWinDriveRooted ||
                (!useWindowsStyle && raw.includes("\\"))
            ) {
                key = `raw:${raw}`;
            } else {
                const normalizedSep = useWindowsStyle ? raw.replace(/\\/g, "/") : raw;
                const segments = normalizedSep.split("/");
                if (segments.includes("..")) {
                    key = `raw:${raw}`;
                } else if (useWindowsStyle) {
                    if (isWinDriveAbs) {
                        const drive = normalizedSep.slice(0, 2).toLowerCase();
                        const rest = normalizedSep
                            .slice(2)
                            .split("/")
                            .filter((seg) => seg.length > 0 && seg !== ".");
                        key = rest.length > 0 ? `win:${drive}/${rest.join("/")}` : `win:${drive}/`;
                    } else if (isWinRoot && workspaceRoot) {
                        const rootNorm = workspaceRoot.replace(/\\/g, "/");
                        const drive = rootNorm.slice(0, 2).toLowerCase();
                        const rootRest = rootNorm
                            .slice(2)
                            .split("/")
                            .filter((seg) => seg.length > 0 && seg !== ".");
                        const cleanSegments = segments.filter(
                            (seg) => seg.length > 0 && seg !== ".",
                        );
                        const combined = [...rootRest, ...cleanSegments];
                        key =
                            combined.length > 0
                                ? `win:${drive}/${combined.join("/")}`
                                : `win:${drive}/`;
                    } else {
                        const cleanSegments = segments.filter(
                            (seg) => seg.length > 0 && seg !== ".",
                        );
                        key = `rel:${cleanSegments.join("/")}`;
                    }
                } else {
                    const cleanSegments = segments.filter((seg) => seg.length > 0 && seg !== ".");
                    if (raw.startsWith("/")) {
                        key = `abs:/${cleanSegments.join("/")}`;
                    } else if (cleanPosixRoot !== undefined) {
                        key =
                            cleanSegments.length > 0
                                ? `abs:${cleanPosixRoot}/${cleanSegments.join("/")}`
                                : `abs:${cleanPosixRoot}`;
                    } else {
                        key = `rel:${cleanSegments.join("/")}`;
                    }
                }
            }
            if (!seen.has(key)) {
                seen.add(key);
                deduped.push(raw);
            }
        }
        return deduped;
    };

    const knownLocations = deduplicateApprovalTargets([...knownPathSet]);
    const displayChangedPaths =
        changedPaths === "unknown" ? "unknown" : deduplicateApprovalTargets(changedPaths);
    const isFileTargetedTool =
        toolKind === "edit" || toolKind === "delete" || toolKind === "move" || toolKind === "read";

    let filePath: string | undefined;
    let targetPathsDetail: string | undefined;
    let detailTruncated = false;
    const MAX_DISPLAYED_APPROVAL_TARGETS = 64;
    const formatTargetList = (paths: readonly string[]): string => {
        if (paths.length <= MAX_DISPLAYED_APPROVAL_TARGETS) {
            return paths.join("\n");
        }
        detailTruncated = true;
        const remaining = paths.length - MAX_DISPLAYED_APPROVAL_TARGETS;
        return `${paths.slice(0, MAX_DISPLAYED_APPROVAL_TARGETS).join("\n")}\n... and ${remaining} more ${remaining === 1 ? "file" : "files"}`;
    };
    if (displayChangedPaths === "unknown") {
        filePath = undefined;
        const unknownNote = "Target paths: unknown (cannot verify all affected files)";
        targetPathsDetail =
            knownLocations.length > 0
                ? `${formatTargetList(knownLocations)}\n${unknownNote}`
                : unknownNote;
    } else if (displayChangedPaths.length === 1) {
        filePath = displayChangedPaths[0];
        targetPathsDetail = displayChangedPaths[0];
    } else if (displayChangedPaths.length > 1) {
        filePath = undefined;
        targetPathsDetail = formatTargetList(displayChangedPaths);
    } else if (knownLocations.length === 1) {
        filePath = knownLocations[0];
        targetPathsDetail = knownLocations[0];
    } else if (knownLocations.length > 1) {
        filePath = undefined;
        targetPathsDetail = formatTargetList(knownLocations);
    } else if (isFileTargetedTool) {
        filePath = undefined;
        targetPathsDetail = "Target paths: unknown (cannot verify all affected files)";
    }

    const title =
        asNonEmptyString(params.title) ??
        parsedToolCall?.title ??
        trackedToolCall?.title ??
        command ??
        (filePath ? `${toolKind} ${filePath}` : "Agent permission request");

    const baseDetail =
        asNonEmptyString(params.description) ??
        (command && command !== title ? command : undefined) ??
        (parsedToolCall?.outputText?.trim() || undefined);

    let detail: string | undefined;
    if (baseDetail && targetPathsDetail) {
        detail =
            baseDetail.trim() === targetPathsDetail.trim()
                ? baseDetail
                : `${baseDetail}\n${targetPathsDetail}`;
    } else {
        detail = baseDetail ?? targetPathsDetail;
    }
    if (toolKind === "execute" && cwd !== undefined) {
        const cwdLine = `Working directory: ${cwd}`;
        detail = detail ? `${detail}\n${cwdLine}` : cwdLine;
    }

    const optionIds = new Map<SdkApprovalDecision, string>();
    const decisions: SdkApprovalDecision[] = [];
    const addDecision = (decision: SdkApprovalDecision, optionId: string): void => {
        if (!optionIds.has(decision)) {
            optionIds.set(decision, optionId);
            decisions.push(decision);
        }
    };

    const rawOptions = Array.isArray(params.options) ? params.options : [];
    let rejectAlwaysOptionId: string | undefined;
    const allowOnceChoices: AcpPermissionUserInputOption[] = [];
    const rejectOnceChoices: AcpPermissionUserInputOption[] = [];
    let firstRejectOnceOptionId: string | undefined;
    let hasPlanOptionId = false;

    for (const entry of rawOptions) {
        if (!isRecord(entry)) continue;
        // Preserve opaque `optionId` verbatim without trimming whitespace so distinct IDs never
        // collapse and replies echo the exact wire value back to the ACP peer.
        const optionId =
            typeof entry.optionId === "string" && entry.optionId.length > 0
                ? entry.optionId
                : undefined;
        const kind = asNonEmptyString(entry.kind);
        if (!optionId || !kind) continue;

        if (/^plan_(approve|opt_\d+|revise|reject_and_exit)$/.test(optionId)) {
            hasPlanOptionId = true;
        }

        if (kind === "allow_once") {
            addDecision("allow_once", optionId);
            allowOnceChoices.push({
                optionId,
                label: asNonEmptyString(entry.name) ?? optionId,
                isApprove: true,
            });
        } else if (kind === "allow_always") {
            // Kimi 0.29.2's `approve_always` ("Approve for this session") is verified in the
            // installed CLI adapter to install strictly a session-scoped rule. Every other agent's
            // `allow_always` stays `"allow_always"` so persistent grants are never mislabeled.
            const decision: SdkApprovalDecision =
                opts?.agentType === "kimi" && optionId === "approve_always"
                    ? "allow_session"
                    : "allow_always";
            addDecision(decision, optionId);
        } else if (kind === "reject_once") {
            addDecision("deny", optionId);
            rejectOnceChoices.push({
                optionId,
                label: asNonEmptyString(entry.name) ?? optionId,
                isApprove: false,
            });
            firstRejectOnceOptionId ??= optionId;
        } else if (kind === "reject_always") {
            rejectAlwaysOptionId ??= optionId;
        }
    }

    if (!optionIds.has("deny")) {
        if (rejectAlwaysOptionId !== undefined) {
            addDecision("deny", rejectAlwaysOptionId);
        } else {
            decisions.push("deny");
        }
    }

    const isPlanReview =
        title === "ExitPlanMode" || parsedToolCall?.title === "ExitPlanMode" || hasPlanOptionId;
    const proposedPlanMarkdown = isPlanReview
        ? parsedToolCall?.outputText?.trim() || undefined
        : undefined;

    const hasQuestionOptionId = allowOnceChoices.some((opt) => /^q\d+_opt_\d+$/.test(opt.optionId));
    const isExplicitQuestion =
        title === "AskUserQuestion" ||
        parsedToolCall?.title === "AskUserQuestion" ||
        hasQuestionOptionId;
    const isFileOrCommandTool =
        toolKind === "execute" ||
        toolKind === "edit" ||
        toolKind === "delete" ||
        toolKind === "move" ||
        toolKind === "read";
    const isQuestionPrompt =
        !isFileOrCommandTool &&
        allowOnceChoices.length > 0 &&
        (isExplicitQuestion ||
            (isPlanReview && (allowOnceChoices.length >= 2 || rejectOnceChoices.length >= 2)));

    const userInput: AcpPermissionUserInput | undefined = isQuestionPrompt
        ? isPlanReview
            ? {
                  questionId: toolCallId,
                  question: "Review the proposed plan and choose how to proceed.",
                  options: [...allowOnceChoices, ...rejectOnceChoices],
                  ...(rejectOnceChoices[rejectOnceChoices.length - 1]?.optionId !== undefined
                      ? {
                            cancelOptionId:
                                rejectOnceChoices[rejectOnceChoices.length - 1]?.optionId,
                        }
                      : {}),
              }
            : {
                  questionId: toolCallId,
                  question:
                      parsedToolCall?.outputText?.trim() ||
                      asNonEmptyString(params.description) ||
                      (title !== "AskUserQuestion" ? title : undefined) ||
                      "Choose an option",
                  options: allowOnceChoices,
                  ...(firstRejectOnceOptionId !== undefined
                      ? { cancelOptionId: firstRejectOnceOptionId }
                      : {}),
              }
        : undefined;

    return {
        sessionId,
        toolCallId,
        toolKind,
        requestKind: isPlanReview ? "plan" : mapToolKindToApprovalKind(toolKind),
        title,
        ...(detail !== undefined ? { detail } : {}),
        ...(detailTruncated ? { detailTruncated: true } : {}),
        ...(command !== undefined ? { command } : {}),
        ...(cwd !== undefined ? { cwd } : {}),
        hasExplicitCommand,
        ...(filePath !== undefined ? { filePath } : {}),
        changedPaths,
        optionIds,
        decisions,
        ...(userInput !== undefined ? { userInput } : {}),
        ...(proposedPlanMarkdown !== undefined ? { proposedPlanMarkdown } : {}),
    };
}

export interface AcpPermissionResponse {
    outcome: { outcome: "selected"; optionId: string } | { outcome: "cancelled" };
}

/**
 * Encodes a canonical `SdkApprovalDecision` back into ACP `RequestPermissionResponse` using the
 * request's preserved opaque `optionId`s. Falls back to `{ outcome: "cancelled" }` when `"deny"`
 * is chosen without an advertised reject option.
 */
export function encodePermissionResponse(
    decision: SdkApprovalDecision,
    optionIds: ReadonlyMap<SdkApprovalDecision, string>,
): AcpPermissionResponse {
    const exactOptionId = optionIds.get(decision);
    if (exactOptionId !== undefined) {
        return {
            outcome: {
                outcome: "selected",
                optionId: exactOptionId,
            },
        };
    }
    if (decision === "deny") {
        return {
            outcome: {
                outcome: "cancelled",
            },
        };
    }
    throw new Error(`ACP permission decision "${decision}" is not available for this request`);
}

/** Selects the auto-approval option ID, preferring `allow_once` over `allow_always` to avoid persisting grants. */
export function selectAutoApproveOptionId(
    optionIds: ReadonlyMap<SdkApprovalDecision, string>,
): string | undefined {
    return optionIds.get("allow_once") ?? optionIds.get("allow_always");
}

/**
 * Builds Antigravity's native `_meta.antigravity.systemPrompt.append` payload when supported by
 * the agent's `initialize` capabilities.
 */
export function buildAntigravitySessionMeta(
    caps: AcpInitializeCapabilities,
    systemPrompt: string,
): Record<string, unknown> | undefined {
    const trimmed = systemPrompt.trim();
    if (!caps.supportsAntigravitySystemPromptAppend || trimmed.length === 0) {
        return undefined;
    }
    return {
        antigravity: {
            systemPrompt: {
                append: trimmed,
            },
        },
    };
}

const SEARCH_GROUP_HEADER_RE = /^((?:[A-Za-z]:)?[^:\r\n]*?(?:[/\\][^:\r\n]+|\.[A-Za-z0-9]+)):$/;
const SEARCH_EXTENSIONLESS_GROUP_HEADER_RE = /^([A-Za-z0-9._-]+):$/;
const SEARCH_GROUP_LINE_RE = /^Line (\d+):(.*)$/;
const SEARCH_FOUND_HEADER_RE = /^Found \d+ matches?$/;

export function isSearchGroupMatchLine(line: string): boolean {
    return SEARCH_GROUP_LINE_RE.test(line.trim());
}

export interface SearchGroupTrackState {
    activeGroup?: string;
    /**
     * Extensionless header candidate (e.g. `Dockerfile:`) awaiting the next complete
     * non-empty line to confirm whether a `Line N:` row follows it.
     */
    pendingGroup?: string;
    /** Pending incomplete line prefix when the previous delta did not end with `\n`. */
    partialLine: string;
    /** True when `partialLine` exceeded 4 KiB and was truncated to its leading prefix. */
    partialLineOversized: boolean;
}

/**
 * Advances the active grouped-grep file header state across a raw streamed search output chunk
 * without allocating a full line array, carrying partial lines and pending extensionless headers
 * across 4 KiB checkpoint boundaries so log compaction preserves the active file header even when
 * lines split across chunks.
 */
export function advanceSearchGroupState(
    prevState: SearchGroupTrackState | undefined,
    text: string,
): SearchGroupTrackState {
    let activeGroup = prevState?.activeGroup;
    let pendingGroup = prevState?.pendingGroup;
    let partialLine = prevState?.partialLine ?? "";
    let partialLineOversized = prevState?.partialLineOversized ?? false;
    let cursor = 0;
    const len = text.length;

    const processCompleteLine = (rawLine: string, oversized: boolean): void => {
        const line = rawLine.trim();
        if (line.length === 0 || line === "--") return;
        if (pendingGroup !== undefined) {
            if (SEARCH_GROUP_LINE_RE.test(line)) {
                activeGroup = pendingGroup;
                pendingGroup = undefined;
                return;
            }
            // The candidate extensionless header was not followed by a `Line N:` row;
            // discard it and classify this line normally.
            pendingGroup = undefined;
            activeGroup = undefined;
        }
        if (activeGroup !== undefined && SEARCH_GROUP_LINE_RE.test(line)) {
            return;
        }
        if (oversized) {
            activeGroup = undefined;
            return;
        }
        const headerMatch = SEARCH_GROUP_HEADER_RE.exec(line);
        if (headerMatch) {
            activeGroup = headerMatch[1].trim();
            return;
        }
        const extlessMatch = SEARCH_EXTENSIONLESS_GROUP_HEADER_RE.exec(line);
        if (extlessMatch) {
            // Defer deciding whether this extensionless `Name:` line is a group header until
            // the next complete non-empty line arrives (possibly in a later chunk).
            activeGroup = undefined;
            pendingGroup = extlessMatch[1].trim();
            return;
        }
        activeGroup = undefined;
    };

    while (cursor < len) {
        const nl = text.indexOf("\n", cursor);
        if (nl === -1) {
            const tail = text.slice(cursor);
            if (!partialLineOversized) {
                if (partialLine.length + tail.length <= 4096) {
                    partialLine += tail;
                } else {
                    partialLine = (partialLine + tail).slice(0, 64);
                    partialLineOversized = true;
                }
            }
            break;
        }
        const segment = text.slice(cursor, nl);
        cursor = nl + 1;
        if (partialLine.length > 0 || partialLineOversized) {
            const fullLine = partialLineOversized ? partialLine : partialLine + segment;
            const wasOversized = partialLineOversized;
            partialLine = "";
            partialLineOversized = false;
            processCompleteLine(fullLine, wasOversized);
        } else {
            processCompleteLine(segment, false);
        }
    }

    return {
        ...(activeGroup !== undefined ? { activeGroup } : {}),
        ...(pendingGroup !== undefined ? { pendingGroup } : {}),
        partialLine,
        partialLineOversized,
    };
}

/**
 * Parses structured ACP search output (OpenCode grouped grep, `path:line:preview`, `path:preview`,
 * and plain file-path listings) into canonical `SdkFileSearchMatch` entries. When `maxMatches` is
 * set, retains at most `maxMatches` preview entries while still counting exact `totalMatches`.
 */
export function parseStructuredSearchOutputText(
    rawOutput: string | undefined,
    maxMatches?: number,
): {
    matches?: SdkFileSearchMatch[];
    totalMatches?: number;
    unparsedOutput?: string;
} {
    const rawText = rawOutput?.trim();
    if (!rawText) return {};

    const lines = rawText
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => line.length > 0 && line !== "--");
    if (lines.length === 0) return {};

    const matches: SdkFileSearchMatch[] = [];
    let totalMatches = 0;
    let hasUnparsedLine = false;
    let currentGroupPath: string | undefined;
    let currentGroupMatched = false;
    let lastMatchPath: string | undefined;

    const pushMatch = (entry: SdkFileSearchMatch): void => {
        totalMatches += 1;
        lastMatchPath = entry.path;
        if (maxMatches === undefined || matches.length < maxMatches) {
            matches.push(entry);
        }
    };

    const closePendingGroup = (): void => {
        if (currentGroupPath !== undefined && !currentGroupMatched) {
            hasUnparsedLine = true;
        }
        currentGroupPath = undefined;
        currentGroupMatched = false;
    };

    for (let lineIdx = 0; lineIdx < lines.length; lineIdx += 1) {
        const line = lines[lineIdx];
        // 0. OpenCode grouped grep format: optional `Found N matches` header, followed by
        // `path:` headers and indented `Line N: preview` entries. If a checkpoint prefix was
        // reconstructed from earlier matches without repeating the `path:` header, inherit the
        // preceding match path for continuation `Line N:` entries.
        const activeGroupPath = currentGroupPath ?? lastMatchPath;
        if (activeGroupPath !== undefined) {
            const groupedLineMatch = SEARCH_GROUP_LINE_RE.exec(line);
            if (groupedLineMatch) {
                const preview = groupedLineMatch[2].trim();
                pushMatch({
                    path: activeGroupPath,
                    line: Number(groupedLineMatch[1]),
                    ...(preview.length > 0 ? { preview } : {}),
                });
                if (currentGroupPath !== undefined) {
                    currentGroupMatched = true;
                }
                continue;
            }
        }
        const groupHeaderMatch =
            SEARCH_GROUP_HEADER_RE.exec(line) ??
            (lineIdx + 1 < lines.length && SEARCH_GROUP_LINE_RE.test(lines[lineIdx + 1])
                ? SEARCH_EXTENSIONLESS_GROUP_HEADER_RE.exec(line)
                : null);
        if (groupHeaderMatch) {
            closePendingGroup();
            currentGroupPath = groupHeaderMatch[1].trim();
            currentGroupMatched = false;
            continue;
        }
        if (SEARCH_FOUND_HEADER_RE.test(line)) {
            closePendingGroup();
            lastMatchPath = undefined;
            continue;
        }

        closePendingGroup();

        // 1. `path:line:preview` (preserving Windows drive prefixes like `C:\...` and keeping
        // numeric prefixes in previews such as `12:34:56 Service started` verbatim).
        const lineMatch = /^((?:[A-Za-z]:)?[^:\s][^:]*):(\d+):(.*)$/.exec(line);
        if (lineMatch) {
            const preview = lineMatch[3].trim();
            pushMatch({
                path: lineMatch[1],
                line: Number(lineMatch[2]),
                ...(preview.length > 0 ? { preview } : {}),
            });
            continue;
        }
        // 2. Unnumbered `path:preview` where `path` looks like a file path.
        const unnumberedMatch =
            /^((?:[A-Za-z]:)?[^:\s][^:\s]*(?:[/\\][^:\s]+|\.[^:\s]+)):(.+)$/.exec(line);
        if (unnumberedMatch) {
            const preview = unnumberedMatch[2].trim();
            pushMatch({
                path: unnumberedMatch[1],
                ...(preview.length > 0 ? { preview } : {}),
            });
            continue;
        }
        // 3. Plain file path (glob / files-with-matches listing), including absolute or relative
        // paths containing spaces (e.g. `/Users/alice/My Documents/notes.md`).
        const isExplicitRootedPath = /^(?:\/|\.\.?[/\\]|[A-Za-z]:[/\\])/.test(line);
        const isSpacedRelativePath =
            !line.includes(":") &&
            !/[()[\],;?!"]/.test(line) &&
            !/\. /.test(line) &&
            /\.[A-Za-z0-9_-]{1,16}$/.test(line) &&
            !/^(?:Found|No|Error|Warning|Total|Showing|Searching)\s/i.test(line);
        if (
            !line.endsWith(":") &&
            !/[\t\r\n]/.test(line) &&
            (isExplicitRootedPath ||
                isSpacedRelativePath ||
                (!/\s/.test(line) &&
                    (line.includes("/") || line.includes("\\") || /\.[A-Za-z0-9]+$/.test(line))))
        ) {
            pushMatch({ path: line });
            continue;
        }
        hasUnparsedLine = true;
        lastMatchPath = undefined;
    }

    closePendingGroup();

    if (hasUnparsedLine) {
        return {
            ...(totalMatches > 0 ? { matches, totalMatches } : {}),
            unparsedOutput: rawOutput,
        };
    }

    return {
        ...(totalMatches > 0 ? { matches, totalMatches } : {}),
    };
}
