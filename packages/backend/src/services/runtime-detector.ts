import type {
    RuntimeInfo,
    AgentAvailability,
    AgentType,
    CodexModelInfo,
    CodexAccountStatus,
    CodexModelsResponse,
    CodexReasoningEffort,
    KimiModelInfo,
    AntigravityModelInfo,
    OpenCodeModelInfo,
    PiModelInfo,
    PiModelsResponse,
} from "@taskflow/shared";
import { CODEX_REASONING_EFFORTS, supportsPiXhigh } from "@taskflow/shared";
import {
    MODEL_LIST_TIMEOUT_MS,
    captureCliOutput,
    codexAccountStatus,
    isRecord,
    scheduleProbeDeadline,
    withCodexAppServer,
    withProbeProcess,
    type ProbeDeps,
} from "./cli-probe";
import { buildShellPath } from "./shell-path";

const KNOWN_RUNTIMES = ["bun", "node"] as const;

/** `PATH` must be the one `path` was resolved from, so `#!/usr/bin/env node` shims run. */
export async function getRuntimeVersion(
    path: string,
    PATH: string,
    timeoutMs?: number,
): Promise<string> {
    try {
        const result = await captureCliOutput([path, "--version"], {
            env: { ...process.env, PATH },
            timeoutMs,
        });
        // A failed run prints an error (e.g. "env: node: No such file or directory").
        if (!result || result.exitCode !== 0) return "unknown";
        // Some CLIs (e.g. pi) print --version on stderr. Merge both streams.
        const version = (result.stdout.trim() || result.stderr.trim()).replace(/^v/, "");
        return version || "unknown";
    } catch {
        return "unknown";
    }
}

export async function detectRuntimes(): Promise<RuntimeInfo[]> {
    const runtimes: RuntimeInfo[] = [];

    const PATH = buildShellPath();
    for (const name of KNOWN_RUNTIMES) {
        const path = Bun.which(name, { PATH });
        if (!path) continue;
        const version = await getRuntimeVersion(path, PATH);
        runtimes.push({ name, path, version });
    }

    return runtimes;
}

const KNOWN_AGENTS: AgentType[] = ["claude", "codex", "opencode", "pi", "kimi", "antigravity"];

export const AGENT_CLI_COMMANDS: Record<AgentType, string> = {
    claude: "claude",
    codex: "codex",
    opencode: "opencode",
    pi: "pi",
    kimi: "kimi",
    antigravity: "agy",
};

function isCodexReasoningEffort(value: unknown): value is CodexReasoningEffort {
    return (
        typeof value === "string" && (CODEX_REASONING_EFFORTS as readonly string[]).includes(value)
    );
}

function normalizeCodexModels(data: unknown[]): CodexModelInfo[] {
    return data.flatMap((entry): CodexModelInfo[] => {
        if (!isRecord(entry)) return [];
        const id = typeof entry.id === "string" ? entry.id : "";
        if (!id) return [];

        const supportedReasoningEfforts = Array.isArray(entry.supportedReasoningEfforts)
            ? entry.supportedReasoningEfforts.flatMap((effort) => {
                  if (!isRecord(effort) || !isCodexReasoningEffort(effort.reasoningEffort)) {
                      return [];
                  }
                  return [
                      {
                          reasoningEffort: effort.reasoningEffort,
                          description:
                              typeof effort.description === "string" ? effort.description : "",
                      },
                  ];
              })
            : [];
        const defaultReasoningEffort = isCodexReasoningEffort(entry.defaultReasoningEffort)
            ? entry.defaultReasoningEffort
            : (supportedReasoningEfforts[0]?.reasoningEffort ?? "medium");

        return [
            {
                id,
                model: typeof entry.model === "string" ? entry.model : id,
                displayName: typeof entry.displayName === "string" ? entry.displayName : id,
                description: typeof entry.description === "string" ? entry.description : "",
                hidden: entry.hidden === true,
                supportedReasoningEfforts,
                defaultReasoningEffort,
                inputModalities: Array.isArray(entry.inputModalities)
                    ? entry.inputModalities.filter(
                          (modality): modality is string => typeof modality === "string",
                      )
                    : [],
                isDefault: entry.isDefault === true,
            },
        ];
    });
}

export function parseCodexAppServerOutput(output: string): CodexModelInfo[] {
    for (const line of output.split("\n")) {
        let message: unknown;
        try {
            message = JSON.parse(line);
        } catch {
            continue;
        }
        if (!isRecord(message) || message.id !== 2 || !isRecord(message.result)) continue;
        return Array.isArray(message.result.data) ? normalizeCodexModels(message.result.data) : [];
    }
    return [];
}

export async function fetchCodexModels(
    env?: Record<string, string | undefined>,
    deps: ProbeDeps = {},
    /** Ends the probe early, e.g. when a launch stops waiting for it. */
    signal?: AbortSignal,
): Promise<CodexModelsResponse> {
    let account: CodexAccountStatus = { state: "unknown" };
    try {
        const probeEnv = env ?? { ...process.env, PATH: buildShellPath() };
        const codexPath = (deps.resolveCli ?? ((name, PATH) => Bun.which(name, { PATH })))(
            "codex",
            probeEnv.PATH ?? "",
        );
        if (!codexPath) return { models: [], account };
        const models = await withCodexAppServer(
            codexPath,
            probeEnv,
            deps,
            async (request) => {
                try {
                    account = codexAccountStatus(await request("account/read", {}));
                } catch {
                    /* An unavailable diagnostic does not prevent model discovery. */
                }
                const models = new Map<string, CodexModelInfo>();
                const cursors = new Set<string>();
                let cursor: string | undefined;
                do {
                    const page = await request("model/list", cursor ? { cursor } : {});
                    if (!isRecord(page) || !Array.isArray(page.data))
                        throw new Error("Invalid Codex model page");
                    for (const model of normalizeCodexModels(page.data)) {
                        if (!models.has(model.id)) models.set(model.id, model);
                    }
                    if (page.nextCursor == null || page.nextCursor === "") break;
                    if (typeof page.nextCursor !== "string" || cursors.has(page.nextCursor)) {
                        throw new Error("Invalid Codex model cursor");
                    }
                    cursor = page.nextCursor;
                    cursors.add(cursor);
                } while (cursor);
                return [...models.values()].filter((model) => !model.hidden);
            },
            { signal },
        );
        return { models, account };
    } catch {
        return { models: [], account };
    }
}

export async function detectAgent(type: AgentType, timeoutMs?: number): Promise<AgentAvailability> {
    const PATH = buildShellPath();
    const path = Bun.which(AGENT_CLI_COMMANDS[type], { PATH });
    if (!path) return { type, available: false, path: "", version: "" };
    const version = await getRuntimeVersion(path, PATH, timeoutMs);
    return { type, available: true, path, version: version === "unknown" ? "" : version };
}

export function detectAgents(): Promise<AgentAvailability[]> {
    // Probe agents concurrently so total detection time is bounded by the
    // slowest single agent (capped by captureCliOutput) rather than their sum.
    return Promise.all(KNOWN_AGENTS.map((type) => detectAgent(type)));
}

/** Ask per request: a CLI can be installed or removed while the backend runs. */
export function availableAgentTypes(agents: AgentAvailability[]): Set<AgentType> {
    return new Set(agents.filter((agent) => agent.available).map((agent) => agent.type));
}

async function runCliCommand(command: string, args: string[]): Promise<string> {
    const PATH = buildShellPath();
    const resolved = Bun.which(command, { PATH });
    if (!resolved) return "";
    try {
        const result = await captureCliOutput([resolved, ...args], {
            env: { ...process.env, PATH },
            timeoutMs: MODEL_LIST_TIMEOUT_MS,
        });
        if (!result) return "";
        // Some CLIs (e.g. pi) print informational output like --list-models on
        // stderr. Prefer stdout when present, fall back to stderr.
        return result.stdout.trim() || result.stderr.trim();
    } catch {
        return "";
    }
}

export async function fetchOpenCodeModels(): Promise<OpenCodeModelInfo[]> {
    const output = await runCliCommand("opencode", ["models"]);
    if (!output) return [];
    return output
        .split("\n")
        .filter((line) => line.includes("/"))
        .map((line) => {
            const id = line.trim();
            const provider = id.split("/")[0];
            return { id, provider };
        });
}

export function parsePiModelsOutput(output: string): PiModelInfo[] {
    const lines = output
        .split("\n")
        .map((line) => line.trim())
        .filter(Boolean);
    if (lines.length < 2) return [];
    // Skip the header row: "provider  model  context  max-out  thinking  images".
    return lines
        .slice(1)
        .map((line) => {
            const cols = line.split(/\s{2,}/);
            const [provider, id, contextWindow, maxOutput, thinking, images] = cols;
            return {
                provider: provider ?? "",
                id: id ?? "",
                contextWindow: contextWindow ?? "",
                maxOutput: maxOutput ?? "",
                supportsThinking: thinking === "yes",
                supportsImages: images === "yes",
            };
        })
        .filter((m) => m.provider && m.id);
}

function piModelKey(model: unknown): string | undefined {
    return isRecord(model) &&
        typeof model.provider === "string" &&
        model.provider &&
        typeof model.id === "string" &&
        model.id
        ? `${model.provider}/${model.id}`
        : undefined;
}

function piTokenCount(value: unknown): string {
    if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return "";
    if (value >= 1_000_000) return `${value / 1_000_000}M`;
    if (value >= 1_000) return `${value / 1_000}K`;
    return String(value);
}

export async function fetchPiModels(
    options: { env?: Record<string, string | undefined>; cwd?: string; signal?: AbortSignal } = {},
    deps: ProbeDeps = {},
): Promise<PiModelsResponse> {
    const now = deps.now ?? Date.now;
    const deadline = now() + MODEL_LIST_TIMEOUT_MS;
    const env = options.env ?? {
        ...process.env,
        CLAUDECODE: undefined,
        CLAUDE_CODE_ENTRYPOINT: undefined,
        PATH: buildShellPath(),
    };
    const context = { env, cwd: options.cwd };
    let timedOut = false;
    const probeDeps = {
        ...deps,
        schedule: (callback: () => void, ms: number) =>
            (deps.schedule ?? scheduleProbeDeadline)(() => {
                timedOut = true;
                callback();
            }, ms),
    };
    try {
        const path = (deps.resolveCli ?? ((name, PATH) => Bun.which(name, { PATH })))(
            "pi",
            env.PATH ?? "",
        );
        if (!path || options.signal?.aborted) return { models: [] };
        try {
            return await withProbeProcess(
                [path, "--mode", "rpc", "--no-session"],
                context,
                probeDeps,
                async ({ send, receive }) => {
                    await send({ id: "taskflow-state", type: "get_state" });
                    await send({ id: "taskflow-models", type: "get_available_models" });
                    let state: Record<string, unknown> | undefined;
                    let models: Record<string, unknown> | undefined;
                    while (!state || !models) {
                        const response = await receive(
                            (message) =>
                                message.type === "response" &&
                                ((message.id === "taskflow-state" &&
                                    message.command === "get_state") ||
                                    (message.id === "taskflow-models" &&
                                        message.command === "get_available_models")),
                        );
                        if (response.id === "taskflow-state") state = response;
                        else {
                            models = response;
                            if (models.success !== true) throw new Error("Pi RPC unavailable");
                        }
                    }
                    if (!isRecord(models.data) || !Array.isArray(models.data.models))
                        throw new Error("Invalid Pi models");
                    const inventory = new Map<string, PiModelInfo>();
                    for (const raw of models.data.models) {
                        const key = piModelKey(raw);
                        if (!key || !isRecord(raw) || inventory.has(key)) continue;
                        inventory.set(key, {
                            provider: raw.provider as string,
                            id: raw.id as string,
                            contextWindow: piTokenCount(raw.contextWindow),
                            maxOutput: piTokenCount(raw.maxTokens),
                            supportsThinking: raw.reasoning === true,
                            supportsImages: Array.isArray(raw.input) && raw.input.includes("image"),
                            supportsXhigh: supportsPiXhigh(raw),
                        });
                    }
                    const defaultModel =
                        state.success === true && isRecord(state.data)
                            ? piModelKey(state.data.model)
                            : undefined;
                    return {
                        models: [...inventory.values()],
                        ...(defaultModel ? { defaultModel } : {}),
                    };
                },
                { timeoutMs: Math.max(0, deadline - now()), signal: options.signal },
            );
        } catch {
            const remaining = deadline - now();
            if (timedOut || remaining <= 0 || options.signal?.aborted) return { models: [] };
            const output = await withProbeProcess(
                [path, "--list-models"],
                context,
                probeDeps,
                ({ output }) => output(),
                { timeoutMs: remaining, signal: options.signal, captureOutput: true },
            );
            return { models: parsePiModelsOutput(output.stdout.trim() || output.stderr.trim()) };
        }
    } catch {
        return { models: [] };
    }
}

export function parseKimiModelsOutput(output: string): KimiModelInfo[] {
    let parsed: unknown;
    try {
        parsed = JSON.parse(output);
    } catch {
        return [];
    }
    if (typeof parsed !== "object" || parsed === null) return [];
    const models = (parsed as { models?: unknown }).models;
    if (typeof models !== "object" || models === null || Array.isArray(models)) return [];
    return Object.entries(models as Record<string, unknown>).map(([id, value]) => {
        const entry =
            typeof value === "object" && value !== null
                ? (value as { displayName?: unknown; model?: unknown; maxContextSize?: unknown })
                : {};
        const displayName =
            typeof entry.displayName === "string" && entry.displayName
                ? entry.displayName
                : typeof entry.model === "string" && entry.model
                  ? entry.model
                  : id;
        const contextWindow =
            typeof entry.maxContextSize === "number" && entry.maxContextSize > 0
                ? `${Math.round(entry.maxContextSize / 1024)}K`
                : "";
        return { id, displayName, contextWindow };
    });
}

export async function fetchKimiModels(): Promise<KimiModelInfo[]> {
    const output = await runCliCommand("kimi", ["provider", "list", "--json"]);
    if (!output) return [];
    return parseKimiModelsOutput(output);
}

const ANTIGRAVITY_MODEL_ID_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9._:/-]*$/;

export function parseAntigravityModelsOutput(output: string): AntigravityModelInfo[] {
    const seen = new Set<string>();
    const models: AntigravityModelInfo[] = [];
    for (const rawLine of output.split("\n")) {
        // Strip any carriage-return spinner prefix if output came from a TTY.
        const line = rawLine.split("\r").pop()?.trim() ?? "";
        if (!line) continue;
        const tabIndex = line.indexOf("\t");
        let id: string;
        let displayName: string;
        if (tabIndex >= 0) {
            id = line.slice(0, tabIndex).trim();
            displayName = line.slice(tabIndex + 1).trim();
        } else {
            const cols = line.split(/\s{2,}/);
            if (cols.length < 2) continue;
            id = cols[0].trim();
            displayName = cols.slice(1).join(" ").trim();
        }
        if (!id || !displayName || !ANTIGRAVITY_MODEL_ID_PATTERN.test(id) || seen.has(id)) {
            continue;
        }
        seen.add(id);
        models.push({ id, displayName });
    }
    return models;
}

export async function fetchAntigravityModels(): Promise<AntigravityModelInfo[]> {
    const output = await runCliCommand("agy", ["models"]);
    if (!output) return [];
    return parseAntigravityModelsOutput(output);
}
