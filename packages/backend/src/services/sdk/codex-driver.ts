import { readToolMetadata } from "../html-render/tool-metadata";
// Ported from t3code (MIT): apps/server/src/orchestration-v2/Adapters/CodexAdapter.ts at 6e8a3394 (MCP wiring and render attachment).
import { acceptOwnToolElicitation } from "./codex-mcp-elicitation";
import {
    HTML_RENDER_MCP_SERVER,
    isHtmlRenderToolName,
    isOwnToolName,
    isHtmlPreviewToolName,
} from "@taskflow/shared";
import { resolveToolHtmlRender } from "../html-render/tool-render";
import { MCP_CALL_LIMIT_MS } from "../mcp/json-rpc";
import type { SdkHtmlRender } from "@taskflow/shared";
import { CODEX_AUTO_COMPACT_CONFIG_KEY } from "../codex-options";
import {
    isCodexApprovalPolicy,
    isCodexReasoningEffort,
    isCodexSandboxMode,
} from "../codex-option-guards";
import { randomUUID } from "crypto";
import {
    MEDIA_LIMITS,
    type CodexApprovalPolicy,
    type CodexLaunchOptions,
    type CodexReasoningEffort,
    type CodexSandboxMode,
    type SdkApprovalDecision,
    type SdkAssistantMessageItem,
    type SdkFileChangeItem,
    type SdkImageAttachment,
    type SdkItemStatus,
    type SdkOutputImage,
    type SdkPendingApprovalRequest,
    type SdkPendingUserInputRequest,
    type SdkSessionConfig,
    type SdkSessionRespondRequestPayload,
    type SdkSessionSetConfigPayload,
    type SdkStreamEvent,
    type SdkTodoEntry,
    type SdkTurnItem,
    type SdkContextUsage,
    type SdkUsageTotals,
    type SdkUserInputOption,
    type SdkUserInputQuestion,
} from "@taskflow/shared";
import appPackage from "../../../../../electron/package.json";
import { inheritedAgentHome } from "../agent-accounts";
import { extractToolOutputImageBlocks } from "../media/tool-images";
import {
    buildCodexCommands,
    codexAccessMatches,
    parseCodexSkills,
    routeCodexPrompt,
    type CodexSkill,
    type CodexThreadAccess,
} from "./codex-commands";
import type { StopProcess } from "../process-stopper";
import { buildShellPath } from "../shell-path";
import { parseSlashCommand } from "./sdk-commands";
import {
    JsonRpcError,
    JsonRpcStdioClient,
    type JsonRpcExitInfo,
    type JsonRpcId,
    type JsonRpcRequestOptions,
    type JsonRpcServerRequest,
    type JsonRpcServerRequestResponder,
    type JsonRpcStdioClientOptions,
} from "./jsonrpc-stdio";
import type {
    SdkDriverCallbacks,
    SdkDriverHandle,
    SdkDriverStartContext,
    SdkPromptImage,
    SdkSessionDriver,
} from "./types";
import {
    promptImageAttachment,
    SdkDefinitivePreDeliveryError,
    SdkSteerUnsupportedError,
} from "./types";

const DEFAULT_INIT_TIMEOUT_MS = 20_000;
const DEFAULT_INTERRUPT_TIMEOUT_MS = 10_000;
/** For one skill lookup, including the repeats `skills/changed` asks for meanwhile. */
const SKILLS_TIMEOUT_MS = 10_000;

const SCRUBBED_INHERITED_ENV_KEYS = new Set(["ELECTRON_RUN_AS_NODE"]);

export interface CodexRpcClient {
    readonly pid: number;
    readonly startedAt: string;
    readonly stderrTail: string;
    request<T = unknown>(
        method: string,
        params?: unknown,
        opts?: JsonRpcRequestOptions,
    ): Promise<T>;
    notify(method: string, params?: unknown): Promise<void>;
    close(opts?: { force?: boolean }): Promise<void>;
    onExit(cb: (info: JsonRpcExitInfo) => void): () => void;
    hasPendingSignals(): boolean;
    waitForPendingSignals(): Promise<void>;
    captureDescendants?(opts?: { minIntervalMs?: number }): Promise<void>;
}

export interface CodexAppServerDriverDeps {
    createRpcClient?: (options: JsonRpcStdioClientOptions) => CodexRpcClient;
    resolveExecutable?: (pathEnv: string) => string | null;
    buildPath?: () => string;
    baseEnv?: () => NodeJS.ProcessEnv;
    stopProcessTree?: StopProcess;
    clientVersion?: string;
    initTimeoutMs?: number;
    interruptTimeoutMs?: number;
}

export type CodexSandboxPolicy =
    { type: "readOnly" } | { type: "workspaceWrite" } | { type: "dangerFullAccess" };

export interface CodexCommandApprovalResponse {
    decision: "accept" | "acceptForSession" | "decline";
}

export interface CodexFileChangeApprovalResponse {
    decision: "accept" | "acceptForSession" | "decline";
}

export interface CodexGrantedPermissionProfile {
    fileSystem?: unknown;
    network?: unknown;
}

export interface CodexPermissionsApprovalResponse {
    permissions: CodexGrantedPermissionProfile;
    scope?: "turn" | "session";
}

export interface CodexUserInputResponse {
    answers: Record<string, { answers: string[] }>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asString(value: unknown): string | undefined {
    return typeof value === "string" ? value : undefined;
}

function asNumber(value: unknown): number | undefined {
    return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

interface TrackedFileChange {
    path: string;
    operation: SdkFileChangeItem["operation"];
    movePath?: string;
    /** It names everything it touches, so its approval can be shown. */
    valid: boolean;
}

function trackFileChange(change: Record<string, unknown>): TrackedFileChange {
    const path = (asString(change.path) ?? "").trim();
    const operation = mapPatchChangeOperation(change.kind);
    const rawMovePath =
        isRecord(change.kind) &&
        change.kind.type === "update" &&
        change.kind.move_path !== undefined &&
        change.kind.move_path !== null
            ? asString(change.kind.move_path)
            : undefined;
    const movePath = rawMovePath?.trim();
    const isRename = operation === "rename" || rawMovePath !== undefined;
    return {
        path,
        operation: isRename ? "rename" : operation,
        ...(movePath ? { movePath } : {}),
        valid: path.length > 0 && (!isRename || Boolean(movePath)),
    };
}

/**
 * Returns `"user"` whenever approval policy is interactive (`"untrusted"` or `"on-request"`)
 * and `dangerouslyBypassApprovalsAndSandbox` is false, so Codex routes approval requests
 * to Taskflow instead of `auto_review`.
 */
export function codexApprovalsReviewer(opts: {
    approvalPolicy?: CodexApprovalPolicy;
    dangerouslyBypassApprovalsAndSandbox?: boolean;
}): "user" | undefined {
    if (opts.dangerouslyBypassApprovalsAndSandbox) return undefined;
    if (opts.approvalPolicy === "untrusted" || opts.approvalPolicy === "on-request") {
        return "user";
    }
    return undefined;
}

export function sandboxModeToSandboxPolicy(sandbox: CodexSandboxMode): CodexSandboxPolicy {
    switch (sandbox) {
        case "read-only":
            return { type: "readOnly" };
        case "workspace-write":
            return { type: "workspaceWrite" };
        case "danger-full-access":
            return { type: "dangerFullAccess" };
    }
}

export function encodeCodexCommandApprovalResponse(
    decision: SdkApprovalDecision,
): CodexCommandApprovalResponse {
    switch (decision) {
        case "allow_once":
            return { decision: "accept" };
        case "allow_session":
            return { decision: "acceptForSession" };
        case "deny":
            return { decision: "decline" };
        default:
            throw new Error(`Unsupported Codex command approval decision: ${decision}`);
    }
}

export function encodeCodexFileChangeApprovalResponse(
    decision: SdkApprovalDecision,
): CodexFileChangeApprovalResponse {
    switch (decision) {
        case "allow_once":
            return { decision: "accept" };
        case "allow_session":
            return { decision: "acceptForSession" };
        case "deny":
            return { decision: "decline" };
        default:
            throw new Error(`Unsupported Codex file-change approval decision: ${decision}`);
    }
}

function sanitizeGrantedPermissionProfile(raw: unknown): CodexGrantedPermissionProfile {
    if (!isRecord(raw)) return {};
    const granted: CodexGrantedPermissionProfile = {};
    if ("fileSystem" in raw && raw.fileSystem !== undefined) {
        granted.fileSystem = raw.fileSystem;
    }
    if ("network" in raw && raw.network !== undefined) {
        granted.network = raw.network;
    }
    return granted;
}

export function encodeCodexPermissionsApprovalResponse(
    decision: SdkApprovalDecision,
    requestedPermissions: unknown,
): CodexPermissionsApprovalResponse {
    switch (decision) {
        case "allow_once":
            return {
                permissions: sanitizeGrantedPermissionProfile(requestedPermissions),
                scope: "turn",
            };
        case "allow_session":
            return {
                permissions: sanitizeGrantedPermissionProfile(requestedPermissions),
                scope: "session",
            };
        case "deny":
            return { permissions: {} };
        default:
            throw new Error(`Unsupported Codex permissions approval decision: ${decision}`);
    }
}

export function encodeCodexUserInputResponse(
    answers: Record<string, string | string[]> | undefined,
    questionIds: readonly string[],
): CodexUserInputResponse {
    const encoded: Record<string, { answers: string[] }> = {};
    for (const qId of questionIds) {
        encoded[qId] = { answers: [] };
    }
    if (answers) {
        for (const [questionId, value] of Object.entries(answers)) {
            if (Array.isArray(value)) {
                encoded[questionId] = { answers: [...value] };
            } else if (typeof value === "string") {
                encoded[questionId] = { answers: value.length > 0 ? [value] : [] };
            }
        }
    }
    return { answers: encoded };
}

function buildCodexEnv(
    baseEnv: NodeJS.ProcessEnv,
    shellPath: string,
    ctx: SdkDriverStartContext,
): Record<string, string | undefined> {
    const env: Record<string, string | undefined> = {};
    for (const [key, value] of Object.entries(baseEnv)) {
        if (value === undefined) continue;
        if (SCRUBBED_INHERITED_ENV_KEYS.has(key.toUpperCase())) continue;
        env[key] = value;
    }
    env.PATH = shellPath;
    for (const [key, value] of Object.entries(ctx.env)) {
        env[key] = value;
    }
    if (
        !ctx.env.CODEX_HOME &&
        ctx.accountHomeDir &&
        ctx.accountHomeDir.trim().length > 0 &&
        ctx.accountHomeDir !== inheritedAgentHome("codex", baseEnv)
    ) {
        env.CODEX_HOME = ctx.accountHomeDir;
    }
    return env;
}

function rpcIdKey(id: JsonRpcId): string {
    return typeof id === "number" ? `n:${id}` : `s:${id}`;
}

function extractThreadId(result: unknown): string | undefined {
    if (!isRecord(result)) return undefined;
    if (isRecord(result.thread)) {
        const id = asString(result.thread.id);
        if (id) return id;
    }
    return asString(result.threadId);
}

function isArchivedThreadError(error: unknown): boolean {
    const msg = error instanceof Error ? error.message : String(error);
    if (/\barchived\b/i.test(msg)) return true;
    if (isRecord(error) && "data" in error && isRecord(error.data)) {
        if (error.data.archived === true) return true;
        const dataStr = JSON.stringify(error.data);
        if (/\barchived\b/i.test(dataStr)) return true;
    }
    return false;
}

function mapCodexItemStatus(status: unknown, completed: boolean): SdkItemStatus {
    if (status === "completed") return "completed";
    if (status === "failed" || status === "declined") return "failed";
    if (status === "inProgress") return completed ? "completed" : "running";
    return completed ? "completed" : "running";
}

function countContentLines(content: string): number {
    if (content.length === 0) return 0;
    const withoutTrailingNewline = content.endsWith("\r\n")
        ? content.slice(0, -2)
        : content.endsWith("\n")
          ? content.slice(0, -1)
          : content;
    if (withoutTrailingNewline.length === 0) return 1;
    return withoutTrailingNewline.split(/\r?\n/).length;
}

function countDiffLines(diff: string): { additions: number; deletions: number } {
    const lines = diff.split(/\r?\n/);
    const hasHunkHeaders = lines.some((line) => line.startsWith("@@"));
    let additions = 0;
    let deletions = 0;
    let inHunk = !hasHunkHeaders;

    for (let i = 0; i < lines.length; i += 1) {
        const line = lines[i];
        if (hasHunkHeaders) {
            if (line.startsWith("@@")) {
                inHunk = true;
                continue;
            }
            if (line.startsWith("diff --git ")) {
                inHunk = false;
                continue;
            }
            if (!inHunk) continue;
        } else if (i === 0 && line.startsWith("--- ") && lines[i + 1]?.startsWith("+++ ")) {
            i += 1;
            continue;
        }
        if (line.startsWith("+")) {
            additions += 1;
        } else if (line.startsWith("-")) {
            deletions += 1;
        }
    }
    return { additions, deletions };
}

function countFileChangeLines(
    operation: SdkFileChangeItem["operation"],
    diff: string,
): { additions: number; deletions: number } {
    if (operation === "create") {
        return { additions: countContentLines(diff), deletions: 0 };
    }
    if (operation === "delete") {
        return { additions: 0, deletions: countContentLines(diff) };
    }
    return countDiffLines(diff);
}

function subtractUsage(current: SdkUsageTotals, baseline: SdkUsageTotals): SdkUsageTotals {
    const diff = (a: number | undefined, b: number | undefined): number | undefined => {
        if (a === undefined) return undefined;
        return Math.max(0, a - (b ?? 0));
    };
    const inputTokens = diff(current.inputTokens, baseline.inputTokens);
    const outputTokens = diff(current.outputTokens, baseline.outputTokens);
    const cacheReadTokens = diff(current.cacheReadTokens, baseline.cacheReadTokens);
    const cacheWriteTokens = diff(current.cacheWriteTokens, baseline.cacheWriteTokens);
    return {
        ...(inputTokens !== undefined ? { inputTokens } : {}),
        ...(outputTokens !== undefined ? { outputTokens } : {}),
        ...(cacheReadTokens !== undefined ? { cacheReadTokens } : {}),
        ...(cacheWriteTokens !== undefined ? { cacheWriteTokens } : {}),
    };
}

function mapPatchChangeOperation(kind: unknown): SdkFileChangeItem["operation"] {
    if (!isRecord(kind)) return "edit";
    const type = asString(kind.type);
    if (type === "add") return "create";
    if (type === "delete") return "delete";
    if (type === "update") {
        return asString(kind.move_path) ? "rename" : "edit";
    }
    return "edit";
}

interface CodexPendingPrompt {
    text: string;
    images: SdkPromptImage[];
}

/** A `/compact` or `/review`, from its dispatch until its turn completes. */
interface CodexCommandTurn {
    kind: "compact" | "review";
    /** What the user typed, shown as the turn's user message. */
    typedText: string;
    /** The request that starts the turn is written; until then no event can belong to it. */
    requested: boolean;
    /** Null until Codex shows the turn exists. */
    turnId: string | null;
    /** Resolves when `turnId` is set; rejects when the session ends first. */
    started: ReturnType<typeof Promise.withResolvers<undefined>>;
    /**
     * The id `turn/interrupt` accepts. A review runs as a nested turn: its items and completion
     * carry `turnId`, and only `turn/started` names the nested one.
     */
    interruptId: string | null;
    /** Resolves with `interruptId`, or null when the turn or the session ends first. */
    interruptible: ReturnType<typeof Promise.withResolvers<string | null>>;
    /** compact: Codex reported the context size during this turn. */
    contextSizeReported: boolean;
    /** review: past `exitedReviewMode`; until then agent messages are the reviewer's raw output. */
    reviewExited: boolean;
}

async function withDeadline<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error(message)), Math.max(0, ms));
    });
    try {
        return await Promise.race([promise, timeout]);
    } finally {
        clearTimeout(timer);
    }
}

function secondsToIso(value: unknown): string | undefined {
    const seconds = asNumber(value);
    return seconds !== undefined ? new Date(seconds * 1000).toISOString() : undefined;
}

/** `turn/start` input: a skill entry if any, the text (omitted when empty), then one `localImage` per image. */
function buildTurnInput(
    text: string,
    images: SdkPromptImage[],
    skill?: CodexSkill,
): Array<Record<string, unknown>> {
    return [
        ...(skill ? [{ type: "skill", name: skill.name, path: skill.path }] : []),
        ...(text.length > 0 ? [{ type: "text", text }] : []),
        ...images.map((image) => ({ type: "localImage", path: image.file })),
    ];
}

function extractUserMessageText(content: unknown): string {
    if (!Array.isArray(content)) return "";
    const parts: string[] = [];
    for (const block of content) {
        if (isRecord(block)) {
            const text = asString(block.text);
            if (text !== undefined) parts.push(text);
        }
    }
    return parts.join("\n");
}

function extractReasoningText(item: Record<string, unknown>): string {
    const summaryParts = Array.isArray(item.summary)
        ? item.summary.filter((s): s is string => typeof s === "string" && s.length > 0)
        : [];
    const contentParts = Array.isArray(item.content)
        ? item.content.filter((s): s is string => typeof s === "string" && s.length > 0)
        : [];
    return [...summaryParts, ...contentParts].join("\n\n");
}

function formatMcpToolOutput(result: unknown, error: unknown): string | undefined {
    if (isRecord(error)) {
        const msg = asString(error.message);
        if (msg) return msg;
        return JSON.stringify(error);
    }
    if (isRecord(result)) {
        if (Array.isArray(result.content)) {
            const texts: string[] = [];
            for (const block of result.content) {
                if (isRecord(block) && typeof block.text === "string") {
                    texts.push(block.text);
                }
            }
            if (texts.length > 0) return texts.join("\n");
        }
        if (result.structuredContent !== undefined && result.structuredContent !== null) {
            return JSON.stringify(result.structuredContent, null, 2);
        }
    }
    return undefined;
}

function formatDynamicToolOutput(contentItems: unknown): string | undefined {
    if (!Array.isArray(contentItems) || contentItems.length === 0) return undefined;
    const parts: string[] = [];
    for (const entry of contentItems) {
        if (isRecord(entry) && typeof entry.text === "string") {
            parts.push(entry.text);
        }
    }
    return parts.length > 0 ? parts.join("\n") : undefined;
}

/** Tool items whose stored images are remembered for re-emits after they complete. */
const MAX_TOOL_IMAGE_ITEMS = 64;

/** Turns whose generated-image state outlives settlement, for images that complete late. */
const MAX_GENERATED_IMAGE_TURNS = 16;

interface GeneratedImagesTurn {
    /** Saved paths, de-duplicated, at most `MEDIA_LIMITS.maxOutputImages`. */
    paths: string[];
    /** The turn's latest completed answer, as emitted without images. */
    answer?: SdkAssistantMessageItem;
    settled: boolean;
    /** Set once the `<turnId>:generated-images` item exists; images then stay on it. */
    standaloneCreatedAt?: string;
}

/** The `savedPath` of a successful `imageGeneration` item, if any. */
function generatedImagePath(rawItem: Record<string, unknown>): string | null {
    if (rawItem.status !== "completed") return null;
    if (rawItem.failure !== undefined && rawItem.failure !== null) return null;
    const savedPath = asString(rawItem.savedPath)?.trim();
    return savedPath ? savedPath : null;
}

type ToolOutputImageBlocks = ReturnType<typeof extractToolOutputImageBlocks>;

// From t3code (MIT): apps/server/src/orchestration-v2/Adapters/CodexAdapter.ts `CODEX_IMAGE_DATA_URL`.
const CODEX_IMAGE_DATA_URL = /^data:(image\/[a-z0-9.+-]+);base64,([A-Za-z0-9+/=]+)$/i;

/** `inputImage` content items carrying a base64 data URL; other URLs (http, file paths) are skipped. */
function dynamicToolImageBlocks(contentItems: unknown): ToolOutputImageBlocks {
    if (!Array.isArray(contentItems)) return [];
    const blocks: unknown[] = [];
    for (const entry of contentItems) {
        if (!isRecord(entry) || entry.type !== "inputImage") continue;
        const imageUrl = asString(entry.imageUrl);
        const match = imageUrl ? CODEX_IMAGE_DATA_URL.exec(imageUrl) : null;
        if (!match) continue;
        blocks.push({ type: "image", mimeType: match[1].toLowerCase(), data: match[2] });
    }
    return extractToolOutputImageBlocks(blocks);
}

function formatTurnError(raw: unknown): { message: string; code?: string } {
    if (!isRecord(raw)) return { message: String(raw) };
    const message = asString(raw.message) ?? "Codex turn failed";
    const additional = asString(raw.additionalDetails);
    const fullMessage =
        additional && additional.trim().length > 0 && !message.includes(additional)
            ? `${message}\n${additional}`
            : message;
    let code: string | undefined;
    if (typeof raw.codexErrorInfo === "string") {
        code = raw.codexErrorInfo;
    } else if (isRecord(raw.codexErrorInfo)) {
        const keys = Object.keys(raw.codexErrorInfo);
        if (keys.length > 0) code = keys[0];
    }
    return { message: fullMessage, ...(code ? { code } : {}) };
}

function mapTokenUsageBreakdown(raw: unknown): SdkUsageTotals | undefined {
    if (!isRecord(raw)) return undefined;
    const inputTokens = asNumber(raw.inputTokens);
    const outputTokens = asNumber(raw.outputTokens);
    const cacheReadTokens = asNumber(raw.cachedInputTokens);
    const cacheWriteTokens = asNumber(raw.cacheWriteInputTokens);
    if (
        inputTokens === undefined &&
        outputTokens === undefined &&
        cacheReadTokens === undefined &&
        cacheWriteTokens === undefined
    ) {
        return undefined;
    }
    return {
        ...(inputTokens !== undefined ? { inputTokens } : {}),
        ...(outputTokens !== undefined ? { outputTokens } : {}),
        ...(cacheReadTokens !== undefined ? { cacheReadTokens } : {}),
        ...(cacheWriteTokens !== undefined ? { cacheWriteTokens } : {}),
    };
}

/** The latest model call's tokens are what the thread's context holds now. */
function mapContextUsage(tokenUsage: Record<string, unknown>): SdkContextUsage {
    const contextTokens = isRecord(tokenUsage.last)
        ? asNumber(tokenUsage.last.totalTokens)
        : undefined;
    const contextWindowTokens = asNumber(tokenUsage.modelContextWindow);
    return {
        ...(contextTokens !== undefined ? { contextTokens } : {}),
        ...(contextWindowTokens !== undefined ? { contextWindowTokens } : {}),
    };
}

const ALLOWED_PERMISSION_PROFILE_KEYS = new Set(["fileSystem", "network"]);
const ALLOWED_FS_PERMISSION_KEYS = new Set(["read", "write", "entries", "globScanMaxDepth"]);
const ALLOWED_NETWORK_PERMISSION_KEYS = new Set(["enabled"]);

function formatFileSystemPath(raw: unknown): { text: string; explicitPath?: string } | null {
    if (!isRecord(raw)) return null;
    const type = asString(raw.type);
    if (type === "path") {
        const p = asString(raw.path);
        if (!p) return null;
        return { text: p, explicitPath: p };
    }
    if (type === "glob_pattern") {
        const pattern = asString(raw.pattern);
        if (!pattern) return null;
        return { text: `glob:${pattern}` };
    }
    if (type === "special") {
        if (!isRecord(raw.value)) return null;
        const kind = asString(raw.value.kind);
        if (!kind) return null;
        switch (kind) {
            case "root":
            case "minimal":
            case "tmpdir":
            case "slash_tmp":
                return { text: `special:${kind}` };
            case "project_roots": {
                const sub = asString(raw.value.subpath);
                return { text: sub ? `special:project_roots/${sub}` : "special:project_roots" };
            }
            case "unknown": {
                const p = asString(raw.value.path);
                if (!p) return null;
                const sub = asString(raw.value.subpath);
                return { text: sub ? `${p}/${sub}` : p };
            }
            default:
                return null;
        }
    }
    return null;
}

export interface FormattedPermissionGrantScope {
    summaryLines: string[];
    displayable: boolean;
    singlePath?: string;
}

export function formatPermissionGrantScope(raw: unknown): FormattedPermissionGrantScope {
    if (!isRecord(raw)) {
        return { summaryLines: [], displayable: false };
    }

    for (const [key, value] of Object.entries(raw)) {
        if (value !== undefined && value !== null && !ALLOWED_PERMISSION_PROFILE_KEYS.has(key)) {
            return { summaryLines: [], displayable: false };
        }
    }

    const summaryLines: string[] = [];
    const explicitPaths: string[] = [];

    if (raw.fileSystem !== undefined && raw.fileSystem !== null) {
        if (!isRecord(raw.fileSystem)) {
            return { summaryLines: [], displayable: false };
        }
        for (const [key, value] of Object.entries(raw.fileSystem)) {
            if (value !== undefined && value !== null && !ALLOWED_FS_PERMISSION_KEYS.has(key)) {
                return { summaryLines: [], displayable: false };
            }
        }
        if (raw.fileSystem.read !== undefined && raw.fileSystem.read !== null) {
            if (!Array.isArray(raw.fileSystem.read)) {
                return { summaryLines: [], displayable: false };
            }
            const paths: string[] = [];
            for (const entry of raw.fileSystem.read) {
                if (typeof entry !== "string" || entry.length === 0) {
                    return { summaryLines: [], displayable: false };
                }
                paths.push(entry);
                explicitPaths.push(entry);
            }
            if (paths.length > 0) {
                summaryLines.push(`Read: ${paths.join(", ")}`);
            }
        }
        if (raw.fileSystem.write !== undefined && raw.fileSystem.write !== null) {
            if (!Array.isArray(raw.fileSystem.write)) {
                return { summaryLines: [], displayable: false };
            }
            const paths: string[] = [];
            for (const entry of raw.fileSystem.write) {
                if (typeof entry !== "string" || entry.length === 0) {
                    return { summaryLines: [], displayable: false };
                }
                paths.push(entry);
                explicitPaths.push(entry);
            }
            if (paths.length > 0) {
                summaryLines.push(`Write: ${paths.join(", ")}`);
            }
        }
        if (raw.fileSystem.entries !== undefined && raw.fileSystem.entries !== null) {
            if (!Array.isArray(raw.fileSystem.entries)) {
                return { summaryLines: [], displayable: false };
            }
            for (const entry of raw.fileSystem.entries) {
                if (!isRecord(entry)) {
                    return { summaryLines: [], displayable: false };
                }
                const access = asString(entry.access);
                if (access !== "read" && access !== "write" && access !== "deny") {
                    return { summaryLines: [], displayable: false };
                }
                const formatted = formatFileSystemPath(entry.path);
                if (!formatted) {
                    return { summaryLines: [], displayable: false };
                }
                summaryLines.push(`Filesystem ${access}: ${formatted.text}`);
                if (formatted.explicitPath) {
                    explicitPaths.push(formatted.explicitPath);
                }
            }
        }
        if (
            raw.fileSystem.globScanMaxDepth !== undefined &&
            raw.fileSystem.globScanMaxDepth !== null
        ) {
            const depth = asNumber(raw.fileSystem.globScanMaxDepth);
            if (depth === undefined || !Number.isInteger(depth) || depth < 1) {
                return { summaryLines: [], displayable: false };
            }
            summaryLines.push(`Glob scan max depth: ${depth}`);
        }
    }

    if (raw.network !== undefined && raw.network !== null) {
        if (!isRecord(raw.network)) {
            return { summaryLines: [], displayable: false };
        }
        for (const [key, value] of Object.entries(raw.network)) {
            if (
                value !== undefined &&
                value !== null &&
                !ALLOWED_NETWORK_PERMISSION_KEYS.has(key)
            ) {
                return { summaryLines: [], displayable: false };
            }
        }
        if (raw.network.enabled !== undefined && raw.network.enabled !== null) {
            if (typeof raw.network.enabled !== "boolean") {
                return { summaryLines: [], displayable: false };
            }
            summaryLines.push(`Network: ${raw.network.enabled ? "enabled" : "disabled"}`);
        }
    }

    if (summaryLines.length === 0) {
        return { summaryLines: [], displayable: false };
    }

    const uniqueExplicitPaths = [...new Set(explicitPaths)];
    const hasOnlyFsPaths =
        raw.network === undefined || raw.network === null || !isRecord(raw.network);
    const singlePath =
        hasOnlyFsPaths && uniqueExplicitPaths.length === 1 ? uniqueExplicitPaths[0] : undefined;

    return {
        summaryLines,
        displayable: true,
        ...(singlePath ? { singlePath } : {}),
    };
}

function isSandboxPolicyObject(value: unknown): value is Record<string, unknown> {
    if (!isRecord(value)) return false;
    const type = asString(value.type);
    return (
        type === "dangerFullAccess" ||
        type === "readOnly" ||
        type === "workspaceWrite" ||
        type === "externalSandbox"
    );
}

function cloneJsonRecord(record: Record<string, unknown>): Record<string, unknown> {
    return JSON.parse(JSON.stringify(record)) as Record<string, unknown>;
}

function isMissingRolloutError(error: unknown): boolean {
    const msg = error instanceof Error ? error.message : String(error);
    return /no rollout found|rollout.*not found|thread.*not found|session.*not found/i.test(msg);
}

const ALLOWED_NETWORK_APPROVAL_CONTEXT_KEYS = new Set(["host", "protocol"]);

function formatNetworkApprovalContext(raw: unknown): string | null {
    if (!isRecord(raw)) return null;
    for (const [key, value] of Object.entries(raw)) {
        if (
            value !== undefined &&
            value !== null &&
            !ALLOWED_NETWORK_APPROVAL_CONTEXT_KEYS.has(key)
        ) {
            return null;
        }
    }
    const host = asString(raw.host)?.trim();
    const protocol = asString(raw.protocol)?.trim();
    if (!host || !protocol) return null;
    return `Network access: ${protocol}://${host}`;
}

function parseCommandAvailableDecisions(raw: unknown, kind?: string): SdkApprovalDecision[] {
    const allowSessionAllowed = kind !== "humanCommand";
    if (!Array.isArray(raw) || raw.length === 0) {
        return allowSessionAllowed
            ? ["allow_once", "allow_session", "deny"]
            : ["allow_once", "deny"];
    }
    const options: SdkApprovalDecision[] = [];
    if (raw.includes("accept")) {
        options.push("allow_once");
    }
    if (allowSessionAllowed && raw.includes("acceptForSession")) {
        options.push("allow_session");
    }
    options.push("deny");
    return options;
}

function parseUserInputQuestions(raw: unknown): {
    questions: SdkUserInputQuestion[];
    questionIds: string[];
    secretQuestionIds: Set<string>;
} {
    const questions: SdkUserInputQuestion[] = [];
    const questionIds: string[] = [];
    const secretQuestionIds = new Set<string>();
    if (!Array.isArray(raw)) return { questions, questionIds, secretQuestionIds };

    for (let idx = 0; idx < raw.length; idx += 1) {
        const entry: unknown = raw[idx];
        if (!isRecord(entry)) continue;
        const id = asString(entry.id) ?? `question-${idx}`;
        const question = asString(entry.question);
        if (!question) continue;
        const header = asString(entry.header);
        const isOther = entry.isOther === true;
        const isSecret = entry.isSecret === true;
        let options: SdkUserInputOption[] | undefined;
        if (Array.isArray(entry.options)) {
            const parsed: SdkUserInputOption[] = [];
            for (const opt of entry.options) {
                if (!isRecord(opt)) continue;
                const label = asString(opt.label);
                if (!label) continue;
                const description = asString(opt.description);
                parsed.push({
                    label,
                    ...(description ? { description } : {}),
                    value: label,
                });
            }
            if (parsed.length > 0) {
                options = parsed;
            }
        }
        questionIds.push(id);
        if (isSecret) {
            secretQuestionIds.add(id);
        }
        questions.push({
            id,
            ...(header ? { header } : {}),
            question,
            ...(options ? { options } : {}),
            allowFreeText: isOther || !options || options.length === 0,
            ...(isSecret ? { isSecret: true } : {}),
        });
    }

    return { questions, questionIds, secretQuestionIds };
}

type PendingCodexRequest =
    | {
          kind: "command_approval";
          requestId: string;
          rpcKey: string;
          itemId?: string;
          responder: JsonRpcServerRequestResponder;
          allowedOptions: SdkApprovalDecision[];
      }
    | {
          kind: "file_change_approval";
          requestId: string;
          rpcKey: string;
          itemId?: string;
          responder: JsonRpcServerRequestResponder;
          allowedOptions: SdkApprovalDecision[];
      }
    | {
          kind: "permissions_approval";
          requestId: string;
          rpcKey: string;
          itemId?: string;
          responder: JsonRpcServerRequestResponder;
          allowedOptions: SdkApprovalDecision[];
          requestedPermissions: unknown;
      }
    | {
          kind: "user_input";
          requestId: string;
          rpcKey: string;
          itemId?: string;
          responder: JsonRpcServerRequestResponder;
          questionIds: string[];
          secretQuestionIds: Set<string>;
      };

export class CodexAppServerDriver implements SdkSessionDriver {
    readonly supportedAgents = ["codex"] as const;
    readonly managesProcessTree = true;

    private readonly createRpcClient: (options: JsonRpcStdioClientOptions) => CodexRpcClient;
    private readonly resolveExecutable: (pathEnv: string) => string | null;
    private readonly buildPath: () => string;
    private readonly baseEnv: () => NodeJS.ProcessEnv;
    private readonly stopProcessTree?: StopProcess;
    private readonly clientVersion: string;
    private readonly initTimeoutMs: number;
    private readonly interruptTimeoutMs: number;
    private readonly activeClients = new Set<CodexRpcClient>();

    constructor(deps: CodexAppServerDriverDeps = {}) {
        this.createRpcClient =
            deps.createRpcClient ?? ((options) => new JsonRpcStdioClient(options));
        this.resolveExecutable =
            deps.resolveExecutable ?? ((pathEnv) => Bun.which("codex", { PATH: pathEnv }));
        this.buildPath = deps.buildPath ?? buildShellPath;
        this.baseEnv = deps.baseEnv ?? (() => process.env);
        this.stopProcessTree = deps.stopProcessTree;
        this.clientVersion = deps.clientVersion ?? appPackage.version;
        this.initTimeoutMs = deps.initTimeoutMs ?? DEFAULT_INIT_TIMEOUT_MS;
        this.interruptTimeoutMs = deps.interruptTimeoutMs ?? DEFAULT_INTERRUPT_TIMEOUT_MS;
    }

    hasPendingSignals(): boolean {
        for (const client of this.activeClients) {
            if (client.hasPendingSignals()) return true;
        }
        return false;
    }

    async start(
        ctx: SdkDriverStartContext,
        callbacks: SdkDriverCallbacks,
    ): Promise<SdkDriverHandle> {
        if (ctx.signal?.aborted) {
            throw new Error("Codex SDK startup was aborted");
        }

        const shellPath = this.buildPath();
        const codexBin = this.resolveExecutable(shellPath);
        if (!codexBin) {
            throw new Error("Codex CLI executable not found on PATH");
        }

        const codexOpts: CodexLaunchOptions | undefined =
            ctx.agentOptions?.type === "codex" ? ctx.agentOptions : undefined;

        let dangerouslyBypass = Boolean(codexOpts?.dangerouslyBypassApprovalsAndSandbox);
        let currentModel: string | undefined = codexOpts?.model?.trim() || undefined;
        let currentEffort: CodexReasoningEffort | undefined = codexOpts?.reasoningEffort;
        let currentApprovalPolicy: CodexApprovalPolicy | undefined = dangerouslyBypass
            ? "never"
            : codexOpts?.approvalPolicy;
        let currentSandbox: CodexSandboxMode | undefined = dangerouslyBypass
            ? "danger-full-access"
            : codexOpts?.sandbox;

        let threadDefaultModel: string | undefined = currentModel;
        let threadDefaultEffort: CodexReasoningEffort | undefined = currentEffort;
        let threadDefaultApprovalPolicy: CodexApprovalPolicy | undefined = currentApprovalPolicy;
        let threadDefaultSandbox: CodexSandboxMode | undefined = currentSandbox;
        let threadEffectiveSandboxPolicy: Record<string, unknown> | null = null;
        let savedWorkspaceWritePolicy: Record<string, unknown> | null = null;
        let savedReadOnlyPolicy: Record<string, unknown> | null = null;
        let sandboxOverriddenByUser = false;
        let modelSentOnPriorTurn = false;
        let effortSentOnPriorTurn = false;
        let inFlightModelOverrides = 0;
        let inFlightEffortOverrides = 0;

        const captureThreadDefaults = (result: unknown): void => {
            if (!isRecord(result)) return;
            const reportedModel = asString(result.model)?.trim();
            if (reportedModel) {
                threadDefaultModel = reportedModel;
            }
            const reportedEffort = asString(result.reasoningEffort)?.trim();
            if (reportedEffort && isCodexReasoningEffort(reportedEffort)) {
                threadDefaultEffort = reportedEffort;
            }
            if (isCodexApprovalPolicy(result.approvalPolicy)) {
                threadDefaultApprovalPolicy = result.approvalPolicy;
            }
            reportedAccess = {
                approvalPolicy: result.approvalPolicy,
                approvalsReviewer: result.approvalsReviewer,
                sandboxPolicy: result.sandbox,
            };
            if (isSandboxPolicyObject(result.sandbox)) {
                const cloned = cloneJsonRecord(result.sandbox);
                threadEffectiveSandboxPolicy = cloned;
                if (cloned.type === "workspaceWrite") {
                    savedWorkspaceWritePolicy = cloneJsonRecord(cloned);
                    threadDefaultSandbox = "workspace-write";
                } else if (cloned.type === "readOnly") {
                    savedReadOnlyPolicy = cloneJsonRecord(cloned);
                    threadDefaultSandbox = "read-only";
                } else if (cloned.type === "dangerFullAccess") {
                    threadDefaultSandbox = "danger-full-access";
                }
            }
        };

        const resolveTurnSandboxPolicy = (): Record<string, unknown> | undefined => {
            if (!sandboxOverriddenByUser && threadEffectiveSandboxPolicy) {
                return cloneJsonRecord(threadEffectiveSandboxPolicy);
            }
            if (!currentSandbox) return undefined;
            if (currentSandbox === "workspace-write") {
                if (savedWorkspaceWritePolicy) {
                    return cloneJsonRecord(savedWorkspaceWritePolicy);
                }
                return { type: "workspaceWrite" };
            }
            if (currentSandbox === "read-only") {
                if (savedReadOnlyPolicy) {
                    return cloneJsonRecord(savedReadOnlyPolicy);
                }
                return { type: "readOnly" };
            }
            return { type: "dangerFullAccess" };
        };

        const effectiveApprovalsReviewer = (): "user" | undefined =>
            codexApprovalsReviewer({
                approvalPolicy: currentApprovalPolicy,
                dangerouslyBypassApprovalsAndSandbox: dangerouslyBypass,
            });

        const snapshotConfig = (overrides: Partial<SdkSessionConfig> = {}): SdkSessionConfig => ({
            ...(currentModel !== undefined ? { model: currentModel } : {}),
            ...(currentEffort !== undefined ? { effort: currentEffort } : {}),
            ...(currentApprovalPolicy !== undefined
                ? { approvalPolicy: currentApprovalPolicy }
                : {}),
            ...(currentSandbox !== undefined ? { sandbox: currentSandbox } : {}),
            ...overrides,
        });

        let threadId: string | null = ctx.resumeNativeSessionId ?? null;
        let started = false;
        let closing = false;
        let closed = false;
        let forceStopping = false;
        let activeTurnId: string | null = null;
        let processExitNotified = false;
        let lastProcessExitCode: number | null = null;
        let exitNotified = false;

        const startedTurnIds = new Set<string>();
        const completedTurnIds = new Set<string>();
        const userMessageIdByTurn = new Map<string, string>();
        const userMessageCodexIdMap = new Map<string, string>();
        const turnPrimaryUserRawId = new Map<string, string>();
        const turnPrimaryPromptText = new Map<string, string>();
        // Turns whose prompt Codex echoes in other words than the user typed (`$skill rest`).
        const turnPrimaryTypedText = new Map<string, string>();
        /** The same two texts while `turn/start` is in flight and the turn has no id yet. */
        let dispatchSkillTexts: { wire: string; typed: string } | null = null;
        const pendingSteersByTurn = new Map<
            string,
            Array<{
                steerId: string;
                fallbackId: string;
                text: string;
                attachments: SdkImageAttachment[];
                matchedRawId?: string;
            }>
        >();
        // Attachments of the canonical user item, carried onto every later upsert of it.
        const userAttachmentsById = new Map<string, SdkImageAttachment[]>();
        // Store path -> attachment for the prompt whose `turn/start` is in flight, so a
        // native userMessage that arrives before the reply can be matched to its images.
        const dispatchAttachmentsByPath = new Map<string, SdkImageAttachment>();
        const itemCreatedAt = new Map<string, string>();
        const activeItemsById = new Map<string, SdkTurnItem>();
        const fileChangesByItemId = new Map<string, TrackedFileChange[]>();
        const reasoningAccumulatedText = new Map<string, string>();
        const commandAccumulatedOutput = new Map<string, string>();
        const planAccumulatedMarkdown = new Map<string, string>();
        const turnBaselineTotalUsage = new Map<string, SdkUsageTotals>();
        const turnUsageByTurnId = new Map<string, SdkUsageTotals>();
        let latestTotalUsage: SdkUsageTotals | null = null;
        let latestContextUsage: SdkContextUsage = {};

        const pendingByRequestId = new Map<string, PendingCodexRequest>();
        const pendingByRpcKey = new Map<string, PendingCodexRequest>();
        const pendingPrompts: CodexPendingPrompt[] = [];
        let commandTurn: CodexCommandTurn | null = null;
        /** The access Codex last said this thread has. */
        let reportedAccess: CodexThreadAccess = {};
        let wakeSettingsWait: (() => void) | null = null;
        let dispatchingTurn = false;
        let drainingQueue = false;
        let setConfigQueue: Promise<void> = Promise.resolve();
        const turnStartWaiters = new Set<(turnId: string | null) => void>();
        const runningToolItemIds = new Set<string>();
        let commandCaptureTimer: ReturnType<typeof setTimeout> | undefined;
        let commandCaptureInterval: ReturnType<typeof setInterval> | undefined;
        let lastCommandCaptureAt = 0;

        /** Null until loaded, and again whenever Codex reports a change. */
        let skills: CodexSkill[] | null = null;
        /** The names last loaded, kept across changes to tell `/run the tests` from path-led prose. */
        let lastSkillNames: ReadonlySet<string> = new Set();
        let skillsLoad: Promise<void> | null = null;
        let skillsRevision = 0;

        /** Joins the lookup in flight, if any. Rejects when the list could not be loaded. */
        const loadSkills = (): Promise<void> => {
            const load = async (): Promise<void> => {
                const deadline = Date.now() + SKILLS_TIMEOUT_MS;
                for (;;) {
                    const revision = skillsRevision;
                    const timeoutMs = deadline - Date.now();
                    if (timeoutMs <= 0) throw new Error("Codex skill lookup timed out");
                    let loaded: CodexSkill[] | null = null;
                    let failure: unknown;
                    try {
                        loaded = parseCodexSkills(
                            await rpc.request("skills/list", { cwds: [ctx.cwd] }, { timeoutMs }),
                        );
                    } catch (err) {
                        failure = err;
                    }
                    // The skills changed while Codex was answering: this may be the old list.
                    if (revision !== skillsRevision) continue;
                    if (loaded === null) throw failure;
                    skills = loaded;
                    lastSkillNames = new Set(loaded.map((skill) => skill.name));
                    return;
                }
            };
            skillsLoad ??= load().finally(() => {
                skillsLoad = null;
            });
            return skillsLoad;
        };

        /**
         * One more try at the list for a caller that needs it; false when it can't be had in time.
         * Loop on what you need: a change may drop the list again before the caller resumes.
         */
        const retrySkills = (deadline: number): Promise<boolean> =>
            withDeadline(loadSkills(), deadline - Date.now(), "Codex skill lookup timed out").then(
                () => true,
                () => false,
            );

        const clearPendingCommandCaptureTimer = (): void => {
            if (commandCaptureTimer !== undefined) {
                clearTimeout(commandCaptureTimer);
                commandCaptureTimer = undefined;
            }
        };

        const clearCommandCaptureTimers = (): void => {
            runningToolItemIds.clear();
            clearPendingCommandCaptureTimer();
            if (commandCaptureInterval !== undefined) {
                clearInterval(commandCaptureInterval);
                commandCaptureInterval = undefined;
            }
        };

        const hasActivelyRunningTool = (): boolean => {
            if (runningToolItemIds.size === 0) return false;
            const pausedItemIds = new Set<string>();
            let hasUnscopedPendingApproval = false;
            for (const pending of pendingByRequestId.values()) {
                if (pending.itemId) {
                    pausedItemIds.add(pending.itemId);
                } else {
                    hasUnscopedPendingApproval = true;
                }
            }
            if (hasUnscopedPendingApproval && pausedItemIds.size === 0) {
                return false;
            }
            for (const id of runningToolItemIds) {
                if (!pausedItemIds.has(id)) {
                    return true;
                }
            }
            return false;
        };

        const syncActiveCaptureInterval = (): void => {
            const shouldMonitor = !closing && !closed && !forceStopping && hasActivelyRunningTool();
            if (shouldMonitor) {
                if (commandCaptureInterval === undefined) {
                    commandCaptureInterval = setInterval(() => {
                        if (closing || closed || forceStopping || !hasActivelyRunningTool()) {
                            if (commandCaptureInterval !== undefined) {
                                clearInterval(commandCaptureInterval);
                                commandCaptureInterval = undefined;
                            }
                            return;
                        }
                        lastCommandCaptureAt = Date.now();
                        void rpc.captureDescendants?.({ minIntervalMs: 500 });
                    }, 500);
                    if (typeof commandCaptureInterval.unref === "function") {
                        commandCaptureInterval.unref();
                    }
                }
            } else {
                clearPendingCommandCaptureTimer();
                if (commandCaptureInterval !== undefined) {
                    clearInterval(commandCaptureInterval);
                    commandCaptureInterval = undefined;
                }
            }
        };

        const scheduleCommandDescendantCapture = (immediate: boolean): void => {
            if (closing || closed || forceStopping) return;
            syncActiveCaptureInterval();
            if (!hasActivelyRunningTool()) return;
            const now = Date.now();
            if (immediate) {
                lastCommandCaptureAt = now;
                void rpc.captureDescendants?.();
            } else if (now - lastCommandCaptureAt >= 500) {
                lastCommandCaptureAt = now;
                void rpc.captureDescendants?.({ minIntervalMs: 500 });
            }
            if (immediate) {
                clearPendingCommandCaptureTimer();
                commandCaptureTimer = setTimeout(() => {
                    commandCaptureTimer = undefined;
                    if (!closing && !closed && !forceStopping && hasActivelyRunningTool()) {
                        lastCommandCaptureAt = Date.now();
                        void rpc.captureDescendants?.();
                    }
                }, 150);
                if (typeof commandCaptureTimer.unref === "function") {
                    commandCaptureTimer.unref();
                }
            }
        };

        const resolveTurnStartWaiters = (turnId: string | null): void => {
            if (turnStartWaiters.size === 0) return;
            for (const resolve of [...turnStartWaiters]) {
                turnStartWaiters.delete(resolve);
                resolve(turnId);
            }
        };

        /** A command was requested, but nothing yet says whether Codex runs it. */
        const hasUnansweredCommand = (): boolean =>
            commandTurn !== null && commandTurn.requested && commandTurn.turnId === null;

        /** After a dispatch: whoever waits for a turn to start gives up if none can any more. */
        const settleTurnStartWaiters = (): void => {
            if (activeTurnId === null && !hasUnansweredCommand()) resolveTurnStartWaiters(null);
        };

        const notifyProcessExit = (): void => {
            if (processExitNotified) return;
            processExitNotified = true;
            callbacks.onProcessExit?.();
        };

        const notifyExit = (exitCode: number, error?: string): void => {
            if (exitNotified || closing || !started) return;
            exitNotified = true;
            callbacks.onExit(exitCode, error);
        };

        const emitEvent = (event: SdkStreamEvent): void => {
            if (closing || closed) return;
            callbacks.onEvent(event);
        };

        const ensureTurnStarted = (turnId: string, startedAt?: string): void => {
            if (startedTurnIds.has(turnId)) return;
            startedTurnIds.add(turnId);
            if (latestTotalUsage && !turnBaselineTotalUsage.has(turnId)) {
                turnBaselineTotalUsage.set(turnId, { ...latestTotalUsage });
            }
            if (!completedTurnIds.has(turnId)) {
                activeTurnId = turnId;
            }
            syncActiveCaptureInterval();
            resolveTurnStartWaiters(turnId);
            emitEvent({
                type: "turn.started",
                turnId,
                startedAt: startedAt ?? new Date().toISOString(),
            });
        };

        const createCommandTurn = (
            kind: CodexCommandTurn["kind"],
            typedText: string,
        ): CodexCommandTurn => {
            const started = Promise.withResolvers<undefined>();
            // Nobody may be waiting any more when the session ends.
            started.promise.catch(() => undefined);
            return {
                kind,
                typedText,
                requested: false,
                turnId: null,
                started,
                interruptId: null,
                interruptible: Promise.withResolvers<string | null>(),
                contextSizeReported: false,
                reviewExited: false,
            };
        };

        /** The first evidence of a command's turn: Codex echoes no user message, so show the typed text. */
        const bindCommandTurn = (
            command: CodexCommandTurn,
            turnId: string,
            startedAt?: string,
        ): void => {
            if (command.turnId !== null) return;
            command.turnId = turnId;
            ensureTurnStarted(turnId, startedAt);
            emitEvent({
                type: "item.upsert",
                item: {
                    id: `user-${turnId}`,
                    turnId,
                    createdAt: startedAt ?? new Date().toISOString(),
                    kind: "user_message",
                    text: command.typedText,
                },
            });
            command.started.resolve(undefined);
        };

        const setInterruptId = (command: CodexCommandTurn, id: string): void => {
            command.interruptId = id;
            command.interruptible.resolve(id);
        };

        /** The review `turnId` belongs to, or may belong to while its id is still unknown. */
        const reviewOf = (turnId: string): CodexCommandTurn | null =>
            commandTurn?.kind === "review" &&
            commandTurn.requested &&
            (commandTurn.turnId ?? turnId) === turnId
                ? commandTurn
                : null;

        /** Handles a review's own bookkeeping items; false for the ones the chat shows. */
        const consumeReviewItem = (turnId: string, rawItem: Record<string, unknown>): boolean => {
            const review = reviewOf(turnId);
            if (!review) return false;
            switch (rawItem.type) {
                case "enteredReviewMode":
                    bindCommandTurn(review, turnId);
                    return true;
                case "exitedReviewMode":
                    review.reviewExited = true;
                    return true;
                case "userMessage":
                    // Codex's own review prompt; the typed text is already shown.
                    return true;
                case "agentMessage":
                    return !review.reviewExited;
                default:
                    return false;
            }
        };

        /** Puts an event that names a review's nested turn on the turn the chat knows. */
        const onCommandTurn = (params: Record<string, unknown>): Record<string, unknown> =>
            commandTurn?.turnId && params.turnId === commandTurn.interruptId
                ? { ...params, turnId: commandTurn.turnId }
                : params;

        /** Lets go of everyone waiting for a turn to start, when the session ends first. */
        const releaseTurnWaits = (): void => {
            resolveTurnStartWaiters(null);
            commandTurn?.interruptible.resolve(null);
            wakeSettingsWait?.();
        };

        const failCommandStart = (): void => {
            commandTurn?.started.reject(
                new Error(`Codex stopped before /${commandTurn.kind} started`),
            );
        };

        const cancelAllPendingRequests = (emitResolution: boolean): void => {
            for (const pending of [...pendingByRequestId.values()]) {
                pendingByRequestId.delete(pending.requestId);
                pendingByRpcKey.delete(pending.rpcKey);
                if (emitResolution) {
                    callbacks.onEvent({
                        type: "request.resolved",
                        requestId: pending.requestId,
                        ...(pending.kind !== "user_input" ? { decision: "deny" } : {}),
                    });
                }
            }
        };

        const settleUnfinishedItems = (
            targetTurnId: string | null,
            turnStatus: "completed" | "interrupted" | "failed",
            bypassClosedGuard: boolean,
        ): void => {
            const publish = bypassClosedGuard
                ? (event: SdkStreamEvent) => callbacks.onEvent(event)
                : emitEvent;
            for (const [id, item] of [...activeItemsById.entries()]) {
                if (targetTurnId !== null && item.turnId !== targetTurnId) {
                    continue;
                }
                if (item.kind === "assistant_message" && item.streaming) {
                    const settled: SdkTurnItem = { ...item, streaming: false };
                    activeItemsById.set(id, settled);
                    publish({ type: "item.upsert", item: settled });
                } else if (item.kind === "reasoning" && item.streaming) {
                    const settled: SdkTurnItem = { ...item, streaming: false };
                    activeItemsById.set(id, settled);
                    publish({ type: "item.upsert", item: settled });
                } else if (item.kind === "proposed_plan" && item.streaming) {
                    const settled: SdkTurnItem = { ...item, streaming: false };
                    activeItemsById.set(id, settled);
                    publish({ type: "item.upsert", item: settled });
                } else if (
                    (item.kind === "command_execution" ||
                        item.kind === "file_change" ||
                        item.kind === "file_read" ||
                        item.kind === "file_search" ||
                        item.kind === "tool_call") &&
                    item.status === "running"
                ) {
                    const settled: SdkTurnItem = {
                        ...item,
                        status: turnStatus === "completed" ? "completed" : "failed",
                    };
                    activeItemsById.set(id, settled);
                    publish({ type: "item.upsert", item: settled });
                }
            }
        };

        const evictUserMessageDedup = (targetTurnId: string): void => {
            const evictedCanonicalUserId = userMessageIdByTurn.get(targetTurnId);
            userMessageIdByTurn.delete(targetTurnId);
            turnPrimaryUserRawId.delete(targetTurnId);
            turnPrimaryPromptText.delete(targetTurnId);
            turnPrimaryTypedText.delete(targetTurnId);
            const evictedSteers = pendingSteersByTurn.get(targetTurnId);
            pendingSteersByTurn.delete(targetTurnId);
            if (evictedSteers) {
                for (const steer of evictedSteers) {
                    userAttachmentsById.delete(steer.fallbackId);
                    activeItemsById.delete(steer.fallbackId);
                    itemCreatedAt.delete(steer.fallbackId);
                    if (steer.matchedRawId) {
                        userMessageCodexIdMap.delete(steer.matchedRawId);
                    }
                }
            }
            if (evictedCanonicalUserId) {
                userAttachmentsById.delete(evictedCanonicalUserId);
                // Kept past its turn's eviction while a `turn/start` reply was pending.
                activeItemsById.delete(evictedCanonicalUserId);
                itemCreatedAt.delete(evictedCanonicalUserId);
                for (const [codexId, canonicalId] of [...userMessageCodexIdMap.entries()]) {
                    if (canonicalId === evictedCanonicalUserId) {
                        userMessageCodexIdMap.delete(codexId);
                    }
                }
            }
        };

        const evictTurnCache = (targetTurnId: string | null): void => {
            if (targetTurnId === null) {
                activeItemsById.clear();
                itemCreatedAt.clear();
                fileChangesByItemId.clear();
                reasoningAccumulatedText.clear();
                commandAccumulatedOutput.clear();
                planAccumulatedMarkdown.clear();
                userMessageIdByTurn.clear();
                userMessageCodexIdMap.clear();
                turnPrimaryUserRawId.clear();
                turnPrimaryPromptText.clear();
                turnPrimaryTypedText.clear();
                pendingSteersByTurn.clear();
                userAttachmentsById.clear();
                return;
            }
            // Keep user-message deduplication until an in-flight `turn/start` reply
            // has been processed so a turn that completes before `dispatchTurn()`
            // resumes does not emit a duplicate fallback user_message.
            // The canonical user item stays too: the reply puts the prompt's attachments on it.
            const keptUserId = dispatchingTurn ? userMessageIdByTurn.get(targetTurnId) : undefined;
            if (!dispatchingTurn) {
                evictUserMessageDedup(targetTurnId);
            }
            for (const [id, item] of [...activeItemsById.entries()]) {
                if (item.turnId !== targetTurnId || id === keptUserId) continue;
                activeItemsById.delete(id);
                itemCreatedAt.delete(id);
                fileChangesByItemId.delete(id);
                reasoningAccumulatedText.delete(id);
                commandAccumulatedOutput.delete(id);
                planAccumulatedMarkdown.delete(id);
            }
        };

        const settleUnfinishedItemsAndTurn = (
            turnStatus: "completed" | "interrupted" | "failed",
            errorMessage?: string,
        ): void => {
            settleUnfinishedItems(null, turnStatus, true);
            evictTurnCache(null);

            if (activeTurnId !== null && !completedTurnIds.has(activeTurnId)) {
                const turnId = activeTurnId;
                activeTurnId = null;
                completedTurnIds.add(turnId);
                settleGeneratedImages(turnId, callbacks.onEvent);
                callbacks.onEvent({
                    type: "turn.completed",
                    turnId,
                    status: turnStatus,
                    finishedAt: new Date().toISOString(),
                    ...(errorMessage ? { error: errorMessage } : {}),
                });
            }
        };

        /**
         * Images each tool item has carried, kept apart from `activeItemsById` (which drops an
         * item once it completes) so any re-emit of the id carries them. Insertion-ordered and
         * capped at `MAX_TOOL_IMAGE_ITEMS`; the oldest item is forgotten first.
         */
        const toolImagesByItemId = new Map<
            string,
            { images?: SdkOutputImage[]; htmlRender?: SdkHtmlRender; status: SdkItemStatus }
        >();

        /**
         * Stores a tool call's image blocks synchronously, merged with the images the item
         * already carried, so every re-emit keeps them.
         */
        const saveToolOutputImages = (
            itemId: string,
            blocks: ToolOutputImageBlocks,
            previewId?: string,
        ): SdkOutputImage[] | undefined => {
            const known = toolImagesByItemId.get(itemId)?.images;
            const byIndex = new Map<number, SdkOutputImage>();
            for (const image of known ?? []) byIndex.set(image.index, image);
            blocks.forEach((block, index) => {
                if (byIndex.has(index)) return;
                const saved = ctx.media.saveToolImage(
                    itemId,
                    index,
                    block.base64,
                    block.mimeType,
                    previewId,
                );
                if (saved) byIndex.set(index, saved);
            });
            if (byIndex.size === 0) return undefined;
            const images = [...byIndex.values()].sort((a, b) => a.index - b.index);
            return images;
        };

        const successfulPreviewId = (
            toolName: string,
            output: string | undefined,
            status: SdkItemStatus,
            completed: boolean,
            rawItem: Record<string, unknown>,
        ): string | undefined =>
            completed &&
            status === "completed" &&
            rawItem.error == null &&
            rawItem.success !== false &&
            !(isRecord(rawItem.result) && rawItem.result.isError === true) &&
            isHtmlPreviewToolName(toolName)
                ? asString(readToolMetadata(output)?.previewId)
                : undefined;

        const retainToolMetadata = (
            item: Extract<SdkTurnItem, { kind: "tool_call" }>,
            rawItem: Record<string, unknown>,
        ): void => {
            const htmlRender = resolveToolHtmlRender(ctx.htmlRenders.take, {
                toolName: item.toolName,
                status: item.status,
                isError:
                    item.status === "failed" ||
                    rawItem.error != null ||
                    (isRecord(rawItem.result) && rawItem.result.isError === true) ||
                    rawItem.success === false,
                input: rawItem.arguments,
                output: item.output,
                rawOutput: rawItem.result,
                previous: toolImagesByItemId.get(item.id),
            });
            if (htmlRender) item.htmlRender = htmlRender;
            if (!item.outputImages?.length && !htmlRender && !isHtmlRenderToolName(item.toolName))
                return;
            toolImagesByItemId.set(item.id, {
                images: item.outputImages,
                htmlRender,
                status: item.status,
            });
            for (const oldest of toolImagesByItemId.keys()) {
                if (toolImagesByItemId.size <= MAX_TOOL_IMAGE_ITEMS) break;
                toolImagesByItemId.delete(oldest);
            }
        };

        const generatedImagesByTurn = new Map<string, GeneratedImagesTurn>();

        const generatedImagesTurn = (turnId: string): GeneratedImagesTurn => {
            let state = generatedImagesByTurn.get(turnId);
            if (!state) {
                state = { paths: [], settled: completedTurnIds.has(turnId) };
                generatedImagesByTurn.set(turnId, state);
                for (const oldest of generatedImagesByTurn.keys()) {
                    if (generatedImagesByTurn.size <= MAX_GENERATED_IMAGE_TURNS) break;
                    generatedImagesByTurn.delete(oldest);
                }
            }
            return state;
        };

        const withGeneratedImages = (
            item: SdkAssistantMessageItem,
            paths: string[],
        ): SdkAssistantMessageItem =>
            paths.length > 0 ? { ...item, generatedImages: paths.map((path) => ({ path })) } : item;

        /** Puts the turn's images on its answer or, with no answer after settlement, on one standalone item. */
        const publishGeneratedImages = (
            turnId: string,
            state: GeneratedImagesTurn,
            publish: (event: SdkStreamEvent) => void,
        ): void => {
            if (state.paths.length === 0) return;
            if (state.answer && state.standaloneCreatedAt === undefined) {
                publish({
                    type: "item.upsert",
                    item: withGeneratedImages(state.answer, state.paths),
                });
                return;
            }
            if (!state.settled && state.standaloneCreatedAt === undefined) return;
            state.standaloneCreatedAt ??= new Date().toISOString();
            publish({
                type: "item.upsert",
                item: withGeneratedImages(
                    {
                        id: `${turnId}:generated-images`,
                        turnId,
                        createdAt: state.standaloneCreatedAt,
                        kind: "assistant_message",
                        text: "",
                        streaming: false,
                    },
                    state.paths,
                ),
            });
        };

        /** Before `turn.completed`: a turn with images and no answer gets its standalone item. */
        const settleGeneratedImages = (
            turnId: string,
            publish: (event: SdkStreamEvent) => void,
        ): void => {
            const state = generatedImagesByTurn.get(turnId);
            if (!state) {
                // No answer or image yet: remember the settled turn for late images.
                generatedImagesTurn(turnId).settled = true;
                return;
            }
            if (state.settled) return;
            state.settled = true;
            if (!state.answer) publishGeneratedImages(turnId, state, publish);
        };

        const recordGeneratedImage = (turnId: string, rawItem: Record<string, unknown>): void => {
            const path = generatedImagePath(rawItem);
            if (path === null) return;
            // A settled turn evicted from the cache: new state would overwrite its standalone item.
            if (completedTurnIds.has(turnId) && !generatedImagesByTurn.has(turnId)) return;
            const state = generatedImagesTurn(turnId);
            if (state.paths.includes(path) || state.paths.length >= MEDIA_LIMITS.maxOutputImages) {
                return;
            }
            state.paths.push(path);
            publishGeneratedImages(turnId, state, emitEvent);
        };

        /**
         * A completed answer takes the turn's images; an earlier answer that had them loses them.
         * Only a non-empty answer whose phase is `final_answer` or unknown is eligible: commentary,
         * partial answers and empty messages are emitted plainly.
         */
        const completeAnswer = (item: SdkAssistantMessageItem, phase: unknown): void => {
            const eligible =
                (phase === undefined || phase === null || phase === "final_answer") &&
                item.text.trim().length > 0;
            if (!eligible) {
                emitEvent({ type: "item.upsert", item });
                return;
            }
            const state = generatedImagesTurn(item.turnId);
            const previous = state.answer;
            state.answer = item;
            if (state.paths.length === 0 || state.standaloneCreatedAt !== undefined) {
                emitEvent({ type: "item.upsert", item });
                return;
            }
            if (previous && previous.id !== item.id) {
                emitEvent({ type: "item.upsert", item: previous });
            }
            publishGeneratedImages(item.turnId, state, emitEvent);
        };

        const matchDispatchAttachments = (content: unknown): SdkImageAttachment[] | undefined => {
            if (dispatchAttachmentsByPath.size === 0 || !Array.isArray(content)) return undefined;
            const matched: SdkImageAttachment[] = [];
            for (const entry of content) {
                if (!isRecord(entry) || entry.type !== "localImage") continue;
                const path = asString(entry.path);
                const attachment = path ? dispatchAttachmentsByPath.get(path) : undefined;
                if (attachment) matched.push(attachment);
            }
            return matched.length > 0 ? matched : undefined;
        };

        const mapAndEmitThreadItem = (
            turnId: string,
            rawItem: Record<string, unknown>,
            completed: boolean,
            timestampMs?: number,
        ): void => {
            const rawType = asString(rawItem.type);
            const rawId = asString(rawItem.id) ?? randomUUID();
            const createdAt =
                itemCreatedAt.get(rawId) ??
                (timestampMs !== undefined
                    ? new Date(timestampMs).toISOString()
                    : new Date().toISOString());
            itemCreatedAt.set(rawId, createdAt);

            switch (rawType) {
                case "userMessage": {
                    const echoedText = extractUserMessageText(rawItem.content);
                    if (dispatchSkillTexts && !completedTurnIds.has(turnId)) {
                        turnPrimaryPromptText.set(turnId, dispatchSkillTexts.wire);
                        turnPrimaryTypedText.set(turnId, dispatchSkillTexts.typed);
                    }
                    const existingTurnUserId = userMessageIdByTurn.get(turnId);
                    const turnSteers = pendingSteersByTurn.get(turnId);
                    const echoedClientId =
                        asString(rawItem.clientId) ?? asString(rawItem.clientUserMessageId);

                    let canonicalId = userMessageCodexIdMap.get(rawId);
                    let matchedSteerAttachments: SdkImageAttachment[] | undefined;

                    if (!canonicalId && echoedClientId && turnSteers) {
                        const steer = turnSteers.find((s) => s.steerId === echoedClientId);
                        if (steer) {
                            canonicalId = steer.fallbackId;
                            steer.matchedRawId = rawId;
                            if (steer.attachments.length > 0) {
                                matchedSteerAttachments = steer.attachments;
                            }
                        }
                    }

                    if (!canonicalId && !turnPrimaryUserRawId.has(turnId)) {
                        const hasSyntheticPrimary = existingTurnUserId === `user-${turnId}`;
                        const unmatchedSteer = turnSteers?.find(
                            (s) => s.matchedRawId === undefined,
                        );
                        const primaryText = turnPrimaryPromptText.get(turnId);
                        if (hasSyntheticPrimary && unmatchedSteer !== undefined) {
                            const trimmed = echoedText.trim();
                            const matchesPrimary =
                                primaryText !== undefined && trimmed === primaryText;
                            const matchesSteer = trimmed === unmatchedSteer.text.trim();
                            if (matchesSteer && !matchesPrimary) {
                                canonicalId = unmatchedSteer.fallbackId;
                                unmatchedSteer.matchedRawId = rawId;
                                if (unmatchedSteer.attachments.length > 0) {
                                    matchedSteerAttachments = unmatchedSteer.attachments;
                                }
                            } else if (matchesPrimary && !matchesSteer) {
                                canonicalId = existingTurnUserId ?? rawId;
                                userMessageIdByTurn.set(turnId, canonicalId);
                                turnPrimaryUserRawId.set(turnId, rawId);
                            } else {
                                // Ambiguous echo (e.g. primary and steer share identical or empty
                                // text): keep separate row so steer never steals primary or its images.
                                canonicalId = rawId;
                            }
                        } else {
                            canonicalId = existingTurnUserId ?? rawId;
                            userMessageIdByTurn.set(turnId, canonicalId);
                            turnPrimaryUserRawId.set(turnId, rawId);
                        }
                    }

                    if (!canonicalId) {
                        const unmatchedSteer = turnSteers?.find(
                            (s) => s.matchedRawId === undefined,
                        );
                        if (unmatchedSteer) {
                            canonicalId = unmatchedSteer.fallbackId;
                            unmatchedSteer.matchedRawId = rawId;
                            if (unmatchedSteer.attachments.length > 0) {
                                matchedSteerAttachments = unmatchedSteer.attachments;
                            }
                        } else {
                            canonicalId = rawId;
                        }
                    }

                    userMessageCodexIdMap.set(rawId, canonicalId);
                    const attachments =
                        userAttachmentsById.get(canonicalId) ??
                        matchedSteerAttachments ??
                        matchDispatchAttachments(rawItem.content);
                    if (attachments) userAttachmentsById.set(canonicalId, attachments);
                    const isPrimary = canonicalId === userMessageIdByTurn.get(turnId);
                    const typedText = isPrimary ? turnPrimaryTypedText.get(turnId) : undefined;
                    // Codex repeats a steer once it takes it in.
                    const isSteer = turnSteers?.some((s) => s.fallbackId === canonicalId) === true;
                    const item: SdkTurnItem = {
                        id: canonicalId,
                        turnId,
                        createdAt,
                        kind: "user_message",
                        text: typedText ?? echoedText,
                        ...(attachments ? { attachments } : {}),
                        ...(isSteer ? { steer: "sent" } : {}),
                    };
                    activeItemsById.set(canonicalId, item);
                    emitEvent({ type: "item.upsert", item });
                    return;
                }
                case "agentMessage": {
                    const existing = activeItemsById.get(rawId);
                    const existingText =
                        existing?.kind === "assistant_message" ? existing.text : "";
                    const existingPhase =
                        existing?.kind === "assistant_message" ? existing.phase : undefined;
                    const rawText = asString(rawItem.text) ?? "";
                    const text = rawText.length > 0 ? rawText : existingText;
                    const phase =
                        rawItem.phase === "commentary" || rawItem.phase === "final_answer"
                            ? rawItem.phase
                            : existingPhase;
                    const item: SdkAssistantMessageItem = {
                        id: rawId,
                        turnId,
                        createdAt,
                        kind: "assistant_message",
                        text,
                        streaming: !completed,
                        ...(phase ? { phase } : {}),
                    };
                    if (completed) {
                        activeItemsById.delete(rawId);
                        itemCreatedAt.delete(rawId);
                        completeAnswer(item, rawItem.phase ?? existingPhase);
                    } else {
                        activeItemsById.set(rawId, item);
                        emitEvent({ type: "item.upsert", item });
                    }
                    return;
                }
                case "reasoning": {
                    const extracted = extractReasoningText(rawItem);
                    const accumulated = reasoningAccumulatedText.get(rawId) ?? "";
                    const text = extracted.length > 0 ? extracted : accumulated;
                    const item: SdkTurnItem = {
                        id: rawId,
                        turnId,
                        createdAt,
                        kind: "reasoning",
                        text,
                        streaming: !completed,
                    };
                    if (completed) {
                        activeItemsById.delete(rawId);
                        itemCreatedAt.delete(rawId);
                        reasoningAccumulatedText.delete(rawId);
                    } else {
                        activeItemsById.set(rawId, item);
                    }
                    emitEvent({ type: "item.upsert", item });
                    return;
                }
                case "plan": {
                    const rawText = asString(rawItem.text) ?? "";
                    const accumulated = planAccumulatedMarkdown.get(rawId) ?? "";
                    const markdown = rawText.length > 0 ? rawText : accumulated;
                    const item: SdkTurnItem = {
                        id: rawId,
                        turnId,
                        createdAt,
                        kind: "proposed_plan",
                        markdown,
                        streaming: !completed,
                        status: "proposed",
                    };
                    if (completed) {
                        activeItemsById.delete(rawId);
                        itemCreatedAt.delete(rawId);
                        planAccumulatedMarkdown.delete(rawId);
                    } else {
                        activeItemsById.set(rawId, item);
                    }
                    emitEvent({ type: "item.upsert", item });
                    return;
                }
                case "commandExecution": {
                    const command = asString(rawItem.command) ?? "";
                    const cwd = asString(rawItem.cwd);
                    const status = mapCodexItemStatus(rawItem.status, completed);
                    const aggregatedOutput = asString(rawItem.aggregatedOutput);
                    const accumulated = commandAccumulatedOutput.get(rawId) ?? "";
                    const output = aggregatedOutput !== undefined ? aggregatedOutput : accumulated;
                    const exitCode = rawItem.exitCode === null ? null : asNumber(rawItem.exitCode);
                    const item: SdkTurnItem = {
                        id: rawId,
                        turnId,
                        createdAt,
                        kind: "command_execution",
                        command,
                        ...(cwd ? { cwd } : {}),
                        status,
                        output,
                        ...(exitCode !== undefined ? { exitCode } : {}),
                    };
                    if (completed) {
                        activeItemsById.delete(rawId);
                        itemCreatedAt.delete(rawId);
                        commandAccumulatedOutput.delete(rawId);
                        runningToolItemIds.delete(rawId);
                        syncActiveCaptureInterval();
                    } else {
                        activeItemsById.set(rawId, item);
                        runningToolItemIds.add(rawId);
                        scheduleCommandDescendantCapture(true);
                    }
                    emitEvent({ type: "item.upsert", item });
                    return;
                }
                case "fileChange": {
                    const status = mapCodexItemStatus(rawItem.status, completed);
                    const changes = Array.isArray(rawItem.changes)
                        ? rawItem.changes.filter(isRecord)
                        : [];
                    if (changes.length === 0) {
                        const item: SdkTurnItem = {
                            id: rawId,
                            turnId,
                            createdAt,
                            kind: "file_change",
                            path: "",
                            operation: "edit",
                            status,
                        };
                        if (completed) {
                            activeItemsById.delete(rawId);
                            itemCreatedAt.delete(rawId);
                            fileChangesByItemId.delete(rawId);
                        } else {
                            activeItemsById.set(rawId, item);
                        }
                        emitEvent({ type: "item.upsert", item });
                        return;
                    }
                    const trackedChanges: TrackedFileChange[] = [];
                    for (let idx = 0; idx < changes.length; idx += 1) {
                        const change = changes[idx];
                        const itemId = idx === 0 ? rawId : `${rawId}:${idx}`;
                        const path = asString(change.path) ?? "";
                        const diff = asString(change.diff);
                        const trackedChange = trackFileChange(change);
                        trackedChanges.push(trackedChange);
                        const effectiveOp = trackedChange.operation;
                        const counts =
                            diff !== undefined ? countFileChangeLines(effectiveOp, diff) : null;
                        const item: SdkTurnItem = {
                            id: itemId,
                            turnId,
                            createdAt,
                            kind: "file_change",
                            path,
                            operation: effectiveOp,
                            ...(counts
                                ? { additions: counts.additions, deletions: counts.deletions }
                                : {}),
                            ...(diff !== undefined ? { diff } : {}),
                            status,
                        };
                        if (completed) {
                            activeItemsById.delete(itemId);
                        } else {
                            activeItemsById.set(itemId, item);
                        }
                        emitEvent({ type: "item.upsert", item });
                    }
                    if (completed) {
                        itemCreatedAt.delete(rawId);
                        fileChangesByItemId.delete(rawId);
                    } else if (trackedChanges.length > 0) {
                        fileChangesByItemId.set(rawId, trackedChanges);
                    }
                    return;
                }
                case "mcpToolCall": {
                    const server = asString(rawItem.server) ?? "mcp";
                    const tool = asString(rawItem.tool) ?? "tool";
                    const status = mapCodexItemStatus(rawItem.status, completed);
                    const inputJson =
                        rawItem.arguments !== undefined
                            ? JSON.stringify(rawItem.arguments, null, 2)
                            : undefined;
                    const output = formatMcpToolOutput(rawItem.result, rawItem.error);
                    const outputImages = saveToolOutputImages(
                        rawId,
                        extractToolOutputImageBlocks(rawItem.result),
                        successfulPreviewId(
                            `${server}/${tool}`,
                            output,
                            status,
                            completed,
                            rawItem,
                        ),
                    );
                    const item: SdkTurnItem = {
                        id: rawId,
                        turnId,
                        createdAt,
                        kind: "tool_call",
                        toolName: `${server}/${tool}`,
                        ...(inputJson ? { inputJson } : {}),
                        ...(output !== undefined ? { output } : {}),
                        ...(outputImages ? { outputImages } : {}),
                        status,
                    };
                    retainToolMetadata(item, rawItem);
                    if (completed) {
                        activeItemsById.delete(rawId);
                        itemCreatedAt.delete(rawId);
                        runningToolItemIds.delete(rawId);
                        syncActiveCaptureInterval();
                    } else {
                        activeItemsById.set(rawId, item);
                        runningToolItemIds.add(rawId);
                        scheduleCommandDescendantCapture(true);
                    }
                    emitEvent({ type: "item.upsert", item });
                    return;
                }
                case "dynamicToolCall": {
                    const namespace = asString(rawItem.namespace);
                    const tool = asString(rawItem.tool) ?? "tool";
                    const toolName = namespace ? `${namespace}/${tool}` : tool;
                    const status = mapCodexItemStatus(rawItem.status, completed);
                    const inputJson =
                        rawItem.arguments !== undefined
                            ? JSON.stringify(rawItem.arguments, null, 2)
                            : undefined;
                    const output = formatDynamicToolOutput(rawItem.contentItems);
                    const outputImages = saveToolOutputImages(
                        rawId,
                        dynamicToolImageBlocks(rawItem.contentItems),
                        successfulPreviewId(toolName, output, status, completed, rawItem),
                    );
                    const item: SdkTurnItem = {
                        id: rawId,
                        turnId,
                        createdAt,
                        kind: "tool_call",
                        toolName,
                        ...(inputJson ? { inputJson } : {}),
                        ...(output !== undefined ? { output } : {}),
                        ...(outputImages ? { outputImages } : {}),
                        status,
                    };
                    retainToolMetadata(item, rawItem);
                    if (completed) {
                        activeItemsById.delete(rawId);
                        itemCreatedAt.delete(rawId);
                        runningToolItemIds.delete(rawId);
                        syncActiveCaptureInterval();
                    } else {
                        activeItemsById.set(rawId, item);
                        runningToolItemIds.add(rawId);
                        scheduleCommandDescendantCapture(true);
                    }
                    emitEvent({ type: "item.upsert", item });
                    return;
                }
                case "webSearch": {
                    const query = asString(rawItem.query) ?? "";
                    const item: SdkTurnItem = {
                        id: rawId,
                        turnId,
                        createdAt,
                        kind: "tool_call",
                        toolName: "web_search",
                        ...(query ? { inputSummary: query } : {}),
                        status: completed ? "completed" : "running",
                    };
                    if (completed) {
                        activeItemsById.delete(rawId);
                        itemCreatedAt.delete(rawId);
                    } else {
                        activeItemsById.set(rawId, item);
                    }
                    emitEvent({ type: "item.upsert", item });
                    return;
                }
                case "imageGeneration": {
                    itemCreatedAt.delete(rawId);
                    if (completed) recordGeneratedImage(turnId, rawItem);
                    return;
                }
                case "imageView": {
                    const path = asString(rawItem.path) ?? "";
                    const item: SdkTurnItem = {
                        id: rawId,
                        turnId,
                        createdAt,
                        kind: "file_read",
                        path,
                        status: completed ? "completed" : "running",
                    };
                    if (completed) {
                        activeItemsById.delete(rawId);
                        itemCreatedAt.delete(rawId);
                    } else {
                        activeItemsById.set(rawId, item);
                    }
                    emitEvent({ type: "item.upsert", item });
                    return;
                }
                default:
                    return;
            }
        };

        const assertOpen = (): void => {
            if (closed || closing || forceStopping) {
                throw new SdkDefinitivePreDeliveryError("Codex SDK session is closed");
            }
        };

        /**
         * Puts the chat's current settings on the thread, for commands that take none themselves,
         * and returns the access asked for. Runs inside `setConfigQueue`, so nothing changes
         * meanwhile.
         */
        const applyThreadSettings = async (): Promise<CodexThreadAccess> => {
            assertOpen();
            const approvalPolicy = currentApprovalPolicy ?? threadDefaultApprovalPolicy;
            const access = {
                approvalPolicy,
                approvalsReviewer: codexApprovalsReviewer({
                    approvalPolicy,
                    dangerouslyBypassApprovalsAndSandbox: dangerouslyBypass,
                }),
                sandboxPolicy: resolveTurnSandboxPolicy(),
            };
            let refused = false;
            try {
                await rpc.request(
                    "thread/settings/update",
                    {
                        threadId,
                        ...(currentModel ? { model: currentModel } : {}),
                        ...(currentEffort ? { effort: currentEffort } : {}),
                        ...access,
                    },
                    { timeoutMs: this.initTimeoutMs },
                );
            } catch (err) {
                refused = err instanceof JsonRpcError;
                throw err;
            } finally {
                // Without a refusal, Codex may have applied them even if the request failed.
                if (!refused) {
                    if (currentModel) modelSentOnPriorTurn = true;
                    if (currentEffort) effortSentOnPriorTurn = true;
                }
            }
            return access;
        };

        /** Runs `task` once earlier setting changes are done, and holds later ones until it is. */
        const inConfigQueue = <T>(task: () => Promise<T>): Promise<T> => {
            const run = setConfigQueue.then(task);
            setConfigQueue = run.then(
                () => undefined,
                () => undefined,
            );
            return run;
        };

        /**
         * Codex answers `thread/compact/start` before the turn exists, and names the turn only in
         * `turn/started`. Like `turn/start`, this has no deadline of its own.
         */
        const dispatchCompact = async (typedText: string): Promise<void> => {
            const command = createCommandTurn("compact", typedText);
            commandTurn = command;
            try {
                // Compact uses no tools, so it runs even if the settings didn't go through.
                await inConfigQueue(applyThreadSettings).catch(() => undefined);
                assertOpen();
                command.requested = true;
                await Promise.race([
                    command.started.promise,
                    rpc
                        .request("thread/compact/start", { threadId })
                        .then(() => command.started.promise),
                ]);
            } catch (err) {
                commandTurn = null;
                if (err instanceof JsonRpcError) {
                    throw new SdkDefinitivePreDeliveryError(err.message, { cause: err });
                }
                throw err;
            }
        };

        /**
         * `review/start` takes no settings, so the chat's go to the thread first, and the review is
         * only requested once Codex reports exactly that access. Codex reports nothing when
         * nothing changed. Runs inside `setConfigQueue`, so no setting changes in between.
         */
        const applyAccessAndRequestReview = async (
            command: CodexCommandTurn,
            instructions: string | null,
        ): Promise<{ reply: Promise<void> }> => {
            const deadline = Date.now() + this.initTimeoutMs;
            let access: CodexThreadAccess;
            try {
                access = await applyThreadSettings();
            } catch (err) {
                if (err instanceof SdkDefinitivePreDeliveryError) throw err;
                const reason = err instanceof Error ? err.message : String(err);
                throw new SdkDefinitivePreDeliveryError(
                    `Couldn't apply this chat's settings to the review: ${reason}`,
                    { cause: err },
                );
            }

            while (!codexAccessMatches(access, reportedAccess)) {
                assertOpen();
                const remaining = deadline - Date.now();
                if (remaining <= 0) {
                    throw new SdkDefinitivePreDeliveryError(
                        "Codex didn't confirm this chat's permissions, so the review was not started",
                    );
                }
                await new Promise<void>((resolve) => {
                    const timer = setTimeout(resolve, remaining);
                    wakeSettingsWait = () => {
                        clearTimeout(timer);
                        resolve();
                    };
                });
                wakeSettingsWait = null;
            }
            assertOpen();

            command.requested = true;
            // No timeout here: `dispatchReview` stops waiting, but a late answer still counts.
            const reply = rpc
                .request("review/start", {
                    threadId,
                    target: instructions
                        ? { type: "custom", instructions }
                        : { type: "uncommittedChanges" },
                })
                .then(
                    (response) => {
                        const turn =
                            isRecord(response) && isRecord(response.turn) ? response.turn : {};
                        const turnId = asString(turn.id);
                        if (!turnId) throw new Error("Codex didn't name the review's turn");
                        bindCommandTurn(command, turnId, secondsToIso(turn.startedAt));
                    },
                    (err: unknown) => {
                        if (command.turnId === null) {
                            commandTurn = null;
                            settleTurnStartWaiters();
                        }
                        throw err;
                    },
                );
            // The review's own events, or the deadline, may settle the dispatch before this does.
            reply.catch(() => undefined);
            return { reply };
        };

        const dispatchReview = async (
            typedText: string,
            instructions: string | null,
        ): Promise<void> => {
            const command = createCommandTurn("review", typedText);
            commandTurn = command;
            try {
                const { reply } = await inConfigQueue(() =>
                    applyAccessAndRequestReview(command, instructions),
                );
                await withDeadline(
                    Promise.race([command.started.promise.then(() => undefined), reply]),
                    this.initTimeoutMs,
                    `Codex didn't answer /review: timed out after ${this.initTimeoutMs}ms`,
                );
            } catch (err) {
                // An event of the review already arrived: Codex took it, whatever the reply says.
                if (command.turnId !== null) return;
                if (err instanceof JsonRpcError) {
                    throw new SdkDefinitivePreDeliveryError(err.message, { cause: err });
                }
                // Never requested. After a timeout `command` stays, so a late start is recognised.
                if (err instanceof SdkDefinitivePreDeliveryError) commandTurn = null;
                throw err;
            }
        };

        const dispatchTurn = async (prompt: CodexPendingPrompt): Promise<void> => {
            if (!threadId) {
                throw new Error("Codex thread is not initialized");
            }
            const { text, images } = prompt;
            if (commandTurn && hasUnansweredCommand()) {
                // It may still start, and its events must not be taken for this prompt's.
                throw new SdkDefinitivePreDeliveryError(
                    `Codex hasn't answered the last /${commandTurn.kind} yet`,
                );
            }
            let route = routeCodexPrompt(text, images.length > 0, skills);
            const skillsDeadline = Date.now() + SKILLS_TIMEOUT_MS;
            while (route.kind === "skills-needed") {
                // Joining a lookup that then fails doesn't use up this prompt's own try.
                const joined = skillsLoad !== null;
                const loaded =
                    (await retrySkills(skillsDeadline)) ||
                    (joined && (await retrySkills(skillsDeadline)));
                assertOpen();
                if (loaded) {
                    route = routeCodexPrompt(text, images.length > 0, skills);
                } else if (parseSlashCommand(text, (name) => lastSkillNames.has(name))) {
                    throw new SdkDefinitivePreDeliveryError("Couldn't load Codex skills");
                } else {
                    route = { kind: "turn" };
                }
            }
            if (route.kind === "refused") throw new SdkDefinitivePreDeliveryError(route.message);
            if (route.kind === "compact") return dispatchCompact(text);
            if (route.kind === "review") return dispatchReview(text, route.instructions);
            const skill = route.kind === "skill" ? route.skill : undefined;
            const wireText =
                route.kind === "skill" ? `$${route.skill.name} ${route.args}`.trim() : text;
            const attachments = images.map(promptImageAttachment);
            const sentModel = currentModel;
            const sentEffort = currentEffort;
            const reviewer = effectiveApprovalsReviewer();
            const sandboxPolicy = resolveTurnSandboxPolicy();
            const turnStartParams: Record<string, unknown> = {
                threadId,
                input: buildTurnInput(wireText, images, skill),
                ...(sentModel ? { model: sentModel } : {}),
                ...(sentEffort ? { effort: sentEffort } : {}),
                ...(currentApprovalPolicy ? { approvalPolicy: currentApprovalPolicy } : {}),
                ...(reviewer ? { approvalsReviewer: reviewer } : {}),
                ...(sandboxPolicy ? { sandboxPolicy } : {}),
            };
            if (sentModel) inFlightModelOverrides += 1;
            if (sentEffort) inFlightEffortOverrides += 1;
            dispatchAttachmentsByPath.clear();
            images.forEach((image, index) => {
                dispatchAttachmentsByPath.set(image.file, attachments[index]);
            });
            if (skill) dispatchSkillTexts = { wire: wireText, typed: text };
            let response: unknown;
            try {
                response = await rpc.request("turn/start", turnStartParams);
                if (sentModel) {
                    modelSentOnPriorTurn = true;
                }
                if (sentEffort) {
                    effortSentOnPriorTurn = true;
                }
            } catch (err) {
                if (err instanceof JsonRpcError) {
                    throw new SdkDefinitivePreDeliveryError(err.message, { cause: err });
                }
                throw err;
            } finally {
                dispatchSkillTexts = null;
                dispatchAttachmentsByPath.clear();
                if (sentModel) inFlightModelOverrides = Math.max(0, inFlightModelOverrides - 1);
                if (sentEffort) inFlightEffortOverrides = Math.max(0, inFlightEffortOverrides - 1);
            }
            if (isRecord(response) && isRecord(response.turn)) {
                const returnedTurnId = asString(response.turn.id);
                if (returnedTurnId) {
                    ensureTurnStarted(returnedTurnId, secondsToIso(response.turn.startedAt));
                    if (!userMessageIdByTurn.has(returnedTurnId)) {
                        const fallbackUserId = `user-${returnedTurnId}`;
                        if (!completedTurnIds.has(returnedTurnId)) {
                            userMessageIdByTurn.set(returnedTurnId, fallbackUserId);
                            turnPrimaryPromptText.set(returnedTurnId, wireText.trim());
                            if (skill) turnPrimaryTypedText.set(returnedTurnId, text);
                            if (attachments.length > 0) {
                                userAttachmentsById.set(fallbackUserId, attachments);
                            }
                        }
                        emitEvent({
                            type: "item.upsert",
                            item: {
                                id: fallbackUserId,
                                turnId: returnedTurnId,
                                createdAt: new Date().toISOString(),
                                kind: "user_message",
                                text,
                                ...(attachments.length > 0 ? { attachments } : {}),
                            },
                        });
                    } else {
                        completeUserAttachments(returnedTurnId, attachments);
                        if (completedTurnIds.has(returnedTurnId)) {
                            evictUserMessageDedup(returnedTurnId);
                        }
                    }
                }
            }
            settleTurnStartWaiters();
        };

        /**
         * The native userMessage arrived before the `turn/start` reply, and its image entries
         * may have matched none or only some of the sent paths: the canonical item ends with
         * the dispatched prompt's complete attachment list.
         */
        const completeUserAttachments = (
            turnId: string,
            attachments: SdkImageAttachment[],
        ): void => {
            const userId = userMessageIdByTurn.get(turnId);
            if (attachments.length === 0 || !userId) return;
            const known = userAttachmentsById.get(userId);
            if (
                known?.length === attachments.length &&
                known.every((attachment, index) => attachment.id === attachments[index].id)
            ) {
                return;
            }
            const existing = activeItemsById.get(userId);
            if (existing?.kind !== "user_message") return;
            userAttachmentsById.set(userId, attachments);
            const item: SdkTurnItem = { ...existing, attachments };
            activeItemsById.set(userId, item);
            emitEvent({ type: "item.upsert", item });
        };

        const drainPendingPrompts = async (): Promise<void> => {
            if (drainingQueue || dispatchingTurn) return;
            drainingQueue = true;
            try {
                while (
                    !closing &&
                    !closed &&
                    !forceStopping &&
                    !dispatchingTurn &&
                    activeTurnId === null &&
                    pendingPrompts.length > 0
                ) {
                    const nextPrompt = pendingPrompts.shift();
                    if (nextPrompt === undefined) break;
                    dispatchingTurn = true;
                    try {
                        await dispatchTurn(nextPrompt);
                        if (activeTurnId !== null) break;
                    } catch (err) {
                        const message = err instanceof Error ? err.message : String(err);
                        emitEvent({
                            type: "item.upsert",
                            item: {
                                id: randomUUID(),
                                turnId: activeTurnId ?? "session",
                                createdAt: new Date().toISOString(),
                                kind: "error",
                                message,
                            },
                        });
                        if (pendingPrompts.length === 0) {
                            emitEvent({
                                type: "session.status",
                                status: "error",
                                error: message,
                            });
                        }
                    } finally {
                        dispatchingTurn = false;
                        settleTurnStartWaiters();
                    }
                }
            } finally {
                drainingQueue = false;
            }
        };

        /** This process serves one chat, so any other thread in it is one of its subagents. */
        const isSubagentThread = (params: Record<string, unknown>): boolean => {
            const id = asString(params.threadId);
            return Boolean(threadId && id && id !== threadId);
        };

        /** A file approval names only the item; what it changes comes with the item itself. */
        const noteSubagentFileChange = (method: string, params: Record<string, unknown>): void => {
            if (!isRecord(params.item) || params.item.type !== "fileChange") return;
            const id = asString(params.item.id);
            if (!id) return;
            if (method === "item/completed") fileChangesByItemId.delete(id);
            else if (method === "item/started" && Array.isArray(params.item.changes)) {
                fileChangesByItemId.set(
                    id,
                    params.item.changes.filter(isRecord).map(trackFileChange),
                );
            }
        };

        const handleNotification = (method: string, rawParams: unknown): void => {
            if (closing || closed) return;
            if (!isRecord(rawParams)) return;
            const params = onCommandTurn(rawParams);

            if (isSubagentThread(params)) {
                noteSubagentFileChange(method, params);
                if (method !== "serverRequest/resolved") return;
            }

            switch (method) {
                case "turn/started": {
                    if (!isRecord(params.turn)) return;
                    const turnId = asString(params.turn.id);
                    if (!turnId) return;
                    const startedAt = secondsToIso(params.turn.startedAt);
                    if (commandTurn?.kind === "compact" && !startedTurnIds.has(turnId)) {
                        setInterruptId(commandTurn, turnId);
                        bindCommandTurn(commandTurn, turnId, startedAt);
                        return;
                    }
                    const rootTurnId =
                        asString(params.turn.rootTurnId) ?? commandTurn?.turnId ?? null;
                    const review = reviewOf(rootTurnId ?? turnId);
                    if (review) {
                        setInterruptId(review, turnId);
                        // Without a root id, the reply names the review's turn.
                        if (rootTurnId) bindCommandTurn(review, rootTurnId, startedAt);
                        return;
                    }
                    ensureTurnStarted(turnId, startedAt);
                    return;
                }
                case "turn/completed": {
                    if (!isRecord(params.turn)) return;
                    const turnId = asString(params.turn.id);
                    if (!turnId || completedTurnIds.has(turnId)) return;
                    completedTurnIds.add(turnId);
                    if (activeTurnId === turnId) {
                        activeTurnId = null;
                    }
                    const command = commandTurn?.turnId === turnId ? commandTurn : null;
                    if (command) {
                        commandTurn = null;
                        command.interruptible.resolve(null);
                    }
                    for (const id of [...runningToolItemIds]) {
                        const existing = activeItemsById.get(id);
                        if (!existing || existing.turnId === turnId) {
                            runningToolItemIds.delete(id);
                        }
                    }
                    syncActiveCaptureInterval();
                    const rawStatus = asString(params.turn.status);
                    const status: "completed" | "interrupted" | "failed" =
                        rawStatus === "interrupted"
                            ? "interrupted"
                            : rawStatus === "failed"
                              ? "failed"
                              : "completed";
                    const finishedAt =
                        secondsToIso(params.turn.completedAt) ?? new Date().toISOString();
                    const errInfo = params.turn.error ? formatTurnError(params.turn.error) : null;
                    const turnUsage = turnUsageByTurnId.get(turnId);
                    turnUsageByTurnId.delete(turnId);
                    turnBaselineTotalUsage.delete(turnId);
                    // Settle any items for this turn that were still streaming or running
                    // (e.g. interrupted/failed turn ending without per-item completion notices),
                    // then evict completed turn payloads from the driver's in-memory cache.
                    settleUnfinishedItems(turnId, status, false);
                    evictTurnCache(turnId);
                    settleGeneratedImages(turnId, emitEvent);
                    const compacted = command?.kind === "compact" && status === "completed";
                    if (compacted) {
                        emitEvent({
                            type: "item.upsert",
                            item: {
                                id: `${turnId}:compacted`,
                                turnId,
                                createdAt: finishedAt,
                                kind: "assistant_message",
                                text: "Conversation compacted",
                                streaming: false,
                            },
                        });
                        // The old size is wrong now, and the new one unknown until the next turn.
                        if (!command.contextSizeReported) {
                            latestContextUsage = { ...latestContextUsage, contextTokens: 0 };
                        }
                    }
                    emitEvent({
                        type: "turn.completed",
                        turnId,
                        status,
                        finishedAt,
                        ...(turnUsage ? { usage: turnUsage } : {}),
                        ...(errInfo ? { error: errInfo.message } : {}),
                    });
                    if (latestTotalUsage || compacted) {
                        // Re-emit cumulative thread totals after turn.completed so
                        // SdkSessionManager preserves session totals separately from per-turn usage.
                        emitEvent({
                            type: "session.usage",
                            usage: { ...latestTotalUsage, ...latestContextUsage },
                        });
                    }
                    if (
                        pendingPrompts.length > 0 &&
                        !dispatchingTurn &&
                        !closing &&
                        !closed &&
                        !forceStopping
                    ) {
                        void drainPendingPrompts();
                    }
                    return;
                }
                case "item/started": {
                    const turnId = asString(params.turnId) ?? activeTurnId ?? "turn";
                    if (!isRecord(params.item) || consumeReviewItem(turnId, params.item)) return;
                    mapAndEmitThreadItem(turnId, params.item, false, asNumber(params.startedAtMs));
                    return;
                }
                case "item/completed": {
                    const turnId = asString(params.turnId) ?? activeTurnId ?? "turn";
                    if (!isRecord(params.item) || consumeReviewItem(turnId, params.item)) return;
                    mapAndEmitThreadItem(turnId, params.item, true, asNumber(params.completedAtMs));
                    return;
                }
                case "item/agentMessage/delta": {
                    const turnId = asString(params.turnId) ?? activeTurnId ?? "turn";
                    const itemId = asString(params.itemId);
                    const delta = asString(params.delta);
                    if (!itemId || !delta) return;
                    if (reviewOf(turnId)?.reviewExited === false) return;
                    let existing = activeItemsById.get(itemId);
                    if (!existing) {
                        const createdAt = new Date().toISOString();
                        itemCreatedAt.set(itemId, createdAt);
                        existing = {
                            id: itemId,
                            turnId,
                            createdAt,
                            kind: "assistant_message",
                            text: "",
                            streaming: true,
                        };
                        activeItemsById.set(itemId, existing);
                        emitEvent({ type: "item.upsert", item: existing });
                    }
                    if (existing.kind === "assistant_message") {
                        activeItemsById.set(itemId, { ...existing, text: existing.text + delta });
                    }
                    emitEvent({
                        type: "item.delta",
                        turnId,
                        itemId,
                        field: "text",
                        delta,
                    });
                    return;
                }
                case "item/commandExecution/outputDelta": {
                    const turnId = asString(params.turnId) ?? activeTurnId ?? "turn";
                    const itemId = asString(params.itemId);
                    const delta = asString(params.delta);
                    if (!itemId || !delta) return;
                    commandAccumulatedOutput.set(
                        itemId,
                        (commandAccumulatedOutput.get(itemId) ?? "") + delta,
                    );
                    let existing = activeItemsById.get(itemId);
                    if (!existing) {
                        const createdAt = new Date().toISOString();
                        itemCreatedAt.set(itemId, createdAt);
                        existing = {
                            id: itemId,
                            turnId,
                            createdAt,
                            kind: "command_execution",
                            command: "",
                            status: "running",
                            output: "",
                        };
                        activeItemsById.set(itemId, existing);
                        emitEvent({ type: "item.upsert", item: existing });
                    }
                    if (existing.kind === "command_execution") {
                        activeItemsById.set(itemId, {
                            ...existing,
                            output: existing.output + delta,
                        });
                    }
                    emitEvent({
                        type: "item.delta",
                        turnId,
                        itemId,
                        field: "output",
                        delta,
                    });
                    runningToolItemIds.add(itemId);
                    scheduleCommandDescendantCapture(false);
                    return;
                }
                case "item/reasoning/summaryPartAdded": {
                    const turnId = asString(params.turnId) ?? activeTurnId ?? "turn";
                    const itemId = asString(params.itemId);
                    const summaryIndex = asNumber(params.summaryIndex);
                    if (!itemId || summaryIndex === undefined || summaryIndex <= 0) return;
                    const existingText = reasoningAccumulatedText.get(itemId) ?? "";
                    if (existingText.length > 0 && !existingText.endsWith("\n\n")) {
                        const sep = "\n\n";
                        reasoningAccumulatedText.set(itemId, existingText + sep);
                        const existingItem = activeItemsById.get(itemId);
                        if (existingItem?.kind === "reasoning") {
                            activeItemsById.set(itemId, {
                                ...existingItem,
                                text: existingItem.text + sep,
                            });
                        }
                        emitEvent({
                            type: "item.delta",
                            turnId,
                            itemId,
                            field: "text",
                            delta: sep,
                        });
                    }
                    return;
                }
                case "item/reasoning/summaryTextDelta":
                case "item/reasoning/textDelta": {
                    const turnId = asString(params.turnId) ?? activeTurnId ?? "turn";
                    const itemId = asString(params.itemId);
                    const delta = asString(params.delta);
                    if (!itemId || !delta) return;
                    let existing = activeItemsById.get(itemId);
                    if (!existing) {
                        const createdAt = new Date().toISOString();
                        itemCreatedAt.set(itemId, createdAt);
                        existing = {
                            id: itemId,
                            turnId,
                            createdAt,
                            kind: "reasoning",
                            text: "",
                            streaming: true,
                        };
                        activeItemsById.set(itemId, existing);
                        emitEvent({ type: "item.upsert", item: existing });
                    }
                    reasoningAccumulatedText.set(
                        itemId,
                        (reasoningAccumulatedText.get(itemId) ?? "") + delta,
                    );
                    if (existing.kind === "reasoning") {
                        activeItemsById.set(itemId, { ...existing, text: existing.text + delta });
                    }
                    emitEvent({
                        type: "item.delta",
                        turnId,
                        itemId,
                        field: "text",
                        delta,
                    });
                    return;
                }
                case "item/plan/delta": {
                    const turnId = asString(params.turnId) ?? activeTurnId ?? "turn";
                    const itemId = asString(params.itemId);
                    const delta = asString(params.delta);
                    if (!itemId || !delta) return;
                    let existing = activeItemsById.get(itemId);
                    if (!existing) {
                        const createdAt = new Date().toISOString();
                        itemCreatedAt.set(itemId, createdAt);
                        existing = {
                            id: itemId,
                            turnId,
                            createdAt,
                            kind: "proposed_plan",
                            markdown: "",
                            streaming: true,
                            status: "proposed",
                        };
                        activeItemsById.set(itemId, existing);
                        emitEvent({ type: "item.upsert", item: existing });
                    }
                    planAccumulatedMarkdown.set(
                        itemId,
                        (planAccumulatedMarkdown.get(itemId) ?? "") + delta,
                    );
                    if (existing.kind === "proposed_plan") {
                        activeItemsById.set(itemId, {
                            ...existing,
                            markdown: existing.markdown + delta,
                        });
                    }
                    emitEvent({
                        type: "item.delta",
                        turnId,
                        itemId,
                        field: "markdown",
                        delta,
                    });
                    return;
                }
                case "turn/plan/updated": {
                    const turnId = asString(params.turnId) ?? activeTurnId ?? "turn";
                    if (!Array.isArray(params.plan)) return;
                    const items: SdkTodoEntry[] = [];
                    for (let idx = 0; idx < params.plan.length; idx += 1) {
                        const entry: unknown = params.plan[idx];
                        if (!isRecord(entry)) continue;
                        const text = asString(entry.step);
                        if (!text) continue;
                        const rawStatus = asString(entry.status);
                        const status: SdkTodoEntry["status"] =
                            rawStatus === "inProgress"
                                ? "in_progress"
                                : rawStatus === "completed"
                                  ? "completed"
                                  : "pending";
                        items.push({ id: `step-${idx}`, text, status });
                    }
                    const todoId = `plan-${turnId}`;
                    const createdAt = itemCreatedAt.get(todoId) ?? new Date().toISOString();
                    itemCreatedAt.set(todoId, createdAt);
                    const todoItem: SdkTurnItem = {
                        id: todoId,
                        turnId,
                        createdAt,
                        kind: "todo_list",
                        items,
                    };
                    activeItemsById.set(todoId, todoItem);
                    emitEvent({ type: "item.upsert", item: todoItem });
                    return;
                }
                case "thread/tokenUsage/updated": {
                    if (!isRecord(params.tokenUsage)) return;
                    const turnId = asString(params.turnId) ?? activeTurnId;
                    const totalUsage = mapTokenUsageBreakdown(params.tokenUsage.total);
                    const lastUsage = mapTokenUsageBreakdown(params.tokenUsage.last);
                    if (turnId && totalUsage) {
                        let baseline = turnBaselineTotalUsage.get(turnId);
                        if (!baseline) {
                            baseline =
                                latestTotalUsage !== null
                                    ? { ...latestTotalUsage }
                                    : lastUsage
                                      ? subtractUsage(totalUsage, lastUsage)
                                      : {
                                            inputTokens: 0,
                                            outputTokens: 0,
                                            cacheReadTokens: 0,
                                            cacheWriteTokens: 0,
                                        };
                            turnBaselineTotalUsage.set(turnId, baseline);
                        }
                        turnUsageByTurnId.set(turnId, subtractUsage(totalUsage, baseline));
                    } else if (turnId && lastUsage) {
                        turnUsageByTurnId.set(turnId, lastUsage);
                    }
                    const contextUsage = mapContextUsage(params.tokenUsage);
                    latestContextUsage = { ...latestContextUsage, ...contextUsage };
                    if (commandTurn && commandTurn.turnId === turnId) {
                        commandTurn.contextSizeReported ||=
                            contextUsage.contextTokens !== undefined;
                    }
                    if (totalUsage) {
                        latestTotalUsage = totalUsage;
                        emitEvent({
                            type: "session.usage",
                            usage: { ...totalUsage, ...latestContextUsage },
                        });
                    }
                    return;
                }
                case "error": {
                    if (params.willRetry === true) return;
                    const turnId = asString(params.turnId) ?? activeTurnId ?? "session";
                    const formatted = formatTurnError(params.error);
                    emitEvent({
                        type: "item.upsert",
                        item: {
                            id: randomUUID(),
                            turnId,
                            createdAt: new Date().toISOString(),
                            kind: "error",
                            message: formatted.message,
                            ...(formatted.code ? { code: formatted.code } : {}),
                        },
                    });
                    if (activeTurnId === null) {
                        emitEvent({
                            type: "session.status",
                            status: "error",
                            error: formatted.message,
                        });
                    }
                    return;
                }
                case "thread/settings/updated": {
                    if (!isRecord(params.threadSettings)) return;
                    const { approvalPolicy, approvalsReviewer, sandboxPolicy } =
                        params.threadSettings;
                    reportedAccess = { approvalPolicy, approvalsReviewer, sandboxPolicy };
                    wakeSettingsWait?.();
                    return;
                }
                case "skills/changed": {
                    skillsRevision += 1;
                    skills = null;
                    return;
                }
                case "serverRequest/resolved": {
                    const reqId = params.requestId;
                    if (typeof reqId !== "string" && typeof reqId !== "number") return;
                    const key = rpcIdKey(reqId);
                    const pending = pendingByRpcKey.get(key);
                    if (!pending) return;
                    pendingByRpcKey.delete(key);
                    pendingByRequestId.delete(pending.requestId);
                    syncActiveCaptureInterval();
                    emitEvent({
                        type: "request.resolved",
                        requestId: pending.requestId,
                    });
                    return;
                }
                default:
                    return;
            }
        };

        // Always mint a fresh UUID per approval so a delayed response from before
        // session resume can never collide with a reused connection-local RPC ID.
        const allocateRequestId = (): string => randomUUID();

        const handleServerRequest = (
            req: JsonRpcServerRequest,
            responder: JsonRpcServerRequestResponder,
        ): void => {
            if (closing || closed) return;
            const params = isRecord(req.params) ? onCommandTurn(req.params) : {};
            const isSubagent = isSubagentThread(params);
            const origin = isSubagent ? ["Requested by a subagent"] : [];

            const key = rpcIdKey(req.id);
            // The chat doesn't know a subagent's turns.
            const turnId = (isSubagent ? null : asString(params.turnId)) ?? activeTurnId ?? "turn";
            const createdAt =
                asNumber(params.startedAtMs) !== undefined
                    ? new Date(asNumber(params.startedAtMs) as number).toISOString()
                    : new Date().toISOString();

            switch (req.method) {
                case "item/commandExecution/requestApproval": {
                    const requestId = allocateRequestId();
                    const approvalKind = asString(params.kind);
                    const command = asString(params.command)?.trim() || undefined;
                    const cwd = asString(params.cwd)?.trim() || undefined;
                    const reason = asString(params.reason)?.trim() || undefined;

                    let scopeDisplayable = true;
                    const detailParts: string[] = [...origin];
                    if (reason) detailParts.push(reason);
                    if (cwd) detailParts.push(`Working directory: ${cwd}`);

                    let hasNetworkScope = false;
                    if (
                        params.networkApprovalContext !== undefined &&
                        params.networkApprovalContext !== null
                    ) {
                        const formattedNet = formatNetworkApprovalContext(
                            params.networkApprovalContext,
                        );
                        if (formattedNet) {
                            hasNetworkScope = true;
                            detailParts.push(formattedNet);
                        } else {
                            scopeDisplayable = false;
                        }
                    }

                    let hasAdditionalPerms = false;
                    if (
                        params.additionalPermissions !== undefined &&
                        params.additionalPermissions !== null
                    ) {
                        const permScope = formatPermissionGrantScope(params.additionalPermissions);
                        if (permScope.displayable) {
                            hasAdditionalPerms = true;
                            detailParts.push("Additional permissions:", ...permScope.summaryLines);
                        } else {
                            scopeDisplayable = false;
                        }
                    }

                    if (!command && !hasNetworkScope && !hasAdditionalPerms) {
                        scopeDisplayable = false;
                    }

                    const options: SdkApprovalDecision[] = scopeDisplayable
                        ? parseCommandAvailableDecisions(params.availableDecisions, approvalKind)
                        : ["deny"];

                    if (!scopeDisplayable) {
                        detailParts.push(
                            "Requested command approval scope could not be displayed; only deny is available.",
                        );
                    }

                    const detail = detailParts.length > 0 ? detailParts.join("\n") : undefined;
                    const title =
                        approvalKind === "writeStdin"
                            ? "Send input to running command"
                            : command
                              ? "Run command"
                              : hasNetworkScope
                                ? "Approve network access"
                                : "Approve command execution";

                    const entry: PendingCodexRequest = {
                        kind: "command_approval",
                        requestId,
                        rpcKey: key,
                        ...(asString(params.itemId) ? { itemId: asString(params.itemId) } : {}),
                        responder,
                        allowedOptions: options,
                    };
                    pendingByRequestId.set(requestId, entry);
                    pendingByRpcKey.set(key, entry);
                    syncActiveCaptureInterval();

                    const request: SdkPendingApprovalRequest = {
                        requestId,
                        sessionId: ctx.sessionId,
                        turnId,
                        kind: "approval",
                        requestKind: "command",
                        title,
                        ...(detail ? { detail } : {}),
                        ...(command ? { command } : {}),
                        createdAt,
                        options,
                    };
                    emitEvent({ type: "request.opened", request });
                    return;
                }
                case "item/fileChange/requestApproval": {
                    const requestId = allocateRequestId();
                    const itemId = asString(params.itemId);
                    const reason = asString(params.reason)?.trim() || undefined;
                    const grantRoot = asString(params.grantRoot)?.trim() || undefined;
                    const affectedFiles = itemId ? (fileChangesByItemId.get(itemId) ?? []) : [];
                    const allFilesValid = affectedFiles.every((f) => f.valid);
                    const hasScope =
                        (affectedFiles.length > 0 && allFilesValid) ||
                        (Boolean(grantRoot) && allFilesValid);

                    const options: SdkApprovalDecision[] = hasScope
                        ? ["allow_once", "allow_session", "deny"]
                        : ["deny"];

                    const detailParts: string[] = [...origin];
                    if (reason) detailParts.push(reason);
                    if (grantRoot) detailParts.push(`Grant root: ${grantRoot}`);
                    const displayableFiles = affectedFiles.filter((f) => f.valid);
                    if (displayableFiles.length > 0) {
                        detailParts.push(
                            "Files:",
                            ...displayableFiles.map((f) =>
                                f.operation === "rename" && f.movePath
                                    ? `- rename ${f.path} -> ${f.movePath}`
                                    : `- ${f.operation} ${f.path}`,
                            ),
                        );
                    }
                    if (!hasScope) {
                        detailParts.push(
                            "Affected files could not be fully displayed; only deny is available.",
                        );
                    }
                    const detail = detailParts.join("\n");
                    const filePath =
                        grantRoot ??
                        (displayableFiles.length === 1 && displayableFiles[0].operation !== "rename"
                            ? displayableFiles[0].path
                            : undefined);

                    const entry: PendingCodexRequest = {
                        kind: "file_change_approval",
                        requestId,
                        rpcKey: key,
                        ...(itemId ? { itemId } : {}),
                        responder,
                        allowedOptions: options,
                    };
                    pendingByRequestId.set(requestId, entry);
                    pendingByRpcKey.set(key, entry);
                    syncActiveCaptureInterval();

                    const request: SdkPendingApprovalRequest = {
                        requestId,
                        sessionId: ctx.sessionId,
                        turnId,
                        kind: "approval",
                        // A root allows writes under it for the rest of the session, not this change alone.
                        requestKind: grantRoot ? "permission" : "file_change",
                        title: "Approve file changes",
                        detail,
                        ...(filePath ? { filePath } : {}),
                        createdAt,
                        options,
                    };
                    emitEvent({ type: "request.opened", request });
                    return;
                }
                case "item/permissions/requestApproval": {
                    const requestId = allocateRequestId();
                    const reason = asString(params.reason)?.trim();
                    const scope = formatPermissionGrantScope(params.permissions);
                    const options: SdkApprovalDecision[] = scope.displayable
                        ? ["allow_once", "allow_session", "deny"]
                        : ["deny"];
                    const detailParts: string[] = [...origin];
                    if (reason) detailParts.push(reason);
                    if (scope.displayable) {
                        detailParts.push(...scope.summaryLines);
                    } else {
                        detailParts.push(
                            "Requested permission scope could not be displayed; only deny is available.",
                        );
                    }
                    const detail = detailParts.join("\n");

                    const entry: PendingCodexRequest = {
                        kind: "permissions_approval",
                        requestId,
                        rpcKey: key,
                        ...(asString(params.itemId) ? { itemId: asString(params.itemId) } : {}),
                        responder,
                        allowedOptions: options,
                        requestedPermissions: params.permissions,
                    };
                    pendingByRequestId.set(requestId, entry);
                    pendingByRpcKey.set(key, entry);
                    syncActiveCaptureInterval();

                    const request: SdkPendingApprovalRequest = {
                        requestId,
                        sessionId: ctx.sessionId,
                        turnId,
                        kind: "approval",
                        requestKind: "permission",
                        title: "Grant additional permissions",
                        detail,
                        ...(scope.singlePath ? { filePath: scope.singlePath } : {}),
                        createdAt,
                        options,
                    };
                    emitEvent({ type: "request.opened", request });
                    return;
                }
                case "mcpServer/elicitation/request": {
                    const meta = isRecord(params._meta) ? params._meta : {};
                    if (
                        params.serverName === HTML_RENDER_MCP_SERVER &&
                        meta.codex_approval_kind === "mcp_tool_call" &&
                        typeof meta.tool_name === "string" &&
                        isOwnToolName(meta.tool_name)
                    ) {
                        void responder
                            .respond(acceptOwnToolElicitation(params))
                            .catch(() => undefined);
                    } else
                        void responder
                            .reject(-32601, `Unsupported server request: ${req.method}`)
                            .catch(() => undefined);
                    return;
                }
                case "item/tool/requestUserInput": {
                    const requestId = allocateRequestId();
                    const { questions, questionIds, secretQuestionIds } = parseUserInputQuestions(
                        params.questions,
                    );

                    const entry: PendingCodexRequest = {
                        kind: "user_input",
                        requestId,
                        rpcKey: key,
                        ...(asString(params.itemId) ? { itemId: asString(params.itemId) } : {}),
                        responder,
                        questionIds,
                        secretQuestionIds,
                    };
                    pendingByRequestId.set(requestId, entry);
                    pendingByRpcKey.set(key, entry);
                    syncActiveCaptureInterval();

                    const request: SdkPendingUserInputRequest = {
                        requestId,
                        sessionId: ctx.sessionId,
                        turnId,
                        kind: "user_input",
                        createdAt,
                        questions,
                    };
                    emitEvent({ type: "request.opened", request });
                    return;
                }
                default: {
                    void responder
                        .reject(-32601, `Unsupported server request: ${req.method}`)
                        .catch(() => undefined);
                    return;
                }
            }
        };

        const rpc = this.createRpcClient({
            argv: [codexBin, "app-server", "-c", "thread_unload_delay_secs=0"],
            cwd: ctx.cwd,
            env: buildCodexEnv(this.baseEnv(), shellPath, ctx),
            includeJsonRpcHeader: false,
            stopProcessTree: this.stopProcessTree,
            onNotification: handleNotification,
            onServerRequest: handleServerRequest,
            onProcessExit: (code) => {
                clearCommandCaptureTimers();
                lastProcessExitCode = code;
                notifyProcessExit();
            },
            onExit: (info) => {
                clearCommandCaptureTimers();
                this.activeClients.delete(rpc);
                releaseTurnWaits();
                failCommandStart();
                if (closing || !started || exitNotified) return;
                closed = true;
                pendingPrompts.length = 0;
                cancelAllPendingRequests(true);
                settleUnfinishedItemsAndTurn(
                    info.exitCode === 0 && !info.error ? "completed" : "failed",
                    info.error,
                );
                notifyExit(info.exitCode, info.error);
            },
        });

        this.activeClients.add(rpc);
        if (rpc.pid > 0) {
            callbacks.onChildPid?.(rpc.pid, rpc.startedAt);
        }

        const reqOpts: JsonRpcRequestOptions = {
            timeoutMs: ctx.startTimeoutMs ?? this.initTimeoutMs,
            signal: ctx.signal,
        };

        try {
            await rpc.request(
                "initialize",
                {
                    clientInfo: {
                        name: "taskflow",
                        version: this.clientVersion,
                    },
                    capabilities: {
                        experimentalApi: true,
                        requiredHumanApproval: true,
                    },
                },
                reqOpts,
            );
            await rpc.notify("initialized");

            const reviewer = effectiveApprovalsReviewer();

            const scopedApiToken = ctx.env.TASKFLOW_API_TOKEN?.trim() || undefined;
            // Preserve TASKFLOW_API_TOKEN inside Codex tool shells without disabling
            // Codex's default `*KEY*`/`*SECRET*`/`*TOKEN*` filtering for unrelated secrets.
            const threadConfigOverrides: Record<string, unknown> = {
                ...(scopedApiToken
                    ? { "shell_environment_policy.set.TASKFLOW_API_TOKEN": scopedApiToken }
                    : {}),
                [`mcp_servers.${HTML_RENDER_MCP_SERVER}.url`]: ctx.mcp.url,
                [`mcp_servers.${HTML_RENDER_MCP_SERVER}.http_headers`]: {
                    Authorization: ctx.mcp.authorization,
                },
                [`mcp_servers.${HTML_RENDER_MCP_SERVER}.tool_timeout_sec`]:
                    MCP_CALL_LIMIT_MS / 1000,
                ...(ctx.autoCompactTokens !== undefined
                    ? { [CODEX_AUTO_COMPACT_CONFIG_KEY]: ctx.autoCompactTokens }
                    : {}),
            };

            const startFreshThread = async (): Promise<void> => {
                const startParams: Record<string, unknown> = {
                    cwd: ctx.cwd,
                    ...(currentModel ? { model: currentModel } : {}),
                    ...(currentSandbox ? { sandbox: currentSandbox } : {}),
                    ...(currentApprovalPolicy ? { approvalPolicy: currentApprovalPolicy } : {}),
                    ...(reviewer ? { approvalsReviewer: reviewer } : {}),
                    ...(ctx.systemPrompt ? { developerInstructions: ctx.systemPrompt } : {}),
                    ...(threadConfigOverrides ? { config: threadConfigOverrides } : {}),
                };
                const startResult = await rpc.request("thread/start", startParams, reqOpts);
                captureThreadDefaults(startResult);
                const resolvedId = extractThreadId(startResult);
                if (!resolvedId) {
                    throw new Error("Codex app-server thread/start did not return a thread id");
                }
                threadId = resolvedId;
                callbacks.onNativeSessionId(resolvedId);
            };

            if (ctx.resumeNativeSessionId) {
                const resumeParams: Record<string, unknown> = {
                    threadId: ctx.resumeNativeSessionId,
                    cwd: ctx.cwd,
                    excludeTurns: true,
                    ...(currentModel ? { model: currentModel } : {}),
                    ...(currentSandbox ? { sandbox: currentSandbox } : {}),
                    ...(currentApprovalPolicy ? { approvalPolicy: currentApprovalPolicy } : {}),
                    ...(reviewer ? { approvalsReviewer: reviewer } : {}),
                    ...(ctx.systemPrompt ? { developerInstructions: ctx.systemPrompt } : {}),
                    ...(threadConfigOverrides ? { config: threadConfigOverrides } : {}),
                };
                let resumeResult: unknown;
                let recoveredUnused = false;
                try {
                    resumeResult = await rpc.request("thread/resume", resumeParams, reqOpts);
                } catch (resumeErr) {
                    if (ctx.signal?.aborted) {
                        throw resumeErr;
                    }
                    if (isArchivedThreadError(resumeErr)) {
                        await rpc.request(
                            "thread/unarchive",
                            { threadId: ctx.resumeNativeSessionId },
                            reqOpts,
                        );
                        resumeResult = await rpc.request("thread/resume", resumeParams, reqOpts);
                    } else if (
                        ctx.resumeHasPriorTurns === false &&
                        isMissingRolloutError(resumeErr)
                    ) {
                        // Codex defers creating a thread rollout on disk until the first turn.
                        // When Taskflow confirms no prior turns existed, recover by starting a fresh thread.
                        await startFreshThread();
                        recoveredUnused = true;
                    } else {
                        throw resumeErr;
                    }
                }
                if (!recoveredUnused) {
                    captureThreadDefaults(resumeResult);
                    const resolvedId = extractThreadId(resumeResult) ?? ctx.resumeNativeSessionId;
                    threadId = resolvedId;
                    if (resolvedId !== ctx.resumeNativeSessionId) {
                        callbacks.onNativeSessionId(resolvedId);
                    }
                }
            } else {
                await startFreshThread();
            }

            if (ctx.signal?.aborted) {
                throw new Error("Codex SDK startup was aborted");
            }
            void rpc.captureDescendants?.();
        } catch (error) {
            clearCommandCaptureTimers();
            closing = true;
            closed = true;
            pendingPrompts.length = 0;
            cancelAllPendingRequests(false);
            try {
                await rpc.close({ force: true });
                this.activeClients.delete(rpc);
            } catch (stopError) {
                const stopMessage =
                    stopError instanceof Error ? stopError.message : String(stopError);
                const teardownErr = new Error(stopMessage, { cause: error }) as Error & {
                    retryTeardown?: () => Promise<void>;
                    waitForPendingSignals?: () => Promise<void>;
                    hasPendingSignals?: () => boolean;
                };
                teardownErr.name = "SdkStartupTeardownError";
                teardownErr.waitForPendingSignals = () => rpc.waitForPendingSignals();
                teardownErr.hasPendingSignals = () => rpc.hasPendingSignals();
                teardownErr.retryTeardown = async () => {
                    await rpc.close({ force: true });
                    this.activeClients.delete(rpc);
                };
                throw teardownErr;
            }
            const baseMessage = error instanceof Error ? error.message : String(error);
            const stderr = rpc.stderrTail.trim();
            const finalMessage =
                stderr.length > 0 && !baseMessage.includes(stderr)
                    ? `${baseMessage}\n${stderr}`
                    : baseMessage;
            throw new Error(finalMessage, { cause: error });
        }

        started = true;

        const effectiveStartupModel = currentModel ?? threadDefaultModel;
        const effectiveStartupEffort = currentEffort ?? threadDefaultEffort;
        const effectiveStartupApproval = currentApprovalPolicy ?? threadDefaultApprovalPolicy;
        const effectiveStartupSandbox = currentSandbox ?? threadDefaultSandbox;

        const initialConfig: SdkSessionConfig = {
            ...(effectiveStartupModel !== undefined
                ? { model: effectiveStartupModel }
                : ctx.resumeNativeSessionId
                  ? { model: "" }
                  : {}),
            ...(effectiveStartupEffort !== undefined
                ? { effort: effectiveStartupEffort }
                : ctx.resumeNativeSessionId
                  ? { effort: "" }
                  : {}),
            ...(effectiveStartupApproval !== undefined
                ? { approvalPolicy: effectiveStartupApproval }
                : ctx.resumeNativeSessionId
                  ? { approvalPolicy: "" }
                  : {}),
            ...(effectiveStartupSandbox !== undefined
                ? { sandbox: effectiveStartupSandbox }
                : ctx.resumeNativeSessionId
                  ? { sandbox: "" }
                  : {}),
        };
        if (Object.keys(initialConfig).length > 0) {
            callbacks.onEvent({
                type: "session.config",
                config: initialConfig,
            });
        }

        // In the background: a slow lookup must not hold up the session.
        void loadSkills().catch(() => undefined);

        let closePromise: Promise<void> | null = null;

        const handle: SdkDriverHandle = {
            managesProcessTree: true,

            imageInput: true,

            activeSteering: true,

            steeringPaused: () =>
                commandTurn !== null && (commandTurn.turnId !== null || dispatchingTurn),

            listCommands: async () => {
                const deadline = Date.now() + SKILLS_TIMEOUT_MS;
                while (skills === null && (await retrySkills(deadline)));
                return buildCodexCommands(skills ?? []);
            },

            validatePrompt: (text: string, images: SdkPromptImage[] = []): void => {
                const route = routeCodexPrompt(text, images.length > 0, skills);
                if (route.kind === "refused") {
                    throw new SdkDefinitivePreDeliveryError(route.message);
                }
            },

            sendPrompt: async (text: string, images: SdkPromptImage[] = []): Promise<void> => {
                if (closed || closing || forceStopping) {
                    throw new SdkDefinitivePreDeliveryError("Codex SDK session is closed");
                }
                const prompt: CodexPendingPrompt = { text, images };
                if (activeTurnId !== null || dispatchingTurn || pendingPrompts.length > 0) {
                    pendingPrompts.push(prompt);
                    if (activeTurnId === null && !dispatchingTurn) {
                        void drainPendingPrompts();
                    }
                    return;
                }
                dispatchingTurn = true;
                try {
                    await dispatchTurn(prompt);
                } finally {
                    dispatchingTurn = false;
                    settleTurnStartWaiters();
                    if (
                        activeTurnId === null &&
                        pendingPrompts.length > 0 &&
                        !closed &&
                        !closing &&
                        !forceStopping
                    ) {
                        void drainPendingPrompts();
                    }
                }
            },

            steerPrompt: async (text: string, images: SdkPromptImage[] = []): Promise<void> => {
                if (closed || closing || forceStopping || !threadId) {
                    throw new SdkDefinitivePreDeliveryError("Codex SDK session is closed");
                }
                const targetTurnId = activeTurnId;
                if (targetTurnId === null || dispatchingTurn) {
                    throw new SdkDefinitivePreDeliveryError("No active turn to steer");
                }
                const steerId = randomUUID();
                const fallbackId = `steer-${steerId}`;
                const attachments = images.map(promptImageAttachment);
                const steerEntry: {
                    steerId: string;
                    fallbackId: string;
                    text: string;
                    attachments: SdkImageAttachment[];
                    matchedRawId?: string;
                } = {
                    steerId,
                    fallbackId,
                    text,
                    attachments,
                };
                let turnSteers = pendingSteersByTurn.get(targetTurnId);
                if (!turnSteers) {
                    turnSteers = [];
                    pendingSteersByTurn.set(targetTurnId, turnSteers);
                }
                turnSteers.push(steerEntry);

                try {
                    await rpc.request(
                        "turn/steer",
                        {
                            threadId,
                            expectedTurnId: targetTurnId,
                            clientUserMessageId: steerId,
                            input: buildTurnInput(text, images),
                        },
                        { timeoutMs: 30_000 },
                    );
                } catch (err) {
                    const idx = turnSteers.indexOf(steerEntry);
                    if (idx >= 0) turnSteers.splice(idx, 1);
                    if (err instanceof JsonRpcError) {
                        if (
                            err.code === -32601 ||
                            (err.code === -32600 &&
                                /turn\/steer|unknown method|unsupported|not found/i.test(
                                    err.message,
                                ))
                        ) {
                            throw new SdkSteerUnsupportedError(
                                "This Codex version does not support mid-turn steering",
                                { cause: err },
                            );
                        }
                        throw new SdkDefinitivePreDeliveryError(err.message, { cause: err });
                    }
                    throw err;
                }

                if (steerEntry.matchedRawId === undefined) {
                    const createdAt = new Date().toISOString();
                    const alreadyCompleted = completedTurnIds.has(targetTurnId);
                    const item: SdkTurnItem = {
                        id: fallbackId,
                        turnId: targetTurnId,
                        createdAt,
                        kind: "user_message",
                        text,
                        ...(attachments.length > 0 ? { attachments } : {}),
                        // The turn may have ended while Codex answered.
                        steer: alreadyCompleted ? "unread" : "waiting",
                    };
                    if (!alreadyCompleted) {
                        itemCreatedAt.set(fallbackId, createdAt);
                        if (attachments.length > 0) {
                            userAttachmentsById.set(fallbackId, attachments);
                        }
                        activeItemsById.set(fallbackId, item);
                    }
                    emitEvent({ type: "item.upsert", item });
                }
            },

            interrupt: async (opts?: { force?: boolean }): Promise<void> => {
                pendingPrompts.length = 0;
                if (opts?.force) {
                    clearCommandCaptureTimers();
                    forceStopping = true;
                    releaseTurnWaits();
                    failCommandStart();
                    try {
                        await rpc.close({ force: true });
                        this.activeClients.delete(rpc);
                    } catch (err) {
                        forceStopping = false;
                        throw err;
                    }
                    closed = true;
                    forceStopping = false;
                    notifyProcessExit();
                    cancelAllPendingRequests(true);
                    settleUnfinishedItemsAndTurn("interrupted");
                    notifyExit(lastProcessExitCode ?? 0);
                    return;
                }

                if (closed || closing || forceStopping || !threadId) {
                    return;
                }

                const deadline = Date.now() + this.interruptTimeoutMs;
                let targetTurnId = activeTurnId;

                /** Waits for an id Codex hasn't sent yet, up to the interrupt's deadline. */
                const beforeDeadline = (id: Promise<string | null>) =>
                    withDeadline(
                        id,
                        deadline - Date.now(),
                        `Codex interrupt timed out after ${this.interruptTimeoutMs}ms while turn was starting`,
                    );

                if (targetTurnId === null && (dispatchingTurn || hasUnansweredCommand())) {
                    const turnStart = Promise.withResolvers<string | null>();
                    turnStartWaiters.add(turnStart.resolve);
                    try {
                        targetTurnId = await beforeDeadline(turnStart.promise);
                    } finally {
                        turnStartWaiters.delete(turnStart.resolve);
                    }
                }

                if (closed || closing || forceStopping || !targetTurnId) {
                    return;
                }
                if (completedTurnIds.has(targetTurnId)) {
                    return;
                }

                let interruptId = targetTurnId;
                if (commandTurn?.turnId === targetTurnId) {
                    const nestedId =
                        commandTurn.interruptId ??
                        (await beforeDeadline(commandTurn.interruptible.promise));
                    if (closed || closing || forceStopping) return;
                    if (!nestedId || activeTurnId !== targetTurnId) return;
                    interruptId = nestedId;
                }

                const remainingMs = deadline - Date.now();
                if (remainingMs <= 0) {
                    throw new Error(`Codex interrupt timed out after ${this.interruptTimeoutMs}ms`);
                }

                await rpc.request(
                    "turn/interrupt",
                    { threadId, turnId: interruptId },
                    { timeoutMs: remainingMs },
                );
            },

            respondRequest: async (
                payload: Omit<SdkSessionRespondRequestPayload, "sessionId">,
            ): Promise<void> => {
                if (closed || closing || forceStopping) {
                    throw new Error("Codex SDK session is closed");
                }
                const pending = pendingByRequestId.get(payload.requestId);
                if (!pending) {
                    throw new Error(`Pending Codex request not found: ${payload.requestId}`);
                }

                if (pending.kind === "user_input") {
                    const encoded = encodeCodexUserInputResponse(
                        payload.answers,
                        pending.questionIds,
                    );
                    // Claim before awaiting write so concurrent responders cannot race.
                    pendingByRequestId.delete(pending.requestId);
                    pendingByRpcKey.delete(pending.rpcKey);
                    try {
                        await pending.responder.respond(encoded);
                    } catch (err) {
                        if (!pending.responder.settled && !closed && !closing) {
                            pendingByRequestId.set(pending.requestId, pending);
                            pendingByRpcKey.set(pending.rpcKey, pending);
                        } else {
                            callbacks.onEvent({
                                type: "request.resolved",
                                requestId: pending.requestId,
                            });
                        }
                        throw err;
                    }

                    let safeAnswers: Record<string, string | string[]> | undefined;
                    if (payload.answers) {
                        const filtered: Record<string, string | string[]> = {};
                        for (const [qId, value] of Object.entries(payload.answers)) {
                            if (!pending.secretQuestionIds.has(qId)) {
                                filtered[qId] = value;
                            }
                        }
                        if (Object.keys(filtered).length > 0) {
                            safeAnswers = filtered;
                        }
                    }

                    emitEvent({
                        type: "request.resolved",
                        requestId: pending.requestId,
                        ...(safeAnswers ? { answers: safeAnswers } : {}),
                    });
                    syncActiveCaptureInterval();
                    return;
                }

                if (!payload.decision || !pending.allowedOptions.includes(payload.decision)) {
                    throw new Error(
                        `Invalid decision "${String(payload.decision)}" for Codex request ${payload.requestId}`,
                    );
                }

                let encoded: unknown;
                switch (pending.kind) {
                    case "command_approval":
                        encoded = encodeCodexCommandApprovalResponse(payload.decision);
                        break;
                    case "file_change_approval":
                        encoded = encodeCodexFileChangeApprovalResponse(payload.decision);
                        break;
                    case "permissions_approval":
                        encoded = encodeCodexPermissionsApprovalResponse(
                            payload.decision,
                            pending.requestedPermissions,
                        );
                        break;
                }

                // Claim before awaiting write so concurrent responders cannot race.
                pendingByRequestId.delete(pending.requestId);
                pendingByRpcKey.delete(pending.rpcKey);
                try {
                    await pending.responder.respond(encoded);
                } catch (err) {
                    if (!pending.responder.settled && !closed && !closing) {
                        pendingByRequestId.set(pending.requestId, pending);
                        pendingByRpcKey.set(pending.rpcKey, pending);
                    } else {
                        callbacks.onEvent({
                            type: "request.resolved",
                            requestId: pending.requestId,
                            decision: "deny",
                        });
                    }
                    throw err;
                }
                emitEvent({
                    type: "request.resolved",
                    requestId: pending.requestId,
                    decision: payload.decision,
                });
                if (payload.decision === "deny" && pending.itemId) {
                    runningToolItemIds.delete(pending.itemId);
                    syncActiveCaptureInterval();
                } else if (payload.decision !== "deny") {
                    scheduleCommandDescendantCapture(true);
                } else {
                    syncActiveCaptureInterval();
                }
            },

            setConfig: (payload: Omit<SdkSessionSetConfigPayload, "sessionId">): Promise<void> => {
                // Serialize config updates so an async `config/read` lookup during a
                // sandbox switch can never overwrite a concurrent approval/model change.
                return inConfigQueue(async () => {
                    if (closed || closing || forceStopping) {
                        throw new Error("Codex SDK session is closed");
                    }

                    // Validate all fields before mutating state so a rejected patch is atomic.
                    let nextModel = currentModel;
                    let nextEffort = currentEffort;
                    let nextApprovalPolicy = currentApprovalPolicy;
                    let nextSandbox = currentSandbox;
                    let nextDangerouslyBypass = dangerouslyBypass;
                    let nextSandboxOverridden = sandboxOverriddenByUser;
                    let updated = false;
                    const clearOverrides: Partial<SdkSessionConfig> = {};

                    if (payload.model !== undefined) {
                        const trimmed = payload.model.trim();
                        if (trimmed === "") {
                            if (threadDefaultModel) {
                                nextModel = threadDefaultModel;
                            } else if (modelSentOnPriorTurn || inFlightModelOverrides > 0) {
                                throw new Error(
                                    "Cannot reset Codex model to default after an explicit model override without a known thread default model",
                                );
                            } else {
                                nextModel = undefined;
                                clearOverrides.model = "";
                            }
                        } else {
                            nextModel = trimmed;
                        }
                        updated = true;
                    }

                    const rawEffort =
                        payload.effort !== undefined
                            ? payload.effort
                            : typeof payload.options?.reasoningEffort === "string"
                              ? payload.options.reasoningEffort
                              : undefined;
                    if (rawEffort !== undefined) {
                        const trimmed = rawEffort.trim();
                        if (trimmed === "" || trimmed === "default") {
                            if (threadDefaultEffort) {
                                nextEffort = threadDefaultEffort;
                            } else if (effortSentOnPriorTurn || inFlightEffortOverrides > 0) {
                                throw new Error(
                                    "Cannot reset Codex reasoningEffort to default after an explicit effort override without a known thread default effort",
                                );
                            } else {
                                nextEffort = undefined;
                                clearOverrides.effort = "";
                            }
                        } else if (isCodexReasoningEffort(trimmed)) {
                            nextEffort = trimmed;
                        } else {
                            throw new Error(`Unsupported Codex reasoningEffort: ${rawEffort}`);
                        }
                        updated = true;
                    }

                    if (payload.approvalPolicy !== undefined) {
                        if (!isCodexApprovalPolicy(payload.approvalPolicy)) {
                            throw new Error(
                                `Unsupported Codex approvalPolicy: ${payload.approvalPolicy}`,
                            );
                        }
                        nextApprovalPolicy = payload.approvalPolicy;
                        if (payload.approvalPolicy !== "never") {
                            nextDangerouslyBypass = false;
                        }
                        updated = true;
                    }

                    if (payload.sandbox !== undefined) {
                        if (!isCodexSandboxMode(payload.sandbox)) {
                            throw new Error(`Unsupported Codex sandbox mode: ${payload.sandbox}`);
                        }
                        nextSandbox = payload.sandbox;
                        nextSandboxOverridden = true;
                        if (payload.sandbox !== "danger-full-access") {
                            nextDangerouslyBypass = false;
                        }
                        updated = true;
                    }

                    let resolvedWorkspacePolicy: Record<string, unknown> | null =
                        savedWorkspaceWritePolicy;
                    if (payload.sandbox === "workspace-write" && resolvedWorkspacePolicy === null) {
                        // Resolve the account's configured `sandbox_workspace_write` restrictions
                        // before switching from read-only/danger-full-access so we never drop
                        // configured `/tmp` exclusions, writable roots, or network settings.
                        const cfgResult = await rpc.request(
                            "config/read",
                            { cwd: ctx.cwd, includeLayers: false },
                            { timeoutMs: this.initTimeoutMs },
                        );
                        if (!isRecord(cfgResult) || !isRecord(cfgResult.config)) {
                            throw new Error(
                                "Could not read Codex account sandbox_workspace_write config before switching sandbox mode",
                            );
                        }
                        const ww = cfgResult.config.sandbox_workspace_write;
                        if (isRecord(ww)) {
                            resolvedWorkspacePolicy = {
                                type: "workspaceWrite",
                                ...(Array.isArray(ww.writable_roots)
                                    ? {
                                          writableRoots: ww.writable_roots.filter(
                                              (r): r is string => typeof r === "string",
                                          ),
                                      }
                                    : {}),
                                ...(typeof ww.network_access === "boolean"
                                    ? { networkAccess: ww.network_access }
                                    : {}),
                                ...(typeof ww.exclude_slash_tmp === "boolean"
                                    ? { excludeSlashTmp: ww.exclude_slash_tmp }
                                    : {}),
                                ...(typeof ww.exclude_tmpdir_env_var === "boolean"
                                    ? { excludeTmpdirEnvVar: ww.exclude_tmpdir_env_var }
                                    : {}),
                            };
                        } else {
                            resolvedWorkspacePolicy = { type: "workspaceWrite" };
                        }
                        if (closed || closing || forceStopping) {
                            throw new Error("Codex SDK session is closed");
                        }
                        // Recheck model/effort reset preconditions after the async `config/read`
                        // pause in case a prompt dispatched while the lookup was in flight.
                        if (
                            payload.model !== undefined &&
                            payload.model.trim() === "" &&
                            !threadDefaultModel &&
                            (modelSentOnPriorTurn || inFlightModelOverrides > 0)
                        ) {
                            throw new Error(
                                "Cannot reset Codex model to default after an explicit model override without a known thread default model",
                            );
                        }
                        if (
                            rawEffort !== undefined &&
                            (rawEffort.trim() === "" || rawEffort.trim() === "default") &&
                            !threadDefaultEffort &&
                            (effortSentOnPriorTurn || inFlightEffortOverrides > 0)
                        ) {
                            throw new Error(
                                "Cannot reset Codex reasoningEffort to default after an explicit effort override without a known thread default effort",
                            );
                        }
                    }

                    if (updated) {
                        if (resolvedWorkspacePolicy !== null) {
                            savedWorkspaceWritePolicy = resolvedWorkspacePolicy;
                        }
                        currentModel = nextModel;
                        currentEffort = nextEffort;
                        currentApprovalPolicy = nextApprovalPolicy;
                        currentSandbox = nextSandbox;
                        dangerouslyBypass = nextDangerouslyBypass;
                        sandboxOverriddenByUser = nextSandboxOverridden;
                        emitEvent({
                            type: "session.config",
                            config: snapshotConfig(clearOverrides),
                        });
                    }
                });
            },

            close: (): Promise<void> => {
                if (closePromise) return closePromise;
                closePromise = (async () => {
                    clearCommandCaptureTimers();
                    closing = true;
                    closed = true;
                    pendingPrompts.length = 0;
                    releaseTurnWaits();
                    failCommandStart();
                    cancelAllPendingRequests(true);
                    try {
                        await rpc.close();
                        this.activeClients.delete(rpc);
                    } catch (err) {
                        closePromise = null;
                        throw err;
                    }
                    settleUnfinishedItemsAndTurn("interrupted");
                })();
                return closePromise;
            },

            waitForPendingSignals: () => rpc.waitForPendingSignals(),
            hasPendingSignals: () => rpc.hasPendingSignals(),
            getPid: () => (rpc.pid > 0 ? rpc.pid : null),
        };

        return handle;
    }
}
