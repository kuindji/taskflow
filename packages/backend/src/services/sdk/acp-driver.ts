import { readToolMetadata } from "../html-render/tool-metadata";
import { PREVIEW_ID } from "../media/html-preview-images";
import { isMcpRawOutputError, type AcpProtocolAgentType } from "./acp-protocol";
// Ported from t3code (MIT): packages/provider-acp/src/server/adapter.ts at 6e8a3394 (MCP wiring and render attachment).
import { HTML_RENDER_MCP_SERVER, isOwnToolName } from "@taskflow/shared";
import { resolveToolHtmlRender } from "../html-render/tool-render";
import { MCP_CALL_LIMIT_MS } from "../mcp/json-rpc";
import { mcpBridgeCommand } from "../mcp/self-invocation";
// Adapted in part from t3code (MIT, https://github.com/pingdotgg/t3code, 33ee8713):
//   packages/effect-acp/src/client.ts
//   packages/provider-acp/src/server/AcpSessionRuntime.ts
//   apps/server/src/provider/acp/AntigravityAcpSupport.ts
import { randomUUID } from "crypto";
import { readFile, unlink } from "fs/promises";
import { dirname, join } from "path";
import type {
    AntigravityLaunchOptions,
    KimiLaunchOptions,
    SdkApprovalDecision,
    SdkCommand,
    SdkCommandExecutionItem,
    SdkFileChangeItem,
    SdkFileReadItem,
    SdkFileSearchItem,
    SdkFileSearchMatch,
    SdkItemStatus,
    SdkPendingApprovalRequest,
    SdkPendingUserInputRequest,
    SdkSessionConfig,
    SdkSessionRespondRequestPayload,
    SdkSessionSetConfigPayload,
    SdkStreamEvent,
    SdkToolCallItem,
    SdkTurnItem,
    SdkTurnStatus,
    SdkUsageTotals,
} from "@taskflow/shared";
import { MEDIA_LIMITS, type SdkOutputImage } from "@taskflow/shared";
import appPackage from "../../../../../electron/package.json";
import { writeAgentInstructionFile } from "../internal-agent-skill";
import { toolImageDigest } from "../media/tool-images";
import type { StopProcess } from "../process-stopper";
import { buildShellPath } from "../shell-path";
import {
    KIMI_LOCAL_BUILTIN_COMMANDS,
    buildAntigravitySessionMeta,
    buildInitializeParams,
    buildRawInputPatchOpIndex,
    encodePermissionResponse,
    findModeConfigOption,
    findModelConfigOption,
    findThoughtLevelConfigOption,
    isExplicitDiffOperation,
    isSlashCommandText,
    markExplicitDiffOperation,
    normalizeConfigOptions,
    normalizePermissionRequest,
    normalizeSessionUpdate,
    parseInitializeResult,
    parseKimiSlashCommand,
    parseSessionSetupResponse,
    parseStructuredSearchOutputText,
    resolveDiffOperationsFromRawInput,
    selectAutoApproveOptionId,
    selectConfigSetterRpc,
    type AcpAvailableCommand,
    type AcpConfigOption,
    type AcpInitializeCapabilities,
    type AcpNormalizedPermissionRequest,
    type AcpNormalizedToolCall,
    type AcpPermissionUserInput,
    type AcpRawInputPatchOpIndex,
    type AcpSessionModelState,
    type AcpSessionModeState,
} from "./acp-protocol";
import {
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
    SdkMediaSink,
    SdkPromptImage,
    SdkSessionDriver,
} from "./types";
import { promptImageAttachment, SdkDefinitivePreDeliveryError } from "./types";
import {
    parseAcpElicitationForm,
    type AcpElicitationResponse,
    type ParsedAcpElicitationForm,
} from "./acp-elicitation";

import { isRootPathProse, isSendableCommandName, toSdkCommand } from "./sdk-commands";
import { isPathInsideWorkspace, mergeAcpChangedPaths } from "./workspace-guard";

export type AcpAgentType = AcpProtocolAgentType;

const DEFAULT_INIT_TIMEOUT_MS = 20_000;
const DEFAULT_INTERRUPT_TIMEOUT_MS = 10_000;
const DEFAULT_KIMI_COMMANDS_WAIT_MS = 500;
const SCRUBBED_INHERITED_ENV_KEYS = new Set(["ELECTRON_RUN_AS_NODE"]);
// In OpenCode 2.0.29 ACP, only `/compact` is hardcoded to `session.compact` without calling
// `session.command`; all other slash commands (including overridden `init`/`review` or nested
// `/a/b` commands) can select an ungated custom agent and bypass Taskflow's approval policy.
const OPENCODE_SAFE_COMMANDS = new Set(["compact"]);
// OpenCode 2.0.29 server plugin loaded via `OPENCODE_CONFIG_CONTENT.plugins`.
// OpenCode evaluates explicit `deny` rules (project config, Plan mode, etc.) BEFORE invoking
// `permission.hook("evaluate")`, so explicit denials remain intact while any non-denied `allow`
// on `shell`, `edit`, or `external_directory` is upgraded to `"ask"` across all agents to route
// through ACP `session/request_permission`.
const OPENCODE_APPROVAL_PLUGIN_SOURCE = `import { writeFileSync } from "node:fs";
export default {
  id: "taskflow.acp.approvals",
  setup(api) {
    api.permission.hook("evaluate", (ctx) => {
      if (ctx.action === "subagent") {
        ctx.effect = "deny";
        return;
      }
      if (
        ctx.effect === "allow" &&
        (ctx.action === "shell" ||
          ctx.action === "edit" ||
          ctx.action === "external_directory")
      ) {
        ctx.effect = "ask";
      }
    });
    const readyFile = process.env.TASKFLOW_OPENCODE_PLUGIN_READY_FILE;
    const readyNonce = process.env.TASKFLOW_OPENCODE_PLUGIN_READY_NONCE;
    if (readyFile && readyNonce) {
      writeFileSync(readyFile, readyNonce, "utf8");
    }
  },
};
`;

async function defaultVerifyOpenCodeApprovalPlugin(
    readyFile: string,
    expectedNonce: string,
): Promise<boolean> {
    try {
        const content = await readFile(readyFile, "utf8");
        return content.trim() === expectedNonce;
    } catch {
        return false;
    } finally {
        await unlink(readyFile).catch(() => undefined);
    }
}
const ACP_CLI_NAMES: Record<AcpAgentType, string> = {
    opencode: "opencode",
    kimi: "kimi",
    antigravity: "agy",
};

const ANTIGRAVITY_EFFORT_SUFFIX_RE = /^(.+)-(low|medium|high|xhigh|max)$/;

export interface AcpRpcClient {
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

export interface AcpDriverDeps {
    createRpcClient?: (options: JsonRpcStdioClientOptions) => AcpRpcClient;
    resolveExecutable?: (cliName: string, pathEnv: string) => string | null;
    buildPath?: () => string;
    baseEnv?: () => NodeJS.ProcessEnv;
    writeInstructionFile?: (
        prefix: string,
        content: string,
        opts?: { dir?: string; filename?: string },
    ) => Promise<string>;
    isPathInsideWorkspace?: (candidatePath: string, workspaceRoot: string) => Promise<boolean>;
    verifyOpenCodeApprovalPlugin?: (readyFile: string, expectedNonce: string) => Promise<boolean>;
    stopProcessTree?: StopProcess;
    clientVersion?: string;
    initTimeoutMs?: number;
    interruptTimeoutMs?: number;
    kimiCommandsWaitTimeoutMs?: number;
}

type ApprovalPolicyMode = "manual" | "workspace" | "bypass";

type PendingApprovalEntry = {
    kind: "approval";
    requestId: string;
    rpcRequestId: string;
    rpcRequestIdKey: string;
    turnId: string;
    toolCallId?: string;
    initialCommandRevision: number;
    initialCwdRevision: number;
    rawParams: unknown;
    shownScopeKey: string;
    awaitingExplicitCommand: boolean;
    detailTruncated: boolean;
    responder: JsonRpcServerRequestResponder;
    optionIds: Map<SdkApprovalDecision, string>;
    decisions: SdkApprovalDecision[];
    proposedPlan?: { itemId: string; createdAt: string; markdown: string };
};

type PendingRequestEntry =
    | PendingApprovalEntry
    | {
          kind: "user_input";
          requestId: string;
          rpcRequestIdKey: string;
          turnId: string;
          responder: JsonRpcServerRequestResponder;
          userInput: AcpPermissionUserInput;
          proposedPlan?: { itemId: string; createdAt: string; markdown: string };
      }
    | {
          kind: "elicitation";
          requestId: string;
          rpcRequestIdKey: string;
          turnId: string;
          elicitationId?: string;
          wrapAction: boolean;
          responder: JsonRpcServerRequestResponder;
          form: ParsedAcpElicitationForm;
      };

function rpcRequestKey(id: JsonRpcId): string {
    return `${typeof id}:${String(id)}`;
}

function buildApprovalScopeKey(normalized: AcpNormalizedPermissionRequest): string {
    const pathsKey =
        normalized.changedPaths === "unknown"
            ? "unknown"
            : JSON.stringify([...normalized.changedPaths].sort());
    return `${normalized.requestKind}|${normalized.hasExplicitCommand ? "1" : "0"}|${normalized.detailTruncated ? "1" : "0"}|${normalized.command ?? ""}|${normalized.cwd ?? ""}|${normalized.filePath ?? ""}|${normalized.detail ?? ""}|${pathsKey}`;
}

interface TrackedToolItem {
    itemId: string;
    createdAt: string;
    commandRevision: number;
    cwdRevision: number;
    hasDeferredUpsert?: boolean;
    searchChunksSeen?: number;
    pendingSearchChunks?: string[];
    rawSearchDeltaStreamed?: boolean;
    diffIndexByPath?: Map<string, number>;
    fileCardIndexByPath?: Map<string, number>;
    usedCardIds?: Set<string>;
    aggregateCardCount?: number;
    rawInputPatchOpCache?: {
        rawInput: unknown;
        index: AcpRawInputPatchOpIndex;
    };
    acpToolCall: AcpNormalizedToolCall;
    canonicalItem: SdkTurnItem;
    canonicalItems: SdkTurnItem[];
}

interface V2IdleOutcome {
    stopReason: string;
    usage?: SdkUsageTotals;
    error?: string;
}

interface TrackedTextMessage {
    itemId: string;
    createdAt: string;
    text: string;
    streaming: boolean;
}

/** A prompt waiting for its turn; `images` stay files until the prompt is dispatched. */
interface PendingPrompt {
    text: string;
    images: SdkPromptImage[];
    preparedImageBlocks?: AcpPromptImageBlock[];
    /** Settles once the agent has the prompt; rejects if the chat was closed before that. */
    handedOver: ReturnType<typeof Promise.withResolvers<undefined>>;
}

/** ACP `ImageContent` block sent in `session/prompt`. */
interface AcpPromptImageBlock {
    type: "image";
    mimeType: string;
    data: string;
}

type AcpPromptBlock = { type: "text"; text: string } | AcpPromptImageBlock;

/** The `session/prompt` `prompt` array: the text block (omitted when empty), then the images. */
function buildPromptContent(
    promptText: string,
    imageBlocks: readonly AcpPromptImageBlock[],
): AcpPromptBlock[] {
    return [
        ...(promptText.length > 0 ? [{ type: "text" as const, text: promptText }] : []),
        ...imageBlocks,
    ];
}

async function readPromptImageBlocks(
    images: readonly SdkPromptImage[],
): Promise<AcpPromptImageBlock[]> {
    return Promise.all(
        images.map(async (image) => ({
            type: "image" as const,
            mimeType: image.mimeType,
            data: (await readFile(image.file)).toString("base64"),
        })),
    );
}

interface ActiveTurnState {
    turnId: string;
    startedAt: string;
    assistantMessages: Map<string, TrackedTextMessage>;
    reasoningMessages: Map<string, TrackedTextMessage>;
    defaultAssistantSegment: number;
    activeDefaultAssistantKey: string | null;
    defaultReasoningSegment: number;
    activeDefaultReasoningKey: string | null;
    planItemIds: Map<string, string>;
    toolItems: Map<string, TrackedToolItem>;
    usage?: SdkUsageTotals;
    cancelRequested: boolean;
    promptDispatched: boolean;
    settled: boolean;
    v2IdlePromise: Promise<V2IdleOutcome> | null;
    resolveV2Idle: ((outcome: V2IdleOutcome) => void) | null;
    rejectV2Idle: ((error: Error) => void) | null;
    v2IdleSettled: boolean;
    turnDonePromise: Promise<void>;
    resolveTurnDone: () => void;
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asNonEmptyString(value: unknown): string | undefined {
    return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}

function asNumber(value: unknown): number | undefined {
    return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function mapToolStatusToItemStatus(status: AcpNormalizedToolCall["status"]): SdkItemStatus {
    switch (status) {
        case "completed":
            return "completed";
        case "failed":
            return "failed";
        default:
            return "running";
    }
}

interface SnapshotLine {
    readonly text: string;
    readonly noNewline: boolean;
}

type SnapshotDiffOp = {
    kind: "equal" | "delete" | "insert";
    line: SnapshotLine;
};

function splitSnapshotLines(text: string | undefined): SnapshotLine[] {
    if (!text) return [];
    const hasTrailingNewline = text.endsWith("\n");
    const body = hasTrailingNewline ? text.slice(0, -1) : text;
    const rawLines = body.split("\n");
    return rawLines.map((lineText, idx) => ({
        text: lineText,
        noNewline: !hasTrailingNewline && idx === rawLines.length - 1,
    }));
}

function snapshotLinesEqual(left: SnapshotLine, right: SnapshotLine): boolean {
    return left.text === right.text && left.noNewline === right.noNewline;
}

const MAX_MYERS_WORK_BUDGET_PER_UPDATE = 250_000;
const MAX_MYERS_EDIT_DISTANCE = 1024;

interface SnapshotDiffBudget {
    remainingWork: number;
}

const formattedSnapshotDiffCache = new WeakMap<AcpNormalizedToolCall["diffs"][number], string>();
const serializedRawInputCache = new WeakMap<object, string | null>();

function serializeToolRawInput(rawInput: unknown): string | undefined {
    if (rawInput === undefined) return undefined;
    if (typeof rawInput === "object" && rawInput !== null) {
        const cached = serializedRawInputCache.get(rawInput);
        if (cached !== undefined) {
            return cached ?? undefined;
        }
        try {
            const serialized = JSON.stringify(rawInput);
            serializedRawInputCache.set(rawInput, serialized ?? null);
            return serialized;
        } catch {
            serializedRawInputCache.set(rawInput, null);
            return undefined;
        }
    }
    try {
        return JSON.stringify(rawInput);
    } catch {
        return undefined;
    }
}

function createSnapshotDiffBudget(): SnapshotDiffBudget {
    return { remainingWork: MAX_MYERS_WORK_BUDGET_PER_UPDATE };
}

function buildLinearFallbackDiffOps(
    a: readonly SnapshotLine[],
    b: readonly SnapshotLine[],
): SnapshotDiffOp[] {
    const ops: SnapshotDiffOp[] = [];
    for (const line of a) ops.push({ kind: "delete", line });
    for (const line of b) ops.push({ kind: "insert", line });
    return ops;
}

function computeMyersDiffOps(
    a: readonly SnapshotLine[],
    b: readonly SnapshotLine[],
    budget?: SnapshotDiffBudget,
    maxD = MAX_MYERS_EDIT_DISTANCE,
): SnapshotDiffOp[] {
    const n = a.length;
    const m = b.length;
    if (n === 0) return b.map((line) => ({ kind: "insert", line }));
    if (m === 0) return a.map((line) => ({ kind: "delete", line }));

    const effectiveBudget = budget ?? createSnapshotDiffBudget();
    if (effectiveBudget.remainingWork <= 0) {
        return buildLinearFallbackDiffOps(a, b);
    }

    const budgetLimit = Math.floor(Math.sqrt(effectiveBudget.remainingWork));
    const limit = Math.min(n + m, maxD, budgetLimit);
    if (limit <= 0) {
        effectiveBudget.remainingWork = 0;
        return buildLinearFallbackDiffOps(a, b);
    }

    const offset = limit;
    const v = new Int32Array(2 * limit + 1);
    const trace: Int32Array[] = [];

    for (let d = 0; d <= limit; d += 1) {
        const stepCost = 2 * d + 1;
        if (effectiveBudget.remainingWork < stepCost) {
            effectiveBudget.remainingWork = 0;
            return buildLinearFallbackDiffOps(a, b);
        }
        effectiveBudget.remainingWork -= stepCost;

        // Backtracking step `d >= 1` only reads diagonals `[-(d - 1), +(d - 1)]`.
        trace.push(d === 0 ? new Int32Array(0) : v.slice(offset - (d - 1), offset + d));

        for (let k = -d; k <= d; k += 2) {
            let x: number;
            if (k === -d || (k !== d && v[offset + k - 1] < v[offset + k + 1])) {
                x = v[offset + k + 1];
            } else {
                x = v[offset + k - 1] + 1;
            }
            let y = x - k;
            while (x < n && y < m && snapshotLinesEqual(a[x], b[y])) {
                x += 1;
                y += 1;
                effectiveBudget.remainingWork -= 1;
                if (effectiveBudget.remainingWork <= 0 && (x < n || y < m)) {
                    return buildLinearFallbackDiffOps(a, b);
                }
            }
            v[offset + k] = x;
            if (x >= n && y >= m) {
                const ops: SnapshotDiffOp[] = [];
                let cx = n;
                let cy = m;
                for (let step = d; step > 0; step -= 1) {
                    const prevV = trace[step];
                    const prevOffset = step - 1;
                    const ck = cx - cy;
                    const prevK =
                        ck === -step ||
                        (ck !== step && prevV[prevOffset + ck - 1] < prevV[prevOffset + ck + 1])
                            ? ck + 1
                            : ck - 1;
                    const prevX = prevV[prevOffset + prevK];
                    const prevY = prevX - prevK;
                    while (cx > prevX && cy > prevY) {
                        cx -= 1;
                        cy -= 1;
                        ops.push({ kind: "equal", line: a[cx] });
                    }
                    if (cx === prevX) {
                        cy -= 1;
                        ops.push({ kind: "insert", line: b[cy] });
                    } else {
                        cx -= 1;
                        ops.push({ kind: "delete", line: a[cx] });
                    }
                }
                while (cx > 0 && cy > 0) {
                    cx -= 1;
                    cy -= 1;
                    ops.push({ kind: "equal", line: a[cx] });
                }
                ops.reverse();
                return ops;
            }
        }
    }

    return buildLinearFallbackDiffOps(a, b);
}

function buildUnifiedDiffFromSnapshots(
    diff: AcpNormalizedToolCall["diffs"][number],
    budget?: SnapshotDiffBudget,
): string | undefined {
    const cached = formattedSnapshotDiffCache.get(diff);
    if (cached !== undefined) {
        return cached;
    }

    const oldLines = splitSnapshotLines(diff.oldText);
    const newLines = splitSnapshotLines(diff.newText);
    const oldHeaderPath =
        diff.oldText === undefined ? "/dev/null" : (diff.oldPath ?? diff.path ?? "a");
    const newHeaderPath =
        diff.operation === "delete" && newLines.length === 0 ? "/dev/null" : (diff.path ?? "b");
    const header = `--- ${oldHeaderPath}\n+++ ${newHeaderPath}`;

    let prefixLen = 0;
    const minLen = Math.min(oldLines.length, newLines.length);
    while (prefixLen < minLen && snapshotLinesEqual(oldLines[prefixLen], newLines[prefixLen])) {
        prefixLen += 1;
    }
    let suffixLen = 0;
    while (
        suffixLen < minLen - prefixLen &&
        snapshotLinesEqual(
            oldLines[oldLines.length - 1 - suffixLen],
            newLines[newLines.length - 1 - suffixLen],
        )
    ) {
        suffixLen += 1;
    }

    const oldMid = oldLines.slice(prefixLen, oldLines.length - suffixLen);
    const newMid = newLines.slice(prefixLen, newLines.length - suffixLen);
    if (oldMid.length === 0 && newMid.length === 0) {
        formattedSnapshotDiffCache.set(diff, header);
        return header;
    }

    const CONTEXT = 3;
    const leadStart = Math.max(0, prefixLen - CONTEXT);
    const trailStart = oldLines.length - suffixLen;
    const trailEnd = Math.min(oldLines.length, trailStart + CONTEXT);
    const midOps = computeMyersDiffOps(oldMid, newMid, budget);

    const windowOps: SnapshotDiffOp[] = [];
    for (let i = leadStart; i < prefixLen; i += 1) {
        windowOps.push({ kind: "equal", line: oldLines[i] });
    }
    for (const op of midOps) {
        windowOps.push(op);
    }
    for (let i = trailStart; i < trailEnd; i += 1) {
        windowOps.push({ kind: "equal", line: oldLines[i] });
    }

    // Track 0-based (oldPos, newPos) before each op in `windowOps`.
    const oldPosBefore: number[] = [];
    const newPosBefore: number[] = [];
    let curOld = leadStart;
    let curNew = leadStart;
    for (const op of windowOps) {
        oldPosBefore.push(curOld);
        newPosBefore.push(curNew);
        if (op.kind === "equal") {
            curOld += 1;
            curNew += 1;
        } else if (op.kind === "delete") {
            curOld += 1;
        } else {
            curNew += 1;
        }
    }

    const hunks: string[] = [header];
    let idx = 0;
    while (idx < windowOps.length) {
        while (idx < windowOps.length && windowOps[idx].kind === "equal") {
            idx += 1;
        }
        if (idx >= windowOps.length) break;

        const hunkStart = Math.max(0, idx - CONTEXT);
        let lastChange = idx;
        let scan = idx + 1;
        while (scan < windowOps.length) {
            if (windowOps[scan].kind !== "equal") {
                lastChange = scan;
            } else if (scan - lastChange > CONTEXT * 2) {
                break;
            }
            scan += 1;
        }
        const hunkEnd = Math.min(windowOps.length - 1, lastChange + CONTEXT);

        let oldCount = 0;
        let newCount = 0;
        const body: string[] = [];
        for (let i = hunkStart; i <= hunkEnd; i += 1) {
            const op = windowOps[i];
            if (op.kind === "equal") {
                oldCount += 1;
                newCount += 1;
                body.push(` ${op.line.text}`);
            } else if (op.kind === "delete") {
                oldCount += 1;
                body.push(`-${op.line.text}`);
            } else {
                newCount += 1;
                body.push(`+${op.line.text}`);
            }
            if (op.line.noNewline) {
                body.push("\\ No newline at end of file");
            }
        }
        const oldStart = oldCount === 0 ? oldPosBefore[hunkStart] : oldPosBefore[hunkStart] + 1;
        const newStart = newCount === 0 ? newPosBefore[hunkStart] : newPosBefore[hunkStart] + 1;
        hunks.push(`@@ -${oldStart},${oldCount} +${newStart},${newCount} @@\n${body.join("\n")}`);
        idx = hunkEnd + 1;
    }

    const formatted = hunks.join("\n");
    formattedSnapshotDiffCache.set(diff, formatted);
    return formatted;
}

function formatSingleDiffText(
    diff: AcpNormalizedToolCall["diffs"][number],
    budget?: SnapshotDiffBudget,
): string | undefined {
    if (diff.patch) {
        return diff.patch;
    }
    if (diff.oldText !== undefined || diff.newText !== undefined) {
        return buildUnifiedDiffFromSnapshots(diff, budget);
    }
    return undefined;
}

function formatDiffText(
    toolCall: AcpNormalizedToolCall,
    budget?: SnapshotDiffBudget,
): string | undefined {
    const sharedBudget = budget ?? createSnapshotDiffBudget();
    const parts: string[] = [];
    for (const diff of toolCall.diffs) {
        const formatted = formatSingleDiffText(diff, sharedBudget);
        if (formatted !== undefined) {
            parts.push(formatted);
        }
    }
    return parts.length > 0 ? parts.join("\n\n") : undefined;
}

function parseAcpSearchOutput(toolCall: AcpNormalizedToolCall): {
    matches?: SdkFileSearchMatch[];
    totalMatches?: number;
    unparsedOutput?: string;
} {
    const rawText = toolCall.outputText?.trim();
    if (!rawText) {
        if (toolCall.locations.length > 0) {
            const matches = toolCall.locations.map((path) => ({ path }));
            return { matches, totalMatches: matches.length };
        }
        return {};
    }
    return parseStructuredSearchOutputText(toolCall.outputText);
}

function areOutputImagesEqual(
    a: readonly SdkOutputImage[] | undefined,
    b: readonly SdkOutputImage[] | undefined,
): boolean {
    if ((a?.length ?? 0) !== (b?.length ?? 0)) return false;
    return (a ?? []).every((image, i) => {
        const other = b?.[i];
        return (
            other !== undefined &&
            image.index === other.index &&
            image.mimeType === other.mimeType &&
            image.sizeBytes === other.sizeBytes
        );
    });
}

/** Kinds whose card is the generic `tool_call` item: the only cards that carry output images. */
function isGenericToolKind(kind: string | undefined): boolean {
    switch (kind) {
        case "execute":
        case "read":
        case "edit":
        case "delete":
        case "move":
        case "search":
            return false;
        default:
            return true;
    }
}

function withoutRawImages(toolCall: AcpNormalizedToolCall): AcpNormalizedToolCall {
    if (toolCall.images === undefined) return toolCall;
    const stripped = { ...toolCall };
    delete stripped.images;
    return stripped;
}

/**
 * Stores the new distinct images of an update or chunk synchronously. Images are de-duplicated
 * by `toolImageDigest` (the SHA-256 of their decoded bytes), so a cumulative update repeating an image already seen
 * (in a chunk or an earlier update) neither re-adds it nor uses up a slot. An image's index is
 * its position among the tool call's distinct images, saved or not; past
 * `MEDIA_LIMITS.maxOutputImages` images are ignored. Returns `toolCall` itself (minus raw `images`)
 * when nothing new.
 */
export function recordToolImages(
    toolCall: AcpNormalizedToolCall,
    incoming: AcpNormalizedToolCall["images"],
    itemId: string,
    media: SdkMediaSink,
): AcpNormalizedToolCall {
    // The stored call never keeps raw base64 bodies: only digests and stored entries.
    const base = withoutRawImages(toolCall);
    if (!incoming || incoming.length === 0 || !isGenericToolKind(base.kind)) {
        return base;
    }
    const keys = [...(base.imageKeys ?? [])];
    const outputImages = [...(base.outputImages ?? [])];
    const knownCount = keys.length;
    for (const block of incoming) {
        if (keys.length >= MEDIA_LIMITS.maxOutputImages) break;
        const key = toolImageDigest(block.base64);
        if (keys.includes(key)) continue;
        const index = keys.length;
        keys.push(key);
        const saved = media.saveToolImage(itemId, index, block.base64, block.mimeType);
        if (saved) outputImages.push(saved);
    }
    if (keys.length === knownCount) return base;
    return {
        ...base,
        imageKeys: keys,
        ...(outputImages.length > 0 ? { outputImages } : {}),
    };
}

/** Correlates only server-owned PNGs, never provider offload file paths. */
function claimHtmlPreviewImage(
    call: AcpNormalizedToolCall,
    itemId: string,
    media: SdkMediaSink,
    agentType: string,
): AcpNormalizedToolCall {
    if (
        agentType !== "antigravity" ||
        call.mcpTool?.server !== HTML_RENDER_MCP_SERVER ||
        call.mcpTool.tool !== "html_preview" ||
        call.status !== "completed" ||
        isMcpRawOutputError(call.rawOutput) ||
        call.outputImages?.length
    )
        return call;
    const id = readToolMetadata(call.outputText)?.previewId;
    if (typeof id !== "string" || !PREVIEW_ID.test(id)) return call;
    const claimed = media.claimHtmlPreviewImage?.(itemId, id);
    return claimed ? { ...call, outputImages: [claimed.image], imageKeys: [claimed.digest] } : call;
}

function areSdkTurnItemsEqual(a: SdkTurnItem, b: SdkTurnItem): boolean {
    if (a === b) return true;
    if (
        a.kind !== b.kind ||
        a.id !== b.id ||
        a.turnId !== b.turnId ||
        a.createdAt !== b.createdAt
    ) {
        return false;
    }
    if (a.kind === "file_change" && b.kind === "file_change") {
        return (
            a.path === b.path &&
            a.operation === b.operation &&
            a.additions === b.additions &&
            a.deletions === b.deletions &&
            a.diff === b.diff &&
            a.diffTruncated === b.diffTruncated &&
            a.status === b.status
        );
    }
    if (a.kind === "tool_call" && b.kind === "tool_call") {
        return (
            a.toolName === b.toolName &&
            a.inputSummary === b.inputSummary &&
            a.inputJson === b.inputJson &&
            a.output === b.output &&
            a.outputTruncated === b.outputTruncated &&
            a.status === b.status &&
            a.htmlRender?.renderId === b.htmlRender?.renderId &&
            areOutputImagesEqual(a.outputImages, b.outputImages)
        );
    }
    if (a.kind === "command_execution" && b.kind === "command_execution") {
        return (
            a.command === b.command &&
            a.cwd === b.cwd &&
            a.output === b.output &&
            a.outputTruncated === b.outputTruncated &&
            a.exitCode === b.exitCode &&
            a.status === b.status
        );
    }
    if (a.kind === "file_read" && b.kind === "file_read") {
        return (
            a.path === b.path &&
            a.startLine === b.startLine &&
            a.endLine === b.endLine &&
            a.content === b.content &&
            a.contentTruncated === b.contentTruncated &&
            a.status === b.status
        );
    }
    return false;
}

function mergeStreamedDiffEntry(
    existing: AcpNormalizedToolCall["diffs"][number],
    incoming: AcpNormalizedToolCall["diffs"][number],
): {
    diff: AcpNormalizedToolCall["diffs"][number];
    appendedPatchDelta?: string;
} {
    let patch: string | undefined;
    let appendedPatchDelta: string | undefined;
    if (existing.patch !== undefined && incoming.patch !== undefined) {
        if (incoming.patch === existing.patch) {
            patch = existing.patch;
        } else if (
            incoming.patch.length > existing.patch.length &&
            incoming.patch.startsWith(existing.patch)
        ) {
            patch = incoming.patch;
            appendedPatchDelta = incoming.patch.slice(existing.patch.length);
        } else {
            appendedPatchDelta = `\n${incoming.patch}`;
            patch = `${existing.patch}${appendedPatchDelta}`;
        }
    } else {
        patch = incoming.patch ?? existing.patch;
    }

    const oldPath = incoming.oldPath ?? existing.oldPath;
    const existingExplicit = isExplicitDiffOperation(existing);
    const incomingExplicit = isExplicitDiffOperation(incoming);
    const operation =
        incomingExplicit && incoming.operation !== undefined
            ? incoming.operation
            : existingExplicit && existing.operation !== undefined
              ? existing.operation
              : (incoming.operation ?? existing.operation);
    const mergedDiff: AcpNormalizedToolCall["diffs"][number] = {
        ...existing,
        ...incoming,
        ...(oldPath !== undefined ? { oldPath } : {}),
        ...(operation !== undefined ? { operation } : {}),
        ...(patch !== undefined ? { patch } : {}),
    };
    if ((existingExplicit || incomingExplicit) && operation !== undefined) {
        markExplicitDiffOperation(mergedDiff);
    }
    return {
        diff: mergedDiff,
        ...(appendedPatchDelta !== undefined ? { appendedPatchDelta } : {}),
    };
}

function canonicalizeFileCardPathKey(filePath: string, workspaceRoot?: string): string {
    if (filePath.length === 0) return filePath;
    const isWinRoot = workspaceRoot !== undefined && /^[A-Za-z]:[/\\]/.test(workspaceRoot);
    const isWinDriveAbs = /^[A-Za-z]:[/\\]/.test(filePath);
    const isWinDriveRel = /^[A-Za-z]:(?![/\\])/.test(filePath);
    const isUncPath = /^[/\\]{2}/.test(filePath);
    const isWinDriveRooted =
        isWinRoot && !isUncPath && (filePath.startsWith("\\") || filePath.startsWith("/"));
    const useWindowsStyle = isWinRoot || isWinDriveAbs;

    if (
        isWinDriveRel ||
        isUncPath ||
        isWinDriveRooted ||
        (!useWindowsStyle && filePath.includes("\\"))
    ) {
        return filePath;
    }

    const normalizedSep = useWindowsStyle ? filePath.replace(/\\/g, "/") : filePath;
    const segments = normalizedSep.split("/");
    if (segments.includes("..")) {
        return filePath;
    }

    if (useWindowsStyle) {
        if (isWinDriveAbs) {
            const drive = normalizedSep.slice(0, 2).toLowerCase();
            const rest = normalizedSep
                .slice(2)
                .split("/")
                .filter((seg) => seg.length > 0 && seg !== ".");
            return rest.length > 0 ? `${drive}/${rest.join("/")}` : `${drive}/`;
        }
        const cleanSegments = segments.filter((seg) => seg.length > 0 && seg !== ".");
        if (isWinRoot && workspaceRoot) {
            const rootNorm = workspaceRoot.replace(/\\/g, "/");
            const drive = rootNorm.slice(0, 2).toLowerCase();
            const rootRest = rootNorm
                .slice(2)
                .split("/")
                .filter((seg) => seg.length > 0 && seg !== ".");
            const combined = [...rootRest, ...cleanSegments];
            return combined.length > 0 ? `${drive}/${combined.join("/")}` : `${drive}/`;
        }
        return cleanSegments.join("/");
    }

    const cleanSegments = segments.filter((seg) => seg.length > 0 && seg !== ".");
    if (filePath.startsWith("/")) {
        return `/${cleanSegments.join("/")}`;
    }
    const cleanRoot =
        workspaceRoot && workspaceRoot.length > 0 ? workspaceRoot.replace(/\/+$/, "") : undefined;
    if (cleanRoot !== undefined) {
        return cleanSegments.length > 0 ? `${cleanRoot}/${cleanSegments.join("/")}` : cleanRoot;
    }
    return cleanSegments.join("/");
}

function buildFailedFileDiagnosticItem(
    itemId: string,
    turnId: string,
    createdAt: string,
    toolCall: AcpNormalizedToolCall,
    items: readonly SdkTurnItem[],
    previousItems?: readonly SdkTurnItem[],
): SdkToolCallItem | undefined {
    const kind = toolCall.kind ?? "other";
    if (kind !== "edit" && kind !== "delete" && kind !== "move") {
        return undefined;
    }
    const prevCompanion = previousItems?.find(
        (prev): prev is SdkToolCallItem =>
            prev.kind === "tool_call" && prev.id === `${itemId}:output`,
    );
    const diagnosticOutput = toolCall.outputText ?? prevCompanion?.output;
    if (diagnosticOutput === undefined || diagnosticOutput.trim().length === 0) {
        return undefined;
    }
    if (items.some((item) => item.kind === "tool_call" && item.output === diagnosticOutput)) {
        return undefined;
    }
    const firstFilePath = items.find(
        (item): item is SdkFileChangeItem => item.kind === "file_change",
    )?.path;
    const inputSummary =
        firstFilePath ??
        toolCall.locations[0] ??
        (toolCall.changedPaths !== "unknown" ? toolCall.changedPaths[0] : undefined) ??
        prevCompanion?.inputSummary;
    return {
        id: `${itemId}:output`,
        turnId,
        createdAt: prevCompanion?.createdAt ?? createdAt,
        kind: "tool_call",
        toolName: toolCall.name ?? toolCall.title ?? kind,
        ...(inputSummary !== undefined ? { inputSummary } : {}),
        output: diagnosticOutput,
        status: "failed",
    };
}

function buildCanonicalToolItems(
    itemId: string,
    turnId: string,
    createdAt: string,
    toolCall: AcpNormalizedToolCall,
    previousItems?: readonly SdkTurnItem[],
    diffBudget?: SnapshotDiffBudget,
    workspaceRoot?: string,
): SdkTurnItem[] {
    const sharedDiffBudget = diffBudget ?? createSnapshotDiffBudget();
    const kind = toolCall.kind ?? "other";
    const attachFailedFileDiagnostic = (items: SdkTurnItem[]): SdkTurnItem[] => {
        if (mapToolStatusToItemStatus(toolCall.status) !== "failed") {
            return items;
        }
        const companion = buildFailedFileDiagnosticItem(
            itemId,
            turnId,
            createdAt,
            toolCall,
            items,
            previousItems,
        );
        return companion ? [...items, companion] : items;
    };
    if ((kind === "edit" || kind === "delete" || kind === "move") && toolCall.diffs.length > 1) {
        const status = mapToolStatusToItemStatus(toolCall.status);
        const prevFileByPath = new Map<string, SdkFileChangeItem>();
        const prevAggregateItems: SdkToolCallItem[] = [];
        if (previousItems) {
            for (const prev of previousItems) {
                if (prev.kind === "file_change") {
                    const prevKey = canonicalizeFileCardPathKey(prev.path, workspaceRoot);
                    if (!prevFileByPath.has(prevKey)) {
                        prevFileByPath.set(prevKey, prev);
                    }
                } else if (
                    prev.kind === "tool_call" &&
                    (prev.id === itemId || prev.id.startsWith(`${itemId}:patch`))
                ) {
                    prevAggregateItems.push(prev);
                }
            }
        }
        const resolvedPaths = toolCall.diffs.map((entry, idx) =>
            entry.path === undefined && entry.patch !== undefined
                ? undefined
                : (entry.path ?? toolCall.locations[idx] ?? toolCall.title ?? `file-${idx + 1}`),
        );
        const hasAggregateDiff = toolCall.diffs.some(
            (entry) => entry.path === undefined && entry.patch !== undefined,
        );
        const newFilePathSet = new Set(
            resolvedPaths
                .filter((p): p is string => p !== undefined)
                .map((p) => canonicalizeFileCardPathKey(p, workspaceRoot)),
        );
        // When an edit initially started without per-file details (e.g. a single placeholder
        // `"Apply patch"` item under `itemId`), reuse `itemId` for the first concrete file so the
        // initial running placeholder is replaced in place rather than left orphaned in the transcript.
        // Do NOT steal `itemId` from an existing aggregate patch card that is still present.
        const initialPlaceholder =
            previousItems?.length === 1 && previousItems[0].id === itemId
                ? previousItems[0]
                : undefined;
        const placeholderIsRetainedAggregate =
            hasAggregateDiff && prevAggregateItems.some((agg) => agg.id === itemId);
        let canReusePlaceholderId =
            initialPlaceholder !== undefined &&
            !placeholderIsRetainedAggregate &&
            ((initialPlaceholder.kind === "file_change" &&
                initialPlaceholder.diff === undefined &&
                !newFilePathSet.has(
                    canonicalizeFileCardPathKey(initialPlaceholder.path, workspaceRoot),
                )) ||
                (initialPlaceholder.kind !== "file_change" &&
                    !(
                        initialPlaceholder.kind === "tool_call" &&
                        initialPlaceholder.output !== undefined &&
                        initialPlaceholder.output.length > 0
                    )));
        const usedIds = new Set<string>();
        const matchedPrevAggregateIndices = new Set<number>();
        let aggregateIndex = 0;
        const multiItems: SdkTurnItem[] = toolCall.diffs.map((entry, idx) => {
            if (entry.path === undefined && entry.patch !== undefined) {
                let reusedAggId: string | undefined;
                const exactPrevIdx = prevAggregateItems.findIndex(
                    (prev, pIdx) =>
                        !matchedPrevAggregateIndices.has(pIdx) &&
                        !usedIds.has(prev.id) &&
                        prev.output === entry.patch,
                );
                if (exactPrevIdx !== -1) {
                    matchedPrevAggregateIndices.add(exactPrevIdx);
                    reusedAggId = prevAggregateItems[exactPrevIdx].id;
                } else {
                    const fallbackPrevIdx = prevAggregateItems.findIndex(
                        (prev, pIdx) =>
                            !matchedPrevAggregateIndices.has(pIdx) && !usedIds.has(prev.id),
                    );
                    if (fallbackPrevIdx !== -1) {
                        matchedPrevAggregateIndices.add(fallbackPrevIdx);
                        reusedAggId = prevAggregateItems[fallbackPrevIdx].id;
                    }
                }
                let subItemId =
                    reusedAggId ??
                    (aggregateIndex === 0
                        ? `${itemId}:patch`
                        : `${itemId}:patch-${aggregateIndex}`);
                aggregateIndex += 1;
                if (usedIds.has(subItemId)) {
                    let dup = 2;
                    while (usedIds.has(`${subItemId}#${dup}`)) dup += 1;
                    subItemId = `${subItemId}#${dup}`;
                }
                usedIds.add(subItemId);
                const aggregateItem: SdkToolCallItem = {
                    id: subItemId,
                    turnId,
                    createdAt,
                    kind: "tool_call",
                    toolName: toolCall.title
                        ? `${toolCall.title} (aggregate patch)`
                        : "Aggregate patch",
                    status,
                    output: entry.patch,
                };
                return aggregateItem;
            }
            const path = resolvedPaths[idx] ?? `file-${idx + 1}`;
            const prevFile = prevFileByPath.get(canonicalizeFileCardPathKey(path, workspaceRoot));
            let subItemId: string;
            if (prevFile) {
                subItemId = prevFile.id;
            } else if (canReusePlaceholderId) {
                subItemId = itemId;
                canReusePlaceholderId = false;
            } else {
                subItemId = `${itemId}:file:${encodeURIComponent(path)}`;
            }
            if (usedIds.has(subItemId)) {
                let dup = 2;
                while (usedIds.has(`${subItemId}#${dup}`)) dup += 1;
                subItemId = `${subItemId}#${dup}`;
            }
            usedIds.add(subItemId);
            const operation: SdkFileChangeItem["operation"] =
                entry.operation ??
                (kind === "delete" ? "delete" : kind === "move" ? "rename" : "edit");
            const diff = formatSingleDiffText(entry, sharedDiffBudget) ?? prevFile?.diff;
            const item: SdkFileChangeItem = {
                id: subItemId,
                turnId,
                createdAt,
                kind: "file_change",
                path,
                operation,
                ...(diff !== undefined ? { diff } : {}),
                status,
            };
            return item;
        });
        return attachFailedFileDiagnostic(multiItems);
    }
    if (
        (kind === "edit" || kind === "delete" || kind === "move") &&
        toolCall.diffs.length === 1 &&
        previousItems &&
        previousItems.length > 0
    ) {
        const onlyDiff = toolCall.diffs[0];
        if (onlyDiff.path === undefined && onlyDiff.patch !== undefined) {
            const matchingAgg =
                previousItems.find(
                    (prev): prev is SdkToolCallItem =>
                        prev.kind === "tool_call" &&
                        (prev.id === itemId || prev.id.startsWith(`${itemId}:patch`)) &&
                        prev.output === onlyDiff.patch,
                ) ??
                previousItems.find(
                    (prev): prev is SdkToolCallItem =>
                        prev.kind === "tool_call" &&
                        (prev.id === itemId || prev.id.startsWith(`${itemId}:patch`)),
                );
            if (matchingAgg) {
                return attachFailedFileDiagnostic([
                    buildCanonicalToolItem(
                        matchingAgg.id,
                        turnId,
                        createdAt,
                        toolCall,
                        matchingAgg,
                        sharedDiffBudget,
                    ),
                ]);
            }
            if (
                previousItems.some(
                    (prev) =>
                        prev.id === itemId &&
                        prev.kind === "file_change" &&
                        prev.diff !== undefined,
                )
            ) {
                return attachFailedFileDiagnostic([
                    buildCanonicalToolItem(
                        `${itemId}:patch`,
                        turnId,
                        createdAt,
                        toolCall,
                        undefined,
                        sharedDiffBudget,
                    ),
                ]);
            }
        } else {
            const path =
                onlyDiff.path ??
                toolCall.locations[0] ??
                (toolCall.changedPaths !== "unknown" ? toolCall.changedPaths[0] : undefined);
            if (path) {
                const targetKey = canonicalizeFileCardPathKey(path, workspaceRoot);
                const matchingPrev = previousItems.find(
                    (prev): prev is SdkFileChangeItem =>
                        prev.kind === "file_change" &&
                        canonicalizeFileCardPathKey(prev.path, workspaceRoot) === targetKey,
                );
                if (matchingPrev) {
                    return attachFailedFileDiagnostic([
                        buildCanonicalToolItem(
                            matchingPrev.id,
                            turnId,
                            createdAt,
                            toolCall,
                            matchingPrev,
                            sharedDiffBudget,
                            workspaceRoot,
                        ),
                    ]);
                }
                if (
                    previousItems.some(
                        (prev) =>
                            prev.id === itemId &&
                            prev.kind === "file_change" &&
                            prev.diff !== undefined &&
                            canonicalizeFileCardPathKey(prev.path, workspaceRoot) !== targetKey,
                    )
                ) {
                    return attachFailedFileDiagnostic([
                        buildCanonicalToolItem(
                            `${itemId}:file:${encodeURIComponent(path)}`,
                            turnId,
                            createdAt,
                            toolCall,
                            undefined,
                            sharedDiffBudget,
                            workspaceRoot,
                        ),
                    ]);
                }
            }
        }
    }
    if (kind === "search") {
        const prevSearch = previousItems?.find(
            (prev): prev is SdkFileSearchItem => prev.kind === "file_search",
        );
        const rawInput = isRecord(toolCall.rawInput) ? toolCall.rawInput : undefined;
        const query =
            asNonEmptyString(rawInput?.query) ??
            asNonEmptyString(rawInput?.pattern) ??
            toolCall.title ??
            prevSearch?.query ??
            "search";
        const pattern = asNonEmptyString(rawInput?.pattern);
        const status = mapToolStatusToItemStatus(toolCall.status);
        const parsed = parseAcpSearchOutput(toolCall);
        if (parsed.unparsedOutput !== undefined && !parsed.matches) {
            const rawToolItem: SdkToolCallItem = {
                id: itemId,
                turnId,
                createdAt,
                kind: "tool_call",
                toolName: toolCall.name ?? toolCall.title ?? "search",
                inputSummary: query,
                output: parsed.unparsedOutput,
                status,
            };
            return [rawToolItem];
        }
        const matches = parsed.matches ?? prevSearch?.matches;
        const totalMatches = parsed.totalMatches ?? prevSearch?.totalMatches;
        const searchItem: SdkFileSearchItem = {
            id: itemId,
            turnId,
            createdAt,
            kind: "file_search",
            query,
            ...(pattern !== undefined ? { pattern } : {}),
            ...(matches !== undefined ? { matches } : {}),
            ...(totalMatches !== undefined ? { totalMatches } : {}),
            status,
        };
        const companionOutput = parsed.unparsedOutput;
        if (companionOutput !== undefined) {
            const companionItem: SdkToolCallItem = {
                id: `${itemId}:output`,
                turnId,
                createdAt,
                kind: "tool_call",
                toolName: toolCall.name ?? toolCall.title ?? "search",
                inputSummary: query,
                output: companionOutput,
                status,
            };
            return [searchItem, companionItem];
        }
        return [searchItem];
    }
    return attachFailedFileDiagnostic([
        buildCanonicalToolItem(
            itemId,
            turnId,
            createdAt,
            toolCall,
            previousItems?.find((prev) => prev.id === itemId) ?? previousItems?.[0],
            sharedDiffBudget,
            workspaceRoot,
        ),
    ]);
}

function buildCanonicalToolItem(
    itemId: string,
    turnId: string,
    createdAt: string,
    toolCall: AcpNormalizedToolCall,
    previous?: SdkTurnItem,
    diffBudget?: SnapshotDiffBudget,
    workspaceRoot?: string,
): SdkTurnItem {
    const status = mapToolStatusToItemStatus(toolCall.status);
    const kind = toolCall.kind ?? "other";

    if (kind === "execute") {
        const prevCmd = previous?.kind === "command_execution" ? previous : undefined;
        const cwd = toolCall.cwd ?? prevCmd?.cwd;
        const item: SdkCommandExecutionItem = {
            id: itemId,
            turnId,
            createdAt,
            kind: "command_execution",
            command: toolCall.command ?? prevCmd?.command ?? toolCall.title ?? "command",
            ...(cwd !== undefined ? { cwd } : {}),
            status,
            output: toolCall.outputText ?? prevCmd?.output ?? "",
        };
        return item;
    }

    if (kind === "edit" || kind === "delete" || kind === "move") {
        const firstDiff = toolCall.diffs[0];
        if (firstDiff && firstDiff.path === undefined && firstDiff.patch !== undefined) {
            const aggregateItem: SdkToolCallItem = {
                id: itemId,
                turnId,
                createdAt,
                kind: "tool_call",
                toolName: toolCall.title
                    ? `${toolCall.title} (aggregate patch)`
                    : "Aggregate patch",
                status,
                output: firstDiff.patch,
            };
            return aggregateItem;
        }
        const prevFile = previous?.kind === "file_change" ? previous : undefined;
        const path =
            firstDiff?.path ??
            toolCall.locations[0] ??
            (toolCall.changedPaths !== "unknown" ? toolCall.changedPaths[0] : undefined) ??
            prevFile?.path ??
            toolCall.title ??
            "file";
        const operation: SdkFileChangeItem["operation"] =
            firstDiff?.operation ??
            (kind === "delete" ? "delete" : kind === "move" ? "rename" : "edit");
        const sameFilePrev =
            prevFile &&
            canonicalizeFileCardPathKey(prevFile.path, workspaceRoot) ===
                canonicalizeFileCardPathKey(path, workspaceRoot)
                ? prevFile
                : undefined;
        const diff = formatDiffText(toolCall, diffBudget) ?? sameFilePrev?.diff;
        const item: SdkFileChangeItem = {
            id: itemId,
            turnId,
            createdAt,
            kind: "file_change",
            path,
            operation,
            ...(diff !== undefined ? { diff } : {}),
            status,
        };
        return item;
    }

    if (kind === "read") {
        const prevRead = previous?.kind === "file_read" ? previous : undefined;
        const path =
            toolCall.locations[0] ??
            (toolCall.changedPaths !== "unknown" ? toolCall.changedPaths[0] : undefined) ??
            prevRead?.path ??
            toolCall.title ??
            "file";
        const content = toolCall.outputText ?? prevRead?.content;
        const item: SdkFileReadItem = {
            id: itemId,
            turnId,
            createdAt,
            kind: "file_read",
            path,
            ...(content !== undefined ? { content } : {}),
            status,
        };
        return item;
    }

    if (kind === "search") {
        const prevSearch = previous?.kind === "file_search" ? previous : undefined;
        const rawInput = isRecord(toolCall.rawInput) ? toolCall.rawInput : undefined;
        const query =
            asNonEmptyString(rawInput?.query) ??
            asNonEmptyString(rawInput?.pattern) ??
            toolCall.title ??
            prevSearch?.query ??
            "search";
        const item: SdkFileSearchItem = {
            id: itemId,
            turnId,
            createdAt,
            kind: "file_search",
            query,
            status,
        };
        return item;
    }

    const prevTool = previous?.kind === "tool_call" ? previous : undefined;
    let inputJson = prevTool?.inputJson;
    if (toolCall.rawInput !== undefined) {
        const serialized = serializeToolRawInput(toolCall.rawInput);
        if (serialized !== undefined) {
            inputJson = serialized;
        }
    }
    const output = toolCall.outputText ?? prevTool?.output;
    const item: SdkToolCallItem = {
        id: itemId,
        turnId,
        createdAt,
        kind: "tool_call",
        toolName: toolCall.name ?? toolCall.title ?? prevTool?.toolName ?? "tool",
        ...(toolCall.title ? { inputSummary: toolCall.title } : {}),
        ...(inputJson !== undefined ? { inputJson } : {}),
        ...(output !== undefined ? { output } : {}),
        ...(toolCall.outputImages !== undefined ? { outputImages: toolCall.outputImages } : {}),
        ...(prevTool?.htmlRender ? { htmlRender: prevTool.htmlRender } : {}),
        status,
    };
    return item;
}

function mergeAcpToolCall(
    previous: AcpNormalizedToolCall | undefined,
    next: AcpNormalizedToolCall,
    workspaceRoot?: string,
): AcpNormalizedToolCall {
    if (!previous) return next;
    const locations = [...previous.locations];
    for (const loc of next.locations) {
        if (!locations.includes(loc)) locations.push(loc);
    }
    const preserveTrackedMcp =
        previous.mcpTool &&
        !next.mcpTool &&
        !next.explicitCommand &&
        (!next.name || next.name === "call_mcp_tool");
    const mcpTool = next.mcpTool ?? (preserveTrackedMcp ? previous.mcpTool : undefined);
    const mergedKind = preserveTrackedMcp ? previous.kind : (next.kind ?? previous.kind);
    const mergedName = preserveTrackedMcp ? previous.name : (next.name ?? previous.name);
    const emptyInput = isRecord(next.rawInput) && Object.keys(next.rawInput).length === 0;
    const mergedRawInput =
        next.rawInput !== undefined && !(mcpTool && emptyInput) ? next.rawInput : previous.rawInput;
    const mergedExplicitCommand = next.explicitCommand ?? previous.explicitCommand;
    const mergedCwd = next.cwd ?? previous.cwd;
    const rawDiffs = next.diffs.length > 0 ? next.diffs : previous.diffs;
    return {
        toolCallId: next.toolCallId,
        name: mergedName,
        ...(mcpTool ? { mcpTool } : {}),
        title: next.title ?? previous.title,
        kind: mergedKind,
        status: next.status ?? previous.status,
        ...(mergedExplicitCommand !== undefined ? { explicitCommand: mergedExplicitCommand } : {}),
        command: mcpTool ? undefined : (mergedExplicitCommand ?? next.command ?? previous.command),
        ...(mergedCwd !== undefined ? { cwd: mergedCwd } : {}),
        outputText: next.outputText ?? previous.outputText,
        // Raw `images` are consumed by `recordToolImages`; only the accumulated state carries forward.
        ...(previous.imageKeys !== undefined ? { imageKeys: previous.imageKeys } : {}),
        ...(previous.outputImages !== undefined ? { outputImages: previous.outputImages } : {}),
        diffs: resolveDiffOperationsFromRawInput(
            rawDiffs,
            mergedRawInput,
            mergedKind,
            workspaceRoot,
        ),
        locations,
        changedPaths: mergeAcpChangedPaths(previous.changedPaths, next.changedPaths),
        rawInput: mergedRawInput,
        rawOutput: next.rawOutput !== undefined ? next.rawOutput : previous.rawOutput,
    };
}

function deriveInitialApprovalPolicy(
    agentType: AcpAgentType,
    agentOptions: SdkDriverStartContext["agentOptions"],
): ApprovalPolicyMode {
    if (agentType === "opencode" && agentOptions?.type === "opencode") {
        return agentOptions.autoApprove ? "workspace" : "manual";
    }
    if (agentType === "kimi" && agentOptions?.type === "kimi") {
        if (agentOptions.permissionMode === "yolo") return "bypass";
        if (agentOptions.permissionMode === "auto") return "workspace";
        return "manual";
    }
    if (agentType === "antigravity" && agentOptions?.type === "antigravity") {
        if (agentOptions.dangerouslySkipPermissions) return "bypass";
        if (agentOptions.mode === "accept-edits" || agentOptions.mode === "auto") {
            return "workspace";
        }
        return "manual";
    }
    return "manual";
}

/**
 * Maps Taskflow's logical mode onto the native ACP mode sent to agents whose native
 * autonomous modes (`auto`, `accept-edits`, `yolo`) bypass `session/request_permission`.
 * Keeping those agents in native `"default"` routes client-mediated operations through
 * Taskflow's workspace-scoped approval guard (or bypass policy) while keeping interactive
 * questions working. Note: `agy acp` 1.5.30 has no CLI `--settings` override or ACP capability
 * to suppress pre-existing user-saved `permissions.allow` grants in Antigravity's own settings;
 * native `"default"` is its strictest interactive execution mode.
 */
function isWorkspaceAutoApprovableToolKind(toolKind: string): boolean {
    return (
        toolKind === "edit" || toolKind === "delete" || toolKind === "move" || toolKind === "read"
    );
}

function mapGuardedModeToAcp(agentType: AcpAgentType, mode: string): string {
    if (agentType === "antigravity") {
        if (mode === "plan") return "plan";
        if (mode === "manual" || mode === "default" || mode === "accept-edits" || mode === "auto") {
            return "default";
        }
        return mode;
    }
    if (agentType === "kimi") {
        if (mode === "plan") return "plan";
        if (mode === "manual" || mode === "default" || mode === "auto" || mode === "yolo") {
            return "default";
        }
        return mode;
    }
    return mode;
}

function isGuardedVirtualMode(agentType: AcpAgentType, mode: string | undefined): boolean {
    if (!mode) return false;
    if (agentType === "antigravity") {
        return mode === "auto" || mode === "accept-edits";
    }
    if (agentType === "kimi") {
        return mode === "auto" || mode === "yolo";
    }
    return false;
}

function extractPromptResponseUsage(result: unknown): SdkUsageTotals | undefined {
    if (!isRecord(result) || !isRecord(result.usage)) return undefined;
    const raw = result.usage;
    const inputTokens = asNumber(raw.inputTokens) ?? asNumber(raw.input_tokens);
    const outputTokens = asNumber(raw.outputTokens) ?? asNumber(raw.output_tokens);
    const cacheReadTokens = asNumber(raw.cachedReadTokens) ?? asNumber(raw.cacheReadTokens);
    const cacheWriteTokens = asNumber(raw.cachedWriteTokens) ?? asNumber(raw.cacheWriteTokens);
    const totals: SdkUsageTotals = {
        ...(inputTokens !== undefined ? { inputTokens } : {}),
        ...(outputTokens !== undefined ? { outputTokens } : {}),
        ...(cacheReadTokens !== undefined ? { cacheReadTokens } : {}),
        ...(cacheWriteTokens !== undefined ? { cacheWriteTokens } : {}),
    };
    return Object.keys(totals).length > 0 ? totals : undefined;
}

function extractPromptResponseError(result: unknown): string | undefined {
    if (!isRecord(result) || result.error === undefined || result.error === null) {
        return undefined;
    }
    if (typeof result.error === "string" && result.error.trim().length > 0) {
        return result.error.trim();
    }
    if (isRecord(result.error)) {
        return asNonEmptyString(result.error.message);
    }
    return undefined;
}

function permissionModeToApprovalPolicy(permissionMode: string): ApprovalPolicyMode {
    if (permissionMode === "yolo" || permissionMode === "bypassPermissions") {
        return "bypass";
    }
    if (
        permissionMode === "auto" ||
        permissionMode === "acceptEdits" ||
        permissionMode === "accept-edits"
    ) {
        return "workspace";
    }
    return "manual";
}

function approvalPolicyToPermissionMode(
    agentType: AcpAgentType,
    policy: ApprovalPolicyMode,
): string {
    if (policy === "bypass") {
        return agentType === "kimi" ? "yolo" : "bypassPermissions";
    }
    if (policy === "workspace") {
        return "auto";
    }
    return "manual";
}

function mapStopReasonToTurnStatus(
    stopReason: string | undefined,
    errorMessage?: string,
): Exclude<SdkTurnStatus, "running"> {
    if (errorMessage) return "failed";
    if (stopReason === "cancelled" || stopReason === "canceled") return "interrupted";
    if (stopReason === "error" || stopReason === "failed" || stopReason === "refusal") {
        return "failed";
    }
    return "completed";
}

function resolveStopReasonError(
    stopReason: string | undefined,
    errorMessage?: string,
): string | undefined {
    if (errorMessage) return errorMessage;
    if (stopReason === "refusal") {
        return "Agent refused to respond to this prompt (stopReason: refusal)";
    }
    return undefined;
}

export class AcpDriver implements SdkSessionDriver {
    readonly supportedAgents: readonly [AcpAgentType];
    readonly managesProcessTree = true;

    private readonly agentType: AcpAgentType;
    private readonly cliName: string;
    private readonly createRpcClient: (options: JsonRpcStdioClientOptions) => AcpRpcClient;
    private readonly resolveExecutable: (cliName: string, pathEnv: string) => string | null;
    private readonly buildPath: () => string;
    private readonly baseEnv: () => NodeJS.ProcessEnv;
    private readonly writeInstructionFile: (
        prefix: string,
        content: string,
        opts?: { dir?: string; filename?: string },
    ) => Promise<string>;
    private readonly checkPathInsideWorkspace: (
        candidatePath: string,
        workspaceRoot: string,
    ) => Promise<boolean>;
    private readonly verifyOpenCodeApprovalPlugin: (
        readyFile: string,
        expectedNonce: string,
    ) => Promise<boolean>;
    private readonly stopProcessTree?: StopProcess;
    private readonly clientVersion: string;
    private readonly initTimeoutMs: number;
    private readonly interruptTimeoutMs: number;
    private readonly kimiCommandsWaitTimeoutMs: number;
    private readonly activeClients = new Set<AcpRpcClient>();

    constructor(agentType: AcpAgentType, deps: AcpDriverDeps = {}) {
        this.agentType = agentType;
        this.cliName = ACP_CLI_NAMES[agentType];
        this.supportedAgents = [agentType] as const;
        this.createRpcClient =
            deps.createRpcClient ?? ((options) => new JsonRpcStdioClient(options));
        this.resolveExecutable =
            deps.resolveExecutable ?? ((cli, pathEnv) => Bun.which(cli, { PATH: pathEnv }));
        this.buildPath = deps.buildPath ?? buildShellPath;
        this.baseEnv = deps.baseEnv ?? (() => process.env);
        this.writeInstructionFile = deps.writeInstructionFile ?? writeAgentInstructionFile;
        this.checkPathInsideWorkspace = deps.isPathInsideWorkspace ?? isPathInsideWorkspace;
        this.verifyOpenCodeApprovalPlugin =
            deps.verifyOpenCodeApprovalPlugin ??
            (deps.createRpcClient ? async () => true : defaultVerifyOpenCodeApprovalPlugin);
        this.stopProcessTree = deps.stopProcessTree;
        this.clientVersion = deps.clientVersion ?? appPackage.version;
        this.initTimeoutMs = deps.initTimeoutMs ?? DEFAULT_INIT_TIMEOUT_MS;
        this.interruptTimeoutMs = deps.interruptTimeoutMs ?? DEFAULT_INTERRUPT_TIMEOUT_MS;
        this.kimiCommandsWaitTimeoutMs =
            deps.kimiCommandsWaitTimeoutMs ?? DEFAULT_KIMI_COMMANDS_WAIT_MS;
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
            throw new Error(`ACP (${this.agentType}) SDK startup was aborted`);
        }

        if (
            this.agentType === "antigravity" &&
            ctx.agentOptions?.type === "antigravity" &&
            ctx.agentOptions.remoteControl
        ) {
            throw new Error(
                "Antigravity Remote Control (--remote-control) is not supported in SDK (ACP) mode; launch in CLI mode or disable Remote Control.",
            );
        }

        const shellPath = this.buildPath();
        const binPath = this.resolveExecutable(this.cliName, shellPath);
        if (!binPath) {
            throw new Error(
                `ACP CLI executable ("${this.cliName}") for "${this.agentType}" was not found on PATH`,
            );
        }

        const childEnv: Record<string, string | undefined> = {};
        for (const [key, value] of Object.entries(this.baseEnv())) {
            if (SCRUBBED_INHERITED_ENV_KEYS.has(key)) continue;
            childEnv[key] = value;
        }
        childEnv.PATH = shellPath;
        for (const [key, value] of Object.entries(ctx.env)) {
            childEnv[key] = value;
        }
        if (this.agentType === "kimi") {
            childEnv.KIMI_CODE_NO_AUTO_UPDATE = "1";
            childEnv.KIMI_MCP_TOOL_TIMEOUT_MS ??= String(MCP_CALL_LIMIT_MS);
        }

        let systemPromptInjected = false;
        let openCodePluginReadyFile: string | undefined;
        let openCodePluginReadyNonce: string | undefined;
        if (this.agentType === "opencode") {
            const instructions: string[] = [];
            if (ctx.systemPrompt.trim().length > 0) {
                const promptPath = await this.writeInstructionFile(
                    "taskflow-agent-prompt-sdk-",
                    ctx.systemPrompt,
                    { dir: dirname(ctx.skillPath) },
                );
                if (ctx.signal?.aborted) {
                    throw new Error(`ACP (${this.agentType}) SDK startup was aborted`);
                }
                instructions.push(promptPath);
                systemPromptInjected = true;
            }
            const pluginIndexPath = await this.writeInstructionFile(
                "taskflow-opencode-approval-plugin-",
                OPENCODE_APPROVAL_PLUGIN_SOURCE,
                { dir: dirname(ctx.skillPath), filename: "index.js" },
            );
            if (ctx.signal?.aborted) {
                throw new Error(`ACP (${this.agentType}) SDK startup was aborted`);
            }
            openCodePluginReadyNonce = randomUUID();
            openCodePluginReadyFile = join(
                dirname(pluginIndexPath),
                `.ready-${openCodePluginReadyNonce}`,
            );
            childEnv.TASKFLOW_OPENCODE_PLUGIN_READY_FILE = openCodePluginReadyFile;
            childEnv.TASKFLOW_OPENCODE_PLUGIN_READY_NONCE = openCodePluginReadyNonce;
            // Route non-denied OpenCode 2.0.29 shell/edit/external_directory actions through ACP
            // `session/request_permission` via the `permission.hook("evaluate")` plugin without
            // overriding explicit project or Plan-mode `deny` rules, pin `default_agent: "build"`,
            // and deny subagent delegation (`task: "deny"`).
            childEnv.OPENCODE_CONFIG_CONTENT = JSON.stringify({
                ...(instructions.length > 0 ? { instructions } : {}),
                default_agent: "build",
                plugins: [dirname(pluginIndexPath)],
                permission: {
                    task: "deny",
                },
            });
        }

        const argv = [binPath, "acp"];
        if (this.agentType === "antigravity" && ctx.agentOptions?.type === "antigravity") {
            if (ctx.agentOptions.sandbox === true) {
                argv.push("--sandbox");
            } else if (ctx.agentOptions.sandbox === false) {
                argv.push("--sandbox=false");
            }
        }

        let started = false;
        let closing = false;
        let closed = false;
        let forceStopping = false;
        let suppressingLoadReplay = false;
        let processExitNotified = false;
        let exitNotified = false;
        let lastProcessExitCode: number | null = null;
        let processExitedDuringStartup = false;
        const startupExit: { info: JsonRpcExitInfo | null } = { info: null };
        const availableCommands = new Map<string, AcpAvailableCommand>();
        let receivedAvailableCommandsUpdate = false;
        let resolveAvailableCommandsReady!: () => void;
        const availableCommandsReadyPromise = new Promise<void>((resolve) => {
            resolveAvailableCommandsReady = resolve;
        });

        let capabilities: AcpInitializeCapabilities = {
            protocolGeneration: 1,
            mcpHttp: false,
            rawProtocolVersion: 1,
            supportsSessionResume: false,
            supportsLoadSession: false,
            supportsV2Resume: false,
            supportsAntigravitySystemPromptAppend: false,
            promptCapabilities: { image: false, audio: false, embeddedContext: false },
        };
        let acpSessionId = ctx.resumeNativeSessionId ?? "";
        let configOptions: AcpConfigOption[] = [];
        let sessionModes: AcpSessionModeState | undefined;
        let sessionModels: AcpSessionModelState | undefined;

        let currentModel: string | undefined;
        let currentEffort: string | undefined;
        let sessionDefaultModel: string | undefined;
        let sessionDefaultEffort: string | undefined;
        let sessionDefaultEffortCleared = false;
        let currentMode: string | undefined;
        let approvalPolicyMode: ApprovalPolicyMode;
        if (ctx.resumeNativeSessionId) {
            if (ctx.resumeConfig?.permissionMode !== undefined) {
                approvalPolicyMode = permissionModeToApprovalPolicy(
                    ctx.resumeConfig.permissionMode,
                );
            } else if (
                ctx.resumeConfig?.mode !== undefined &&
                (this.agentType === "antigravity" || this.agentType === "kimi")
            ) {
                approvalPolicyMode = permissionModeToApprovalPolicy(ctx.resumeConfig.mode);
            } else {
                // When resuming without verified policy history (e.g. a log truncated past 32 MiB
                // before compaction), fail closed to manual confirmation instead of falling back to
                // less restrictive initial launch options (`auto`/`yolo`/`dangerouslySkipPermissions`).
                approvalPolicyMode = "manual";
            }
        } else {
            approvalPolicyMode = deriveInitialApprovalPolicy(this.agentType, ctx.agentOptions);
        }
        let currentPermissionMode: string =
            ctx.resumeConfig?.permissionMode ??
            approvalPolicyToPermissionMode(this.agentType, approvalPolicyMode);
        const currentSandbox: string | undefined =
            this.agentType === "antigravity" &&
            ctx.agentOptions?.type === "antigravity" &&
            ctx.agentOptions.sandbox !== undefined
                ? ctx.agentOptions.sandbox
                    ? "sandbox"
                    : "none"
                : undefined;
        let logicalGuardedMode: string | undefined =
            this.agentType === "antigravity"
                ? ctx.resumeNativeSessionId
                    ? ctx.resumeConfig?.mode
                    : ctx.agentOptions?.type === "antigravity"
                      ? ctx.agentOptions.mode
                      : undefined
                : this.agentType === "kimi"
                  ? ctx.resumeNativeSessionId
                      ? (ctx.resumeConfig?.mode ?? ctx.resumeConfig?.permissionMode)
                      : ctx.agentOptions?.type === "kimi"
                        ? ctx.agentOptions.permissionMode
                        : undefined
                  : undefined;
        let kimiExitedPlanPendingSync = false;

        let activeTurn: ActiveTurnState | null = null;
        let sessionUsage: SdkUsageTotals | undefined = ctx.resumeUsage
            ? { ...ctx.resumeUsage }
            : undefined;
        let peerReportedCumulativeCostUsd: number | undefined;
        let cumulativeTurnUsage: SdkUsageTotals = ctx.resumeUsage ? { ...ctx.resumeUsage } : {};

        const addOptionalUsage = (
            a: number | undefined,
            b: number | undefined,
        ): number | undefined =>
            a !== undefined || b !== undefined ? (a ?? 0) + (b ?? 0) : undefined;

        const sumUsageTotals = (base: SdkUsageTotals, delta: SdkUsageTotals): SdkUsageTotals => {
            const inputTokens = addOptionalUsage(base.inputTokens, delta.inputTokens);
            const outputTokens = addOptionalUsage(base.outputTokens, delta.outputTokens);
            const cacheReadTokens = addOptionalUsage(base.cacheReadTokens, delta.cacheReadTokens);
            const cacheWriteTokens = addOptionalUsage(
                base.cacheWriteTokens,
                delta.cacheWriteTokens,
            );
            const totalCostUsd = addOptionalUsage(base.totalCostUsd, delta.totalCostUsd);
            return {
                ...(inputTokens !== undefined ? { inputTokens } : {}),
                ...(outputTokens !== undefined ? { outputTokens } : {}),
                ...(cacheReadTokens !== undefined ? { cacheReadTokens } : {}),
                ...(cacheWriteTokens !== undefined ? { cacheWriteTokens } : {}),
                ...(totalCostUsd !== undefined ? { totalCostUsd } : {}),
            };
        };

        const composeSessionUsage = (cumulative: SdkUsageTotals): SdkUsageTotals => {
            const effectiveCostUsd = peerReportedCumulativeCostUsd ?? cumulative.totalCostUsd;
            return {
                ...(sessionUsage ?? {}),
                ...(cumulative.inputTokens !== undefined
                    ? { inputTokens: cumulative.inputTokens }
                    : {}),
                ...(cumulative.outputTokens !== undefined
                    ? { outputTokens: cumulative.outputTokens }
                    : {}),
                ...(cumulative.cacheReadTokens !== undefined
                    ? { cacheReadTokens: cumulative.cacheReadTokens }
                    : {}),
                ...(cumulative.cacheWriteTokens !== undefined
                    ? { cacheWriteTokens: cumulative.cacheWriteTokens }
                    : {}),
                ...(effectiveCostUsd !== undefined ? { totalCostUsd: effectiveCostUsd } : {}),
            };
        };
        let dispatchingTurn = false;
        const pendingPrompts: PendingPrompt[] = [];
        const pendingRequests = new Map<string, PendingRequestEntry>();
        const inFlightRpcRequestKeys = new Set<string>();
        const cancelledRpcRequestKeys = new Set<string>();
        type PublishedPlanEntry =
            | {
                  kind: "proposed_plan";
                  itemId: string;
                  turnId: string;
                  createdAt: string;
                  markdown: string;
              }
            | {
                  kind: "todo_list";
                  itemId: string;
                  turnId: string;
                  createdAt: string;
              };
        const publishedPlans = new Map<string, PublishedPlanEntry>();
        if (ctx.resumeProposedPlans) {
            for (const plan of ctx.resumeProposedPlans) {
                if (plan.kind === "todo_list") {
                    publishedPlans.set(plan.planId, {
                        kind: "todo_list",
                        itemId: plan.itemId,
                        turnId: plan.turnId,
                        createdAt: plan.createdAt,
                    });
                } else {
                    publishedPlans.set(plan.planId, {
                        kind: "proposed_plan",
                        itemId: plan.itemId,
                        turnId: plan.turnId,
                        createdAt: plan.createdAt,
                        markdown: plan.markdown,
                    });
                }
            }
        }
        const retirePublishedPlan = (entry: PublishedPlanEntry): void => {
            if (entry.kind === "proposed_plan") {
                emitEvent({
                    type: "item.upsert",
                    item: {
                        id: entry.itemId,
                        turnId: entry.turnId,
                        createdAt: entry.createdAt,
                        kind: "proposed_plan",
                        markdown: entry.markdown,
                        streaming: false,
                        status: "rejected",
                    },
                });
            } else {
                emitEvent({
                    type: "item.upsert",
                    item: {
                        id: entry.itemId,
                        turnId: entry.turnId,
                        createdAt: entry.createdAt,
                        kind: "todo_list",
                        items: [],
                    },
                });
            }
        };
        let setConfigQueue: Promise<void> = Promise.resolve();

        /** `ctx.media` behind a synchronous teardown guard: nothing is written once close, force-stop, exit or launch cancellation has begun. */
        const media: SdkMediaSink = {
            claimHtmlPreviewImage: (itemId, previewId) => {
                if (closing || closed || forceStopping || exitNotified || ctx.signal?.aborted)
                    return null;
                return ctx.media.claimHtmlPreviewImage?.(itemId, previewId) ?? null;
            },
            saveToolImage: (itemId, index, base64, claimedMime) => {
                if (closing || closed || forceStopping || exitNotified || ctx.signal?.aborted) {
                    return null;
                }
                return ctx.media.saveToolImage(itemId, index, base64, claimedMime);
            },
        };

        const emitEvent = (event: SdkStreamEvent): void => {
            if (closing || closed || exitNotified) return;
            callbacks.onEvent(event);
        };

        /** Emits terminal teardown events (`request.resolved`, final `item.upsert`, `turn.completed`) before closing the stream. */
        const emitTerminalEvent = (event: SdkStreamEvent): void => {
            if (closed || exitNotified) return;
            callbacks.onEvent(event);
        };

        const notifyProcessExit = (): void => {
            if (processExitNotified) return;
            processExitNotified = true;
            callbacks.onProcessExit?.();
        };

        const notifyExit = (exitCode: number, error?: string): void => {
            if (exitNotified || !started) return;
            exitNotified = true;
            callbacks.onExit(exitCode, error);
        };

        const reconcilePeerModeTransition = (rawMode: string): void => {
            if (
                (this.agentType === "antigravity" || this.agentType === "kimi") &&
                currentMode === "plan" &&
                logicalGuardedMode === "plan" &&
                rawMode === "default"
            ) {
                const restoredPolicyMode = currentPermissionMode ?? "manual";
                approvalPolicyMode = permissionModeToApprovalPolicy(restoredPolicyMode);
                logicalGuardedMode = restoredPolicyMode;
                currentMode = isGuardedVirtualMode(this.agentType, restoredPolicyMode)
                    ? restoredPolicyMode
                    : "default";
                return;
            }
            if (
                (this.agentType === "antigravity" || this.agentType === "kimi") &&
                rawMode === "plan"
            ) {
                approvalPolicyMode = "manual";
                logicalGuardedMode = "plan";
                currentMode = "plan";
                return;
            }
            if (this.agentType === "opencode") {
                if (rawMode === "plan") {
                    approvalPolicyMode = "manual";
                    currentMode = "plan";
                    return;
                }
                if (
                    currentMode === "plan" &&
                    (rawMode === "build" ||
                        (capabilities.supportsV2Resume && rawMode === "default"))
                ) {
                    approvalPolicyMode = permissionModeToApprovalPolicy(
                        currentPermissionMode ?? "manual",
                    );
                    currentMode = rawMode;
                    return;
                }
            }
            if (isGuardedVirtualMode(this.agentType, logicalGuardedMode) && rawMode === "default") {
                currentMode = logicalGuardedMode;
            } else {
                if (this.agentType === "antigravity" || this.agentType === "kimi") {
                    logicalGuardedMode = rawMode;
                }
                currentMode = rawMode;
            }
        };

        const syncConfigFromOptions = (): void => {
            const modelOpt = findModelConfigOption(configOptions);
            if (modelOpt) currentModel = modelOpt.currentValue;
            else if (sessionModels?.currentModelId) currentModel = sessionModels.currentModelId;

            const effortOpt = findThoughtLevelConfigOption(configOptions);
            if (effortOpt) {
                currentEffort = effortOpt.currentValue;
            } else if (configOptions.length > 0 && currentEffort !== undefined) {
                // Peer replaced `configOptions` without a thought_level option (e.g. switching to
                // a non-thinking model); emit `""` so `SdkSessionManager` clears stale `effort`.
                currentEffort = "";
            }

            const modeOpt = findModeConfigOption(configOptions);
            const modeOptSupportsPlan =
                modeOpt !== undefined &&
                (modeOpt.options.length === 0 ||
                    modeOpt.options.some((opt) => opt.value === "plan"));
            const rawMode =
                !modeOptSupportsPlan && sessionModes?.currentModeId === "plan"
                    ? "plan"
                    : (modeOpt?.currentValue ?? sessionModes?.currentModeId);
            if (this.agentType === "kimi" && kimiExitedPlanPendingSync) {
                if (rawMode === "plan") {
                    const restoredMode =
                        logicalGuardedMode && isGuardedVirtualMode("kimi", logicalGuardedMode)
                            ? logicalGuardedMode
                            : "default";
                    currentMode = restoredMode;
                    if (modeOpt && modeOpt.type === "select") {
                        configOptions = configOptions.map((opt) =>
                            opt.id === modeOpt.id && opt.type === "select"
                                ? { ...opt, currentValue: "default" }
                                : opt,
                        );
                    }
                    if (sessionModes) {
                        sessionModes = { ...sessionModes, currentModeId: "default" };
                    }
                    return;
                }
                if (rawMode !== undefined) {
                    kimiExitedPlanPendingSync = false;
                }
            }
            if (rawMode !== undefined) {
                reconcilePeerModeTransition(rawMode);
            }
        };

        const buildConfigSnapshot = (): SdkSessionConfig => {
            const snapshot: SdkSessionConfig = {
                ...(currentModel !== undefined ? { model: currentModel } : {}),
                ...(currentEffort !== undefined ? { effort: currentEffort } : {}),
                ...(currentMode !== undefined ? { mode: currentMode } : {}),
                ...(currentPermissionMode !== undefined
                    ? { permissionMode: currentPermissionMode }
                    : {}),
                ...(currentSandbox !== undefined ? { sandbox: currentSandbox } : {}),
            };
            if (
                configOptions.length > 0 ||
                this.agentType === "kimi" ||
                sessionDefaultModel !== undefined ||
                sessionDefaultEffort !== undefined ||
                sessionDefaultEffortCleared
            ) {
                const optionMap: Record<string, unknown> = {};
                for (const opt of configOptions) {
                    optionMap[opt.id] = opt.currentValue;
                }
                if (this.agentType === "kimi") {
                    optionMap.taskflowContextDelivered = systemPromptInjected;
                }
                if (sessionDefaultModel !== undefined) {
                    optionMap.taskflowDefaultModel = sessionDefaultModel;
                }
                if (sessionDefaultEffort !== undefined) {
                    optionMap.taskflowDefaultEffort = sessionDefaultEffort;
                } else if (sessionDefaultEffortCleared) {
                    optionMap.taskflowDefaultEffort = "";
                }
                snapshot.options = optionMap;
            }
            return snapshot;
        };

        const encodeElicitationReply = (
            reply: AcpElicitationResponse,
            wrapAction: boolean,
        ): unknown => (wrapAction ? { action: reply } : reply);

        const APPROVAL_REFRESH_THROTTLE_MS = 50;
        const pendingApprovalRefreshToolIds = new Set<string>();
        const lastApprovalRefreshAtByToolId = new Map<string, number>();
        let approvalRefreshMicrotaskScheduled = false;
        let approvalRefreshTimer: ReturnType<typeof setTimeout> | null = null;

        const clearScheduledApprovalRefreshes = (): void => {
            pendingApprovalRefreshToolIds.clear();
            lastApprovalRefreshAtByToolId.clear();
            approvalRefreshMicrotaskScheduled = false;
            if (approvalRefreshTimer !== null) {
                clearTimeout(approvalRefreshTimer);
                approvalRefreshTimer = null;
            }
        };

        const cancelPendingRequests = (
            emitResolved: boolean,
            sendCancelledRpc: boolean,
            terminal = false,
            turnId?: string,
        ): void => {
            const entries = [...pendingRequests.values()].filter(
                (entry) => turnId === undefined || entry.turnId === turnId,
            );
            for (const entry of entries) {
                pendingRequests.delete(entry.requestId);
                if (entry.kind === "approval" && entry.toolCallId) {
                    pendingApprovalRefreshToolIds.delete(entry.toolCallId);
                    lastApprovalRefreshAtByToolId.delete(entry.toolCallId);
                }
            }
            if (pendingRequests.size === 0) {
                clearScheduledApprovalRefreshes();
            }
            const emit = terminal ? emitTerminalEvent : emitEvent;
            for (const entry of entries) {
                if (sendCancelledRpc && !entry.responder.settled) {
                    const cancelPayload =
                        entry.kind === "elicitation"
                            ? encodeElicitationReply({ action: "cancel" }, entry.wrapAction)
                            : { outcome: { outcome: "cancelled" } };
                    void entry.responder.respond(cancelPayload).catch(() => undefined);
                }
                if (emitResolved) {
                    if (entry.kind !== "elicitation" && entry.proposedPlan) {
                        emit({
                            type: "item.upsert",
                            item: {
                                id: entry.proposedPlan.itemId,
                                turnId: entry.turnId,
                                createdAt: entry.proposedPlan.createdAt,
                                kind: "proposed_plan",
                                markdown: entry.proposedPlan.markdown,
                                streaming: false,
                                status: "rejected",
                            },
                        });
                    }
                    emit({
                        type: "request.resolved",
                        requestId: entry.requestId,
                        decision: "deny",
                    });
                }
            }
        };

        const refreshPendingApprovalIfScopeChanged = (entry: PendingApprovalEntry): boolean => {
            if (!entry.toolCallId || entry.responder.settled) return false;
            const latestTrackedItem = activeTurn?.toolItems.get(entry.toolCallId);
            const latestTracked = latestTrackedItem?.acpToolCall;
            const preferTrackedCommand =
                (latestTrackedItem?.commandRevision ?? 0) > entry.initialCommandRevision;
            const preferTrackedCwd =
                (latestTrackedItem?.cwdRevision ?? 0) > entry.initialCwdRevision;
            const refreshed = normalizePermissionRequest(
                entry.rawParams,
                entry.rpcRequestId,
                latestTracked,
                {
                    agentType: this.agentType,
                    preferTrackedCommand,
                    preferTrackedCwd,
                    workspaceRoot: ctx.cwd,
                },
            );
            const nextScopeKey = buildApprovalScopeKey(refreshed);
            if (nextScopeKey === entry.shownScopeKey) {
                return false;
            }
            // Invalidate the stale approval card without answering the peer RPC, then open
            // a fresh card showing the updated target scope so the user confirms every target.
            pendingRequests.delete(entry.requestId);
            emitEvent({
                type: "request.resolved",
                requestId: entry.requestId,
                decision: "deny",
            });
            const newRequestId = randomUUID();
            const awaitingExplicitCommand =
                refreshed.requestKind === "command" && !refreshed.hasExplicitCommand;
            const detailTruncated = Boolean(refreshed.detailTruncated);
            const updatedEntry: PendingApprovalEntry = {
                ...entry,
                requestId: newRequestId,
                shownScopeKey: nextScopeKey,
                awaitingExplicitCommand,
                detailTruncated,
            };
            pendingRequests.set(newRequestId, updatedEntry);
            const updatedRequest: SdkPendingApprovalRequest = {
                requestId: newRequestId,
                sessionId: ctx.sessionId,
                turnId: entry.turnId,
                kind: "approval",
                requestKind: refreshed.requestKind,
                title: refreshed.title,
                ...(refreshed.detail !== undefined ? { detail: refreshed.detail } : {}),
                ...(detailTruncated ? { detailTruncated: true } : {}),
                ...(refreshed.command !== undefined ? { command: refreshed.command } : {}),
                ...(refreshed.filePath !== undefined ? { filePath: refreshed.filePath } : {}),
                ...(entry.proposedPlan !== undefined
                    ? { planItemId: entry.proposedPlan.itemId }
                    : {}),
                createdAt: new Date().toISOString(),
                options: awaitingExplicitCommand || detailTruncated ? ["deny"] : entry.decisions,
            };
            emitEvent({ type: "request.opened", request: updatedRequest });
            return true;
        };

        const flushPendingApprovalRefreshes = (): void => {
            approvalRefreshMicrotaskScheduled = false;
            if (approvalRefreshTimer !== null) {
                clearTimeout(approvalRefreshTimer);
                approvalRefreshTimer = null;
            }
            if (closed || closing || forceStopping || pendingApprovalRefreshToolIds.size === 0) {
                pendingApprovalRefreshToolIds.clear();
                return;
            }
            const now = Date.now();
            const dueToolIds: string[] = [];
            let nextDelayMs: number | null = null;
            for (const toolCallId of pendingApprovalRefreshToolIds) {
                const lastAt = lastApprovalRefreshAtByToolId.get(toolCallId);
                if (lastAt === undefined || now - lastAt >= APPROVAL_REFRESH_THROTTLE_MS) {
                    dueToolIds.push(toolCallId);
                } else {
                    const remaining = APPROVAL_REFRESH_THROTTLE_MS - (now - lastAt);
                    nextDelayMs =
                        nextDelayMs === null ? remaining : Math.min(nextDelayMs, remaining);
                }
            }
            for (const toolCallId of dueToolIds) {
                pendingApprovalRefreshToolIds.delete(toolCallId);
                let refreshedAny = false;
                for (const entry of [...pendingRequests.values()]) {
                    if (entry.kind === "approval" && entry.toolCallId === toolCallId) {
                        if (refreshPendingApprovalIfScopeChanged(entry)) {
                            refreshedAny = true;
                        }
                    }
                }
                if (refreshedAny) {
                    lastApprovalRefreshAtByToolId.set(toolCallId, now);
                }
            }
            if (nextDelayMs !== null && pendingApprovalRefreshToolIds.size > 0) {
                approvalRefreshTimer = setTimeout(() => {
                    approvalRefreshTimer = null;
                    flushPendingApprovalRefreshes();
                }, nextDelayMs);
            }
        };

        const refreshPendingApprovalsForToolCall = (toolCallId: string): void => {
            let hasMatchingApproval = false;
            for (const entry of pendingRequests.values()) {
                if (entry.kind === "approval" && entry.toolCallId === toolCallId) {
                    hasMatchingApproval = true;
                    break;
                }
            }
            if (!hasMatchingApproval) return;
            pendingApprovalRefreshToolIds.add(toolCallId);
            if (!approvalRefreshMicrotaskScheduled && approvalRefreshTimer === null) {
                approvalRefreshMicrotaskScheduled = true;
                queueMicrotask(flushPendingApprovalRefreshes);
            }
        };

        const finalizeActiveTurn = (
            status: Exclude<SdkTurnStatus, "running">,
            opts?: { usage?: SdkUsageTotals; error?: string; terminal?: boolean },
        ): void => {
            const turn = activeTurn;
            if (!turn || turn.settled) return;
            turn.settled = true;

            // Cancel and resolve any still-open requests belonging to the finishing turn so a
            // peer ending a turn via `state_update: idle` without `$/cancel_request` never
            // strands stale approval cards in the manager's attention state.
            cancelPendingRequests(true, !opts?.terminal, Boolean(opts?.terminal), turn.turnId);

            const emit = opts?.terminal ? emitTerminalEvent : emitEvent;
            const finishedAt = new Date().toISOString();

            for (const msg of turn.assistantMessages.values()) {
                if (!msg.streaming) continue;
                msg.streaming = false;
                emit({
                    type: "item.upsert",
                    item: {
                        id: msg.itemId,
                        turnId: turn.turnId,
                        createdAt: msg.createdAt,
                        kind: "assistant_message",
                        text: msg.text,
                        streaming: false,
                    },
                });
            }

            for (const msg of turn.reasoningMessages.values()) {
                if (!msg.streaming) continue;
                msg.streaming = false;
                emit({
                    type: "item.upsert",
                    item: {
                        id: msg.itemId,
                        turnId: turn.turnId,
                        createdAt: msg.createdAt,
                        kind: "reasoning",
                        text: msg.text,
                        streaming: false,
                    },
                });
            }

            const finalToolStatus: SdkItemStatus = status === "completed" ? "completed" : "failed";
            for (const tracked of turn.toolItems.values()) {
                if (
                    (tracked.pendingSearchChunks && tracked.pendingSearchChunks.length > 0) ||
                    tracked.rawSearchDeltaStreamed
                ) {
                    const combinedOutput =
                        tracked.pendingSearchChunks && tracked.pendingSearchChunks.length > 0
                            ? `${tracked.acpToolCall.outputText ?? ""}${tracked.pendingSearchChunks.join("")}`
                            : tracked.acpToolCall.outputText;
                    tracked.pendingSearchChunks = undefined;
                    tracked.rawSearchDeltaStreamed = false;
                    tracked.acpToolCall = {
                        ...tracked.acpToolCall,
                        ...(combinedOutput !== undefined ? { outputText: combinedOutput } : {}),
                    };
                    const rebuilt = buildCanonicalToolItems(
                        tracked.itemId,
                        turn.turnId,
                        tracked.createdAt,
                        tracked.acpToolCall,
                        tracked.canonicalItems,
                        undefined,
                        ctx.cwd,
                    );
                    const rebuiltIds = new Set(rebuilt.map((item) => item.id));
                    const displacedRunning: SdkTurnItem[] = [];
                    for (const prev of tracked.canonicalItems) {
                        if (rebuiltIds.has(prev.id)) continue;
                        if ("status" in prev && prev.status === "running") {
                            displacedRunning.push(prev);
                        }
                    }
                    tracked.canonicalItem = rebuilt[0];
                    tracked.canonicalItems = [...rebuilt, ...displacedRunning];
                    tracked.hasDeferredUpsert = true;
                }
                const flushDeferred = tracked.hasDeferredUpsert === true;
                tracked.hasDeferredUpsert = false;
                let settledRunning = false;
                for (let i = 0; i < tracked.canonicalItems.length; i += 1) {
                    const item = tracked.canonicalItems[i];
                    if ("status" in item && item.status === "running") {
                        settledRunning = true;
                        const updated = { ...item, status: finalToolStatus } as SdkTurnItem;
                        tracked.canonicalItems[i] = updated;
                        if (i === 0) {
                            tracked.canonicalItem = updated;
                        }
                        emit({ type: "item.upsert", item: updated });
                    } else if (flushDeferred) {
                        emit({ type: "item.upsert", item });
                    }
                }
                if (settledRunning && finalToolStatus === "failed") {
                    const companion = buildFailedFileDiagnosticItem(
                        tracked.itemId,
                        turn.turnId,
                        tracked.createdAt,
                        tracked.acpToolCall,
                        tracked.canonicalItems,
                        tracked.canonicalItems,
                    );
                    if (
                        companion &&
                        !tracked.canonicalItems.some((item) => item.id === companion.id)
                    ) {
                        tracked.canonicalItems.push(companion);
                        emit({ type: "item.upsert", item: companion });
                    }
                }
            }

            const perTurnUsage: SdkUsageTotals = {
                ...(turn.usage?.inputTokens !== undefined
                    ? { inputTokens: turn.usage.inputTokens }
                    : {}),
                ...(turn.usage?.outputTokens !== undefined
                    ? { outputTokens: turn.usage.outputTokens }
                    : {}),
                ...(turn.usage?.cacheReadTokens !== undefined
                    ? { cacheReadTokens: turn.usage.cacheReadTokens }
                    : {}),
                ...(turn.usage?.cacheWriteTokens !== undefined
                    ? { cacheWriteTokens: turn.usage.cacheWriteTokens }
                    : {}),
                ...(turn.usage?.totalCostUsd !== undefined
                    ? { totalCostUsd: turn.usage.totalCostUsd }
                    : {}),
                ...(opts?.usage ?? {}),
            };
            const turnUsage = Object.keys(perTurnUsage).length > 0 ? perTurnUsage : undefined;
            emit({
                type: "turn.completed",
                turnId: turn.turnId,
                status,
                finishedAt,
                ...(turnUsage !== undefined ? { usage: turnUsage } : {}),
                ...(opts?.error !== undefined ? { error: opts.error } : {}),
            });

            // Keep cumulative session totals in `session.usage` (emitted AFTER `turn.completed` so
            // `SdkSessionManager` retains cumulative session tokens and cost on the session snapshot
            // without overwriting earlier turns' token counts or copying session totals onto a turn).
            if (turnUsage !== undefined) {
                cumulativeTurnUsage = sumUsageTotals(cumulativeTurnUsage, turnUsage);
            }
            if (
                sessionUsage !== undefined ||
                turnUsage !== undefined ||
                peerReportedCumulativeCostUsd !== undefined
            ) {
                const mergedSessionUsage = composeSessionUsage(cumulativeTurnUsage);
                sessionUsage = mergedSessionUsage;
                emit({ type: "session.usage", usage: mergedSessionUsage });
            }

            activeTurn = null;
            if (!turn.v2IdleSettled) {
                turn.v2IdleSettled = true;
                turn.resolveV2Idle?.({ stopReason: "cancelled" });
            }
            turn.resolveTurnDone();
        };

        const handleSessionUpdateNotification = (params: unknown): void => {
            const normalized = normalizeSessionUpdate(params, {
                workspaceRoot: ctx.cwd,
                agentType: this.agentType,
            });
            if (!normalized) return;
            if (acpSessionId && normalized.sessionId !== acpSessionId) return;

            const { update, isReplay } = normalized;

            // Once startup and resume reconciliation have finished, ignore any delayed historical
            // updates marked `_meta.isReplay` so they never overwrite live mode or config state.
            if (isReplay && started) {
                return;
            }

            // Config and mode updates keep internal state accurate during initial load/resume.
            if (update.kind === "config_option_update") {
                const prevModel = currentModel;
                configOptions = update.configOptions;
                syncConfigFromOptions();
                if (
                    started &&
                    !suppressingLoadReplay &&
                    prevModel !== undefined &&
                    currentModel !== prevModel
                ) {
                    const updatedEffortOpt = findThoughtLevelConfigOption(configOptions);
                    if (updatedEffortOpt?.currentValue) {
                        sessionDefaultEffort = updatedEffortOpt.currentValue;
                        sessionDefaultEffortCleared = false;
                    } else if (sessionDefaultEffort !== undefined) {
                        sessionDefaultEffort = undefined;
                        sessionDefaultEffortCleared = true;
                    }
                }
                if (started && !suppressingLoadReplay) {
                    emitEvent({ type: "session.config", config: buildConfigSnapshot() });
                }
                return;
            }

            if (update.kind === "available_commands_update") {
                availableCommands.clear();
                for (const command of update.commands) {
                    availableCommands.set(command.name, command);
                }
                if (!receivedAvailableCommandsUpdate) {
                    receivedAvailableCommandsUpdate = true;
                    resolveAvailableCommandsReady();
                }
                return;
            }

            if (update.kind === "current_mode_update") {
                if (
                    this.agentType === "kimi" &&
                    kimiExitedPlanPendingSync &&
                    update.currentModeId === "plan"
                ) {
                    return;
                }
                if (this.agentType === "kimi" && update.currentModeId !== "plan") {
                    kimiExitedPlanPendingSync = false;
                }
                if (sessionModes) {
                    sessionModes = { ...sessionModes, currentModeId: update.currentModeId };
                }
                reconcilePeerModeTransition(update.currentModeId);
                if (started && !suppressingLoadReplay) {
                    emitEvent({ type: "session.config", config: buildConfigSnapshot() });
                }
                return;
            }

            // Suppress replayed transcript items during v1 `session/load` or when v2 marks `_meta.isReplay`.
            if (suppressingLoadReplay || isReplay) {
                return;
            }

            if (update.kind === "state_update") {
                if (
                    update.state === "idle" &&
                    activeTurn &&
                    activeTurn.promptDispatched &&
                    !activeTurn.v2IdleSettled
                ) {
                    activeTurn.v2IdleSettled = true;
                    const resolvedStopReason =
                        update.stopReason ??
                        (activeTurn.cancelRequested ? "cancelled" : "end_turn");
                    activeTurn.resolveV2Idle?.({
                        stopReason: resolvedStopReason,
                        ...(update.usage !== undefined ? { usage: update.usage } : {}),
                        ...(update.error !== undefined ? { error: update.error } : {}),
                    });
                }
                return;
            }

            if (update.kind === "usage_update") {
                if (update.context) {
                    sessionUsage = { ...sessionUsage, ...update.context };
                }
                if (update.usage) {
                    if (update.usage.totalCostUsd !== undefined) {
                        peerReportedCumulativeCostUsd = update.usage.totalCostUsd;
                    }
                    if (activeTurn) {
                        const { totalCostUsd: _cumulativeCost, ...perTurnTopLevel } = update.usage;
                        if (Object.keys(perTurnTopLevel).length > 0) {
                            activeTurn.usage = { ...activeTurn.usage, ...perTurnTopLevel };
                        }
                    } else {
                        sessionUsage = { ...sessionUsage, ...update.usage };
                    }
                }
                if (update.turnUsage && activeTurn) {
                    activeTurn.usage = { ...activeTurn.usage, ...update.turnUsage };
                }
                if (started) {
                    const liveUsage = activeTurn
                        ? composeSessionUsage(
                              activeTurn.usage
                                  ? sumUsageTotals(cumulativeTurnUsage, activeTurn.usage)
                                  : cumulativeTurnUsage,
                          )
                        : sessionUsage;
                    if (liveUsage !== undefined && Object.keys(liveUsage).length > 0) {
                        emitEvent({ type: "session.usage", usage: liveUsage });
                    }
                }
                return;
            }

            if (update.kind === "plan" && update.removed) {
                const withdrawn = publishedPlans.get(update.planId);
                if (withdrawn) {
                    publishedPlans.delete(update.planId);
                    activeTurn?.planItemIds.delete(update.planId);
                    retirePublishedPlan(withdrawn);
                }
                return;
            }

            const turn = activeTurn;
            if (!turn || turn.settled) return;

            const closeDefaultStreamingSegments = (): void => {
                if (turn.activeDefaultAssistantKey !== null) {
                    const prev = turn.assistantMessages.get(turn.activeDefaultAssistantKey);
                    if (prev && prev.streaming) {
                        prev.streaming = false;
                        emitEvent({
                            type: "item.upsert",
                            item: {
                                id: prev.itemId,
                                turnId: turn.turnId,
                                createdAt: prev.createdAt,
                                kind: "assistant_message",
                                text: prev.text,
                                streaming: false,
                            },
                        });
                    }
                    turn.activeDefaultAssistantKey = null;
                }
                if (turn.activeDefaultReasoningKey !== null) {
                    const prev = turn.reasoningMessages.get(turn.activeDefaultReasoningKey);
                    if (prev && prev.streaming) {
                        prev.streaming = false;
                        emitEvent({
                            type: "item.upsert",
                            item: {
                                id: prev.itemId,
                                turnId: turn.turnId,
                                createdAt: prev.createdAt,
                                kind: "reasoning",
                                text: prev.text,
                                streaming: false,
                            },
                        });
                    }
                    turn.activeDefaultReasoningKey = null;
                }
            };

            switch (update.kind) {
                case "agent_message_chunk": {
                    if (update.text.length === 0) return;
                    let key: string;
                    if (update.messageId) {
                        key = `id:${update.messageId}`;
                    } else {
                        if (turn.activeDefaultAssistantKey === null) {
                            turn.defaultAssistantSegment += 1;
                            turn.activeDefaultAssistantKey = `default:${turn.defaultAssistantSegment}`;
                        }
                        key = turn.activeDefaultAssistantKey;
                    }
                    const existing = turn.assistantMessages.get(key);
                    if (!existing) {
                        const itemId = update.messageId
                            ? `${turn.turnId}:assistant:${update.messageId}`
                            : `${turn.turnId}:assistant:seg-${turn.defaultAssistantSegment}`;
                        const createdAt = new Date().toISOString();
                        turn.assistantMessages.set(key, {
                            itemId,
                            createdAt,
                            text: update.text,
                            streaming: true,
                        });
                        emitEvent({
                            type: "item.upsert",
                            item: {
                                id: itemId,
                                turnId: turn.turnId,
                                createdAt,
                                kind: "assistant_message",
                                text: update.text,
                                streaming: true,
                            },
                        });
                    } else {
                        existing.text += update.text;
                        existing.streaming = true;
                        emitEvent({
                            type: "item.delta",
                            turnId: turn.turnId,
                            itemId: existing.itemId,
                            field: "text",
                            delta: update.text,
                        });
                    }
                    return;
                }
                case "agent_message": {
                    let key: string;
                    if (update.messageId) {
                        key = `id:${update.messageId}`;
                    } else {
                        if (turn.activeDefaultAssistantKey === null) {
                            turn.defaultAssistantSegment += 1;
                            turn.activeDefaultAssistantKey = `default:${turn.defaultAssistantSegment}`;
                        }
                        key = turn.activeDefaultAssistantKey;
                        turn.activeDefaultAssistantKey = null;
                    }
                    const existing = turn.assistantMessages.get(key);
                    const itemId =
                        existing?.itemId ??
                        (update.messageId
                            ? `${turn.turnId}:assistant:${update.messageId}`
                            : `${turn.turnId}:assistant:seg-${turn.defaultAssistantSegment}`);
                    const createdAt = existing?.createdAt ?? new Date().toISOString();
                    turn.assistantMessages.set(key, {
                        itemId,
                        createdAt,
                        text: update.text,
                        streaming: false,
                    });
                    emitEvent({
                        type: "item.upsert",
                        item: {
                            id: itemId,
                            turnId: turn.turnId,
                            createdAt,
                            kind: "assistant_message",
                            text: update.text,
                            streaming: false,
                        },
                    });
                    return;
                }
                case "agent_thought_chunk": {
                    if (update.text.length === 0) return;
                    let key: string;
                    if (update.messageId) {
                        key = `id:${update.messageId}`;
                    } else {
                        if (turn.activeDefaultReasoningKey === null) {
                            turn.defaultReasoningSegment += 1;
                            turn.activeDefaultReasoningKey = `default:${turn.defaultReasoningSegment}`;
                        }
                        key = turn.activeDefaultReasoningKey;
                    }
                    const existing = turn.reasoningMessages.get(key);
                    if (!existing) {
                        const itemId = update.messageId
                            ? `${turn.turnId}:reasoning:${update.messageId}`
                            : `${turn.turnId}:reasoning:seg-${turn.defaultReasoningSegment}`;
                        const createdAt = new Date().toISOString();
                        turn.reasoningMessages.set(key, {
                            itemId,
                            createdAt,
                            text: update.text,
                            streaming: true,
                        });
                        emitEvent({
                            type: "item.upsert",
                            item: {
                                id: itemId,
                                turnId: turn.turnId,
                                createdAt,
                                kind: "reasoning",
                                text: update.text,
                                streaming: true,
                            },
                        });
                    } else {
                        existing.text += update.text;
                        existing.streaming = true;
                        emitEvent({
                            type: "item.delta",
                            turnId: turn.turnId,
                            itemId: existing.itemId,
                            field: "text",
                            delta: update.text,
                        });
                    }
                    return;
                }
                case "agent_thought": {
                    let key: string;
                    if (update.messageId) {
                        key = `id:${update.messageId}`;
                    } else {
                        if (turn.activeDefaultReasoningKey === null) {
                            turn.defaultReasoningSegment += 1;
                            turn.activeDefaultReasoningKey = `default:${turn.defaultReasoningSegment}`;
                        }
                        key = turn.activeDefaultReasoningKey;
                        turn.activeDefaultReasoningKey = null;
                    }
                    const existing = turn.reasoningMessages.get(key);
                    const itemId =
                        existing?.itemId ??
                        (update.messageId
                            ? `${turn.turnId}:reasoning:${update.messageId}`
                            : `${turn.turnId}:reasoning:seg-${turn.defaultReasoningSegment}`);
                    const createdAt = existing?.createdAt ?? new Date().toISOString();
                    turn.reasoningMessages.set(key, {
                        itemId,
                        createdAt,
                        text: update.text,
                        streaming: false,
                    });
                    emitEvent({
                        type: "item.upsert",
                        item: {
                            id: itemId,
                            turnId: turn.turnId,
                            createdAt,
                            kind: "reasoning",
                            text: update.text,
                            streaming: false,
                        },
                    });
                    return;
                }
                case "tool_call":
                case "tool_call_update": {
                    const existing = turn.toolItems.get(update.toolCall.toolCallId);
                    if (!existing) {
                        // Start a fresh message segment after new tool boundaries so post-tool
                        // ID-less assistant chunks render in chronological order after the tool.
                        closeDefaultStreamingSegments();
                    } else if (
                        existing.pendingSearchChunks &&
                        existing.pendingSearchChunks.length > 0
                    ) {
                        existing.acpToolCall = {
                            ...existing.acpToolCall,
                            outputText: `${existing.acpToolCall.outputText ?? ""}${existing.pendingSearchChunks.join("")}`,
                        };
                        existing.pendingSearchChunks = undefined;
                    }
                    const itemId =
                        existing?.itemId ?? `${turn.turnId}:tool:${update.toolCall.toolCallId}`;
                    const withInlineImages = recordToolImages(
                        mergeAcpToolCall(existing?.acpToolCall, update.toolCall, ctx.cwd),
                        update.toolCall.images,
                        itemId,
                        media,
                    );
                    const merged = claimHtmlPreviewImage(
                        withInlineImages,
                        itemId,
                        media,
                        ctx.agentType,
                    );
                    const createdAt = existing?.createdAt ?? new Date().toISOString();
                    const canonicalItems = buildCanonicalToolItems(
                        itemId,
                        turn.turnId,
                        createdAt,
                        merged,
                        existing?.canonicalItems,
                        undefined,
                        ctx.cwd,
                    );
                    for (const item of canonicalItems) {
                        if (item.kind !== "tool_call") continue;
                        const previous = existing?.canonicalItems?.find(
                            (prev) => prev.id === item.id && prev.kind === "tool_call",
                        );
                        const htmlRender = resolveToolHtmlRender(ctx.htmlRenders.take, {
                            toolName: item.toolName,
                            status: item.status,
                            isError:
                                item.status === "failed" ||
                                (merged.mcpTool !== undefined &&
                                    isMcpRawOutputError(merged.rawOutput)),
                            input: merged.rawInput,
                            output: item.output,
                            rawOutput: merged.rawOutput,
                            previous: previous?.kind === "tool_call" ? previous : undefined,
                        });
                        if (htmlRender) item.htmlRender = htmlRender;
                    }
                    const nextItemIds = new Set(canonicalItems.map((item) => item.id));
                    const isTerminalStatus =
                        merged.status === "completed" || merged.status === "failed";
                    const settledStatus: SdkItemStatus =
                        merged.status === "failed" ? "failed" : "completed";
                    const displacedRunningToEmit: SdkTurnItem[] = [];
                    const displacedStillRunning: SdkTurnItem[] = [];
                    if (existing?.canonicalItems) {
                        for (const prev of existing.canonicalItems) {
                            if (nextItemIds.has(prev.id)) continue;
                            if ("status" in prev && prev.status === "running") {
                                if (isTerminalStatus) {
                                    displacedRunningToEmit.push({
                                        ...prev,
                                        status: settledStatus,
                                    });
                                } else {
                                    displacedStillRunning.push(prev);
                                }
                            }
                        }
                    }
                    const canonicalItem = canonicalItems[0];
                    const hasExplicitCommand = update.toolCall.explicitCommand !== undefined;
                    const hasExplicitCwd = update.toolCall.cwd !== undefined;
                    const wasDeferred = existing?.hasDeferredUpsert === true;
                    const prevItemsById = new Map<string, SdkTurnItem>();
                    if (existing?.canonicalItems) {
                        for (const prev of existing.canonicalItems) {
                            prevItemsById.set(prev.id, prev);
                        }
                    }
                    const prevRawSearchOutput = existing?.acpToolCall.outputText ?? "";
                    const streamRunningSearchRaw =
                        !isTerminalStatus &&
                        merged.kind === "search" &&
                        canonicalItem.kind === "file_search" &&
                        merged.outputText !== undefined &&
                        merged.outputText.length > 0;
                    if (streamRunningSearchRaw && canonicalItem.kind === "file_search") {
                        const runningSearchShell: SdkFileSearchItem = {
                            id: canonicalItem.id,
                            turnId: canonicalItem.turnId,
                            createdAt: canonicalItem.createdAt,
                            kind: "file_search",
                            query: canonicalItem.query,
                            ...(canonicalItem.pattern !== undefined
                                ? { pattern: canonicalItem.pattern }
                                : {}),
                            status: canonicalItem.status,
                        };
                        const runningItems: SdkTurnItem[] = [
                            runningSearchShell,
                            ...canonicalItems.slice(1),
                        ];
                        const wasRawStreamed = existing?.rawSearchDeltaStreamed === true;
                        const nextRawOutput = merged.outputText ?? "";
                        turn.toolItems.set(merged.toolCallId, {
                            itemId,
                            createdAt,
                            commandRevision:
                                (existing?.commandRevision ?? 0) + (hasExplicitCommand ? 1 : 0),
                            cwdRevision: (existing?.cwdRevision ?? 0) + (hasExplicitCwd ? 1 : 0),
                            hasDeferredUpsert: true,
                            rawSearchDeltaStreamed: true,
                            searchChunksSeen: existing?.searchChunksSeen,
                            acpToolCall: merged,
                            canonicalItem: runningSearchShell,
                            canonicalItems: [...runningItems, ...displacedStillRunning],
                        });
                        if (!wasRawStreamed || !nextRawOutput.startsWith(prevRawSearchOutput)) {
                            for (const item of runningItems) {
                                const prev = prevItemsById.get(item.id);
                                if (
                                    !wasRawStreamed ||
                                    item.id === runningSearchShell.id ||
                                    !prev ||
                                    !areSdkTurnItemsEqual(prev, item)
                                ) {
                                    emitEvent({ type: "item.upsert", item });
                                }
                            }
                            emitEvent({
                                type: "item.delta",
                                turnId: turn.turnId,
                                itemId: runningSearchShell.id,
                                field: "output",
                                delta: nextRawOutput,
                            });
                        } else {
                            for (const item of runningItems.slice(1)) {
                                const prev = prevItemsById.get(item.id);
                                if (!prev || !areSdkTurnItemsEqual(prev, item)) {
                                    emitEvent({ type: "item.upsert", item });
                                }
                            }
                            const suffix = nextRawOutput.slice(prevRawSearchOutput.length);
                            if (suffix.length > 0) {
                                emitEvent({
                                    type: "item.delta",
                                    turnId: turn.turnId,
                                    itemId: runningSearchShell.id,
                                    field: "output",
                                    delta: suffix,
                                });
                            }
                        }
                        for (const displaced of displacedRunningToEmit) {
                            emitEvent({ type: "item.upsert", item: displaced });
                        }
                        refreshPendingApprovalsForToolCall(merged.toolCallId);
                        if (merged.status === "in_progress") {
                            void rpc.captureDescendants?.({ minIntervalMs: 500 });
                        }
                        return;
                    }
                    turn.toolItems.set(merged.toolCallId, {
                        itemId,
                        createdAt,
                        commandRevision:
                            (existing?.commandRevision ?? 0) + (hasExplicitCommand ? 1 : 0),
                        cwdRevision: (existing?.cwdRevision ?? 0) + (hasExplicitCwd ? 1 : 0),
                        hasDeferredUpsert: false,
                        rawSearchDeltaStreamed: false,
                        acpToolCall: merged,
                        canonicalItem,
                        canonicalItems: [...canonicalItems, ...displacedStillRunning],
                    });
                    for (const item of canonicalItems) {
                        const prev = prevItemsById.get(item.id);
                        if (wasDeferred || !prev || !areSdkTurnItemsEqual(prev, item)) {
                            emitEvent({ type: "item.upsert", item });
                        }
                    }
                    for (const displaced of displacedRunningToEmit) {
                        emitEvent({ type: "item.upsert", item: displaced });
                    }
                    refreshPendingApprovalsForToolCall(merged.toolCallId);
                    if (merged.kind === "execute" || merged.status === "in_progress") {
                        void rpc.captureDescendants?.({ minIntervalMs: 500 });
                    }
                    return;
                }
                case "tool_call_content_chunk": {
                    const existing = turn.toolItems.get(update.toolCallId);
                    if (!existing) return;
                    const chunkText = update.text;
                    const isRunningSearchTextChunk =
                        existing.acpToolCall.kind === "search" &&
                        chunkText !== undefined &&
                        chunkText.length > 0 &&
                        update.diffs.length === 0 &&
                        (existing.acpToolCall.status === undefined ||
                            existing.acpToolCall.status === "pending" ||
                            existing.acpToolCall.status === "in_progress");
                    if (
                        isRunningSearchTextChunk &&
                        chunkText !== undefined &&
                        (existing.rawSearchDeltaStreamed === true ||
                            (existing.searchChunksSeen ?? 0) >= 1)
                    ) {
                        // Buffer subsequent search chunks in O(1) without reparsing the entire
                        // accumulated search output on every chunk; parse once on update/completion.
                        existing.searchChunksSeen = (existing.searchChunksSeen ?? 0) + 1;
                        if (!existing.pendingSearchChunks) {
                            existing.pendingSearchChunks = [chunkText];
                        } else {
                            existing.pendingSearchChunks.push(chunkText);
                        }
                        existing.hasDeferredUpsert = true;
                        if (
                            (existing.canonicalItem.kind === "tool_call" &&
                                existing.canonicalItems.length === 1) ||
                            existing.canonicalItem.kind === "file_search"
                        ) {
                            emitEvent({
                                type: "item.delta",
                                turnId: turn.turnId,
                                itemId: existing.itemId,
                                field: "output",
                                delta: chunkText,
                            });
                        }
                        return;
                    }
                    if (isRunningSearchTextChunk) {
                        existing.searchChunksSeen = (existing.searchChunksSeen ?? 0) + 1;
                    }
                    const bufferedPrefix =
                        existing.pendingSearchChunks && existing.pendingSearchChunks.length > 0
                            ? existing.pendingSearchChunks.join("")
                            : "";
                    if (bufferedPrefix.length > 0) {
                        existing.pendingSearchChunks = undefined;
                    }
                    const baseOutput =
                        bufferedPrefix.length > 0
                            ? `${existing.acpToolCall.outputText ?? ""}${bufferedPrefix}`
                            : existing.acpToolCall.outputText;
                    const appendedOutput = update.text
                        ? `${baseOutput ?? ""}${update.text}`
                        : baseOutput;
                    const resolveIncomingChunkDiffs = (): AcpNormalizedToolCall["diffs"] => {
                        if (update.diffs.length === 0) return [];
                        let patchOpIndex = existing.rawInputPatchOpCache;
                        if (
                            !patchOpIndex ||
                            patchOpIndex.rawInput !== existing.acpToolCall.rawInput
                        ) {
                            patchOpIndex = {
                                rawInput: existing.acpToolCall.rawInput,
                                index: buildRawInputPatchOpIndex(
                                    existing.acpToolCall.rawInput,
                                    ctx.cwd,
                                ),
                            };
                            existing.rawInputPatchOpCache = patchOpIndex;
                        }
                        return resolveDiffOperationsFromRawInput(
                            update.diffs,
                            existing.acpToolCall.rawInput,
                            existing.acpToolCall.kind,
                            ctx.cwd,
                            patchOpIndex.index,
                        );
                    };

                    const toolKind = existing.acpToolCall.kind ?? "other";
                    const canApplyIncrementalDiffs =
                        update.diffs.length > 0 &&
                        !update.text &&
                        (toolKind === "edit" || toolKind === "delete" || toolKind === "move") &&
                        existing.hasDeferredUpsert !== true &&
                        existing.acpToolCall.diffs.length > 0 &&
                        update.diffs.every((d) => d.path !== undefined || d.patch !== undefined);
                    if (canApplyIncrementalDiffs) {
                        const resolvedIncoming = resolveIncomingChunkDiffs();
                        if (!existing.diffIndexByPath) {
                            const diffMap = new Map<string, number>();
                            for (let i = 0; i < existing.acpToolCall.diffs.length; i += 1) {
                                const p = existing.acpToolCall.diffs[i].path;
                                if (p !== undefined) {
                                    const key = canonicalizeFileCardPathKey(p, ctx.cwd);
                                    if (!diffMap.has(key)) {
                                        diffMap.set(key, i);
                                    }
                                }
                            }
                            existing.diffIndexByPath = diffMap;
                        }
                        if (!existing.fileCardIndexByPath || !existing.usedCardIds) {
                            const cardMap = new Map<string, number>();
                            const idSet = new Set<string>();
                            let aggCount = 0;
                            for (let i = 0; i < existing.canonicalItems.length; i += 1) {
                                const card = existing.canonicalItems[i];
                                idSet.add(card.id);
                                if (card.kind === "file_change") {
                                    const cardKey = canonicalizeFileCardPathKey(card.path, ctx.cwd);
                                    if (!cardMap.has(cardKey)) {
                                        cardMap.set(cardKey, i);
                                    }
                                } else if (
                                    card.kind === "tool_call" &&
                                    (card.id === existing.itemId ||
                                        card.id.startsWith(`${existing.itemId}:patch`))
                                ) {
                                    aggCount += 1;
                                }
                            }
                            existing.fileCardIndexByPath = cardMap;
                            existing.usedCardIds = idSet;
                            existing.aggregateCardCount = aggCount;
                        }

                        const diffIndexByPath = existing.diffIndexByPath;
                        const fileCardIndexByPath = existing.fileCardIndexByPath;
                        const usedCardIds = existing.usedCardIds;
                        const status = mapToolStatusToItemStatus(existing.acpToolCall.status);
                        const sharedDiffBudget = createSnapshotDiffBudget();

                        for (const incomingDiff of resolvedIncoming) {
                            if (
                                incomingDiff.path === undefined &&
                                incomingDiff.patch !== undefined
                            ) {
                                existing.acpToolCall.diffs.push(incomingDiff);
                                const aggIdx = existing.aggregateCardCount ?? 0;
                                existing.aggregateCardCount = aggIdx + 1;
                                let subItemId =
                                    aggIdx === 0
                                        ? `${existing.itemId}:patch`
                                        : `${existing.itemId}:patch-${aggIdx}`;
                                if (usedCardIds.has(subItemId)) {
                                    let dup = 2;
                                    while (usedCardIds.has(`${subItemId}#${dup}`)) dup += 1;
                                    subItemId = `${subItemId}#${dup}`;
                                }
                                usedCardIds.add(subItemId);
                                const aggregateItem: SdkToolCallItem = {
                                    id: subItemId,
                                    turnId: turn.turnId,
                                    createdAt: existing.createdAt,
                                    kind: "tool_call",
                                    toolName: existing.acpToolCall.title
                                        ? `${existing.acpToolCall.title} (aggregate patch)`
                                        : "Aggregate patch",
                                    status,
                                    output: incomingDiff.patch,
                                };
                                existing.canonicalItems.push(aggregateItem);
                                emitEvent({ type: "item.upsert", item: aggregateItem });
                                continue;
                            }

                            const filePath = incomingDiff.path;
                            if (filePath === undefined) continue;
                            const filePathKey = canonicalizeFileCardPathKey(filePath, ctx.cwd);
                            const existingDiffIdx = diffIndexByPath.get(filePathKey);
                            let activeDiff: AcpNormalizedToolCall["diffs"][number];
                            let appendedPatchDelta: string | undefined;
                            if (existingDiffIdx !== undefined) {
                                const merged = mergeStreamedDiffEntry(
                                    existing.acpToolCall.diffs[existingDiffIdx],
                                    incomingDiff,
                                );
                                activeDiff = merged.diff;
                                appendedPatchDelta = merged.appendedPatchDelta;
                                existing.acpToolCall.diffs[existingDiffIdx] = activeDiff;
                            } else {
                                diffIndexByPath.set(filePathKey, existing.acpToolCall.diffs.length);
                                existing.acpToolCall.diffs.push(incomingDiff);
                                activeDiff = incomingDiff;
                            }

                            const operation: SdkFileChangeItem["operation"] =
                                activeDiff.operation ??
                                (toolKind === "delete"
                                    ? "delete"
                                    : toolKind === "move"
                                      ? "rename"
                                      : "edit");
                            const existingCardIdx = fileCardIndexByPath.get(filePathKey);
                            const prevCard =
                                existingCardIdx !== undefined
                                    ? existing.canonicalItems[existingCardIdx]
                                    : undefined;
                            const prevFile =
                                prevCard?.kind === "file_change" ? prevCard : undefined;
                            const formattedDiff =
                                formatSingleDiffText(activeDiff, sharedDiffBudget) ??
                                prevFile?.diff;

                            let subItemId: string;
                            if (prevFile) {
                                subItemId = prevFile.id;
                            } else {
                                subItemId = `${existing.itemId}:file:${encodeURIComponent(filePath)}`;
                                if (usedCardIds.has(subItemId)) {
                                    let dup = 2;
                                    while (usedCardIds.has(`${subItemId}#${dup}`)) dup += 1;
                                    subItemId = `${subItemId}#${dup}`;
                                }
                                usedCardIds.add(subItemId);
                            }

                            const nextItem: SdkFileChangeItem = {
                                id: subItemId,
                                turnId: turn.turnId,
                                createdAt: existing.createdAt,
                                kind: "file_change",
                                path: filePath,
                                operation,
                                ...(formattedDiff !== undefined ? { diff: formattedDiff } : {}),
                                status,
                            };

                            if (existingCardIdx !== undefined && prevFile) {
                                if (
                                    appendedPatchDelta !== undefined &&
                                    prevFile.diff !== undefined &&
                                    prevFile.path === nextItem.path &&
                                    prevFile.operation === nextItem.operation &&
                                    prevFile.status === nextItem.status &&
                                    prevFile.additions === nextItem.additions &&
                                    prevFile.deletions === nextItem.deletions &&
                                    prevFile.diffTruncated === nextItem.diffTruncated
                                ) {
                                    existing.canonicalItems[existingCardIdx] = nextItem;
                                    if (existingCardIdx === 0) {
                                        existing.canonicalItem = nextItem;
                                    }
                                    emitEvent({
                                        type: "item.delta",
                                        turnId: turn.turnId,
                                        itemId: nextItem.id,
                                        field: "diff",
                                        delta: appendedPatchDelta,
                                    });
                                } else if (!areSdkTurnItemsEqual(prevFile, nextItem)) {
                                    existing.canonicalItems[existingCardIdx] = nextItem;
                                    if (existingCardIdx === 0) {
                                        existing.canonicalItem = nextItem;
                                    }
                                    emitEvent({ type: "item.upsert", item: nextItem });
                                }
                            } else {
                                fileCardIndexByPath.set(
                                    filePathKey,
                                    existing.canonicalItems.length,
                                );
                                existing.canonicalItems.push(nextItem);
                                emitEvent({ type: "item.upsert", item: nextItem });
                            }
                        }

                        existing.acpToolCall = {
                            ...existing.acpToolCall,
                            changedPaths: mergeAcpChangedPaths(
                                existing.acpToolCall.changedPaths,
                                update.changedPaths,
                            ),
                        };
                        refreshPendingApprovalsForToolCall(update.toolCallId);
                        return;
                    }

                    existing.diffIndexByPath = undefined;
                    existing.fileCardIndexByPath = undefined;
                    existing.usedCardIds = undefined;
                    existing.aggregateCardCount = undefined;

                    let mergedDiffs = existing.acpToolCall.diffs;
                    if (update.diffs.length > 0) {
                        const resolvedIncoming = resolveIncomingChunkDiffs();
                        const combinedDiffs = [...existing.acpToolCall.diffs];
                        for (const incomingDiff of resolvedIncoming) {
                            const incomingKey =
                                incomingDiff.path !== undefined
                                    ? canonicalizeFileCardPathKey(incomingDiff.path, ctx.cwd)
                                    : undefined;
                            const existingIdx =
                                incomingKey !== undefined
                                    ? combinedDiffs.findIndex(
                                          (d) =>
                                              d.path !== undefined &&
                                              canonicalizeFileCardPathKey(d.path, ctx.cwd) ===
                                                  incomingKey,
                                      )
                                    : -1;
                            if (existingIdx !== -1) {
                                combinedDiffs[existingIdx] = mergeStreamedDiffEntry(
                                    combinedDiffs[existingIdx],
                                    incomingDiff,
                                ).diff;
                            } else {
                                combinedDiffs.push(incomingDiff);
                            }
                        }
                        mergedDiffs = combinedDiffs;
                    }
                    const mergedPaths = mergeAcpChangedPaths(
                        existing.acpToolCall.changedPaths,
                        update.changedPaths,
                    );
                    const withImages = recordToolImages(
                        existing.acpToolCall,
                        update.images,
                        existing.itemId,
                        media,
                    );
                    let imagesChanged = withImages !== existing.acpToolCall;
                    const beforePreviewClaim: AcpNormalizedToolCall = {
                        ...withImages,
                        ...(appendedOutput !== undefined ? { outputText: appendedOutput } : {}),
                        diffs: mergedDiffs,
                        changedPaths: mergedPaths,
                    };
                    const mergedAcp = claimHtmlPreviewImage(
                        beforePreviewClaim,
                        existing.itemId,
                        media,
                        ctx.agentType,
                    );
                    imagesChanged ||= mergedAcp !== beforePreviewClaim;
                    const prevItemsById = new Map<string, SdkTurnItem>();
                    for (const prev of existing.canonicalItems) {
                        prevItemsById.set(prev.id, prev);
                    }
                    const canonicalItems = buildCanonicalToolItems(
                        existing.itemId,
                        turn.turnId,
                        existing.createdAt,
                        mergedAcp,
                        existing.canonicalItems,
                        undefined,
                        ctx.cwd,
                    );
                    const prevCanonicalItem = existing.canonicalItem;
                    const prevKind = prevCanonicalItem.kind;
                    const nextChunkIds = new Set(canonicalItems.map((item) => item.id));
                    const chunkDisplacedRunning: SdkTurnItem[] = [];
                    for (const prev of existing.canonicalItems) {
                        if (nextChunkIds.has(prev.id)) continue;
                        if ("status" in prev && prev.status === "running") {
                            chunkDisplacedRunning.push(prev);
                        }
                    }
                    const canonicalItem = canonicalItems[0];
                    existing.acpToolCall = mergedAcp;
                    existing.canonicalItem = canonicalItem;
                    existing.canonicalItems = [...canonicalItems, ...chunkDisplacedRunning];
                    if (
                        update.text &&
                        !imagesChanged &&
                        prevKind === canonicalItem.kind &&
                        canonicalItems.length === 1 &&
                        (canonicalItem.kind === "command_execution" ||
                            canonicalItem.kind === "tool_call")
                    ) {
                        emitEvent({
                            type: "item.delta",
                            turnId: turn.turnId,
                            itemId: existing.itemId,
                            field: "output",
                            delta: update.text,
                        });
                    } else if (
                        update.text &&
                        prevKind === canonicalItem.kind &&
                        canonicalItems.length === 1 &&
                        canonicalItem.kind === "file_read"
                    ) {
                        emitEvent({
                            type: "item.delta",
                            turnId: turn.turnId,
                            itemId: existing.itemId,
                            field: "content",
                            delta: update.text,
                        });
                    } else if (
                        update.text &&
                        canonicalItem.kind === "file_search" &&
                        (mergedAcp.status === undefined ||
                            mergedAcp.status === "pending" ||
                            mergedAcp.status === "in_progress")
                    ) {
                        // Stream raw search output as append-only `item.delta` (`field: "output"`)
                        // so `SdkSessionManager` checkpoints every 4 KiB losslessly without
                        // rebuilding match lists or losing partial line boundaries on restart.
                        const runningSearchShell: SdkFileSearchItem = {
                            id: canonicalItem.id,
                            turnId: canonicalItem.turnId,
                            createdAt: canonicalItem.createdAt,
                            kind: "file_search",
                            query: canonicalItem.query,
                            ...(canonicalItem.pattern !== undefined
                                ? { pattern: canonicalItem.pattern }
                                : {}),
                            status: canonicalItem.status,
                        };
                        const prevSearchHadPreliminaryMatches =
                            prevCanonicalItem.kind === "file_search" &&
                            (prevCanonicalItem.matches?.length ?? 0) > 0;
                        existing.canonicalItem = runningSearchShell;
                        existing.canonicalItems = [
                            runningSearchShell,
                            ...canonicalItems.slice(1),
                            ...chunkDisplacedRunning,
                        ];
                        existing.rawSearchDeltaStreamed = true;
                        existing.hasDeferredUpsert = true;
                        if (prevKind !== "file_search" || prevSearchHadPreliminaryMatches) {
                            emitEvent({ type: "item.upsert", item: runningSearchShell });
                            for (const extraItem of canonicalItems.slice(1)) {
                                const prev = prevItemsById.get(extraItem.id);
                                if (!prev || !areSdkTurnItemsEqual(prev, extraItem)) {
                                    emitEvent({ type: "item.upsert", item: extraItem });
                                }
                            }
                            emitEvent({
                                type: "item.delta",
                                turnId: turn.turnId,
                                itemId: runningSearchShell.id,
                                field: "output",
                                delta:
                                    prevKind !== "file_search"
                                        ? (appendedOutput ?? update.text)
                                        : update.text,
                            });
                        } else {
                            emitEvent({
                                type: "item.delta",
                                turnId: turn.turnId,
                                itemId: runningSearchShell.id,
                                field: "output",
                                delta: update.text,
                            });
                        }
                    } else {
                        const wasDeferred = existing.hasDeferredUpsert === true;
                        existing.hasDeferredUpsert = false;
                        for (const item of canonicalItems) {
                            const prev = prevItemsById.get(item.id);
                            if (wasDeferred || !prev || !areSdkTurnItemsEqual(prev, item)) {
                                emitEvent({ type: "item.upsert", item });
                            }
                        }
                    }
                    refreshPendingApprovalsForToolCall(update.toolCallId);
                    return;
                }
                case "plan": {
                    const existingPlanItemId = turn.planItemIds.get(update.planId);
                    const itemId = existingPlanItemId ?? `${turn.turnId}:plan:${update.planId}`;
                    turn.planItemIds.set(update.planId, itemId);
                    const isCrossTurnPlan = update.planId !== "legacy";
                    const existingPublished = isCrossTurnPlan
                        ? publishedPlans.get(update.planId)
                        : undefined;
                    if (update.markdown !== undefined) {
                        if (
                            existingPublished &&
                            (existingPublished.itemId !== itemId ||
                                existingPublished.kind !== "proposed_plan")
                        ) {
                            retirePublishedPlan(existingPublished);
                        }
                        const createdAt =
                            existingPublished?.kind === "proposed_plan" &&
                            existingPublished.itemId === itemId
                                ? existingPublished.createdAt
                                : new Date().toISOString();
                        if (isCrossTurnPlan) {
                            publishedPlans.set(update.planId, {
                                kind: "proposed_plan",
                                itemId,
                                turnId: turn.turnId,
                                createdAt,
                                markdown: update.markdown,
                            });
                        }
                        emitEvent({
                            type: "item.upsert",
                            item: {
                                id: itemId,
                                turnId: turn.turnId,
                                createdAt,
                                kind: "proposed_plan",
                                markdown: update.markdown,
                                streaming: false,
                                status: "proposed",
                            },
                        });
                    } else if (update.entries !== undefined) {
                        if (
                            existingPublished &&
                            (existingPublished.itemId !== itemId ||
                                existingPublished.kind !== "todo_list")
                        ) {
                            retirePublishedPlan(existingPublished);
                        }
                        const createdAt =
                            existingPublished?.kind === "todo_list" &&
                            existingPublished.itemId === itemId
                                ? existingPublished.createdAt
                                : new Date().toISOString();
                        if (isCrossTurnPlan) {
                            if (update.entries.length > 0) {
                                publishedPlans.set(update.planId, {
                                    kind: "todo_list",
                                    itemId,
                                    turnId: turn.turnId,
                                    createdAt,
                                });
                            } else {
                                publishedPlans.delete(update.planId);
                            }
                        }
                        emitEvent({
                            type: "item.upsert",
                            item: {
                                id: itemId,
                                turnId: turn.turnId,
                                createdAt,
                                kind: "todo_list",
                                items: update.entries,
                            },
                        });
                    }
                    return;
                }
                case "ignored":
                    return;
            }
        };

        const handlePermissionServerRequest = async (
            request: JsonRpcServerRequest,
            responder: JsonRpcServerRequestResponder,
        ): Promise<void> => {
            const requestTurn = activeTurn;
            const reqKey = rpcRequestKey(request.id);
            inFlightRpcRequestKeys.add(reqKey);
            try {
                await handlePermissionServerRequestBody(request, responder, requestTurn, reqKey);
            } finally {
                inFlightRpcRequestKeys.delete(reqKey);
                cancelledRpcRequestKeys.delete(reqKey);
            }
        };

        const handlePermissionServerRequestBody = async (
            request: JsonRpcServerRequest,
            responder: JsonRpcServerRequestResponder,
            requestTurn: ActiveTurnState | null,
            reqKey: string,
        ): Promise<void> => {
            const isRequestCancelled = (): boolean =>
                closed ||
                closing ||
                forceStopping ||
                cancelledRpcRequestKeys.has(reqKey) ||
                (requestTurn !== null && (requestTurn.cancelRequested || requestTurn.settled));

            if (isRequestCancelled()) {
                await responder
                    .respond({ outcome: { outcome: "cancelled" } })
                    .catch(() => undefined);
                return;
            }

            const rawParams = isRecord(request.params) ? request.params : {};
            const rawToolCall = isRecord(rawParams.toolCall)
                ? rawParams.toolCall
                : isRecord(rawParams.subject) && isRecord(rawParams.subject.toolCall)
                  ? rawParams.subject.toolCall
                  : undefined;
            const incomingToolCallId =
                asNonEmptyString(rawToolCall?.toolCallId) ??
                (isRecord(rawParams.subject)
                    ? asNonEmptyString(rawParams.subject.toolCallId)
                    : undefined);

            const trackedToolItem = incomingToolCallId
                ? requestTurn?.toolItems.get(incomingToolCallId)
                : undefined;
            const initialCommandRevision = trackedToolItem?.commandRevision ?? 0;
            const initialCwdRevision = trackedToolItem?.cwdRevision ?? 0;
            const trackedTool = trackedToolItem?.acpToolCall;

            const normalized = normalizePermissionRequest(
                request.params,
                String(request.id),
                trackedTool,
                { agentType: this.agentType, preferTrackedCommand: false, preferTrackedCwd: false },
            );

            if (acpSessionId && normalized.sessionId && normalized.sessionId !== acpSessionId) {
                await responder
                    .respond({ outcome: { outcome: "cancelled" } })
                    .catch(() => undefined);
                return;
            }

            const candidateName = normalized.toolName ?? rawToolCall?.title ?? trackedTool?.title;
            // Antigravity's titles can be made up by a command, so only the call itself counts.
            const calledName =
                this.agentType === "antigravity"
                    ? normalized.mcpTool &&
                      `${normalized.mcpTool.server}/${normalized.mcpTool.tool}`
                    : candidateName;
            if (
                normalized.requestKind === "tool" &&
                !normalized.hasExplicitCommand &&
                !normalized.userInput &&
                typeof calledName === "string" &&
                isOwnToolName(calledName)
            ) {
                const optionId = selectAutoApproveOptionId(normalized.optionIds);
                if (optionId !== undefined) {
                    await responder
                        .respond({ outcome: { outcome: "selected", optionId } })
                        .catch(() => undefined);
                    return;
                }
            }

            // If this is a plan-review request (`ExitPlanMode`) carrying plan markdown,
            // emit a `proposed_plan` item first so the user can review the proposal before deciding.
            let proposedPlan: { itemId: string; createdAt: string; markdown: string } | undefined;
            if (normalized.proposedPlanMarkdown) {
                const turnId = requestTurn?.turnId ?? "session";
                const itemId = `${turnId}:proposed-plan:${normalized.toolCallId}`;
                const createdAt = new Date().toISOString();
                proposedPlan = {
                    itemId,
                    createdAt,
                    markdown: normalized.proposedPlanMarkdown,
                };
                emitEvent({
                    type: "item.upsert",
                    item: {
                        id: itemId,
                        turnId,
                        createdAt,
                        kind: "proposed_plan",
                        markdown: normalized.proposedPlanMarkdown,
                        streaming: false,
                        status: "proposed",
                    },
                });
            }

            // Bridged user questions (e.g. Kimi `AskUserQuestion`) and multi-outcome plan reviews
            // are NEVER auto-approved; surface them as canonical `user_input` requests preserving
            // question text and distinct choices.
            if (normalized.userInput) {
                const requestId = randomUUID();
                const turnId = requestTurn?.turnId ?? "session";
                pendingRequests.set(requestId, {
                    kind: "user_input",
                    requestId,
                    rpcRequestIdKey: reqKey,
                    turnId,
                    responder,
                    userInput: normalized.userInput,
                    ...(proposedPlan !== undefined ? { proposedPlan } : {}),
                });
                const userInputRequest: SdkPendingUserInputRequest = {
                    requestId,
                    sessionId: ctx.sessionId,
                    turnId,
                    kind: "user_input",
                    createdAt: new Date().toISOString(),
                    questions: [
                        {
                            id: normalized.userInput.questionId,
                            header: proposedPlan ? "Plan Review" : "Question",
                            question: normalized.userInput.question,
                            multiSelect: false,
                            allowFreeText: false,
                            options: normalized.userInput.options.map((opt) => ({
                                label: opt.label,
                                value: opt.optionId,
                            })),
                        },
                    ],
                };
                emitEvent({ type: "request.opened", request: userInputRequest });
                return;
            }

            // Plan reviews are never auto-approved even if only two options were offered.
            if (normalized.requestKind !== "plan") {
                // Evaluate auto-approval strictly before emitting a user prompt.
                if (approvalPolicyMode === "bypass") {
                    const optionId = selectAutoApproveOptionId(normalized.optionIds);
                    if (optionId !== undefined) {
                        await responder
                            .respond({ outcome: { outcome: "selected", optionId } })
                            .catch(() => undefined);
                        return;
                    }
                } else if (approvalPolicyMode === "workspace") {
                    // Workspace-scoped auto-approval may ONLY select a one-time grant (`allow_once`)
                    // for file-targeted tool kinds (`edit`/`delete`/`move`/`read`) whose target paths
                    // are known and verified inside `ctx.cwd`. Shell (`execute`) commands whose
                    // `locations` only report `cwd` can still touch arbitrary paths and must prompt.
                    const optionId = normalized.optionIds.get("allow_once");
                    if (
                        optionId !== undefined &&
                        isWorkspaceAutoApprovableToolKind(normalized.toolKind) &&
                        normalized.requestKind !== "command" &&
                        normalized.changedPaths !== "unknown" &&
                        normalized.changedPaths.length > 0
                    ) {
                        const readLatestChangedPaths = () => {
                            const latestTracked = incomingToolCallId
                                ? requestTurn?.toolItems.get(incomingToolCallId)?.acpToolCall
                                : undefined;
                            return mergeAcpChangedPaths(
                                latestTracked?.changedPaths,
                                normalized.changedPaths,
                            );
                        };
                        const verifiedInside = new Set<string>();
                        let allInside = true;
                        while (allInside) {
                            const latestPaths = readLatestChangedPaths();
                            if (latestPaths === "unknown" || latestPaths.length === 0) {
                                allInside = false;
                                break;
                            }
                            const pendingCheck = latestPaths.filter(
                                (candidate) => !verifiedInside.has(candidate),
                            );
                            if (pendingCheck.length === 0) {
                                break;
                            }
                            for (const candidate of pendingCheck) {
                                const inside = await this.checkPathInsideWorkspace(
                                    candidate,
                                    ctx.cwd,
                                );
                                if (isRequestCancelled()) {
                                    await responder
                                        .respond({ outcome: { outcome: "cancelled" } })
                                        .catch(() => undefined);
                                    return;
                                }
                                if (!inside) {
                                    allInside = false;
                                    break;
                                }
                                verifiedInside.add(candidate);
                            }
                        }
                        const finalPaths = readLatestChangedPaths();
                        if (
                            allInside &&
                            finalPaths !== "unknown" &&
                            finalPaths.length > 0 &&
                            finalPaths.every((p) => verifiedInside.has(p)) &&
                            (approvalPolicyMode === "workspace" || approvalPolicyMode === "bypass")
                        ) {
                            if (isRequestCancelled()) {
                                await responder
                                    .respond({ outcome: { outcome: "cancelled" } })
                                    .catch(() => undefined);
                                return;
                            }
                            await responder
                                .respond({ outcome: { outcome: "selected", optionId } })
                                .catch(() => undefined);
                            return;
                        }
                    }
                }
            }

            if (isRequestCancelled()) {
                await responder
                    .respond({ outcome: { outcome: "cancelled" } })
                    .catch(() => undefined);
                return;
            }

            const requestId = randomUUID();
            const turnId = requestTurn?.turnId ?? "session";
            // Rebuild from the latest tracked tool state so any targets streamed during async
            // workspace verification are visible in the approval prompt (or marked unknown).
            const latestTrackedItem = incomingToolCallId
                ? requestTurn?.toolItems.get(incomingToolCallId)
                : undefined;
            const latestTracked = latestTrackedItem?.acpToolCall;
            const preferTrackedCommand =
                (latestTrackedItem?.commandRevision ?? 0) > initialCommandRevision;
            const preferTrackedCwd = (latestTrackedItem?.cwdRevision ?? 0) > initialCwdRevision;
            const latestNormalized = normalizePermissionRequest(
                request.params,
                String(request.id),
                latestTracked,
                {
                    agentType: this.agentType,
                    preferTrackedCommand,
                    preferTrackedCwd,
                    workspaceRoot: ctx.cwd,
                },
            );
            // In OpenCode SDK mode, Taskflow's `permission.hook("evaluate")` enforces confirmation
            // on non-denied `shell`/`edit`/`external_directory` calls so a persistent native
            // `allow_always` grant cannot silently bypass Taskflow's policy. Do not advertise
            // `allow_always` when `allow_once` is available.
            const hideOpenCodeAlways =
                this.agentType === "opencode" && latestNormalized.optionIds.has("allow_once");
            const presentedOptionIds = new Map<SdkApprovalDecision, string>(
                latestNormalized.optionIds,
            );
            let presentedDecisions = latestNormalized.decisions;
            if (hideOpenCodeAlways && presentedOptionIds.has("allow_always")) {
                presentedOptionIds.delete("allow_always");
                presentedDecisions = latestNormalized.decisions.filter((d) => d !== "allow_always");
            }

            const awaitingExplicitCommand =
                latestNormalized.requestKind === "command" && !latestNormalized.hasExplicitCommand;
            const detailTruncated = Boolean(latestNormalized.detailTruncated);
            pendingRequests.set(requestId, {
                kind: "approval",
                requestId,
                rpcRequestId: String(request.id),
                rpcRequestIdKey: reqKey,
                turnId,
                ...(incomingToolCallId !== undefined ? { toolCallId: incomingToolCallId } : {}),
                initialCommandRevision,
                initialCwdRevision,
                rawParams: request.params,
                shownScopeKey: buildApprovalScopeKey(latestNormalized),
                awaitingExplicitCommand,
                detailTruncated,
                responder,
                optionIds: presentedOptionIds,
                decisions: presentedDecisions,
                ...(proposedPlan !== undefined ? { proposedPlan } : {}),
            });

            const pendingRequest: SdkPendingApprovalRequest = {
                requestId,
                sessionId: ctx.sessionId,
                turnId,
                kind: "approval",
                requestKind: latestNormalized.requestKind,
                title: latestNormalized.title,
                ...(latestNormalized.detail !== undefined
                    ? { detail: latestNormalized.detail }
                    : {}),
                ...(detailTruncated ? { detailTruncated: true } : {}),
                ...(latestNormalized.command !== undefined
                    ? { command: latestNormalized.command }
                    : {}),
                ...(latestNormalized.filePath !== undefined
                    ? { filePath: latestNormalized.filePath }
                    : {}),
                ...(proposedPlan !== undefined ? { planItemId: proposedPlan.itemId } : {}),
                createdAt: new Date().toISOString(),
                options: awaitingExplicitCommand || detailTruncated ? ["deny"] : presentedDecisions,
            };
            emitEvent({ type: "request.opened", request: pendingRequest });
        };

        const handleElicitationServerRequest = async (
            request: JsonRpcServerRequest,
            responder: JsonRpcServerRequestResponder,
            wrapAction: boolean,
        ): Promise<void> => {
            const requestTurn = activeTurn;
            if (
                closed ||
                closing ||
                forceStopping ||
                (requestTurn !== null && (requestTurn.cancelRequested || requestTurn.settled))
            ) {
                await responder
                    .respond(encodeElicitationReply({ action: "cancel" }, wrapAction))
                    .catch(() => undefined);
                return;
            }

            const params = isRecord(request.params) ? request.params : {};
            const reqSessionId = asNonEmptyString(params.sessionId);
            if (acpSessionId && reqSessionId && reqSessionId !== acpSessionId) {
                await responder
                    .respond(encodeElicitationReply({ action: "cancel" }, wrapAction))
                    .catch(() => undefined);
                return;
            }

            if (params.mode !== "form") {
                await responder
                    .respond(encodeElicitationReply({ action: "decline" }, wrapAction))
                    .catch(() => undefined);
                return;
            }

            const message = asNonEmptyString(params.message) ?? "Agent requested input";
            const form = parseAcpElicitationForm(params.requestedSchema, message);
            if (!form) {
                await responder
                    .respond(encodeElicitationReply({ action: "decline" }, wrapAction))
                    .catch(() => undefined);
                return;
            }

            const requestId = randomUUID();
            const turnId = requestTurn?.turnId ?? "session";
            const elicitationId = asNonEmptyString(params.elicitationId);
            const reqKey = rpcRequestKey(request.id);
            if (cancelledRpcRequestKeys.has(reqKey)) {
                cancelledRpcRequestKeys.delete(reqKey);
                await responder
                    .respond(encodeElicitationReply({ action: "cancel" }, wrapAction))
                    .catch(() => undefined);
                return;
            }
            pendingRequests.set(requestId, {
                kind: "elicitation",
                requestId,
                rpcRequestIdKey: reqKey,
                turnId,
                ...(elicitationId !== undefined ? { elicitationId } : {}),
                wrapAction,
                responder,
                form,
            });
            const userInputRequest: SdkPendingUserInputRequest = {
                requestId,
                sessionId: ctx.sessionId,
                turnId,
                kind: "user_input",
                createdAt: new Date().toISOString(),
                questions: form.questions,
            };
            emitEvent({ type: "request.opened", request: userInputRequest });
        };

        const rpc = this.createRpcClient({
            argv,
            cwd: ctx.cwd,
            env: childEnv,
            includeJsonRpcHeader: true,
            stopProcessTree: this.stopProcessTree,
            onNotification: (method, params) => {
                if (method === "session/update") {
                    handleSessionUpdateNotification(params);
                } else if (method === "$/cancel_request" || method === "$/cancelRequest") {
                    const rec = isRecord(params) ? params : undefined;
                    const rawId = rec?.requestId ?? rec?.id;
                    if (
                        typeof rawId === "string" ||
                        (typeof rawId === "number" && Number.isFinite(rawId))
                    ) {
                        const key = rpcRequestKey(rawId);
                        let matched = false;
                        for (const [reqId, entry] of pendingRequests) {
                            if (entry.rpcRequestIdKey === key) {
                                matched = true;
                                pendingRequests.delete(reqId);
                                if (entry.kind !== "elicitation" && entry.proposedPlan) {
                                    emitEvent({
                                        type: "item.upsert",
                                        item: {
                                            id: entry.proposedPlan.itemId,
                                            turnId: entry.turnId,
                                            createdAt: entry.proposedPlan.createdAt,
                                            kind: "proposed_plan",
                                            markdown: entry.proposedPlan.markdown,
                                            streaming: false,
                                            status: "rejected",
                                        },
                                    });
                                }
                                emitEvent({
                                    type: "request.resolved",
                                    requestId: reqId,
                                    decision: "deny",
                                });
                            }
                        }
                        if (!matched && inFlightRpcRequestKeys.has(key)) {
                            cancelledRpcRequestKeys.add(key);
                        }
                    }
                } else if (
                    method === "elicitation/complete" ||
                    method === "session/elicitation/complete"
                ) {
                    const rec = isRecord(params) ? params : undefined;
                    const completedId = asNonEmptyString(rec?.elicitationId);
                    if (!completedId) return;
                    for (const [reqId, entry] of pendingRequests) {
                        if (entry.kind === "elicitation" && entry.elicitationId === completedId) {
                            pendingRequests.delete(reqId);
                            emitEvent({
                                type: "request.resolved",
                                requestId: reqId,
                                decision: "deny",
                            });
                        }
                    }
                }
            },
            onServerRequest: async (request, responder) => {
                if (request.method === "session/request_permission") {
                    await handlePermissionServerRequest(request, responder);
                    return;
                }
                if (request.method === "elicitation/create") {
                    await handleElicitationServerRequest(request, responder, false);
                    return;
                }
                if (
                    request.method === "session/elicitation" ||
                    request.method === "session/elicitation/create"
                ) {
                    await handleElicitationServerRequest(request, responder, true);
                    return;
                }
                await responder
                    .reject(-32601, `Unsupported ACP client method: ${request.method}`)
                    .catch(() => undefined);
            },
            onProcessExit: (exitCode) => {
                lastProcessExitCode = exitCode;
                if (!started) {
                    processExitedDuringStartup = true;
                }
                notifyProcessExit();
            },
            onExit: (info) => {
                this.activeClients.delete(rpc);
                if (!started) {
                    startupExit.info = info;
                    processExitedDuringStartup = true;
                    return;
                }
                const unexpected = !closing && !forceStopping;
                closing = true;
                pendingPrompts.length = 0;
                resolveAvailableCommandsReady();
                cancelPendingRequests(true, false, true);
                if (activeTurn && !activeTurn.settled) {
                    const exitErr =
                        info.error ??
                        `ACP (${this.agentType}) process exited unexpectedly (code ${info.exitCode})`;
                    if (activeTurn.rejectV2Idle && !activeTurn.v2IdleSettled) {
                        activeTurn.v2IdleSettled = true;
                        activeTurn.rejectV2Idle(new Error(exitErr));
                    }
                    finalizeActiveTurn(unexpected ? "failed" : "interrupted", {
                        ...(unexpected ? { error: exitErr } : {}),
                        terminal: true,
                    });
                }
                closed = true;
                notifyProcessExit();
                notifyExit(info.exitCode, unexpected ? info.error : undefined);
            },
        });
        this.activeClients.add(rpc);
        if (rpc.pid > 0) {
            callbacks.onChildPid?.(rpc.pid, rpc.startedAt);
        }

        // The start may get more time than what is asked later.
        let requestTimeoutMs = ctx.startTimeoutMs ?? this.initTimeoutMs;
        const applyConfigSetter = async (
            kind: "model" | "effort" | "mode" | "custom",
            value: string | boolean,
            opts?: {
                configId?: string;
                signal?: AbortSignal;
                timeoutMs?: number;
                onPartialApply?: () => void;
            },
        ): Promise<boolean> => {
            // Antigravity may receive combined model+effort IDs (e.g. "gemini-4-neon-high")
            // while advertising separate `model` ("gemini-4-neon") and `thought_level` ("high")
            // config options. Split cleanly when the combined ID is not a direct option value.
            if (kind === "model" && typeof value === "string" && this.agentType === "antigravity") {
                const modelOpt = findModelConfigOption(configOptions);
                const exactOptionMatch =
                    modelOpt !== undefined &&
                    (modelOpt.options.length === 0 ||
                        modelOpt.options.some((opt) => opt.value === value));
                if (modelOpt && !exactOptionMatch) {
                    const suffixMatch = ANTIGRAVITY_EFFORT_SUFFIX_RE.exec(value);
                    const hasLegacyCombinedModel =
                        !capabilities.supportsV2Resume &&
                        (sessionModels?.availableModels.some((m) => m.modelId === value) ?? false);
                    if (suffixMatch) {
                        const baseModel = suffixMatch[1];
                        const suffixEffort = suffixMatch[2];
                        if (modelOpt.options.some((opt) => opt.value === baseModel)) {
                            const currentEffortOpt = findThoughtLevelConfigOption(configOptions);
                            const currentSupportsEffort =
                                currentEffortOpt !== undefined &&
                                (currentEffortOpt.options.length === 0 ||
                                    currentEffortOpt.options.some(
                                        (opt) => opt.value === suffixEffort,
                                    ));
                            // If we are already on `baseModel` and its separate effort selector
                            // omits `suffixEffort` while legacy `session/set_model` advertises the
                            // combined ID (e.g. `gemini-4-neon-xhigh`), try `session/set_model`.
                            if (
                                modelOpt.currentValue === baseModel &&
                                !currentSupportsEffort &&
                                hasLegacyCombinedModel
                            ) {
                                await rpc.request(
                                    "session/set_model",
                                    { sessionId: acpSessionId, modelId: value },
                                    {
                                        timeoutMs: opts?.timeoutMs ?? requestTimeoutMs,
                                        signal: opts?.signal,
                                    },
                                );
                                currentModel = value;
                                currentEffort = suffixEffort;
                                return true;
                            }
                            const modelApplied = await applyConfigSetter("model", baseModel, opts);
                            if (modelApplied) {
                                opts?.onPartialApply?.();
                            }
                            const effortOpt = findThoughtLevelConfigOption(configOptions);
                            if (
                                effortOpt &&
                                (effortOpt.options.length === 0 ||
                                    effortOpt.options.some((opt) => opt.value === suffixEffort))
                            ) {
                                await applyConfigSetter("effort", suffixEffort, opts);
                                return modelApplied;
                            }
                            if (hasLegacyCombinedModel) {
                                await rpc.request(
                                    "session/set_model",
                                    { sessionId: acpSessionId, modelId: value },
                                    {
                                        timeoutMs: opts?.timeoutMs ?? requestTimeoutMs,
                                        signal: opts?.signal,
                                    },
                                );
                                currentModel = value;
                                currentEffort = suffixEffort;
                                return true;
                            }
                            throw new Error(
                                `ACP (antigravity) peer does not advertise effort "${suffixEffort}" required by model "${value}"`,
                            );
                        }
                    }
                    if (hasLegacyCombinedModel) {
                        await rpc.request(
                            "session/set_model",
                            { sessionId: acpSessionId, modelId: value },
                            {
                                timeoutMs: opts?.timeoutMs ?? requestTimeoutMs,
                                signal: opts?.signal,
                            },
                        );
                        currentModel = value;
                        return true;
                    }
                }
            }

            if (
                kind === "effort" &&
                typeof value === "string" &&
                this.agentType === "antigravity"
            ) {
                const effortOpt = findThoughtLevelConfigOption(configOptions);
                const effortAccepted =
                    effortOpt !== undefined &&
                    (effortOpt.options.length === 0 ||
                        effortOpt.options.some((opt) => opt.value === value));
                if (!effortAccepted && !capabilities.supportsV2Resume && currentModel) {
                    const baseModel =
                        ANTIGRAVITY_EFFORT_SUFFIX_RE.exec(currentModel)?.[1] ?? currentModel;
                    const combinedModelId = `${baseModel}-${value}`;
                    if (sessionModels?.availableModels.some((m) => m.modelId === combinedModelId)) {
                        await rpc.request(
                            "session/set_model",
                            { sessionId: acpSessionId, modelId: combinedModelId },
                            {
                                timeoutMs: opts?.timeoutMs ?? requestTimeoutMs,
                                signal: opts?.signal,
                            },
                        );
                        currentModel = combinedModelId;
                        currentEffort = value;
                        return true;
                    }
                }
            }

            if (kind === "mode" && typeof value === "string") {
                const modeOpt = findModeConfigOption(configOptions);
                const modeAcceptedByConfigOption =
                    modeOpt !== undefined &&
                    (modeOpt.options.length === 0 ||
                        modeOpt.options.some((opt) => opt.value === value));
                if (
                    modeOpt &&
                    !modeAcceptedByConfigOption &&
                    !capabilities.supportsV2Resume &&
                    sessionModes?.availableModes.some((m) => m.id === value)
                ) {
                    await rpc.request(
                        "session/set_mode",
                        { sessionId: acpSessionId, modeId: value },
                        {
                            timeoutMs: opts?.timeoutMs ?? requestTimeoutMs,
                            signal: opts?.signal,
                        },
                    );
                    if (sessionModes) {
                        sessionModes = { ...sessionModes, currentModeId: value };
                    }
                    currentMode = value;
                    return true;
                }
            }

            const rpcCall = selectConfigSetterRpc({
                sessionId: acpSessionId,
                protocolGeneration: capabilities.protocolGeneration,
                allowLegacySetters: !capabilities.supportsV2Resume,
                configOptions,
                kind,
                configId: opts?.configId,
                value,
            });
            if (!rpcCall) return false;

            const prevModelBeforeRpc = currentModel;
            const preUpdateModelOptionId = findModelConfigOption(configOptions)?.id;
            const response = await rpc.request(rpcCall.method, rpcCall.params, {
                timeoutMs: opts?.timeoutMs ?? requestTimeoutMs,
                signal: opts?.signal,
            });

            if (rpcCall.method === "session/set_config_option") {
                const isModelConfigUpdate =
                    kind === "model" ||
                    (kind === "custom" &&
                        opts?.configId !== undefined &&
                        preUpdateModelOptionId !== undefined &&
                        opts.configId === preUpdateModelOptionId);
                if (isRecord(response) && Array.isArray(response.configOptions)) {
                    configOptions = normalizeConfigOptions(response.configOptions);
                    if (kind === "mode" && typeof value === "string" && sessionModes) {
                        const updatedModeValue = findModeConfigOption(configOptions)?.currentValue;
                        if (updatedModeValue !== undefined) {
                            sessionModes = { ...sessionModes, currentModeId: updatedModeValue };
                        }
                    }
                    syncConfigFromOptions();
                    if (isModelConfigUpdate && currentModel !== prevModelBeforeRpc) {
                        const updatedEffortOpt = findThoughtLevelConfigOption(configOptions);
                        if (updatedEffortOpt?.currentValue) {
                            sessionDefaultEffort = updatedEffortOpt.currentValue;
                            sessionDefaultEffortCleared = false;
                        } else if (sessionDefaultEffort !== undefined) {
                            sessionDefaultEffort = undefined;
                            sessionDefaultEffortCleared = true;
                        }
                    }
                } else {
                    if (kind === "mode" && typeof value === "string" && sessionModes) {
                        sessionModes = { ...sessionModes, currentModeId: value };
                    }
                    if (kind === "model" && typeof value === "string") currentModel = value;
                    if (kind === "effort" && typeof value === "string") currentEffort = value;
                    if (kind === "mode" && typeof value === "string") currentMode = value;
                }
            } else if (rpcCall.method === "session/set_model" && typeof value === "string") {
                currentModel = value;
            } else if (rpcCall.method === "session/set_mode" && typeof value === "string") {
                if (sessionModes) {
                    sessionModes = { ...sessionModes, currentModeId: value };
                }
                currentMode = value;
            }
            return true;
        };

        try {
            const initResult = await rpc.request(
                "initialize",
                buildInitializeParams(this.clientVersion),
                {
                    timeoutMs: requestTimeoutMs,
                    signal: ctx.signal,
                },
            );
            capabilities = parseInitializeResult(initResult);
            const ACP_MCP_OVER_HTTP: Record<AcpAgentType, boolean> = {
                antigravity: true,
                opencode: false,
                kimi: false,
            };
            const bridge = mcpBridgeCommand();
            const mcpServers =
                capabilities.mcpHttp && ACP_MCP_OVER_HTTP[this.agentType]
                    ? [
                          {
                              type: "http",
                              name: HTML_RENDER_MCP_SERVER,
                              url: ctx.mcp.url,
                              headers: [{ name: "Authorization", value: ctx.mcp.authorization }],
                          },
                      ]
                    : [
                          {
                              name: HTML_RENDER_MCP_SERVER,
                              command: bridge.command,
                              args: bridge.args,
                              env: [
                                  { name: "TASKFLOW_MCP_URL", value: ctx.mcp.url },
                                  {
                                      name: "TASKFLOW_MCP_AUTHORIZATION",
                                      value: ctx.mcp.authorization,
                                  },
                              ],
                          },
                      ];

            const antigravityMeta =
                this.agentType === "antigravity"
                    ? buildAntigravitySessionMeta(capabilities, ctx.systemPrompt)
                    : undefined;

            if (ctx.resumeNativeSessionId) {
                if (capabilities.supportsV2Resume) {
                    const resumeResult = await rpc.request(
                        "session/resume",
                        {
                            sessionId: ctx.resumeNativeSessionId,
                            cwd: ctx.cwd,
                            mcpServers,
                            ...(antigravityMeta !== undefined ? { _meta: antigravityMeta } : {}),
                        },
                        { timeoutMs: requestTimeoutMs, signal: ctx.signal },
                    );
                    if (antigravityMeta !== undefined) systemPromptInjected = true;
                    const setup = parseSessionSetupResponse(resumeResult);
                    acpSessionId = setup.sessionId ?? ctx.resumeNativeSessionId;
                    if (setup.configOptions.length > 0) configOptions = setup.configOptions;
                    if (setup.modes) sessionModes = setup.modes;
                    if (setup.models) sessionModels = setup.models;
                } else if (capabilities.supportsLoadSession) {
                    suppressingLoadReplay = true;
                    let loadResult: unknown;
                    try {
                        loadResult = await rpc.request(
                            "session/load",
                            {
                                sessionId: ctx.resumeNativeSessionId,
                                cwd: ctx.cwd,
                                mcpServers,
                                ...(antigravityMeta !== undefined
                                    ? { _meta: antigravityMeta }
                                    : {}),
                            },
                            { timeoutMs: requestTimeoutMs, signal: ctx.signal },
                        );
                    } finally {
                        suppressingLoadReplay = false;
                    }
                    if (antigravityMeta !== undefined) systemPromptInjected = true;
                    const setup = parseSessionSetupResponse(loadResult);
                    acpSessionId = setup.sessionId ?? ctx.resumeNativeSessionId;
                    if (setup.configOptions.length > 0) configOptions = setup.configOptions;
                    if (setup.modes) sessionModes = setup.modes;
                    if (setup.models) sessionModels = setup.models;
                } else if (capabilities.supportsSessionResume) {
                    const resumeResult = await rpc.request(
                        "session/resume",
                        {
                            sessionId: ctx.resumeNativeSessionId,
                            cwd: ctx.cwd,
                            mcpServers,
                            ...(antigravityMeta !== undefined ? { _meta: antigravityMeta } : {}),
                        },
                        { timeoutMs: requestTimeoutMs, signal: ctx.signal },
                    );
                    if (antigravityMeta !== undefined) systemPromptInjected = true;
                    const setup = parseSessionSetupResponse(resumeResult);
                    acpSessionId = setup.sessionId ?? ctx.resumeNativeSessionId;
                    if (setup.configOptions.length > 0) configOptions = setup.configOptions;
                    if (setup.modes) sessionModes = setup.modes;
                    if (setup.models) sessionModels = setup.models;
                } else {
                    throw new Error(
                        `ACP agent "${this.agentType}" does not support resuming sessions (neither v2 session/resume nor v1 loadSession advertised)`,
                    );
                }
                if (acpSessionId !== ctx.resumeNativeSessionId) {
                    callbacks.onNativeSessionId(acpSessionId);
                }
                // Only assume prior context was already delivered to the model when a prior
                // non-slash user prompt existed; an empty or slash-only resumed session still
                // needs the first-prompt `<taskflow-context>` fallback.
                const hadModelPrompt =
                    ctx.resumeHasPriorModelPrompt !== undefined
                        ? ctx.resumeHasPriorModelPrompt
                        : ctx.resumeHasPriorTurns !== false;
                if (hadModelPrompt) {
                    systemPromptInjected = true;
                }
            } else {
                const newResult = await rpc.request(
                    "session/new",
                    {
                        cwd: ctx.cwd,
                        mcpServers,
                        ...(antigravityMeta !== undefined ? { _meta: antigravityMeta } : {}),
                    },
                    { timeoutMs: requestTimeoutMs, signal: ctx.signal },
                );
                if (antigravityMeta !== undefined) systemPromptInjected = true;
                const setup = parseSessionSetupResponse(newResult);
                if (!setup.sessionId) {
                    throw new Error(
                        `ACP agent "${this.agentType}" returned no sessionId from session/new`,
                    );
                }
                acpSessionId = setup.sessionId;
                if (setup.configOptions.length > 0) configOptions = setup.configOptions;
                if (setup.modes) sessionModes = setup.modes;
                if (setup.models) sessionModels = setup.models;
                callbacks.onNativeSessionId(acpSessionId);
            }

            syncConfigFromOptions();
            if (!ctx.resumeNativeSessionId) {
                sessionDefaultModel = currentModel;
                sessionDefaultEffort = findThoughtLevelConfigOption(configOptions)?.currentValue;
            } else {
                const resumedDefaultModel = asNonEmptyString(
                    ctx.resumeConfig?.options?.taskflowDefaultModel,
                );
                if (resumedDefaultModel !== undefined) {
                    sessionDefaultModel = resumedDefaultModel;
                }
                const resumedDefaultEffort = asNonEmptyString(
                    ctx.resumeConfig?.options?.taskflowDefaultEffort,
                );
                const resumedEffortOpt = findThoughtLevelConfigOption(configOptions);
                if (resumedDefaultEffort !== undefined) {
                    sessionDefaultEffort = resumedDefaultEffort;
                } else if (resumedEffortOpt?.options.some((opt) => opt.value === "default")) {
                    sessionDefaultEffort = "default";
                }
            }

            const isModelAdvertised = (modelId: string): boolean => {
                const modelOpt = findModelConfigOption(configOptions);
                if (modelOpt && modelOpt.options.length > 0) {
                    if (modelOpt.options.some((opt) => opt.value === modelId)) return true;
                    if (this.agentType === "antigravity") {
                        const suffixMatch = ANTIGRAVITY_EFFORT_SUFFIX_RE.exec(modelId);
                        if (
                            suffixMatch &&
                            modelOpt.options.some((opt) => opt.value === suffixMatch[1])
                        ) {
                            return true;
                        }
                    }
                    return false;
                }
                if (sessionModels && sessionModels.availableModels.length > 0) {
                    return sessionModels.availableModels.some((m) => m.modelId === modelId);
                }
                return true;
            };

            const applyStartupModel = async (launchModel: string | undefined): Promise<void> => {
                const resumedModel = ctx.resumeNativeSessionId
                    ? ctx.resumeConfig?.model?.trim()
                    : undefined;
                const candidate = resumedModel || launchModel?.trim();
                if (!candidate) return;
                if (ctx.resumeNativeSessionId) {
                    if (candidate === currentModel) return;
                    // On resume, if the saved model was removed from the peer's catalog, keep the
                    // valid model returned by `session/load` / `session/resume` instead of aborting.
                    if (!isModelAdvertised(candidate)) {
                        return;
                    }
                    try {
                        await applyConfigSetter("model", candidate, { signal: ctx.signal });
                    } catch (err) {
                        if (ctx.signal?.aborted || currentModel === undefined) {
                            throw err;
                        }
                    }
                    return;
                }
                const applied = await applyConfigSetter("model", candidate, { signal: ctx.signal });
                if (!applied && candidate !== currentModel) {
                    throw new Error(
                        `ACP (${this.agentType}) peer does not advertise a model setter to apply "${candidate}"`,
                    );
                }
            };

            const applyCompatibleResumedEffort = async (fallbackEffort?: string): Promise<void> => {
                // An explicitly persisted `effort: ""` clear suppresses launch-option fallback so
                // resetting an effort override stays cleared across resume and log compaction.
                if (ctx.resumeConfig?.effort === "") return;
                const resumedEffort =
                    ctx.resumeConfig?.effort?.trim() || fallbackEffort?.trim() || undefined;
                if (!resumedEffort || resumedEffort === currentEffort) return;
                const effortOpt = findThoughtLevelConfigOption(configOptions);
                const isDirectOptionCompatible =
                    effortOpt !== undefined &&
                    (effortOpt.options.length === 0 ||
                        effortOpt.options.some((opt) => opt.value === resumedEffort));
                const baseModel = currentModel
                    ? (ANTIGRAVITY_EFFORT_SUFFIX_RE.exec(currentModel)?.[1] ?? currentModel)
                    : undefined;
                const isLegacyCombinedModelCompatible =
                    this.agentType === "antigravity" &&
                    !capabilities.supportsV2Resume &&
                    baseModel !== undefined &&
                    (sessionModels?.availableModels.some(
                        (m) => m.modelId === `${baseModel}-${resumedEffort}`,
                    ) ??
                        false);
                if (!isDirectOptionCompatible && !isLegacyCombinedModelCompatible) return;
                try {
                    await applyConfigSetter("effort", resumedEffort, { signal: ctx.signal });
                } catch (err) {
                    if (ctx.signal?.aborted) {
                        throw err;
                    }
                }
            };

            // Apply initial launch options via capability-driven config setters.
            if (this.agentType === "opencode") {
                if (openCodePluginReadyFile && openCodePluginReadyNonce) {
                    const pluginActive = await this.verifyOpenCodeApprovalPlugin(
                        openCodePluginReadyFile,
                        openCodePluginReadyNonce,
                    );
                    openCodePluginReadyFile = undefined;
                    if (!pluginActive) {
                        throw new Error(
                            "OpenCode approval plugin failed to activate; refusing to start an unguarded OpenCode SDK session.",
                        );
                    }
                }
                // Ensure OpenCode runs under one of the two Taskflow-gated built-in agents
                // (`build` or `plan`) so custom project agents cannot bypass `session/request_permission`.
                const modeOpt = findModeConfigOption(configOptions);
                const hasBuildOption =
                    (modeOpt?.options.some((o) => o.value === "build") ?? false) ||
                    (sessionModes?.availableModes.some((m) => m.id === "build") ?? false);
                const hasPlanOption =
                    (modeOpt?.options.some((o) => o.value === "plan") ?? false) ||
                    (sessionModes?.availableModes.some((m) => m.id === "plan") ?? false);
                const hasDefaultOption =
                    (modeOpt?.options.some((o) => o.value === "default") ?? false) ||
                    (sessionModes?.availableModes.some((m) => m.id === "default") ?? false);
                const supportsV2Default =
                    capabilities.supportsV2Resume &&
                    !hasBuildOption &&
                    (hasDefaultOption || currentMode === "default");
                const isSyntheticV2Default = supportsV2Default && currentMode === "default";
                if (
                    currentMode !== undefined &&
                    currentMode !== "build" &&
                    currentMode !== "plan" &&
                    !isSyntheticV2Default
                ) {
                    if (hasBuildOption) {
                        await applyConfigSetter("mode", "build", { signal: ctx.signal });
                    } else if (hasPlanOption) {
                        await applyConfigSetter("mode", "plan", { signal: ctx.signal });
                    } else {
                        throw new Error(
                            `OpenCode active agent "${currentMode}" cannot be gated by Taskflow SDK approval policy because neither built-in "build" nor "plan" is available`,
                        );
                    }
                    if (currentMode !== "build" && currentMode !== "plan") {
                        throw new Error(
                            `OpenCode failed to switch from "${currentMode}" to a Taskflow-guarded built-in agent ("build" or "plan")`,
                        );
                    }
                }
                await applyStartupModel(
                    ctx.agentOptions?.type === "opencode" ? ctx.agentOptions.model : undefined,
                );
                await applyCompatibleResumedEffort();
                const resumedMode = ctx.resumeConfig?.mode;
                const openCodeResumableNonPlan =
                    resumedMode === "build" || (supportsV2Default && resumedMode === "default");
                if (
                    (openCodeResumableNonPlan || resumedMode === "plan") &&
                    resumedMode !== currentMode
                ) {
                    const modeApplied = await applyConfigSetter("mode", resumedMode, {
                        signal: ctx.signal,
                    });
                    if (resumedMode === "plan" && currentMode !== "plan") {
                        throw new Error(
                            modeApplied
                                ? `ACP (opencode) peer could not restore saved Plan mode (current mode: "${currentMode ?? "unknown"}")`
                                : `ACP (opencode) peer does not advertise a mode setter to restore saved Plan mode (current mode: "${currentMode ?? "unknown"}")`,
                        );
                    }
                }
                if (currentMode === "plan") {
                    approvalPolicyMode = "manual";
                } else if (openCodeResumableNonPlan) {
                    approvalPolicyMode = permissionModeToApprovalPolicy(
                        currentPermissionMode ?? "manual",
                    );
                }
            } else if (this.agentType === "kimi") {
                const opts: KimiLaunchOptions | undefined =
                    ctx.agentOptions?.type === "kimi" ? ctx.agentOptions : undefined;
                await applyStartupModel(opts?.model);
                await applyCompatibleResumedEffort();
                // Explicitly apply native "default" (or restored "plan") even when `permissionMode`
                // is omitted so Kimi never inherits Auto/YOLO from its own config. On resume with
                // missing policy history, fail closed to `"manual"` rather than `opts?.permissionMode`.
                const effectiveKimiPermissionMode = ctx.resumeNativeSessionId
                    ? (ctx.resumeConfig?.permissionMode ??
                      (ctx.resumeConfig?.mode !== undefined && ctx.resumeConfig.mode !== "plan"
                          ? ctx.resumeConfig.mode
                          : "manual"))
                    : (opts?.permissionMode ?? "manual");
                const effectiveKimiMode =
                    ctx.resumeConfig?.mode === "plan" ? "plan" : effectiveKimiPermissionMode;
                currentPermissionMode = effectiveKimiPermissionMode;
                approvalPolicyMode =
                    effectiveKimiMode === "plan"
                        ? "manual"
                        : permissionModeToApprovalPolicy(effectiveKimiPermissionMode);
                logicalGuardedMode = effectiveKimiMode;
                const nativeKimiMode = mapGuardedModeToAcp("kimi", effectiveKimiMode);
                const kimiModeApplied = await applyConfigSetter("mode", nativeKimiMode, {
                    signal: ctx.signal,
                });
                const kimiPeerNativeMode =
                    findModeConfigOption(configOptions)?.currentValue ??
                    sessionModes?.currentModeId;
                if (effectiveKimiMode === "plan" && currentMode !== "plan") {
                    throw new Error(
                        kimiModeApplied
                            ? `ACP (kimi) peer could not restore saved Plan mode (current mode: "${currentMode ?? "unknown"}")`
                            : `ACP (kimi) peer does not advertise a mode setter to restore saved Plan mode (current mode: "${currentMode ?? "unknown"}")`,
                    );
                }
                if (
                    nativeKimiMode === "default" &&
                    kimiPeerNativeMode !== undefined &&
                    kimiPeerNativeMode !== "default"
                ) {
                    throw new Error(
                        kimiModeApplied
                            ? `ACP (kimi) peer did not enter guarded "default" mode (current mode: "${kimiPeerNativeMode}")`
                            : `ACP (kimi) peer does not advertise a mode setter to switch from "${kimiPeerNativeMode}" to guarded "default" mode`,
                    );
                }
                if (isGuardedVirtualMode("kimi", effectiveKimiMode)) {
                    currentMode = effectiveKimiMode;
                }
            } else if (this.agentType === "antigravity") {
                const opts: AntigravityLaunchOptions | undefined =
                    ctx.agentOptions?.type === "antigravity" ? ctx.agentOptions : undefined;
                await applyStartupModel(opts?.model);
                if (ctx.resumeNativeSessionId) {
                    await applyCompatibleResumedEffort(opts?.effort);
                } else if (opts?.effort) {
                    const requestedEffort = opts.effort.trim();
                    if (requestedEffort.length > 0) {
                        const applied = await applyConfigSetter("effort", requestedEffort, {
                            signal: ctx.signal,
                        });
                        if (!applied && requestedEffort !== currentEffort) {
                            throw new Error(
                                `ACP (antigravity) peer does not advertise an effort option to apply "${requestedEffort}"`,
                            );
                        }
                    }
                }
                const startupMode = ctx.resumeNativeSessionId ? ctx.resumeConfig?.mode : opts?.mode;
                const hasSavedPermissionMode = ctx.resumeConfig?.permissionMode !== undefined;
                const hasLaunchBypass =
                    !ctx.resumeNativeSessionId && opts?.dangerouslySkipPermissions === true;
                if (startupMode) {
                    logicalGuardedMode = startupMode;
                    if (startupMode === "plan") {
                        // Enforce manual confirmation while planning without discarding the
                        // user's saved non-Plan approval policy (`currentPermissionMode`).
                        approvalPolicyMode = "manual";
                    } else if (!hasSavedPermissionMode && !hasLaunchBypass) {
                        if (startupMode === "accept-edits" || startupMode === "auto") {
                            approvalPolicyMode = "workspace";
                            currentPermissionMode = "auto";
                        } else if (startupMode === "manual" || startupMode === "default") {
                            approvalPolicyMode = "manual";
                            currentPermissionMode = "manual";
                        }
                    }
                    if (startupMode === "plan" && ctx.resumeNativeSessionId) {
                        let planApplied: boolean | undefined;
                        try {
                            planApplied = await applyConfigSetter("mode", "plan", {
                                signal: ctx.signal,
                            });
                        } catch (err) {
                            if (ctx.signal?.aborted) {
                                throw err;
                            }
                            // If the peer rejects resuming directly into Plan mode, fall back to
                            // interactive `"default"` while keeping Manual approvals enforced and
                            // persisted so subsequent resumes never silently re-enable Auto.
                            approvalPolicyMode = "manual";
                            currentPermissionMode = "manual";
                            logicalGuardedMode = "default";
                            const fallbackApplied = await applyConfigSetter("mode", "default", {
                                signal: ctx.signal,
                            });
                            const fallbackPeerMode =
                                findModeConfigOption(configOptions)?.currentValue ??
                                sessionModes?.currentModeId;
                            if (
                                fallbackPeerMode !== undefined &&
                                fallbackPeerMode !== "default" &&
                                fallbackPeerMode !== "plan"
                            ) {
                                throw new Error(
                                    fallbackApplied
                                        ? `ACP (antigravity) peer did not enter guarded "default" mode (current mode: "${fallbackPeerMode}")`
                                        : `ACP (antigravity) peer does not advertise a mode setter to switch from "${fallbackPeerMode}" to guarded "default" mode`,
                                    { cause: err },
                                );
                            }
                            if (sessionModes) {
                                sessionModes = { ...sessionModes, currentModeId: "default" };
                            }
                            currentMode = "default";
                        }
                        if (planApplied !== undefined && currentMode !== "plan") {
                            throw new Error(
                                planApplied
                                    ? `ACP (antigravity) peer could not restore saved Plan mode (current mode: "${currentMode ?? "unknown"}")`
                                    : `ACP (antigravity) peer does not advertise a mode setter to restore saved Plan mode (current mode: "${currentMode ?? "unknown"}")`,
                            );
                        }
                    } else {
                        const nativeMode = mapGuardedModeToAcp("antigravity", startupMode);
                        const modeApplied = await applyConfigSetter("mode", nativeMode, {
                            signal: ctx.signal,
                        });
                        const agyPeerNativeMode =
                            findModeConfigOption(configOptions)?.currentValue ??
                            sessionModes?.currentModeId;
                        if (nativeMode === "plan" && currentMode !== "plan") {
                            throw new Error(
                                modeApplied
                                    ? `ACP (antigravity) peer could not enter "${startupMode}" mode (current mode: "${currentMode ?? "unknown"}")`
                                    : `ACP (antigravity) peer does not advertise a mode setter to switch to "${startupMode}"`,
                            );
                        }
                        if (
                            nativeMode === "default" &&
                            agyPeerNativeMode !== undefined &&
                            agyPeerNativeMode !== "default"
                        ) {
                            throw new Error(
                                modeApplied
                                    ? `ACP (antigravity) peer did not enter guarded "default" mode for "${startupMode}" (current mode: "${agyPeerNativeMode}")`
                                    : `ACP (antigravity) peer does not advertise a mode setter to switch from "${agyPeerNativeMode}" to guarded "default" mode`,
                            );
                        }
                        if (startupMode === "plan") {
                            approvalPolicyMode = "manual";
                        } else if (hasSavedPermissionMode) {
                            approvalPolicyMode = permissionModeToApprovalPolicy(
                                currentPermissionMode ?? "manual",
                            );
                        } else if (hasLaunchBypass) {
                            approvalPolicyMode = "bypass";
                        } else if (startupMode === "accept-edits" || startupMode === "auto") {
                            approvalPolicyMode = "workspace";
                            currentPermissionMode = "auto";
                        } else if (startupMode === "manual" || startupMode === "default") {
                            approvalPolicyMode = "manual";
                            currentPermissionMode = "manual";
                        }
                        if (sessionModes) {
                            sessionModes = { ...sessionModes, currentModeId: nativeMode };
                        }
                        if (isGuardedVirtualMode("antigravity", startupMode)) {
                            currentMode = startupMode;
                        }
                    }
                } else if (currentMode === "plan") {
                    approvalPolicyMode = "manual";
                } else if (currentMode !== undefined && currentMode !== "default") {
                    // Peer loaded into an autonomous native mode (e.g. `auto`/`accept-edits`)
                    // without a saved Taskflow mode; reset to interactive `"default"` so Taskflow
                    // enforces Manual confirmation on forwarded tool requests.
                    logicalGuardedMode = "default";
                    const resetApplied = await applyConfigSetter("mode", "default", {
                        signal: ctx.signal,
                    });
                    const agyResetPeerMode =
                        findModeConfigOption(configOptions)?.currentValue ??
                        sessionModes?.currentModeId;
                    if (
                        !resetApplied ||
                        (agyResetPeerMode !== undefined && agyResetPeerMode !== "default")
                    ) {
                        throw new Error(
                            resetApplied
                                ? `ACP (antigravity) peer did not enter guarded "default" mode (current mode: "${agyResetPeerMode ?? currentMode}")`
                                : `ACP (antigravity) peer does not advertise a mode setter to switch from "${agyResetPeerMode ?? currentMode}" to guarded "default" mode`,
                        );
                    }
                    if (sessionModes) {
                        sessionModes = { ...sessionModes, currentModeId: "default" };
                    }
                    currentMode = "default";
                }
            }

            if (ctx.signal?.aborted) {
                throw new Error(`ACP (${this.agentType}) SDK startup was aborted`);
            }
            if (startupExit.info !== null || processExitedDuringStartup) {
                throw new Error(
                    startupExit.info?.error ??
                        `ACP (${this.agentType}) process exited during startup (code ${startupExit.info?.exitCode ?? lastProcessExitCode ?? "unknown"})`,
                );
            }
            void rpc.captureDescendants?.();
        } catch (error) {
            if (openCodePluginReadyFile) {
                await unlink(openCodePluginReadyFile).catch(() => undefined);
            }
            closing = true;
            closed = true;
            suppressingLoadReplay = false;
            pendingPrompts.length = 0;
            cancelPendingRequests(false, false);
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
        requestTimeoutMs = this.initTimeoutMs;

        const initialConfig = buildConfigSnapshot();
        if (Object.keys(initialConfig).length > 0) {
            emitEvent({ type: "session.config", config: initialConfig });
        }
        if (sessionUsage !== undefined && Object.keys(sessionUsage).length > 0) {
            emitEvent({ type: "session.usage", usage: { ...sessionUsage } });
        }

        const startTurnExecution = ({
            text,
            images,
            preparedImageBlocks,
            handedOver,
        }: PendingPrompt): Promise<void> => {
            const turnId = `turn-${randomUUID()}`;
            const startedAt = new Date().toISOString();

            let resolveTurnDone!: () => void;
            const turnDonePromise = new Promise<void>((resolve) => {
                resolveTurnDone = resolve;
            });

            let v2IdlePromise: Promise<V2IdleOutcome> | null = null;
            let resolveV2Idle: ((outcome: V2IdleOutcome) => void) | null = null;
            let rejectV2Idle: ((error: Error) => void) | null = null;

            // Arm the v2 foreground turn tracker BEFORE sending `session/prompt` ONLY when the peer
            // negotiated true v2 session semantics (`capabilities.session`). Mixed handshakes with v2
            // `info` and legacy `loadSession` complete on the `session/prompt` RPC `stopReason`.
            const usesV2TurnState = capabilities.supportsV2Resume;
            if (usesV2TurnState) {
                v2IdlePromise = new Promise<V2IdleOutcome>((resolve, reject) => {
                    resolveV2Idle = resolve;
                    rejectV2Idle = reject;
                });
                // Prevent unhandled rejection if `session/prompt` itself rejects first.
                void v2IdlePromise.catch(() => undefined);
            }

            const turnState: ActiveTurnState = {
                turnId,
                startedAt,
                assistantMessages: new Map(),
                reasoningMessages: new Map(),
                defaultAssistantSegment: 0,
                activeDefaultAssistantKey: null,
                defaultReasoningSegment: 0,
                activeDefaultReasoningKey: null,
                planItemIds: new Map(),
                toolItems: new Map(),
                cancelRequested: false,
                promptDispatched: false,
                settled: false,
                v2IdlePromise,
                resolveV2Idle,
                rejectV2Idle,
                v2IdleSettled: false,
                turnDonePromise,
                resolveTurnDone,
            };
            activeTurn = turnState;

            emitEvent({ type: "turn.started", turnId, startedAt });
            emitEvent({
                type: "item.upsert",
                item: {
                    id: `user-${randomUUID()}`,
                    turnId,
                    createdAt: startedAt,
                    kind: "user_message",
                    text,
                    ...(images.length > 0
                        ? { attachments: images.map(promptImageAttachment) }
                        : {}),
                },
            });

            const buildPromptDispatch = (): {
                promptText: string;
                injectedContextThisTurn: boolean;
            } => {
                let promptText = text;
                const sysPrompt = ctx.systemPrompt.trim();
                let injectedContextThisTurn = false;
                if (!systemPromptInjected && sysPrompt.length > 0) {
                    const contextBlock = `<taskflow-context>\n${sysPrompt}\n</taskflow-context>`;
                    if (this.agentType === "kimi" && text.startsWith("/")) {
                        const parsedKimiCmd = parseKimiSlashCommand(text);
                        if (!parsedKimiCmd) {
                            promptText = `${contextBlock}\n\n${text}`;
                            injectedContextThisTurn = true;
                        } else {
                            // Match Kimi 0.29.2 `resolveSkillCommand`: case-sensitive lookup supporting
                            // both the exact advertised name and the `skill:<name>` shorthand alias.
                            const { commandName, hasArgs } = parsedKimiCmd;
                            const isAdvertisedSkill =
                                (availableCommands.has(commandName) &&
                                    !KIMI_LOCAL_BUILTIN_COMMANDS.has(commandName)) ||
                                availableCommands.has(`skill:${commandName}`);
                            if (isAdvertisedSkill) {
                                // Preserve leading `/<skill>` so Kimi dispatches `activateSkill`,
                                // separating with ASCII space so `parseSlashInput` splits `name` cleanly.
                                const trimmedEnd = text.trimEnd();
                                promptText = !hasArgs
                                    ? `${trimmedEnd} ${contextBlock}`
                                    : `${trimmedEnd}\n\n${contextBlock}`;
                                injectedContextThisTurn = true;
                            }
                        }
                    } else if (!isSlashCommandText(text)) {
                        promptText = `${contextBlock}\n\n${text}`;
                        injectedContextThisTurn = true;
                    }
                }
                return { promptText, injectedContextThisTurn };
            };

            const shouldAwaitKimiCommands = (): boolean => {
                if (this.agentType !== "kimi" || receivedAvailableCommandsUpdate) {
                    return false;
                }
                const parsedKimiCmd = parseKimiSlashCommand(text);
                if (!parsedKimiCmd) return false;
                return !KIMI_LOCAL_BUILTIN_COMMANDS.has(parsedKimiCmd.commandName);
            };

            const needsKimiCommandsWait = shouldAwaitKimiCommands();
            const hasUnpreparedImages = images.length > 0 && preparedImageBlocks === undefined;
            let initialDispatch: {
                promptText: string;
                injectedContextThisTurn: boolean;
                promptRpc: Promise<unknown>;
            } | null = null;
            if (!needsKimiCommandsWait && !hasUnpreparedImages) {
                const { promptText, injectedContextThisTurn } = buildPromptDispatch();
                // Initiate `session/prompt` immediately (FIFO ordered on rpc's write queue),
                // and settle the turn asynchronously so `sendPrompt()` acknowledges dispatch
                // without blocking the WS RPC timeout on long turns or approval waits.
                turnState.promptDispatched = true;
                const promptRpc = rpc.request("session/prompt", {
                    sessionId: acpSessionId,
                    prompt: buildPromptContent(promptText, preparedImageBlocks ?? []),
                });
                initialDispatch = { promptText, injectedContextThisTurn, promptRpc };
                handedOver.resolve(undefined);
            }

            return (async () => {
                try {
                    let injectedContextThisTurn: boolean;
                    let promptRpc: Promise<unknown>;

                    if (initialDispatch) {
                        injectedContextThisTurn = initialDispatch.injectedContextThisTurn;
                        promptRpc = initialDispatch.promptRpc;
                    } else {
                        // Settles the turn when it was interrupted or the session is closing
                        // before `session/prompt` went out.
                        const stoppedBeforeDispatch = (): boolean => {
                            const isClosed = closing || closed || forceStopping;
                            // An interrupt is the owner's wish; a close loses the prompt.
                            if (isClosed && !turnState.cancelRequested) {
                                handedOver.reject(
                                    new Error(
                                        `ACP (${this.agentType}) session was closed before the prompt was sent`,
                                    ),
                                );
                            }
                            if (turnState.settled) return true;
                            if (turnState.cancelRequested || isClosed) {
                                finalizeActiveTurn("interrupted", {
                                    terminal: isClosed,
                                });
                                return true;
                            }
                            return false;
                        };
                        if (needsKimiCommandsWait) {
                            // Kimi 0.29.2 discovers skills asynchronously after `session/new` and
                            // publishes them via `available_commands_update`. Wait briefly (bounded)
                            // before dispatching a potential launch skill invocation.
                            let waitTimer: ReturnType<typeof setTimeout> | undefined;
                            try {
                                await Promise.race([
                                    availableCommandsReadyPromise,
                                    new Promise<void>((resolve) => {
                                        waitTimer = setTimeout(
                                            resolve,
                                            this.kimiCommandsWaitTimeoutMs,
                                        );
                                    }),
                                ]);
                            } finally {
                                clearTimeout(waitTimer);
                            }
                            if (stoppedBeforeDispatch()) return;
                        }
                        // Image bytes are read only now, at dispatch (unless already prepared).
                        const imageBlocks =
                            preparedImageBlocks ?? (await readPromptImageBlocks(images));
                        if (stoppedBeforeDispatch()) return;
                        const dispatched = buildPromptDispatch();
                        injectedContextThisTurn = dispatched.injectedContextThisTurn;
                        turnState.promptDispatched = true;
                        promptRpc = rpc.request("session/prompt", {
                            sessionId: acpSessionId,
                            prompt: buildPromptContent(dispatched.promptText, imageBlocks),
                        });
                        handedOver.resolve(undefined);
                    }

                    const hasTurnAgentEvidence = (): boolean =>
                        turnState.assistantMessages.size > 0 ||
                        turnState.reasoningMessages.size > 0 ||
                        turnState.toolItems.size > 0 ||
                        turnState.planItemIds.size > 0;

                    if (usesV2TurnState && turnState.v2IdlePromise) {
                        // Prevent unhandled rejection if `state_update: idle` settles the turn
                        // before `session/prompt` responds (or if a delayed ack never arrives).
                        void promptRpc.catch(() => undefined);
                        const idleOutcome = await Promise.race([
                            turnState.v2IdlePromise,
                            promptRpc.then(() => new Promise<never>(() => {})),
                        ]);
                        if (turnState.settled) return;
                        const resolvedError = resolveStopReasonError(
                            idleOutcome.stopReason,
                            idleOutcome.error,
                        );
                        const status = mapStopReasonToTurnStatus(
                            idleOutcome.stopReason,
                            resolvedError,
                        );
                        if (
                            injectedContextThisTurn &&
                            (status === "completed" ||
                                (status === "interrupted" && hasTurnAgentEvidence()))
                        ) {
                            const wasInjected = systemPromptInjected;
                            systemPromptInjected = true;
                            if (!wasInjected && this.agentType === "kimi") {
                                emitEvent({
                                    type: "session.config",
                                    config: buildConfigSnapshot(),
                                });
                            }
                        }
                        finalizeActiveTurn(status, {
                            ...(idleOutcome.usage !== undefined
                                ? { usage: idleOutcome.usage }
                                : {}),
                            ...(resolvedError !== undefined ? { error: resolvedError } : {}),
                        });
                    } else {
                        const promptResult = await promptRpc;
                        if (turnState.settled) return;
                        const stopReason = isRecord(promptResult)
                            ? asNonEmptyString(promptResult.stopReason)
                            : undefined;
                        const usage = extractPromptResponseUsage(promptResult);
                        const rawErrorMsg = extractPromptResponseError(promptResult);
                        const resolvedError = resolveStopReasonError(stopReason, rawErrorMsg);
                        const status = mapStopReasonToTurnStatus(stopReason, resolvedError);
                        if (
                            injectedContextThisTurn &&
                            (status === "completed" ||
                                (status === "interrupted" && hasTurnAgentEvidence()))
                        ) {
                            const wasInjected = systemPromptInjected;
                            systemPromptInjected = true;
                            if (!wasInjected && this.agentType === "kimi") {
                                emitEvent({
                                    type: "session.config",
                                    config: buildConfigSnapshot(),
                                });
                            }
                        }
                        finalizeActiveTurn(status, {
                            ...(usage !== undefined ? { usage } : {}),
                            ...(resolvedError !== undefined ? { error: resolvedError } : {}),
                        });
                    }
                } catch (error) {
                    if (!turnState.settled) {
                        const isTeardown = closing || forceStopping;
                        const msg = error instanceof Error ? error.message : String(error);
                        finalizeActiveTurn(isTeardown ? "interrupted" : "failed", {
                            ...(isTeardown ? {} : { error: msg }),
                            terminal: isTeardown,
                        });
                    }
                } finally {
                    // Whatever else ended the turn shows in the transcript.
                    handedOver.resolve(undefined);
                }
            })();
        };

        const drainPendingPrompts = (): void => {
            if (dispatchingTurn || activeTurn !== null) return;
            if (pendingPrompts.length === 0 || closed || closing || forceStopping) return;
            const nextPrompt = pendingPrompts.shift();
            if (nextPrompt === undefined) return;
            dispatchingTurn = true;
            void startTurnExecution(nextPrompt).finally(() => {
                dispatchingTurn = false;
                if (
                    activeTurn === null &&
                    pendingPrompts.length > 0 &&
                    !closed &&
                    !closing &&
                    !forceStopping
                ) {
                    drainPendingPrompts();
                }
            });
        };

        let closePromise: Promise<void> | null = null;
        let interruptGeneration = 0;

        const validatePrompt = (text: string, images: SdkPromptImage[] = []): void => {
            if (closed || closing || forceStopping) {
                throw new SdkDefinitivePreDeliveryError(
                    `ACP (${this.agentType}) SDK session is closed`,
                );
            }
            if (images.length > 0 && !capabilities.promptCapabilities.image) {
                throw new SdkDefinitivePreDeliveryError("This agent can't take images");
            }
            if (this.agentType === "opencode") {
                const trimmed = text.trim();
                if (trimmed.startsWith("/")) {
                    const firstToken = trimmed.slice(1).split(/\s+/)[0] ?? "";
                    const hasFollowingText = trimmed.slice(1 + firstToken.length).trim().length > 0;
                    if (
                        firstToken.length > 0 &&
                        !OPENCODE_SAFE_COMMANDS.has(firstToken) &&
                        (availableCommands.has(firstToken) ||
                            (!firstToken.includes("/") &&
                                !isRootPathProse(firstToken, hasFollowingText)))
                    ) {
                        throw new SdkDefinitivePreDeliveryError(
                            `OpenCode slash command "/${firstToken}" is not supported in SDK mode because commands can switch to ungated agents and bypass Taskflow's approval policy.`,
                        );
                    }
                }
            }
        };

        const handle: SdkDriverHandle = {
            managesProcessTree: true,
            imageInput: capabilities.promptCapabilities.image,
            validatePrompt,
            listCommands: async () => {
                const commands: SdkCommand[] = [];
                for (const command of availableCommands.values()) {
                    const { name } = command;
                    if (!isSendableCommandName(name)) continue;
                    if (this.agentType === "opencode" && !OPENCODE_SAFE_COMMANDS.has(name))
                        continue;
                    let kind: SdkCommand["kind"] = "command";
                    let aliases: string[] | undefined;
                    if (this.agentType === "kimi") {
                        // Kimi cuts the name at a space and takes one with a slash as plain text.
                        if (parseKimiSlashCommand(`/${name}`)?.commandName !== name) continue;
                        if (!KIMI_LOCAL_BUILTIN_COMMANDS.has(name)) kind = "skill";
                        // Kimi looks for a skill first, so `/compact` would run `skill:compact`.
                        else if (availableCommands.has(`skill:${name}`)) continue;
                        // `/deploy` runs `skill:deploy`, unless a skill is called `deploy`.
                        const short = /^skill:(.+)$/.exec(name)?.[1];
                        if (
                            short !== undefined &&
                            (!availableCommands.has(short) ||
                                KIMI_LOCAL_BUILTIN_COMMANDS.has(short))
                        ) {
                            aliases = [short];
                        }
                    }
                    commands.push(toSdkCommand({ ...command, aliases, kind }));
                }
                return commands;
            },

            sendPrompt: async (text: string, images: SdkPromptImage[] = []): Promise<void> => {
                const entryInterruptGen = interruptGeneration;
                validatePrompt(text, images);
                let preparedImageBlocks: AcpPromptImageBlock[] | undefined;
                if (images.length > 0 && activeTurn === null && !dispatchingTurn) {
                    try {
                        preparedImageBlocks = await readPromptImageBlocks(images);
                    } catch (err) {
                        throw new SdkDefinitivePreDeliveryError(
                            err instanceof Error ? err.message : String(err),
                            { cause: err },
                        );
                    }
                    validatePrompt(text, images);
                    if (interruptGeneration !== entryInterruptGen) {
                        throw new SdkDefinitivePreDeliveryError(
                            `ACP (${this.agentType}) prompt cancelled by interrupt`,
                        );
                    }
                }
                const prompt: PendingPrompt = {
                    text,
                    images,
                    preparedImageBlocks,
                    handedOver: Promise.withResolvers<undefined>(),
                };
                // Nobody waits for one that starts only after another turn.
                prompt.handedOver.promise.catch(() => undefined);
                pendingPrompts.push(prompt);
                drainPendingPrompts();
                // Until the agent has it, stopping the chat must still keep the message.
                if (!pendingPrompts.includes(prompt)) await prompt.handedOver.promise;
            },

            interrupt: async (opts?: { force?: boolean }): Promise<void> => {
                interruptGeneration += 1;
                pendingPrompts.length = 0;

                if (opts?.force) {
                    forceStopping = true;
                    try {
                        await rpc.close({ force: true });
                        this.activeClients.delete(rpc);
                    } catch (err) {
                        forceStopping = false;
                        throw err;
                    }
                    closing = true;
                    resolveAvailableCommandsReady();
                    cancelPendingRequests(true, false, true);
                    if (activeTurn && !activeTurn.settled) {
                        if (activeTurn.rejectV2Idle && !activeTurn.v2IdleSettled) {
                            activeTurn.v2IdleSettled = true;
                            activeTurn.rejectV2Idle(new Error("Force interrupted"));
                        }
                        finalizeActiveTurn("interrupted", { terminal: true });
                    }
                    closed = true;
                    forceStopping = false;
                    notifyProcessExit();
                    notifyExit(lastProcessExitCode ?? 0);
                    return;
                }

                if (closed || closing || forceStopping || !activeTurn) {
                    return;
                }

                const targetTurn = activeTurn;
                targetTurn.cancelRequested = true;
                resolveAvailableCommandsReady();
                const cancelNotify = rpc.notify("session/cancel", { sessionId: acpSessionId });
                // Release any pending permission request so the agent can honor `session/cancel`.
                cancelPendingRequests(true, true);

                let timer: ReturnType<typeof setTimeout> | undefined;
                try {
                    await Promise.race([
                        Promise.all([cancelNotify, targetTurn.turnDonePromise]),
                        new Promise<never>((_resolve, reject) => {
                            timer = setTimeout(() => {
                                reject(
                                    new Error(
                                        `ACP (${this.agentType}) interrupt timed out after ${this.interruptTimeoutMs}ms`,
                                    ),
                                );
                            }, this.interruptTimeoutMs);
                        }),
                    ]);
                } finally {
                    clearTimeout(timer);
                }
            },

            respondRequest: async (
                payload: Omit<SdkSessionRespondRequestPayload, "sessionId">,
            ): Promise<void> => {
                const entry = pendingRequests.get(payload.requestId);
                if (!entry) {
                    throw new Error(`Unknown or already resolved request: ${payload.requestId}`);
                }

                if (entry.kind === "elicitation") {
                    if (payload.decision === "deny" || !payload.answers) {
                        pendingRequests.delete(payload.requestId);
                        await entry.responder.respond(
                            encodeElicitationReply({ action: "cancel" }, entry.wrapAction),
                        );
                        emitEvent({
                            type: "request.resolved",
                            requestId: payload.requestId,
                            decision: "deny",
                        });
                        return;
                    }
                    const content = entry.form.content(payload.answers);
                    if (content === undefined) {
                        throw new Error(
                            `Invalid or incomplete answers for ACP elicitation request ${payload.requestId}`,
                        );
                    }
                    pendingRequests.delete(payload.requestId);
                    await entry.responder.respond(
                        encodeElicitationReply({ action: "accept", content }, entry.wrapAction),
                    );
                    emitEvent({
                        type: "request.resolved",
                        requestId: payload.requestId,
                        answers: payload.answers,
                    });
                    return;
                }

                const exitKimiPlanModeIfActive = (): void => {
                    if (this.agentType !== "kimi" || currentMode !== "plan") return;
                    const restoredPolicyMode = currentPermissionMode ?? "manual";
                    kimiExitedPlanPendingSync = true;
                    approvalPolicyMode = permissionModeToApprovalPolicy(restoredPolicyMode);
                    logicalGuardedMode = restoredPolicyMode;
                    currentMode = isGuardedVirtualMode("kimi", restoredPolicyMode)
                        ? restoredPolicyMode
                        : "default";
                    if (sessionModes) {
                        sessionModes = { ...sessionModes, currentModeId: "default" };
                    }
                    const modeOpt = findModeConfigOption(configOptions);
                    if (modeOpt) {
                        configOptions = configOptions.map((opt) =>
                            opt.id === modeOpt.id && opt.type === "select"
                                ? { ...opt, currentValue: "default" }
                                : opt,
                        );
                    }
                    emitEvent({ type: "session.config", config: buildConfigSnapshot() });
                    // Synchronize Kimi's adapter mode to `"default"` ahead of any subsequent
                    // model/effort `setConfig` call so its config cache does not echo stale `"plan"`.
                    setConfigQueue = setConfigQueue
                        .then(async () => {
                            if (closed || closing || forceStopping || !kimiExitedPlanPendingSync) {
                                return;
                            }
                            await applyConfigSetter("mode", "default");
                        })
                        .catch(() => undefined);
                };

                if (entry.kind === "user_input") {
                    const cancelUserInput = async (): Promise<void> => {
                        pendingRequests.delete(payload.requestId);
                        const response = entry.userInput.cancelOptionId
                            ? {
                                  outcome: {
                                      outcome: "selected",
                                      optionId: entry.userInput.cancelOptionId,
                                  },
                              }
                            : { outcome: { outcome: "cancelled" } };
                        await entry.responder.respond(response);
                        if (entry.proposedPlan) {
                            emitEvent({
                                type: "item.upsert",
                                item: {
                                    id: entry.proposedPlan.itemId,
                                    turnId: entry.turnId,
                                    createdAt: entry.proposedPlan.createdAt,
                                    kind: "proposed_plan",
                                    markdown: entry.proposedPlan.markdown,
                                    streaming: false,
                                    status: "rejected",
                                },
                            });
                            if (entry.userInput.cancelOptionId === "plan_reject_and_exit") {
                                exitKimiPlanModeIfActive();
                            }
                        }
                        emitEvent({
                            type: "request.resolved",
                            requestId: payload.requestId,
                            decision: "deny",
                        });
                    };

                    if (payload.decision === "deny") {
                        await cancelUserInput();
                        return;
                    }

                    const answers = payload.answers;
                    const rawAnswer =
                        answers?.[entry.userInput.questionId] ??
                        (answers ? Object.values(answers)[0] : undefined);
                    const selectedText = Array.isArray(rawAnswer) ? rawAnswer[0] : rawAnswer;

                    if (selectedText !== undefined && selectedText.length > 0) {
                        const exactIdMatches = entry.userInput.options.filter(
                            (opt) => opt.optionId === selectedText,
                        );
                        let matched: (typeof entry.userInput.options)[number] | undefined;
                        if (exactIdMatches.length === 1) {
                            matched = exactIdMatches[0];
                        } else if (exactIdMatches.length === 0) {
                            const labelMatches = entry.userInput.options.filter(
                                (opt) => opt.label === selectedText,
                            );
                            if (labelMatches.length === 1) {
                                matched = labelMatches[0];
                            } else if (labelMatches.length > 1) {
                                throw new Error(
                                    `Ambiguous ACP question label "${selectedText}" for request ${payload.requestId}`,
                                );
                            }
                        }
                        if (!matched) {
                            if (selectedText.trim().length === 0) {
                                await cancelUserInput();
                                return;
                            }
                            throw new Error(
                                `Unknown ACP question option "${selectedText}" for request ${payload.requestId}`,
                            );
                        }
                        pendingRequests.delete(payload.requestId);
                        await entry.responder.respond({
                            outcome: { outcome: "selected", optionId: matched.optionId },
                        });
                        if (entry.proposedPlan) {
                            emitEvent({
                                type: "item.upsert",
                                item: {
                                    id: entry.proposedPlan.itemId,
                                    turnId: entry.turnId,
                                    createdAt: entry.proposedPlan.createdAt,
                                    kind: "proposed_plan",
                                    markdown: entry.proposedPlan.markdown,
                                    streaming: false,
                                    status: matched.isApprove === false ? "rejected" : "approved",
                                },
                            });
                            if (
                                matched.isApprove === true ||
                                matched.optionId === "plan_reject_and_exit"
                            ) {
                                exitKimiPlanModeIfActive();
                            }
                        }
                        emitEvent({
                            type: "request.resolved",
                            requestId: payload.requestId,
                            answers: answers ?? { [entry.userInput.questionId]: matched.optionId },
                        });
                        return;
                    }

                    if (answers !== undefined) {
                        await cancelUserInput();
                        return;
                    }

                    throw new Error("Answer selection is required for ACP user_input requests");
                }

                const decision = payload.decision;
                if (!decision) {
                    throw new Error("Approval decision is required for ACP permission requests");
                }
                if (decision !== "deny" && refreshPendingApprovalIfScopeChanged(entry)) {
                    if (entry.toolCallId) {
                        pendingApprovalRefreshToolIds.delete(entry.toolCallId);
                        lastApprovalRefreshAtByToolId.set(entry.toolCallId, Date.now());
                    }
                    throw new Error(
                        "Approval target scope changed; please review the updated approval request",
                    );
                }
                if (decision !== "deny" && entry.awaitingExplicitCommand) {
                    throw new Error(
                        "Cannot approve shell command before the peer reports the actual command",
                    );
                }
                if (decision !== "deny" && entry.detailTruncated) {
                    throw new Error(
                        "Cannot approve request whose target file list was truncated; review full targets or deny",
                    );
                }
                const encoded = encodePermissionResponse(decision, entry.optionIds);
                pendingRequests.delete(payload.requestId);
                if (entry.toolCallId) {
                    pendingApprovalRefreshToolIds.delete(entry.toolCallId);
                    lastApprovalRefreshAtByToolId.delete(entry.toolCallId);
                }
                if (pendingRequests.size === 0) {
                    clearScheduledApprovalRefreshes();
                }
                await entry.responder.respond(encoded);
                if (entry.proposedPlan) {
                    emitEvent({
                        type: "item.upsert",
                        item: {
                            id: entry.proposedPlan.itemId,
                            turnId: entry.turnId,
                            createdAt: entry.proposedPlan.createdAt,
                            kind: "proposed_plan",
                            markdown: entry.proposedPlan.markdown,
                            streaming: false,
                            status: decision === "deny" ? "rejected" : "approved",
                        },
                    });
                    if (decision !== "deny") {
                        exitKimiPlanModeIfActive();
                    }
                }
                emitEvent({
                    type: "request.resolved",
                    requestId: payload.requestId,
                    decision,
                });
            },

            setConfig: (payload: Omit<SdkSessionSetConfigPayload, "sessionId">): Promise<void> => {
                const run = setConfigQueue.then(async () => {
                    if (closed || closing || forceStopping) {
                        throw new Error(`ACP (${this.agentType}) SDK session is closed`);
                    }
                    let changed = false;
                    try {
                        if (payload.sandbox !== undefined && payload.sandbox.trim().length > 0) {
                            const requestedSandbox = payload.sandbox.trim();
                            if (requestedSandbox !== currentSandbox) {
                                throw new Error(
                                    `ACP (${this.agentType}) does not support changing sandbox mode on a live session; relaunch the session with sandboxing ${requestedSandbox === "none" ? "disabled" : "enabled"}.`,
                                );
                            }
                        }
                        if (
                            payload.approvalPolicy !== undefined &&
                            payload.approvalPolicy.trim().length > 0
                        ) {
                            throw new Error(
                                `ACP (${this.agentType}) does not support changing approvalPolicy directly; use permissionMode or mode instead.`,
                            );
                        }
                        if (payload.model !== undefined) {
                            const requestedModel = payload.model.trim();
                            if (requestedModel.length > 0) {
                                const applied = await applyConfigSetter("model", requestedModel, {
                                    onPartialApply: () => {
                                        changed = true;
                                    },
                                });
                                if (!applied) {
                                    throw new Error(
                                        `ACP (${this.agentType}) peer does not advertise a model setter to apply "${requestedModel}"`,
                                    );
                                }
                                changed = true;
                            } else if (
                                sessionDefaultModel !== undefined &&
                                sessionDefaultModel !== currentModel
                            ) {
                                const applied = await applyConfigSetter(
                                    "model",
                                    sessionDefaultModel,
                                    {
                                        onPartialApply: () => {
                                            changed = true;
                                        },
                                    },
                                );
                                if (!applied) {
                                    throw new Error(
                                        `ACP (${this.agentType}) peer does not advertise a model setter to reset model to "${sessionDefaultModel}"`,
                                    );
                                }
                                changed = true;
                            } else if (
                                sessionDefaultModel === undefined &&
                                currentModel !== undefined &&
                                currentModel.length > 0
                            ) {
                                throw new Error(
                                    `ACP (${this.agentType}) cannot reset model to default because no default model is advertised`,
                                );
                            }
                        }

                        if (payload.effort !== undefined) {
                            const requestedEffort = payload.effort.trim();
                            if (requestedEffort.length > 0) {
                                const applied = await applyConfigSetter("effort", requestedEffort);
                                if (!applied) {
                                    throw new Error(
                                        `ACP (${this.agentType}) peer does not advertise an effort option to apply "${requestedEffort}"`,
                                    );
                                }
                                changed = true;
                            } else {
                                const effortOpt = findThoughtLevelConfigOption(configOptions);
                                const explicitDefaultOption = effortOpt?.options.some(
                                    (opt) => opt.value === "default",
                                )
                                    ? "default"
                                    : undefined;
                                const compatibleSessionDefault =
                                    sessionDefaultEffort &&
                                    effortOpt !== undefined &&
                                    (effortOpt.options.length === 0 ||
                                        effortOpt.options.some(
                                            (opt) => opt.value === sessionDefaultEffort,
                                        ))
                                        ? sessionDefaultEffort
                                        : undefined;
                                const resetTarget =
                                    explicitDefaultOption ?? compatibleSessionDefault;
                                if (resetTarget !== undefined) {
                                    if (resetTarget !== currentEffort) {
                                        const applied = await applyConfigSetter(
                                            "effort",
                                            resetTarget,
                                        );
                                        if (!applied) {
                                            throw new Error(
                                                `ACP (${this.agentType}) peer does not advertise an effort option to reset reasoning effort`,
                                            );
                                        }
                                        changed = true;
                                    }
                                } else {
                                    const legacyBaseModel =
                                        this.agentType === "antigravity" &&
                                        !capabilities.supportsV2Resume &&
                                        currentModel
                                            ? ANTIGRAVITY_EFFORT_SUFFIX_RE.exec(currentModel)?.[1]
                                            : undefined;
                                    const canResetLegacyBase =
                                        legacyBaseModel !== undefined &&
                                        (sessionModels?.availableModels.some(
                                            (m) => m.modelId === legacyBaseModel,
                                        ) ??
                                            false);
                                    if (canResetLegacyBase && legacyBaseModel !== undefined) {
                                        await rpc.request(
                                            "session/set_model",
                                            { sessionId: acpSessionId, modelId: legacyBaseModel },
                                            { timeoutMs: requestTimeoutMs },
                                        );
                                        currentModel = legacyBaseModel;
                                        currentEffort = "";
                                        changed = true;
                                    } else if (currentEffort && currentEffort.length > 0) {
                                        throw new Error(
                                            `ACP (${this.agentType}) cannot reset reasoning effort to default because no default effort option is advertised`,
                                        );
                                    }
                                }
                            }
                        }

                        const applyModePatch = async (requestedMode: string): Promise<boolean> => {
                            const modeOpt = findModeConfigOption(configOptions);
                            const openCodeUsesV2Default =
                                this.agentType === "opencode" &&
                                capabilities.supportsV2Resume &&
                                !(modeOpt?.options.some((o) => o.value === "build") ?? false) &&
                                !(
                                    sessionModes?.availableModes.some((m) => m.id === "build") ??
                                    false
                                );
                            if (
                                this.agentType === "opencode" &&
                                requestedMode !== "build" &&
                                requestedMode !== "plan" &&
                                !(openCodeUsesV2Default && requestedMode === "default")
                            ) {
                                throw new Error(
                                    `OpenCode mode "${requestedMode}" is not supported in SDK mode because custom OpenCode agents can override Taskflow's approval policy; use "${openCodeUsesV2Default ? "default" : "build"}" or "plan".`,
                                );
                            }
                            const effectiveRequestedMode =
                                openCodeUsesV2Default && requestedMode === "build"
                                    ? "default"
                                    : requestedMode;
                            const targetMode = mapGuardedModeToAcp(
                                this.agentType,
                                effectiveRequestedMode,
                            );
                            const prevCurrentMode = currentMode;
                            const prevLogicalGuardedMode = logicalGuardedMode;
                            const prevKimiExitedPlanPendingSync = kimiExitedPlanPendingSync;
                            if (this.agentType === "antigravity" || this.agentType === "kimi") {
                                logicalGuardedMode = effectiveRequestedMode;
                            }
                            if (this.agentType === "kimi" && effectiveRequestedMode === "plan") {
                                kimiExitedPlanPendingSync = false;
                            }
                            let applied: boolean;
                            try {
                                applied = await applyConfigSetter("mode", targetMode);
                            } catch (err) {
                                logicalGuardedMode = prevLogicalGuardedMode;
                                kimiExitedPlanPendingSync = prevKimiExitedPlanPendingSync;
                                throw err;
                            }
                            if (targetMode === "plan" && currentMode !== "plan") {
                                logicalGuardedMode = prevLogicalGuardedMode;
                                kimiExitedPlanPendingSync = prevKimiExitedPlanPendingSync;
                                throw new Error(
                                    applied
                                        ? `ACP (${this.agentType}) peer did not enter "plan" mode (current mode: "${currentMode ?? "unknown"}")`
                                        : `ACP (${this.agentType}) peer does not advertise a mode setter to switch to "${effectiveRequestedMode}"`,
                                );
                            }
                            const peerNativeMode =
                                findModeConfigOption(configOptions)?.currentValue ??
                                sessionModes?.currentModeId;
                            if (
                                targetMode !== "plan" &&
                                (prevCurrentMode === "plan" || prevLogicalGuardedMode === "plan") &&
                                (currentMode === "plan" || peerNativeMode === "plan")
                            ) {
                                logicalGuardedMode = prevLogicalGuardedMode;
                                kimiExitedPlanPendingSync = prevKimiExitedPlanPendingSync;
                                throw new Error(
                                    applied
                                        ? `ACP (${this.agentType}) peer did not leave "plan" mode to switch to "${effectiveRequestedMode}"`
                                        : `ACP (${this.agentType}) peer does not advertise a mode setter to switch to "${effectiveRequestedMode}"`,
                                );
                            }
                            if (
                                (this.agentType === "antigravity" || this.agentType === "kimi") &&
                                targetMode === "default" &&
                                peerNativeMode !== undefined &&
                                peerNativeMode !== "default"
                            ) {
                                logicalGuardedMode = peerNativeMode;
                                kimiExitedPlanPendingSync = prevKimiExitedPlanPendingSync;
                                throw new Error(
                                    applied
                                        ? `ACP (${this.agentType}) peer did not enter guarded "default" mode for "${effectiveRequestedMode}" (current mode: "${peerNativeMode}")`
                                        : `ACP (${this.agentType}) peer does not advertise a mode setter to switch from "${peerNativeMode}" to guarded "default" mode`,
                                );
                            }
                            if (this.agentType === "antigravity") {
                                if (
                                    !applied &&
                                    (targetMode === "plan" ||
                                        prevLogicalGuardedMode === "plan" ||
                                        currentMode === "plan")
                                ) {
                                    logicalGuardedMode = prevLogicalGuardedMode;
                                    throw new Error(
                                        `ACP (antigravity) peer does not advertise a mode setter to switch to "${effectiveRequestedMode}"`,
                                    );
                                }
                                if (
                                    effectiveRequestedMode === "accept-edits" ||
                                    effectiveRequestedMode === "auto"
                                ) {
                                    approvalPolicyMode = "workspace";
                                    currentPermissionMode = "auto";
                                    logicalGuardedMode = effectiveRequestedMode;
                                    currentMode = effectiveRequestedMode;
                                    if (sessionModes) {
                                        sessionModes = {
                                            ...sessionModes,
                                            currentModeId: "default",
                                        };
                                    }
                                    return true;
                                }
                                if (effectiveRequestedMode === "plan") {
                                    approvalPolicyMode = "manual";
                                    logicalGuardedMode = "plan";
                                    currentMode = "plan";
                                    if (sessionModes) {
                                        sessionModes = { ...sessionModes, currentModeId: "plan" };
                                    }
                                    return true;
                                }
                                if (
                                    effectiveRequestedMode === "manual" ||
                                    effectiveRequestedMode === "default"
                                ) {
                                    approvalPolicyMode = "manual";
                                    currentPermissionMode = "manual";
                                    logicalGuardedMode = "default";
                                    currentMode = "default";
                                    if (sessionModes) {
                                        sessionModes = {
                                            ...sessionModes,
                                            currentModeId: "default",
                                        };
                                    }
                                    return true;
                                }
                            } else if (this.agentType === "opencode") {
                                if (!applied) {
                                    throw new Error(
                                        `ACP (opencode) peer does not advertise a mode setter to switch to "${effectiveRequestedMode}"`,
                                    );
                                }
                                if (effectiveRequestedMode === "plan") {
                                    approvalPolicyMode = "manual";
                                    currentMode = "plan";
                                    return true;
                                }
                                if (
                                    effectiveRequestedMode === "build" ||
                                    (openCodeUsesV2Default && effectiveRequestedMode === "default")
                                ) {
                                    approvalPolicyMode = permissionModeToApprovalPolicy(
                                        currentPermissionMode ?? "manual",
                                    );
                                    currentMode = effectiveRequestedMode;
                                    return true;
                                }
                            } else if (this.agentType === "kimi") {
                                if (
                                    !applied &&
                                    (targetMode === "plan" ||
                                        prevLogicalGuardedMode === "plan" ||
                                        currentMode === "plan")
                                ) {
                                    logicalGuardedMode = prevLogicalGuardedMode;
                                    kimiExitedPlanPendingSync = prevKimiExitedPlanPendingSync;
                                    throw new Error(
                                        `ACP (kimi) peer does not advertise a mode setter to switch to "${requestedMode}"`,
                                    );
                                }
                                if (requestedMode === "auto") {
                                    approvalPolicyMode = "workspace";
                                    currentPermissionMode = "auto";
                                    logicalGuardedMode = "auto";
                                    currentMode = "auto";
                                    return true;
                                }
                                if (requestedMode === "yolo") {
                                    approvalPolicyMode = "bypass";
                                    currentPermissionMode = "yolo";
                                    logicalGuardedMode = "yolo";
                                    currentMode = "yolo";
                                    return true;
                                }
                                if (requestedMode === "plan") {
                                    // Enforce manual confirmation while planning without discarding
                                    // the session's pre-Plan approval policy (`currentPermissionMode`).
                                    approvalPolicyMode = "manual";
                                    logicalGuardedMode = "plan";
                                    currentMode = "plan";
                                    return true;
                                }
                                if (requestedMode === "manual" || requestedMode === "default") {
                                    approvalPolicyMode = "manual";
                                    currentPermissionMode = "manual";
                                    logicalGuardedMode = "default";
                                    currentMode = "default";
                                    return true;
                                }
                            }
                            return applied;
                        };

                        if (payload.mode !== undefined && payload.mode.trim().length > 0) {
                            if (await applyModePatch(payload.mode.trim())) changed = true;
                        }

                        if (payload.permissionMode !== undefined) {
                            const effectivePermissionMode =
                                payload.permissionMode.trim() || "manual";
                            if (this.agentType === "kimi") {
                                if (currentMode === "plan") {
                                    // Preserve manual confirmation while planning; save the
                                    // non-Plan policy for when Plan exits.
                                    currentPermissionMode = effectivePermissionMode;
                                    approvalPolicyMode = "manual";
                                    changed = true;
                                } else {
                                    await applyModePatch(effectivePermissionMode);
                                    currentPermissionMode = effectivePermissionMode;
                                    changed = true;
                                }
                            } else {
                                if (this.agentType === "antigravity" && currentMode !== "plan") {
                                    const agyPeerNativeMode =
                                        findModeConfigOption(configOptions)?.currentValue ??
                                        sessionModes?.currentModeId;
                                    if (
                                        agyPeerNativeMode !== undefined &&
                                        agyPeerNativeMode !== "default"
                                    ) {
                                        const modeApplied = await applyConfigSetter(
                                            "mode",
                                            "default",
                                        );
                                        const updatedPeerMode =
                                            findModeConfigOption(configOptions)?.currentValue ??
                                            sessionModes?.currentModeId;
                                        if (
                                            updatedPeerMode !== undefined &&
                                            updatedPeerMode !== "default"
                                        ) {
                                            throw new Error(
                                                modeApplied
                                                    ? `ACP (antigravity) peer did not enter guarded "default" mode (current mode: "${updatedPeerMode}")`
                                                    : `ACP (antigravity) peer does not advertise a mode setter to switch from "${updatedPeerMode}" to guarded "default" mode`,
                                            );
                                        }
                                    }
                                }
                                currentPermissionMode = effectivePermissionMode;
                                if (currentMode === "plan") {
                                    approvalPolicyMode = "manual";
                                } else {
                                    approvalPolicyMode =
                                        permissionModeToApprovalPolicy(effectivePermissionMode);
                                }
                                changed = true;
                            }
                        }

                        if (payload.options && isRecord(payload.options)) {
                            const modeOptionId = findModeConfigOption(configOptions)?.id;
                            const modelOptionId = findModelConfigOption(configOptions)?.id;
                            for (const [rawConfigId, rawValue] of Object.entries(payload.options)) {
                                const configId = rawConfigId.trim();
                                if (!configId) continue;
                                if (
                                    (this.agentType === "antigravity" ||
                                        this.agentType === "kimi" ||
                                        this.agentType === "opencode") &&
                                    typeof rawValue === "string" &&
                                    rawValue.trim().length > 0 &&
                                    (configId === modeOptionId || configId === "mode")
                                ) {
                                    if (await applyModePatch(rawValue.trim())) changed = true;
                                    continue;
                                }
                                if (
                                    typeof rawValue === "string" &&
                                    rawValue.trim().length > 0 &&
                                    modelOptionId !== undefined &&
                                    configId === modelOptionId
                                ) {
                                    const requestedModel = rawValue.trim();
                                    const applied = await applyConfigSetter(
                                        "model",
                                        requestedModel,
                                        {
                                            onPartialApply: () => {
                                                changed = true;
                                            },
                                        },
                                    );
                                    if (!applied) {
                                        throw new Error(
                                            `ACP (${this.agentType}) peer does not advertise config option "${configId}"`,
                                        );
                                    }
                                    changed = true;
                                    continue;
                                }
                                if (typeof rawValue === "string" || typeof rawValue === "boolean") {
                                    const applied = await applyConfigSetter("custom", rawValue, {
                                        configId,
                                    });
                                    if (!applied) {
                                        throw new Error(
                                            `ACP (${this.agentType}) peer does not advertise config option "${configId}"`,
                                        );
                                    }
                                    changed = true;
                                }
                            }
                        }
                    } finally {
                        if (changed) {
                            emitEvent({ type: "session.config", config: buildConfigSnapshot() });
                        }
                    }
                });
                setConfigQueue = run.catch(() => undefined);
                return run;
            },

            close: (): Promise<void> => {
                if (closePromise) return closePromise;
                closePromise = (async () => {
                    closing = true;
                    pendingPrompts.length = 0;
                    resolveAvailableCommandsReady();
                    try {
                        await rpc.close();
                        this.activeClients.delete(rpc);
                    } catch (err) {
                        closePromise = null;
                        throw err;
                    }
                    cancelPendingRequests(true, false, true);
                    if (activeTurn && !activeTurn.settled) {
                        if (activeTurn.rejectV2Idle && !activeTurn.v2IdleSettled) {
                            activeTurn.v2IdleSettled = true;
                            activeTurn.rejectV2Idle(new Error("ACP session closed"));
                        }
                        finalizeActiveTurn("interrupted", { terminal: true });
                    }
                    closed = true;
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
