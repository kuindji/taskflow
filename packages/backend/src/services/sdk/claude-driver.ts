import { readToolMetadata } from "../html-render/tool-metadata";
// Ported from t3code (MIT): apps/server/src/orchestration-v2/Adapters/ClaudeAdapter.ts at 6e8a3394 (MCP wiring and render attachment).
import {
    HTML_RENDER_MCP_SERVER,
    isOwnToolName,
    TASKFLOW_TOOL_NAMES,
    isHtmlPreviewToolName,
} from "@taskflow/shared";
import { resolveToolHtmlRender } from "../html-render/tool-render";
import { MCP_CALL_LIMIT_MS } from "../mcp/json-rpc";
import { spawn as nodeSpawn, type ChildProcess } from "child_process";
import { randomUUID, type UUID } from "crypto";
import { closeSync, fstatSync, openSync, readSync } from "fs";
import { readFile } from "fs/promises";
import {
    query,
    type CanUseTool,
    type EffortLevel,
    type Options,
    type PermissionMode,
    type PermissionResult,
    type PermissionUpdate,
    type Query,
    type SDKAssistantMessage,
    type SDKControlListPermissionRulesResponse,
    type SDKMessage,
    type SDKPartialAssistantMessage,
    type SDKResultMessage,
    type SDKUserMessage,
    type SpawnOptions,
    type SpawnedProcess,
} from "@anthropic-ai/claude-agent-sdk";
import type {
    ClaudeLaunchOptions,
    SdkApprovalDecision,
    SdkApprovalRequestKind,
    SdkAssistantMessageItem,
    SdkBackgroundWork,
    SdkFileSearchMatch,
    SdkItemStatus,
    SdkOutputImage,
    SdkPendingApprovalRequest,
    SdkPendingUserInputRequest,
    SdkCommand,
    SdkProposedPlanItem,
    SdkSessionConfig,
    SdkSessionRespondRequestPayload,
    SdkSessionSetConfigPayload,
    SdkStreamEvent,
    SdkTodoEntry,
    SdkSteerState,
    SdkTurnItem,
    SdkContextUsage,
    SdkUsageTotals,
    SdkUserInputOption,
    SdkUserInputQuestion,
    SdkUserMessageItem,
} from "@taskflow/shared";
import {
    isSdkSlashCommandPrompt,
    isSendableImageMime,
    MEDIA_LIMITS,
    SENDABLE_IMAGE_MIME_TYPES,
} from "@taskflow/shared";
import { extractToolOutputImageBlocks } from "../media/tool-images";
import { createProcessStopper, type StopCallOptions, type StopProcess } from "../process-stopper";
import { buildShellPath } from "../shell-path";
import { resolveClaudeLaunchDescriptor, type ClaudeLaunchDescriptor } from "./claude-executable";
import { isSendableCommandName, toSdkCommand } from "./sdk-commands";
import type { ClaudeSdkStore } from "./claude-sdk-store";
import type {
    SdkDriverCallbacks,
    SdkDriverHandle,
    SdkDriverStartContext,
    SdkMediaSink,
    SdkPromptImage,
    SdkSteerOptions,
    SdkSessionDriver,
} from "./types";
import { promptImageAttachment, SdkDefinitivePreDeliveryError } from "./types";

const DEFAULT_INIT_TIMEOUT_MS = 20_000;
const DEFAULT_INTERRUPT_TIMEOUT_MS = 10_000;
const DEFAULT_STOP_TIMEOUT_MS = 3_500;
const DEFAULT_STOP_TERM_GRACE_MS = 700;
const DEFAULT_STOP_KILL_GRACE_MS = 400;
const STDERR_TAIL_MAX_CHARS = 4096;
const STARTUP_TEARDOWN_ERROR_NAME = "SdkStartupTeardownError";
const TASK_OUTPUT_FILE_MAX_BYTES = 128 * 1024;

/**
 * Messages API user content blocks the driver sends. Typed here because the SDK's
 * `MessageParam` comes from the optional `@anthropic-ai/sdk` peer, which is not installed.
 */
type ClaudePromptImageBlock = {
    type: "image";
    source: {
        type: "base64";
        media_type: (typeof SENDABLE_IMAGE_MIME_TYPES)[number];
        data: string;
    };
};

type ClaudePromptBlock = { type: "text"; text: string } | ClaudePromptImageBlock;

async function readPromptImageBlocks(
    images: readonly SdkPromptImage[],
): Promise<ClaudePromptImageBlock[]> {
    return Promise.all(
        images.map(async (image): Promise<ClaudePromptImageBlock> => {
            if (!isSendableImageMime(image.mimeType)) {
                throw new Error(`Claude can't take ${image.mimeType} images`);
            }
            return {
                type: "image",
                source: {
                    type: "base64",
                    media_type: image.mimeType,
                    data: (await readFile(image.file)).toString("base64"),
                },
            };
        }),
    );
}

/** The prompt's content: the text block (omitted when empty with images), then one base64 block per image. */
function buildPromptContent(
    text: string,
    imageBlocks: readonly ClaudePromptImageBlock[],
): ClaudePromptBlock[] {
    if (text.length === 0 && imageBlocks.length > 0) return [...imageBlocks];
    return [{ type: "text", text }, ...imageBlocks];
}

/**
 * Replaces a completed non-background tool's bulky payload with a compact stub
 * in `toolItemsById` while keeping metadata needed if a late `task_notification` arrives.
 */
function compactCompletedToolItem(item: SdkTurnItem): SdkTurnItem {
    switch (item.kind) {
        case "command_execution":
            return { ...item, output: "" };
        case "file_change": {
            const { diff: _diff, ...rest } = item;
            return rest;
        }
        case "file_read": {
            const { content: _content, ...rest } = item;
            return rest;
        }
        case "file_search": {
            const { matches: _matches, ...rest } = item;
            return rest;
        }
        case "tool_call": {
            const { output: _output, inputJson: _inputJson, ...rest } = item;
            return rest;
        }
        default:
            return item;
    }
}

const SCRUBBED_INHERITED_ENV_KEYS = new Set([
    "CLAUDECODE",
    "CLAUDE_CODE_SESSION_ID",
    "CLAUDE_CODE_EFFORT",
    "CLAUDE_CODE_EFFORT_LEVEL",
    "CLAUDE_EFFORT",
    "CLAUDE_AGENT_SDK_VERSION",
    "CLAUDE_CODE_ENTRYPOINT",
    "ELECTRON_RUN_AS_NODE",
]);

const SDK_EFFORT_LEVELS: ReadonlySet<string> = new Set(["low", "medium", "high", "xhigh", "max"]);

export type ClaudeQueryFn = (params: {
    prompt: string | AsyncIterable<SDKUserMessage>;
    options?: Options;
}) => Query;

type CliVersionListener = (version: string) => void;

export interface ClaudeSdkDriverDeps {
    /** Used for every session, whatever `sdkStore` says. */
    queryFn?: ClaudeQueryFn;
    sdkStore?: Pick<ClaudeSdkStore, "active" | "builtIn" | "markBad">;
    /** Asked at every start: another backend may have changed the settings file. */
    useBuiltInSdk?: () => Promise<boolean>;
    /** Asked at every ask, so a change counts for running chats too. */
    neverAskInBypass?: () => Promise<boolean>;
    /** The version of the CLI a session runs on, once per session. */
    onCliVersion?: CliVersionListener;
    resolveExecutable?: (pathEnv: string) => ClaudeLaunchDescriptor;
    stopProcessTree?: StopProcess;
    spawnProcess?: typeof nodeSpawn;
    buildPath?: () => string;
    baseEnv?: () => NodeJS.ProcessEnv;
    initTimeoutMs?: number;
    interruptTimeoutMs?: number;
    stillQueuedConfirmMs?: number;
    stopTimeoutMs?: number;
    discoveryWaitTimeoutMs?: number;
}

/** Keeps what an attempt reports until it is known whether the attempt counts. */
function holdBack(callbacks: SdkDriverCallbacks, onCliVersion: CliVersionListener) {
    let state: "holding" | "released" | "dropped" = "holding";
    const held: Array<() => void> = [];
    const report = (call: () => void): void => {
        if (state === "released") call();
        else if (state === "holding") held.push(call);
    };
    const heldCallbacks: SdkDriverCallbacks = {
        onEvent: (event) => report(() => callbacks.onEvent(event)),
        onNativeSessionId: (id) => report(() => callbacks.onNativeSessionId(id)),
        onChildPid: (pid, startedAt) => report(() => callbacks.onChildPid?.(pid, startedAt)),
        onProcessExit: () => report(() => callbacks.onProcessExit?.()),
        onExit: (exitCode, error) => report(() => callbacks.onExit(exitCode, error)),
    };
    return {
        callbacks: heldCallbacks,
        onCliVersion: (version: string) => report(() => onCliVersion(version)),
        release(): void {
            state = "released";
            for (const call of held.splice(0)) call();
        },
        drop(): void {
            state = "dropped";
            held.length = 0;
        },
    };
}

class AsyncPromptQueue implements AsyncIterable<SDKUserMessage> {
    private readonly buffer: SDKUserMessage[] = [];
    private waiter: ((result: IteratorResult<SDKUserMessage>) => void) | null = null;
    private closed = false;

    push(message: SDKUserMessage): void {
        if (this.closed) {
            throw new Error("Claude SDK prompt queue is closed");
        }
        if (this.waiter) {
            const resolve = this.waiter;
            this.waiter = null;
            resolve({ value: message, done: false });
            return;
        }
        this.buffer.push(message);
    }

    close(): void {
        if (this.closed) return;
        this.closed = true;
        if (this.waiter) {
            const resolve = this.waiter;
            this.waiter = null;
            resolve({ value: undefined, done: true });
        }
    }

    [Symbol.asyncIterator](): AsyncIterator<SDKUserMessage> {
        return {
            next: (): Promise<IteratorResult<SDKUserMessage>> => {
                const queued = this.buffer.shift();
                if (queued !== undefined) {
                    return Promise.resolve({ value: queued, done: false });
                }
                if (this.closed) {
                    return Promise.resolve({ value: undefined, done: true });
                }
                return new Promise<IteratorResult<SDKUserMessage>>((resolve) => {
                    this.waiter = resolve;
                });
            },
            return: (): Promise<IteratorResult<SDKUserMessage>> => {
                this.close();
                return Promise.resolve({ value: undefined, done: true });
            },
        };
    }
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asString(value: unknown): string | undefined {
    return typeof value === "string" ? value : undefined;
}

/** Claude's command list for the menu; skips malformed, internal and removed entries. */
function parseClaudeCommands(raw: readonly unknown[]): SdkCommand[] {
    const commands = new Map<string, SdkCommand>();
    for (const entry of raw) {
        if (!isRecord(entry)) continue;
        const name = asString(entry.name);
        const description = asString(entry.description);
        if (!name || !isSendableCommandName(name)) continue;
        if (name.startsWith("__") || description?.startsWith("(removed)")) continue;
        // Older versions can list a name twice; `/name` then runs the built-in.
        if (commands.has(name) && entry.builtin !== true) continue;
        const aliases = Array.isArray(entry.aliases) ? entry.aliases : [];
        commands.set(
            name,
            toSdkCommand({
                name,
                // Shorter text meant for menus; not in the SDK's type.
                description: asString(entry.menuDescription) || description,
                argumentHint: asString(entry.argumentHint),
                aliases: aliases.filter((alias) => typeof alias === "string" && alias.length > 0),
                kind: entry.builtin === true ? "command" : "skill",
            }),
        );
    }
    return [...commands.values()];
}

function asNumber(value: unknown): number | undefined {
    return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function mapPermissionMode(mode: string | undefined): PermissionMode | undefined {
    if (!mode) return undefined;
    switch (mode) {
        case "manual":
        case "default":
            return "default";
        case "acceptEdits":
            return "acceptEdits";
        case "bypassPermissions":
            return "bypassPermissions";
        case "dontAsk":
            return "dontAsk";
        case "plan":
            return "plan";
        case "auto":
            return "auto";
        default:
            return undefined;
    }
}

function isSdkEffortLevel(value: string): value is EffortLevel {
    return SDK_EFFORT_LEVELS.has(value);
}

function buildClaudeEnv(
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
    return env;
}

function countLines(text: string): number {
    if (!text) return 0;
    return text.split("\n").length;
}

function formatEditDiff(
    oldText: string,
    newText: string,
): {
    diff: string;
    additions: number;
    deletions: number;
} {
    const oldLines = oldText ? oldText.split("\n") : [];
    const newLines = newText ? newText.split("\n") : [];
    const lines = [...oldLines.map((line) => `-${line}`), ...newLines.map((line) => `+${line}`)];
    return {
        diff: lines.join("\n"),
        additions: newLines.length,
        deletions: oldLines.length,
    };
}

function parseTodoEntries(raw: unknown): SdkTodoEntry[] {
    if (!Array.isArray(raw)) return [];
    const entries: SdkTodoEntry[] = [];
    for (const item of raw) {
        if (!isRecord(item)) continue;
        const text = asString(item.content) ?? asString(item.text) ?? "";
        if (!text) continue;
        const rawStatus = asString(item.status);
        const status: SdkTodoEntry["status"] =
            rawStatus === "in_progress" || rawStatus === "completed" ? rawStatus : "pending";
        const id = asString(item.id);
        entries.push({ ...(id ? { id } : {}), text, status });
    }
    return entries;
}

function summarizeToolInput(input: Record<string, unknown>): string | undefined {
    for (const key of [
        "description",
        "command",
        "file_path",
        "path",
        "pattern",
        "query",
        "url",
        "prompt",
    ]) {
        const val = asString(input[key]);
        if (val && val.trim().length > 0) {
            return val.trim().slice(0, 240);
        }
    }
    return undefined;
}

function buildToolItem(
    toolUseId: string,
    turnId: string,
    toolName: string,
    input: Record<string, unknown>,
    status: SdkItemStatus,
    createdAt: string,
): SdkTurnItem {
    if (toolName === "Bash" || toolName === "PowerShell") {
        const command = asString(input.command) ?? "";
        const cwd = asString(input.cwd);
        return {
            id: toolUseId,
            turnId,
            createdAt,
            kind: "command_execution",
            command,
            ...(cwd ? { cwd } : {}),
            status,
            output: "",
        };
    }

    if (
        toolName === "Edit" ||
        toolName === "Write" ||
        toolName === "MultiEdit" ||
        toolName === "NotebookEdit"
    ) {
        const path =
            asString(input.file_path) ??
            asString(input.notebook_path) ??
            asString(input.path) ??
            "";
        const operation = toolName === "Write" ? "create" : "edit";
        let diff: string | undefined;
        let additions: number | undefined;
        let deletions: number | undefined;

        if (toolName === "Edit") {
            const oldString = asString(input.old_string);
            const newString = asString(input.new_string);
            if (oldString !== undefined || newString !== undefined) {
                const formatted = formatEditDiff(oldString ?? "", newString ?? "");
                diff = formatted.diff;
                additions = formatted.additions;
                deletions = formatted.deletions;
            }
        } else if (toolName === "MultiEdit" && Array.isArray(input.edits)) {
            const chunks: string[] = [];
            let totalAdd = 0;
            let totalDel = 0;
            for (const edit of input.edits) {
                if (!isRecord(edit)) continue;
                const formatted = formatEditDiff(
                    asString(edit.old_string) ?? "",
                    asString(edit.new_string) ?? "",
                );
                if (formatted.diff) chunks.push(formatted.diff);
                totalAdd += formatted.additions;
                totalDel += formatted.deletions;
            }
            if (chunks.length > 0) {
                diff = chunks.join("\n---\n");
                additions = totalAdd;
                deletions = totalDel;
            }
        } else if (toolName === "Write") {
            const content = asString(input.content);
            if (content !== undefined) {
                additions = countLines(content);
                deletions = 0;
            }
        } else if (toolName === "NotebookEdit") {
            const newSource = asString(input.new_source);
            if (newSource !== undefined) {
                additions = countLines(newSource);
            }
        }

        return {
            id: toolUseId,
            turnId,
            createdAt,
            kind: "file_change",
            path,
            operation,
            ...(additions !== undefined ? { additions } : {}),
            ...(deletions !== undefined ? { deletions } : {}),
            ...(diff !== undefined ? { diff } : {}),
            status,
        };
    }

    if (toolName === "Read") {
        const path = asString(input.file_path) ?? asString(input.path) ?? "";
        const offset = asNumber(input.offset);
        const limit = asNumber(input.limit);
        const startLine = offset;
        const endLine =
            offset !== undefined && limit !== undefined ? offset + limit - 1 : undefined;
        return {
            id: toolUseId,
            turnId,
            createdAt,
            kind: "file_read",
            path,
            ...(startLine !== undefined ? { startLine } : {}),
            ...(endLine !== undefined ? { endLine } : {}),
            status,
        };
    }

    if (toolName === "Glob" || toolName === "Grep") {
        const pattern = asString(input.pattern);
        const glob = asString(input.glob);
        const queryText =
            toolName === "Grep" ? (pattern ?? "") : (pattern ?? asString(input.path) ?? "");
        return {
            id: toolUseId,
            turnId,
            createdAt,
            kind: "file_search",
            query: queryText,
            ...(glob || pattern ? { pattern: glob ?? pattern } : {}),
            status,
        };
    }

    if (toolName === "TodoWrite") {
        return {
            id: toolUseId,
            turnId,
            createdAt,
            kind: "todo_list",
            items: parseTodoEntries(input.todos),
        };
    }

    const inputSummary = summarizeToolInput(input);
    const inputJson = Object.keys(input).length > 0 ? JSON.stringify(input, null, 2) : undefined;
    return {
        id: toolUseId,
        turnId,
        createdAt,
        kind: "tool_call",
        toolName,
        ...(inputSummary ? { inputSummary } : {}),
        ...(inputJson ? { inputJson } : {}),
        status,
    };
}

function extractToolResultText(content: unknown): string {
    if (typeof content === "string") return content;
    if (!Array.isArray(content)) return "";
    const parts: string[] = [];
    for (const block of content) {
        if (typeof block === "string") {
            parts.push(block);
        } else if (isRecord(block)) {
            const text = asString(block.text);
            if (text !== undefined) parts.push(text);
        }
    }
    return parts.join("\n");
}

/**
 * Stores a tool result's image blocks and merges them into the item's list. A block's
 * index is its position among all image blocks seen for the item (saved or not), so
 * existing indices keep their files and new images append.
 */
function appendToolOutputImages(
    media: SdkMediaSink,
    itemId: string,
    existing: readonly SdkOutputImage[] | undefined,
    blocksSeen: number,
    content: unknown,
    previewId?: string,
): { images: SdkOutputImage[]; blocksSeen: number } {
    const images = existing ? [...existing] : [];
    let seen = blocksSeen;
    for (const block of extractToolOutputImageBlocks(content)) {
        if (seen >= MEDIA_LIMITS.maxOutputImages) break;
        const index = seen;
        seen += 1;
        if (images.some((image) => image.index === index)) continue;
        const saved = media.saveToolImage(itemId, index, block.base64, block.mimeType, previewId);
        if (saved) images.push(saved);
    }
    return { images, blocksSeen: seen };
}

const FILE_EXT_PATTERN = /\.[A-Za-z0-9]{1,10}$/;

function splitUnnumberedSearchLine(line: string): { path: string; preview: string } | null {
    // Match `path:preview` while preserving Windows drive letters (`C:\...` / `C:/...`)
    // and never backtracking onto the drive-letter colon when no delimiter colon follows.
    const match = /^(?:([A-Za-z]:[\\/][^:\r\n]+)|(?![A-Za-z]:[\\/])([^:\r\n]+)):(.*)$/.exec(line);
    if (!match) return null;
    const candidatePath = match[1] ?? match[2];
    if (!candidatePath) return null;
    return { path: candidatePath, preview: match[3] };
}

function grepInputHasContext(input: Record<string, unknown>): boolean {
    for (const key of ["-A", "-B", "-C", "context"]) {
        const val = input[key];
        if (typeof val === "number" && val > 0) return true;
    }
    return false;
}

function parseSearchLines(
    text: string,
    isContentMode = false,
    lineNumbers = true,
    knownFilenames?: ReadonlySet<string>,
    hasContext = false,
): SdkFileSearchMatch[] {
    const lines = text
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => line.length > 0);
    const matches: SdkFileSearchMatch[] = [];
    for (const line of lines) {
        if (isContentMode && line === "--") continue;
        if (isContentMode && !lineNumbers) {
            // `-n: false`: output rows are unnumbered `path:preview`, never `path:line:preview`.
            // Context rows use `path-context` (no `:` after path, or a `:` inside context text).
            const split = splitUnnumberedSearchLine(line);
            if (!split) {
                continue;
            }
            if (!hasContext || knownFilenames?.has(split.path)) {
                matches.push({
                    path: split.path,
                    preview: split.preview,
                });
                continue;
            }
            const matchesKnownFilenameContext =
                knownFilenames !== undefined &&
                [...knownFilenames].some((fn) => line.startsWith(`${fn}-`));
            if (matchesKnownFilenameContext) {
                continue;
            }
            const basename = split.path.split(/[\\/]/).pop() ?? split.path;
            const looksLikeUnnumberedContext =
                !FILE_EXT_PATTERN.test(split.path) &&
                (/[^./\\]\.[A-Za-z0-9]{1,10}-/.test(basename) || /-\s/.test(basename));
            if (looksLikeUnnumberedContext) {
                continue;
            }
            matches.push({
                path: split.path,
                preview: split.preview,
            });
            continue;
        }
        const grepMatch = /^((?:[A-Za-z]:)?[^:]+):(\d+):(.*)$/.exec(line);
        if (isContentMode && hasContext) {
            const isConfirmedMatchFile = grepMatch !== null && knownFilenames?.has(grepMatch[1]);
            if (!isConfirmedMatchFile) {
                const ctxMatch = /^((?:[A-Za-z]:)?[^:\r\n]+?)-(\d+)-(.*)$/.exec(line);
                if (ctxMatch) {
                    const isConfirmedContextFile = knownFilenames?.has(ctxMatch[1]) === true;
                    // Distinguish a context row whose preview contains colons (e.g.
                    // `src/file.ts-41-10:15:00`) from a match row whose filename has
                    // `-digits-` (e.g. `src/foo-12-bar.ts:42:match`).
                    const looksLikeHyphenatedMatchFile =
                        !isConfirmedContextFile &&
                        grepMatch !== null &&
                        FILE_EXT_PATTERN.test(grepMatch[1]) &&
                        !FILE_EXT_PATTERN.test(ctxMatch[1]);
                    if (!looksLikeHyphenatedMatchFile) {
                        continue;
                    }
                }
            }
        }
        if (grepMatch) {
            matches.push({
                path: grepMatch[1],
                line: Number(grepMatch[2]),
                preview: grepMatch[3],
            });
        } else if (isContentMode) {
            const split = splitUnnumberedSearchLine(line);
            if (split) {
                matches.push({
                    path: split.path,
                    preview: split.preview,
                });
            } else {
                matches.push({ path: line });
            }
        } else {
            matches.push({ path: line });
        }
    }
    return matches;
}

function parseCountSearchLines(text: string): {
    matches: SdkFileSearchMatch[];
    summedCounts: number;
} {
    const lines = text
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => line.length > 0);
    const matches: SdkFileSearchMatch[] = [];
    let summedCounts = 0;
    for (const line of lines) {
        const countMatch = /^(.*):(\d+)$/.exec(line);
        if (countMatch && countMatch[1].length > 0) {
            matches.push({ path: countMatch[1] });
            summedCounts += Number(countMatch[2]);
        } else {
            matches.push({ path: line });
        }
    }
    return { matches, summedCounts };
}

function parseSearchMatches(
    output: string,
    structured: unknown,
    lineNumbers = true,
    hasContext = false,
): {
    matches: SdkFileSearchMatch[];
    totalMatches: number;
} {
    if (isRecord(structured)) {
        const mode = asString(structured.mode);
        const structuredContent = asString(structured.content);
        if (mode === "count") {
            const filenames = Array.isArray(structured.filenames)
                ? structured.filenames.filter((f): f is string => typeof f === "string")
                : [];
            const parsed = parseCountSearchLines(structuredContent ?? output);
            const matches =
                filenames.length > 0 ? filenames.map((path) => ({ path })) : parsed.matches;
            const totalMatches =
                asNumber(structured.numMatches) ??
                (parsed.summedCounts > 0 ? parsed.summedCounts : matches.length);
            return { matches, totalMatches };
        }
        if (
            mode === "content" ||
            (structuredContent !== undefined && structuredContent.trim().length > 0)
        ) {
            const knownFilenames =
                Array.isArray(structured.filenames) && structured.filenames.length > 0
                    ? new Set(
                          structured.filenames.filter(
                              (f): f is string => typeof f === "string" && f.length > 0,
                          ),
                      )
                    : undefined;
            const matches = parseSearchLines(
                structuredContent ?? output,
                true,
                lineNumbers,
                knownFilenames && knownFilenames.size > 0 ? knownFilenames : undefined,
                hasContext,
            );
            const totalMatches =
                asNumber(structured.totalMatches) ??
                asNumber(structured.numMatches) ??
                asNumber(structured.totalLines) ??
                asNumber(structured.numLines) ??
                matches.length;
            return { matches, totalMatches };
        }
        if (Array.isArray(structured.filenames)) {
            const filenames = structured.filenames.filter(
                (f): f is string => typeof f === "string",
            );
            const totalMatches =
                asNumber(structured.totalMatches) ??
                asNumber(structured.numMatches) ??
                asNumber(structured.totalFiles) ??
                asNumber(structured.numFiles) ??
                filenames.length;
            return {
                matches: filenames.map((path) => ({ path })),
                totalMatches,
            };
        }
    }
    const matches = parseSearchLines(output, false, lineNumbers, undefined, hasContext);
    return { matches, totalMatches: matches.length };
}

function formatStructuredPatch(rawPatch: unknown): {
    diff: string;
    additions: number;
    deletions: number;
} | null {
    if (!Array.isArray(rawPatch) || rawPatch.length === 0) return null;
    const hunks: string[] = [];
    let additions = 0;
    let deletions = 0;
    for (const hunk of rawPatch) {
        if (!isRecord(hunk) || !Array.isArray(hunk.lines)) continue;
        const oldStart = asNumber(hunk.oldStart) ?? 1;
        const oldLines = asNumber(hunk.oldLines) ?? 0;
        const newStart = asNumber(hunk.newStart) ?? 1;
        const newLines = asNumber(hunk.newLines) ?? 0;
        const lines = hunk.lines.filter((line): line is string => typeof line === "string");
        for (const line of lines) {
            if (line.startsWith("+") && !line.startsWith("+++")) additions += 1;
            else if (line.startsWith("-") && !line.startsWith("---")) deletions += 1;
        }
        hunks.push(`@@ -${oldStart},${oldLines} +${newStart},${newLines} @@`, ...lines);
    }
    if (hunks.length === 0) return null;
    return { diff: hunks.join("\n"), additions, deletions };
}

function reconcileFileChangeResult(
    existing: Extract<SdkTurnItem, { kind: "file_change" }>,
    structured: unknown,
    status: SdkItemStatus,
): Extract<SdkTurnItem, { kind: "file_change" }> {
    let next: Extract<SdkTurnItem, { kind: "file_change" }> = {
        ...existing,
        status,
    };
    if (!isRecord(structured)) return next;

    const writeType = asString(structured.type);
    if (writeType === "update") {
        next = { ...next, operation: "edit" };
    } else if (writeType === "create") {
        next = { ...next, operation: "create" };
    }

    const patch = formatStructuredPatch(structured.structuredPatch);
    if (patch) {
        next = {
            ...next,
            diff: patch.diff,
            additions: patch.additions,
            deletions: patch.deletions,
        };
        return next;
    }

    if (isRecord(structured.gitDiff)) {
        const gitAdditions = asNumber(structured.gitDiff.additions);
        const gitDeletions = asNumber(structured.gitDiff.deletions);
        const gitPatch = asString(structured.gitDiff.patch);
        next = {
            ...next,
            ...(gitAdditions !== undefined ? { additions: gitAdditions } : {}),
            ...(gitDeletions !== undefined ? { deletions: gitDeletions } : {}),
            ...(gitPatch !== undefined ? { diff: gitPatch } : {}),
        };
        return next;
    }

    if (writeType === "update") {
        const originalFile = asString(structured.originalFile);
        const content = asString(structured.content);
        if (originalFile !== undefined && content !== undefined && originalFile === content) {
            next = { ...next, additions: 0, deletions: 0 };
        } else {
            // Do not keep fabricated full-file creation counts when an update has no patch.
            const { additions: _a, deletions: _d, ...withoutCounts } = next;
            next = withoutCounts;
        }
    }

    return next;
}

function extractBashResult(
    textOutput: string,
    structured: unknown,
    isError: boolean,
): { output: string; exitCode: number | null } {
    let output = textOutput;
    let exitCode: number | null = isError ? 1 : 0;

    if (isRecord(structured)) {
        const stdout = asString(structured.stdout) ?? "";
        const stderr = asString(structured.stderr) ?? "";
        const combined = [stdout, stderr].filter((part) => part.length > 0).join("\n");
        if (combined.length > 0) {
            output = combined;
        }
        const numericExit = asNumber(structured.exitCode) ?? asNumber(structured.exit_code);
        if (numericExit !== undefined) {
            exitCode = numericExit;
        }
    }

    if (isError && exitCode === 1) {
        const match =
            /exit code\s+(-?\d+)/i.exec(textOutput) ?? /exit code\s+(-?\d+)/i.exec(output);
        if (match) {
            const parsed = Number(match[1]);
            if (Number.isFinite(parsed)) exitCode = parsed;
        }
    }

    return { output, exitCode };
}

function extractTurnUsageFromResult(
    msg: SDKResultMessage,
    previousSessionCostUsd: number | null,
): SdkUsageTotals | undefined {
    const tokens = extractPartialUsage(msg.usage);
    const cumulativeCost = asNumber(msg.total_cost_usd);
    let turnCostUsd: number | undefined;
    if (
        previousSessionCostUsd !== null &&
        cumulativeCost !== undefined &&
        cumulativeCost >= previousSessionCostUsd
    ) {
        turnCostUsd = Number((cumulativeCost - previousSessionCostUsd).toFixed(8));
    }
    if (!tokens && turnCostUsd === undefined) return undefined;
    return {
        ...tokens,
        ...(turnCostUsd !== undefined ? { totalCostUsd: turnCostUsd } : {}),
    };
}

function extractSessionUsageFromResult(msg: SDKResultMessage): SdkUsageTotals | undefined {
    let inputTokens = 0;
    let outputTokens = 0;
    let cacheReadTokens = 0;
    let cacheWriteTokens = 0;
    let hasTokens = false;

    if (isRecord(msg.modelUsage)) {
        const entries = Object.values(msg.modelUsage);
        for (const entry of entries) {
            if (!isRecord(entry)) continue;
            const inp = asNumber(entry.inputTokens);
            const out = asNumber(entry.outputTokens);
            const cacheRead = asNumber(entry.cacheReadInputTokens);
            const cacheWrite = asNumber(entry.cacheCreationInputTokens);
            if (
                inp !== undefined ||
                out !== undefined ||
                cacheRead !== undefined ||
                cacheWrite !== undefined
            ) {
                hasTokens = true;
                inputTokens += inp ?? 0;
                outputTokens += out ?? 0;
                cacheReadTokens += cacheRead ?? 0;
                cacheWriteTokens += cacheWrite ?? 0;
            }
        }
    }

    if (!hasTokens && isRecord(msg.usage)) {
        const inp = asNumber(msg.usage.input_tokens);
        const out = asNumber(msg.usage.output_tokens);
        const cacheRead = asNumber(msg.usage.cache_read_input_tokens);
        const cacheWrite = asNumber(msg.usage.cache_creation_input_tokens);
        if (
            inp !== undefined ||
            out !== undefined ||
            cacheRead !== undefined ||
            cacheWrite !== undefined
        ) {
            hasTokens = true;
            inputTokens = inp ?? 0;
            outputTokens = out ?? 0;
            cacheReadTokens = cacheRead ?? 0;
            cacheWriteTokens = cacheWrite ?? 0;
        }
    }

    const totalCostUsd = asNumber(msg.total_cost_usd);
    if (!hasTokens && totalCostUsd === undefined) return undefined;

    return {
        ...(hasTokens
            ? {
                  inputTokens,
                  outputTokens,
                  cacheReadTokens,
                  cacheWriteTokens,
              }
            : {}),
        ...(totalCostUsd !== undefined ? { totalCostUsd } : {}),
    };
}

function extractPartialUsage(raw: unknown): SdkUsageTotals | undefined {
    if (!isRecord(raw)) return undefined;
    const inputTokens = asNumber(raw.input_tokens);
    const outputTokens = asNumber(raw.output_tokens);
    const cacheReadTokens = asNumber(raw.cache_read_input_tokens);
    const cacheWriteTokens = asNumber(raw.cache_creation_input_tokens);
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

/** Everything one model call read and wrote is what the conversation holds after it. */
function contextTokensOfMessage(usage: SdkUsageTotals): number {
    return (
        (usage.inputTokens ?? 0) +
        (usage.cacheReadTokens ?? 0) +
        (usage.cacheWriteTokens ?? 0) +
        (usage.outputTokens ?? 0)
    );
}

/** The context limit of `model`, whose `modelUsage` key may add a variant such as `[1m]`. */
function contextWindowOfModel(msg: SDKResultMessage, model: string | null): number | undefined {
    if (model === null || !isRecord(msg.modelUsage)) return undefined;
    const entry =
        msg.modelUsage[model] ??
        Object.entries(msg.modelUsage).find(([key]) => key.startsWith(`${model}[`))?.[1];
    const limit = isRecord(entry) ? asNumber(entry.contextWindow) : undefined;
    return limit !== undefined && limit > 0 ? limit : undefined;
}

function classifyApprovalTool(
    toolName: string,
    input: Record<string, unknown>,
    options: {
        title?: string;
        description?: string;
        decisionReason?: string;
        blockedPath?: string;
    },
): {
    requestKind: SdkApprovalRequestKind;
    title: string;
    detail?: string;
    command?: string;
    filePath?: string;
} {
    if (toolName === "Bash" || toolName === "PowerShell") {
        const command = asString(input.command);
        return {
            requestKind: "command",
            title: options.title ?? "Run command",
            detail: options.decisionReason ?? options.description,
            command,
            filePath: options.blockedPath,
        };
    }
    if (
        toolName === "Edit" ||
        toolName === "Write" ||
        toolName === "MultiEdit" ||
        toolName === "NotebookEdit"
    ) {
        const filePath =
            asString(input.file_path) ??
            asString(input.notebook_path) ??
            asString(input.path) ??
            options.blockedPath;
        return {
            requestKind: "file_change",
            title: options.title ?? `Allow ${toolName}`,
            detail: options.decisionReason ?? options.description,
            filePath,
        };
    }
    if (toolName === "Read" || toolName === "Glob" || toolName === "Grep") {
        const filePath = asString(input.file_path) ?? asString(input.path) ?? options.blockedPath;
        return {
            requestKind: "file_read",
            title: options.title ?? `Allow ${toolName}`,
            detail: options.decisionReason ?? options.description,
            filePath,
        };
    }
    const filePath = asString(input.file_path) ?? asString(input.path) ?? options.blockedPath;
    const summary = summarizeToolInput(input);
    return {
        requestKind: "tool",
        title: options.title ?? `Allow ${toolName}`,
        detail: options.decisionReason ?? options.description ?? summary,
        filePath,
    };
}

function parseUserInputQuestions(rawQuestions: unknown): {
    questions: SdkUserInputQuestion[];
    idToQuestionText: Map<string, string>;
} {
    const questions: SdkUserInputQuestion[] = [];
    const idToQuestionText = new Map<string, string>();
    const usedIds = new Set<string>();

    if (!Array.isArray(rawQuestions)) {
        return { questions, idToQuestionText };
    }

    for (let idx = 0; idx < rawQuestions.length; idx += 1) {
        const entry: unknown = rawQuestions[idx];
        if (!isRecord(entry)) continue;
        const questionText = asString(entry.question);
        if (!questionText) continue;

        let id = questionText;
        if (usedIds.has(id)) {
            id = `question-${idx}`;
        }
        usedIds.add(id);
        idToQuestionText.set(id, questionText);

        const header = asString(entry.header);
        const multiSelect = Boolean(entry.multiSelect);
        let options: SdkUserInputOption[] | undefined;
        if (Array.isArray(entry.options)) {
            const parsedOpts: SdkUserInputOption[] = [];
            for (const opt of entry.options) {
                if (!isRecord(opt)) continue;
                const label = asString(opt.label);
                if (!label) continue;
                const description = asString(opt.description);
                const value = asString(opt.value) ?? label;
                parsedOpts.push({
                    label,
                    ...(description ? { description } : {}),
                    value,
                });
            }
            if (parsedOpts.length > 0) {
                options = parsedOpts;
            }
        }

        questions.push({
            id,
            ...(header ? { header } : {}),
            question: questionText,
            multiSelect,
            ...(options ? { options } : {}),
            allowFreeText: true,
        });
    }

    return { questions, idToQuestionText };
}

export function wrapChildProcess(child: ChildProcess): SpawnedProcess {
    if (!child.stdin || !child.stdout) {
        throw new Error("Spawned Claude process did not expose piped stdin/stdout");
    }
    const stdin = child.stdin;
    const stdout = child.stdout;
    return {
        stdin,
        stdout,
        get killed() {
            return child.killed;
        },
        get exitCode() {
            return child.exitCode;
        },
        get signalCode() {
            return child.signalCode;
        },
        kill: (signal) => child.kill(signal),
        on: (event, listener) => {
            if (event === "exit") {
                child.on("exit", listener);
            } else {
                child.on("error", listener);
            }
        },
        once: (event, listener) => {
            if (event === "exit") {
                child.once("exit", listener);
            } else {
                child.once("error", listener);
            }
        },
        off: (event, listener) => {
            if (event === "exit") {
                child.off("exit", listener);
            } else {
                child.off("error", listener);
            }
        },
    };
}

type AssistantPhase = NonNullable<SdkAssistantMessageItem["phase"]>;

/** Set on an ask that the user's own rule or the tool wants a person for, whatever the reason. */
const PERSON_ONLY_ASK_FLAGS = ["askRuleSource", "matchedAskRule", "requiresUserInteraction"];

/** Set on an ask that comes with a warning: never allowed without a person. */
const WARNING_ASK_FLAGS = [
    "defaultToNo",
    "suppressAlwaysAllowRule",
    "toolWarning",
    "protectedFile",
    "linkOutside",
];

/** What the SDK passes with an ask at runtime, but strips from its published types. */
function askReason(options: object): {
    type?: string;
    code?: string;
    personOnly: boolean;
    warns: boolean;
} {
    if (!isRecord(options)) return { personOnly: true, warns: true };
    const has = (flag: string) => Boolean(options[flag]);
    return {
        type: asString(options.decisionReasonType),
        code: asString(options.decisionReasonCode),
        personOnly: PERSON_ONLY_ASK_FLAGS.some(has),
        warns: WARNING_ASK_FLAGS.some(has),
    };
}

/** Reasons that only say a call isn't read-only. A rule, a hook or a safety check has its own. */
const PLAN_MODE_ASK_REASONS: ReadonlySet<string> = new Set(["other", "mode", "workingDir"]);

/** Reasons that are Claude's own checks. The rest, also ones a later CLI adds, may be somebody's policy. */
const CLAUDE_ASK_REASONS: ReadonlySet<string> = new Set([
    ...PLAN_MODE_ASK_REASONS,
    "safetyCheck",
    "subcommandResults",
]);
/** The code of an ask that the user's organisation requires. */
const ORG_ASK_CODE = "org_ask_ceiling";

/** Missing from the SDK's published `Query`. */
interface PermissionRulesQuery {
    listPermissionRules(): Promise<SDKControlListPermissionRulesResponse>;
}

function listsPermissionRules(query: object): query is PermissionRulesQuery {
    return "listPermissionRules" in query && typeof query.listPermissionRules === "function";
}

/** Whether the session has rules that must ask even in bypass mode; true when it can't be told. */
async function hasAskRules(query: object): Promise<boolean> {
    if (!listsPermissionRules(query)) return true;
    try {
        const { state } = await query.listPermissionRules();
        return state.withheld === true || state.rules.some((rule) => rule.behavior === "ask");
    } catch {
        return true;
    }
}

/** Tools that put something to the owner: the text right before them is for the owner, too. */
function asksOwner(toolName: string | undefined): boolean {
    return toolName === "AskUserQuestion" || toolName === "ExitPlanMode";
}

/** Tells a reply from a note between steps, by how its message ended. */
function phaseForStopReason(
    stopReason: unknown,
    messageAsksOwner: boolean,
): AssistantPhase | undefined {
    if (stopReason === "end_turn" || stopReason === "stop_sequence") return "final_answer";
    if (stopReason === "tool_use") return messageAsksOwner ? "final_answer" : "commentary";
    return undefined;
}

interface StreamedTextEntry {
    scopeKey: string;
    kind: "assistant_message" | "reasoning";
    itemId: string;
    turnId: string;
    text: string;
    createdAt: string;
    reconciled: boolean;
    phase?: AssistantPhase;
}

interface ActiveTextBlock {
    kind: "assistant_message" | "reasoning";
    itemId: string;
    turnId: string;
    createdAt: string;
    text: string;
    messageId: string | null;
    // Final text from a complete SDKAssistantMessage that arrived while the
    // block was still streaming; the block's own item takes it on close.
    assistantText?: string;
    phase?: AssistantPhase;
}

interface ActiveToolBlock {
    kind: "tool_use";
    itemId: string;
    turnId: string;
    toolName: string;
    createdAt: string;
    partialInputJson: string;
}

type ActiveStreamBlock = ActiveTextBlock | ActiveToolBlock;

interface PendingInteractiveRequest {
    requestId: string;
    kind: "approval" | "user_input";
    allowedOptions?: readonly SdkApprovalDecision[];
    resolve: (payload: Omit<SdkSessionRespondRequestPayload, "sessionId">) => void;
    cancel: (reason: string) => void;
}

function readTaskNotificationOutputFile(
    filePath: string | undefined,
    maxBytes = TASK_OUTPUT_FILE_MAX_BYTES,
): string | null {
    if (!filePath || filePath.trim().length === 0) return null;
    let fd: number | undefined;
    try {
        fd = openSync(filePath, "r");
        const size = fstatSync(fd).size;
        if (size <= 0) return null;
        const truncated = size > maxBytes;
        const bytesToRead = truncated ? maxBytes : size;
        const startOffset = truncated ? size - bytesToRead : 0;
        const buffer = Buffer.allocUnsafe(bytesToRead);
        const bytesRead = readSync(fd, buffer, 0, bytesToRead, startOffset);
        if (bytesRead <= 0) return null;
        let text = buffer.subarray(0, bytesRead).toString("utf8");
        if (truncated) {
            const firstNewline = text.indexOf("\n");
            if (firstNewline >= 0 && firstNewline < text.length - 1) {
                text = text.slice(firstNewline + 1);
            }
            text = `... [earlier output truncated]\n${text}`;
        }
        const trimmed = text.trimEnd();
        return trimmed.length > 0 ? trimmed : null;
    } catch {
        return null;
    } finally {
        if (fd !== undefined) {
            try {
                closeSync(fd);
            } catch {
                // Ignore close error on read-only log file.
            }
        }
    }
}

export class ClaudeSdkDriver implements SdkSessionDriver {
    readonly supportedAgents = ["claude"] as const;
    readonly managesProcessTree = true;

    private readonly queryFn: ClaudeQueryFn | undefined;
    private readonly sdkStore: ClaudeSdkDriverDeps["sdkStore"];
    private readonly useBuiltInSdk: () => Promise<boolean>;
    private readonly neverAskInBypass: () => Promise<boolean>;
    private readonly onCliVersion: CliVersionListener;
    private readonly resolveExecutable: (pathEnv: string) => ClaudeLaunchDescriptor;
    private readonly stopProcessTree: StopProcess;
    private readonly spawnProcess: typeof nodeSpawn;
    private readonly buildPath: () => string;
    private readonly baseEnv: () => NodeJS.ProcessEnv;
    private readonly initTimeoutMs: number;
    private readonly interruptTimeoutMs: number;
    private readonly stillQueuedConfirmMs: number;
    private readonly stopTimeoutMs: number;
    private readonly discoveryWaitTimeoutMs: number;
    private readonly activeStopSignalTokens = new Set<symbol>();

    hasPendingSignals(): boolean {
        return this.activeStopSignalTokens.size > 0;
    }

    constructor(deps: ClaudeSdkDriverDeps = {}) {
        this.queryFn = deps.queryFn;
        this.sdkStore = deps.sdkStore;
        this.useBuiltInSdk = deps.useBuiltInSdk ?? (() => Promise.resolve(false));
        this.neverAskInBypass = deps.neverAskInBypass ?? (() => Promise.resolve(false));
        this.onCliVersion = deps.onCliVersion ?? (() => {});
        this.resolveExecutable =
            deps.resolveExecutable ?? ((pathEnv) => resolveClaudeLaunchDescriptor({ pathEnv }));
        // Keep the full SIGTERM -> SIGKILL grace strictly inside SdkSessionManager's
        // 1500ms handle.close() budget so close() confirms tree exit before fallback fires.
        this.stopProcessTree =
            deps.stopProcessTree ??
            createProcessStopper({
                termGraceMs: DEFAULT_STOP_TERM_GRACE_MS,
                killGraceMs: DEFAULT_STOP_KILL_GRACE_MS,
            });
        this.spawnProcess = deps.spawnProcess ?? nodeSpawn;
        this.buildPath = deps.buildPath ?? buildShellPath;
        this.baseEnv = deps.baseEnv ?? (() => process.env);
        this.initTimeoutMs = deps.initTimeoutMs ?? DEFAULT_INIT_TIMEOUT_MS;
        this.interruptTimeoutMs = deps.interruptTimeoutMs ?? DEFAULT_INTERRUPT_TIMEOUT_MS;
        this.stillQueuedConfirmMs = deps.stillQueuedConfirmMs ?? this.interruptTimeoutMs;
        this.stopTimeoutMs = deps.stopTimeoutMs ?? DEFAULT_STOP_TIMEOUT_MS;
        this.discoveryWaitTimeoutMs = deps.discoveryWaitTimeoutMs ?? this.stopTimeoutMs * 2;
    }

    /**
     * Starts on the active SDK. When that is a downloaded one and it fails, the same start is
     * tried once more on the built-in SDK; if that works, the downloaded one was the cause.
     */
    async start(
        ctx: SdkDriverStartContext,
        callbacks: SdkDriverCallbacks,
    ): Promise<SdkDriverHandle> {
        const store = this.sdkStore;
        if (this.queryFn || !store) {
            return this.startOn(this.queryFn ?? query, ctx, callbacks, this.onCliVersion);
        }
        const sdk = (await this.useBuiltInSdk()) ? store.builtIn() : store.active();
        if (sdk.builtIn) return this.startOn(sdk.query, ctx, callbacks, this.onCliVersion);

        const held = holdBack(callbacks, this.onCliVersion);
        try {
            const handle = await this.startOn(sdk.query, ctx, held.callbacks, held.onCliVersion);
            held.release();
            return handle;
        } catch (error) {
            const processesRemain =
                error instanceof Error && error.name === STARTUP_TEARDOWN_ERROR_NAME;
            if (ctx.signal?.aborted || processesRemain) {
                held.release();
                throw error;
            }
            held.drop();
            console.warn(
                `[claude-sdk] SDK ${sdk.version} could not start a session. Trying the built-in one:`,
                error,
            );
        }
        const handle = await this.startOn(store.builtIn().query, ctx, callbacks, this.onCliVersion);
        void store.markBad(sdk.version);
        return handle;
    }

    private async startOn(
        queryFn: ClaudeQueryFn,
        ctx: SdkDriverStartContext,
        callbacks: SdkDriverCallbacks,
        onCliVersion: CliVersionListener,
    ): Promise<SdkDriverHandle> {
        if (ctx.signal?.aborted) {
            throw new Error("Claude SDK startup was aborted");
        }

        const shellPath = ctx.env.PATH || this.buildPath();
        const env = buildClaudeEnv(this.baseEnv(), shellPath, ctx);
        const descriptor = this.resolveExecutable(env.PATH ?? shellPath);

        const claudeOptions: ClaudeLaunchOptions | undefined =
            ctx.agentOptions?.type === "claude" ? ctx.agentOptions : undefined;
        const mappedPermissionMode = mapPermissionMode(claudeOptions?.permissionMode);

        const promptQueue = new AsyncPromptQueue();
        const queryAbortController = new AbortController();

        let childPid: number | null = null;
        let childStartedAt: string | null = null;
        let childExited = false;
        let childExitCode: number | null = null;
        let stderrTail = "";
        let closing = false;
        let closed = false;
        let processExitNotified = false;
        let exitNotified = false;
        let interruptedTurnId: string | null = null;
        let forceInterrupted = false;
        let forceStopping = false;

        let cliVersionTold = false;
        let started = false;
        let startupFailureMessage: string | null = null;
        let nativeSessionId: string | undefined =
            ctx.resumeNativeSessionId ?? ctx.initialNativeSessionId;
        // Claude saves a conversation with its first turn. A chat that never had one can't be
        // resumed, only started again under the same id.
        const resumesConversation =
            ctx.resumeNativeSessionId !== undefined && ctx.resumeHasPriorTurns !== false;
        let activeTurnId: string | null = null;
        let activePromptUuid: UUID | null = null;
        let activePromptIsSlashCommand = false;
        let lastCompletedTurnId: string | null = null;
        type SettledTurnStatus = "interrupted" | "completed" | "failed";
        let lastSettledTurn: { turnId: string; status: SettledTurnStatus } | null = null;
        const turnSettlementWaiters = new Map<string, Set<(status: SettledTurnStatus) => void>>();
        const recordTurnSettled = (turnId: string, status: SettledTurnStatus) => {
            lastSettledTurn = { turnId, status };
            const waiters = turnSettlementWaiters.get(turnId);
            if (waiters) {
                turnSettlementWaiters.delete(turnId);
                for (const resolve of waiters) {
                    resolve(status);
                }
            }
        };
        const waitForTurnSettlement = (
            turnId: string,
            timeoutMs: number,
        ): Promise<SettledTurnStatus | "timeout"> => {
            if (lastSettledTurn?.turnId === turnId) {
                return Promise.resolve(lastSettledTurn.status);
            }
            if (timeoutMs <= 0) {
                return Promise.resolve("timeout");
            }
            return new Promise<SettledTurnStatus | "timeout">((resolve) => {
                let waiters = turnSettlementWaiters.get(turnId);
                if (!waiters) {
                    waiters = new Set();
                    turnSettlementWaiters.set(turnId, waiters);
                }
                const onSettled = (status: SettledTurnStatus) => {
                    clearTimeout(timer);
                    resolve(status);
                };
                const timer = setTimeout(() => {
                    const current = turnSettlementWaiters.get(turnId);
                    if (current) {
                        current.delete(onSettled);
                        if (current.size === 0) {
                            turnSettlementWaiters.delete(turnId);
                        }
                    }
                    resolve("timeout");
                }, timeoutMs);
                waiters.add(onSettled);
            });
        };
        let producerEchoesPromptUuid = false;
        let initHintsModernCli = false;
        /** Null until Claude reports a list; an empty list is a report too. */
        let agentCommands: SdkCommand[] | null = null;
        let producerIsLegacyNoUuid = false;
        let hasPendingBackgroundWork = false;
        let backgroundWork: SdkBackgroundWork = { commands: 0, other: 0 };
        let currentTurnMatchedActivePrompt = false;
        let currentTurnMismatchPrompt = false;
        let currentTurnBackgroundId: string | null = null;
        const AMBIGUOUS_TURN_ID = "__ambiguous_turn__";
        const ambiguousEvents: SdkStreamEvent[] = [];
        // Track live-emitted unstamped items on a legacy/unknown producer so a surprise
        // background result can still re-attribute them out of `activeTurnId`.
        const liveUnstampedTurnItems = new Map<string, SdkTurnItem>();
        const pendingPrompts: Array<{
            turnId: UUID;
            text: string;
            images: SdkPromptImage[];
            preparedImageBlocks?: ClaudePromptImageBlock[];
        }> = [];
        let dispatchingPendingPrompt = false;
        let interruptGeneration = 0;
        const activeSteerUuids = new Set<UUID>();
        /** Claude says when it takes a message; older versions don't. */
        let reportsReads = false;
        /** Steers that Claude hasn't read yet. */
        const unreadSteers = new Map<
            string,
            { item: SdkUserMessageItem; readNow: boolean; received: boolean }
        >();
        /** The result of a turn that stays open for a steer Claude still holds. */
        let heldResult: SDKResultMessage | null = null;
        /** Commands and subagents that Claude's own turn waits for and that can be moved. */
        const blockingToolUseIds = new Set<string>();
        // Resumed sessions start with an unknown prior spend/token baseline, so wait
        // for the first authoritative `result` before adding live message token deltas.
        let lastKnownSessionCostUsd: number | null = resumesConversation ? null : 0;
        let cumulativeSessionUsage: SdkUsageTotals | null = resumesConversation
            ? null
            : { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 };
        let turnCompletedMessageUsage: SdkUsageTotals = {
            inputTokens: 0,
            outputTokens: 0,
            cacheReadTokens: 0,
            cacheWriteTokens: 0,
        };
        let currentMessageUsage: SdkUsageTotals | null = null;
        let contextUsage: SdkContextUsage = {};
        let rootModel: string | null = null;
        let accumulatedForegroundTurnUsage: SdkUsageTotals | null = null;

        const addUsageTokens = (a: SdkUsageTotals, b: SdkUsageTotals): SdkUsageTotals => ({
            inputTokens: (a.inputTokens ?? 0) + (b.inputTokens ?? 0),
            outputTokens: (a.outputTokens ?? 0) + (b.outputTokens ?? 0),
            cacheReadTokens: (a.cacheReadTokens ?? 0) + (b.cacheReadTokens ?? 0),
            cacheWriteTokens: (a.cacheWriteTokens ?? 0) + (b.cacheWriteTokens ?? 0),
            ...(a.totalCostUsd !== undefined ? { totalCostUsd: a.totalCostUsd } : {}),
        });

        const mergeTurnUsage = (
            base: SdkUsageTotals | null,
            next: SdkUsageTotals | undefined,
        ): SdkUsageTotals | undefined => {
            if (!base) return next;
            if (!next) return base;
            const totalCostUsd =
                base.totalCostUsd !== undefined || next.totalCostUsd !== undefined
                    ? (base.totalCostUsd ?? 0) + (next.totalCostUsd ?? 0)
                    : undefined;
            return {
                ...base,
                ...next,
                inputTokens: (base.inputTokens ?? 0) + (next.inputTokens ?? 0),
                outputTokens: (base.outputTokens ?? 0) + (next.outputTokens ?? 0),
                cacheReadTokens: (base.cacheReadTokens ?? 0) + (next.cacheReadTokens ?? 0),
                cacheWriteTokens: (base.cacheWriteTokens ?? 0) + (next.cacheWriteTokens ?? 0),
                ...(totalCostUsd !== undefined ? { totalCostUsd } : {}),
            };
        };

        const emitContextUsage = (change: SdkContextUsage) => {
            contextUsage = { ...contextUsage, ...change };
            if (started) callbacks.onEvent({ type: "session.usage", usage: contextUsage });
        };

        const emitLiveCumulativeUsage = () => {
            if (!currentMessageUsage) return;
            contextUsage = {
                ...contextUsage,
                contextTokens: contextTokensOfMessage(currentMessageUsage),
            };
            if (!cumulativeSessionUsage) {
                callbacks.onEvent({ type: "session.usage", usage: contextUsage });
                return;
            }
            const live = addUsageTokens(
                addUsageTokens(cumulativeSessionUsage, turnCompletedMessageUsage),
                currentMessageUsage,
            );
            callbacks.onEvent({ type: "session.usage", usage: { ...live, ...contextUsage } });
        };

        const bypassPermissionsEnabledAtLaunch =
            mappedPermissionMode === "bypassPermissions" || claudeOptions?.allowBypass === true;
        const availablePermissionModes: PermissionMode[] = bypassPermissionsEnabledAtLaunch
            ? ["default", "acceptEdits", "bypassPermissions", "dontAsk", "plan", "auto"]
            : ["default", "acceptEdits", "dontAsk", "plan", "auto"];
        const relaunchRequiredPermissionModes: PermissionMode[] = bypassPermissionsEnabledAtLaunch
            ? []
            : ["bypassPermissions"];

        const currentConfig: SdkSessionConfig = {
            ...(claudeOptions?.model ? { model: claudeOptions.model } : {}),
            ...(claudeOptions?.effort ? { effort: claudeOptions.effort } : {}),
            ...(mappedPermissionMode ? { permissionMode: mappedPermissionMode } : {}),
            options: {
                availablePermissionModes,
                relaunchRequiredPermissionModes,
            },
        };

        const snapshotConfig = (overrides?: Partial<SdkSessionConfig>): SdkSessionConfig => ({
            ...currentConfig,
            ...(currentConfig.options ? { options: { ...currentConfig.options } } : {}),
            ...overrides,
        });

        // Per-scope active streaming blocks keyed by Anthropic content_block index.
        const activeBlocksByScope = new Map<string, Map<number, ActiveStreamBlock>>();
        const currentMessageIdByScope = new Map<string, string | null>();
        // Track streamed text/thinking items per assistant message.id so subsequent
        // complete SDKAssistantMessage frames reconcile instead of duplicating items.
        const streamedTextByMessageId = new Map<string, StreamedTextEntry[]>();
        /** The root message being streamed has a question or a plan for the owner. */
        let rootMessageAsksOwner = false;
        const toolItemsById = new Map<string, SdkTurnItem>();
        /** Image blocks seen per tool_call item, for stable `outputImages` indices. */
        const toolImageBlocksSeen = new Map<string, number>();
        const toolParentById = new Map<string, string | null>();
        const backgroundToolUseIds = new Set<string>();
        const grepOptionsByToolUseId = new Map<
            string,
            { lineNumbers: boolean; hasContext: boolean }
        >();
        const backgroundTaskToToolUseId = new Map<string, string>();
        const subagentBackgroundCommands = new Map<string, Set<string>>();

        const isBackgroundTool = (toolUseId: string): boolean => {
            let current: string | null | undefined = toolUseId;
            const visited = new Set<string>();
            while (current && !visited.has(current)) {
                if (backgroundToolUseIds.has(current)) return true;
                visited.add(current);
                current = toolParentById.get(current);
            }
            return false;
        };
        const planItemsByToolUseId = new Map<string, SdkProposedPlanItem>();
        const pendingRequests = new Map<string, PendingInteractiveRequest>();

        const emitEvent = (event: SdkStreamEvent) => {
            if (
                (event.type === "item.upsert" && event.item.turnId === AMBIGUOUS_TURN_ID) ||
                (event.type === "item.delta" && event.turnId === AMBIGUOUS_TURN_ID)
            ) {
                ambiguousEvents.push(event);
                return;
            }
            if (
                event.type === "item.upsert" &&
                activeTurnId !== null &&
                event.item.turnId === activeTurnId &&
                event.item.kind !== "user_message" &&
                !currentTurnMatchedActivePrompt &&
                !currentTurnMismatchPrompt
            ) {
                liveUnstampedTurnItems.set(event.item.id, event.item);
            }
            callbacks.onEvent(event);
        };

        const reattributeLiveUnstampedItems = (resolvedTurnId: string) => {
            if (liveUnstampedTurnItems.size === 0) return;
            for (const [id, item] of liveUnstampedTurnItems) {
                const updated: SdkTurnItem = { ...item, turnId: resolvedTurnId };
                if (toolItemsById.has(id)) {
                    toolItemsById.set(id, updated);
                }
                for (const [toolId, planItem] of planItemsByToolUseId) {
                    if (planItem.id === id) {
                        planItemsByToolUseId.set(toolId, { ...planItem, turnId: resolvedTurnId });
                    }
                }
                callbacks.onEvent({ type: "item.upsert", item: updated });
            }
            for (const entries of streamedTextByMessageId.values()) {
                for (const entry of entries) {
                    if (liveUnstampedTurnItems.has(entry.itemId)) entry.turnId = resolvedTurnId;
                }
            }
            liveUnstampedTurnItems.clear();
        };

        const flushAmbiguousTurnBuffer = (resolvedTurnId: string) => {
            for (const [id, item] of toolItemsById) {
                if (item.turnId === AMBIGUOUS_TURN_ID) {
                    toolItemsById.set(id, { ...item, turnId: resolvedTurnId });
                }
            }
            for (const [id, planItem] of planItemsByToolUseId) {
                if (planItem.turnId === AMBIGUOUS_TURN_ID) {
                    planItemsByToolUseId.set(id, { ...planItem, turnId: resolvedTurnId });
                }
            }
            for (const blocks of activeBlocksByScope.values()) {
                for (const block of blocks.values()) {
                    if (block.turnId === AMBIGUOUS_TURN_ID) {
                        block.turnId = resolvedTurnId;
                    }
                }
            }
            for (const entries of streamedTextByMessageId.values()) {
                for (const entry of entries) {
                    if (entry.turnId === AMBIGUOUS_TURN_ID) entry.turnId = resolvedTurnId;
                }
            }
            if (ambiguousEvents.length === 0) return;
            const buffered = ambiguousEvents.splice(0);
            for (const ev of buffered) {
                if (ev.type === "item.upsert" && ev.item.turnId === AMBIGUOUS_TURN_ID) {
                    callbacks.onEvent({
                        ...ev,
                        item: { ...ev.item, turnId: resolvedTurnId },
                    });
                } else if (ev.type === "item.delta" && ev.turnId === AMBIGUOUS_TURN_ID) {
                    callbacks.onEvent({
                        ...ev,
                        turnId: resolvedTurnId,
                    });
                } else {
                    callbacks.onEvent(ev);
                }
            }
        };

        const resetPerClaudeTurnTracking = () => {
            currentTurnMatchedActivePrompt = false;
            currentTurnMismatchPrompt = false;
            currentTurnBackgroundId = null;
            liveUnstampedTurnItems.clear();
        };

        const extractPromptUuids = (msg: {
            user_message_uuid?: string;
            user_message_uuids?: string[];
        }): string[] => {
            const uuids: string[] = [];
            if (Array.isArray(msg.user_message_uuids)) {
                for (const id of msg.user_message_uuids) {
                    if (typeof id === "string" && id.length > 0 && !uuids.includes(id)) {
                        uuids.push(id);
                    }
                }
            }
            if (
                typeof msg.user_message_uuid === "string" &&
                msg.user_message_uuid.length > 0 &&
                !uuids.includes(msg.user_message_uuid)
            ) {
                uuids.push(msg.user_message_uuid);
            }
            return uuids;
        };

        const getOrCreateBackgroundTurnId = (hint?: string): string => {
            if (currentTurnBackgroundId !== null) return currentTurnBackgroundId;
            currentTurnBackgroundId = hint ?? randomUUID();
            return currentTurnBackgroundId;
        };

        const ensureActiveTurn = (): string => {
            if (activeTurnId !== null) return activeTurnId;
            const turnId = randomUUID();
            activeTurnId = turnId;
            callbacks.onEvent({
                type: "turn.started",
                turnId,
                startedAt: new Date().toISOString(),
            });
            return turnId;
        };

        // Associate background subagent and background-notification messages without
        // colliding with a waiting user prompt's `activeTurnId` or blocking prompts.
        const resolveTurnIdForMessage = (
            parentToolUseId: string | null,
            msgUuids: readonly string[] = [],
        ): string => {
            if (parentToolUseId !== null) {
                return (
                    toolItemsById.get(parentToolUseId)?.turnId ??
                    activeTurnId ??
                    lastCompletedTurnId ??
                    "background"
                );
            }

            if (msgUuids.length > 0) {
                producerEchoesPromptUuid = true;
                if (
                    (activePromptUuid !== null && msgUuids.includes(activePromptUuid)) ||
                    msgUuids.some((u) => activeSteerUuids.has(u as UUID))
                ) {
                    if (ambiguousEvents.length > 0) {
                        flushAmbiguousTurnBuffer(getOrCreateBackgroundTurnId());
                    }
                    currentTurnMatchedActivePrompt = true;
                    currentTurnMismatchPrompt = false;
                    return activeTurnId ?? ensureActiveTurn();
                }
                if (activePromptUuid !== null) {
                    const bgId = getOrCreateBackgroundTurnId(msgUuids[0]);
                    if (ambiguousEvents.length > 0) {
                        flushAmbiguousTurnBuffer(bgId);
                    }
                    currentTurnMismatchPrompt = true;
                    return bgId;
                }
                return ensureActiveTurn();
            }

            if (currentTurnMatchedActivePrompt && activeTurnId !== null) {
                return activeTurnId;
            }
            if (currentTurnMismatchPrompt) {
                return getOrCreateBackgroundTurnId();
            }
            // Defer attribution of unstamped root frames only when the producer is known
            // or hinted (via initializationResult) to support prompt UUIDs, or for slash
            // commands / sessions with active background work. Legacy CLIs without prompt
            // UUIDs stream first-turn replies immediately rather than buffering until result.
            if (
                !producerIsLegacyNoUuid &&
                activePromptUuid !== null &&
                (producerEchoesPromptUuid ||
                    initHintsModernCli ||
                    activePromptIsSlashCommand ||
                    hasPendingBackgroundWork)
            ) {
                return AMBIGUOUS_TURN_ID;
            }
            return ensureActiveTurn();
        };

        const emitPromptUserItem = (
            turnId: string,
            createdAt: string,
            text: string,
            images: readonly SdkPromptImage[],
            steer?: SdkSteerState,
        ): SdkUserMessageItem => {
            const item: SdkUserMessageItem = {
                id: randomUUID(),
                turnId,
                createdAt,
                kind: "user_message",
                text,
                ...(images.length > 0 ? { attachments: images.map(promptImageAttachment) } : {}),
                ...(steer ? { steer } : {}),
            };
            callbacks.onEvent({ type: "item.upsert", item });
            return item;
        };

        const showSteer = (steer: { item: SdkUserMessageItem }, state: SdkSteerState): void => {
            if (steer.item.steer === state) return;
            steer.item = { ...steer.item, steer: state };
            callbacks.onEvent({ type: "item.upsert", item: steer.item });
        };

        const markSteerRead = (uuid: string): void => {
            const steer = unreadSteers.get(uuid);
            if (!steer) return;
            unreadSteers.delete(uuid);
            showSteer(steer, "sent");
        };

        /** Claude gave up a message: no result will name it, so its turn must not wait for one. */
        const dropSteer = (uuid: string): void => {
            const steer = unreadSteers.get(uuid);
            if (steer) {
                unreadSteers.delete(uuid);
                showSteer(steer, "unread");
            }
            const held = [...activeSteerUuids].find((id) => id === uuid);
            if (!held) return;
            activeSteerUuids.delete(held);
            if (!heldResult) return;
            const [next] = activeSteerUuids;
            if (next) {
                if (activePromptUuid === held) activePromptUuid = next;
                return;
            }
            // Background work may have added to the totals since.
            const sessionUsage = cumulativeSessionUsage
                ? { ...cumulativeSessionUsage, ...contextUsage }
                : undefined;
            settleForegroundTurn(heldResult, undefined, sessionUsage);
        };

        /**
         * Claude reads a steer between its steps, so a long command would keep it waiting. Moved to
         * the background, the command goes on and Claude hears when it ends.
         */
        const moveBlockingWork = (): void => {
            if (closing || forceStopping || interruptedTurnId !== null) return;
            if (![...unreadSteers.values()].some((steer) => steer.readNow && steer.received))
                return;
            for (const toolUseId of blockingToolUseIds) {
                blockingToolUseIds.delete(toolUseId);
                // Without the move the steer is read when the command ends, as before.
                queryRuntime.backgroundTasks(toolUseId).catch((error: unknown) => {
                    console.warn("[claude-driver] Couldn't move work to the background:", error);
                });
            }
        };

        const handleCommandLifecycle = (uuid: string, state: string): void => {
            reportsReads = true;
            if (state === "queued") {
                const steer = unreadSteers.get(uuid);
                if (!steer) return;
                steer.received = true;
                // It may have been sent before Claude showed that it reports this.
                showSteer(steer, "waiting");
                moveBlockingWork();
            } else if (state === "started" || state === "completed") {
                // A steer that runs after the held result brings a result of its own.
                if (activeSteerUuids.has(uuid as UUID)) heldResult = null;
                markSteerRead(uuid);
            } else if (state === "cancelled") {
                dropSteer(uuid);
            }
        };

        // Image bytes are pre-read asynchronously before calling this helper so dispatch
        // never blocks the event loop or mutates state when an image can't be read.
        const dispatchPromptTurn = (
            turnId: UUID,
            text: string,
            images: readonly SdkPromptImage[] = [],
            imageBlocks: readonly ClaudePromptImageBlock[] = [],
        ): void => {
            const content = buildPromptContent(text, imageBlocks);
            const now = new Date().toISOString();
            activeTurnId = turnId;
            activePromptUuid = turnId;
            activeSteerUuids.clear();
            unreadSteers.clear();
            heldResult = null;
            accumulatedForegroundTurnUsage = null;
            activePromptIsSlashCommand = text.trimStart().startsWith("/");
            interruptedTurnId = null;
            forceInterrupted = false;
            resetPerClaudeTurnTracking();
            callbacks.onEvent({
                type: "turn.started",
                turnId,
                startedAt: now,
            });
            emitPromptUserItem(turnId, now, text, images);
            promptQueue.push({
                type: "user",
                uuid: turnId,
                message: {
                    role: "user",
                    content,
                },
                parent_tool_use_id: null,
                session_id: nativeSessionId ?? "",
            });
        };

        // A queued prompt whose images can no longer be read gets its own failed turn
        // (with its user item) and the queue moves on to the next prompt.
        const dispatchNextPendingPrompt = (): void => {
            if (dispatchingPendingPrompt || activeTurnId !== null || pendingPrompts.length === 0) {
                return;
            }
            dispatchingPendingPrompt = true;
            void (async () => {
                try {
                    while (
                        !closed &&
                        !closing &&
                        !forceStopping &&
                        !treeStopConfirmed &&
                        activeTurnId === null
                    ) {
                        const next = pendingPrompts.shift();
                        if (!next) break;
                        const gen = interruptGeneration;
                        let imageBlocks: ClaudePromptImageBlock[] = [];
                        if (next.images.length > 0) {
                            try {
                                imageBlocks =
                                    next.preparedImageBlocks ??
                                    (await readPromptImageBlocks(next.images));
                            } catch (err) {
                                if (
                                    closed ||
                                    closing ||
                                    forceStopping ||
                                    treeStopConfirmed ||
                                    interruptGeneration !== gen
                                ) {
                                    return;
                                }
                                const now = new Date().toISOString();
                                callbacks.onEvent({
                                    type: "turn.started",
                                    turnId: next.turnId,
                                    startedAt: now,
                                });
                                emitPromptUserItem(next.turnId, now, next.text, next.images);
                                callbacks.onEvent({
                                    type: "turn.completed",
                                    turnId: next.turnId,
                                    status: "failed",
                                    finishedAt: now,
                                    error: `Couldn't send the prompt: ${err instanceof Error ? err.message : String(err)}`,
                                });
                                continue;
                            }
                            if (
                                closed ||
                                closing ||
                                forceStopping ||
                                treeStopConfirmed ||
                                interruptGeneration !== gen
                            ) {
                                return;
                            }
                        }
                        dispatchPromptTurn(next.turnId, next.text, next.images, imageBlocks);
                        return;
                    }
                } finally {
                    dispatchingPendingPrompt = false;
                }
            })();
        };

        const emitStreamedText = (entry: StreamedTextEntry) => {
            const base = {
                id: entry.itemId,
                turnId: entry.turnId,
                createdAt: entry.createdAt,
                text: entry.text,
                streaming: false,
            };
            emitEvent({
                type: "item.upsert",
                item:
                    entry.kind === "reasoning"
                        ? { ...base, kind: "reasoning" }
                        : {
                              ...base,
                              kind: "assistant_message",
                              ...(entry.phase ? { phase: entry.phase } : {}),
                          },
            });
        };

        // Settles a streamed text/thinking block and remembers it by message id so a
        // complete SDKAssistantMessage arriving later reconciles instead of duplicating.
        const closeTextBlock = (scopeKey: string, block: ActiveTextBlock) => {
            const entry: StreamedTextEntry = {
                scopeKey,
                kind: block.kind,
                itemId: block.itemId,
                turnId: block.turnId,
                text: block.assistantText ?? block.text,
                createdAt: block.createdAt,
                reconciled: block.assistantText !== undefined,
                phase: block.phase,
            };
            emitStreamedText(entry);
            if (!block.messageId) return;
            const list = streamedTextByMessageId.get(block.messageId) ?? [];
            list.push(entry);
            streamedTextByMessageId.set(block.messageId, list);
        };

        /** Marks the text of the root message being streamed, whether its blocks closed or not. */
        const markRootMessage = (phase: AssistantPhase) => {
            for (const block of activeBlocksByScope.get("root")?.values() ?? []) {
                if (block.kind === "assistant_message") block.phase = phase;
            }
            const messageId = currentMessageIdByScope.get("root");
            for (const entry of (messageId && streamedTextByMessageId.get(messageId)) || []) {
                if (entry.kind !== "assistant_message" || entry.phase === phase) continue;
                entry.phase = phase;
                emitStreamedText(entry);
            }
        };

        const finalizeOpenTextBlocks = (scopeKey?: string) => {
            const entries = scopeKey
                ? [[scopeKey, activeBlocksByScope.get(scopeKey)] as const].filter(
                      (pair): pair is readonly [string, Map<number, ActiveStreamBlock>] =>
                          pair[1] !== undefined,
                  )
                : [...activeBlocksByScope.entries()];
            for (const [entryScopeKey, blocks] of entries) {
                for (const [idx, block] of [...blocks.entries()]) {
                    if (block.kind === "assistant_message" || block.kind === "reasoning") {
                        blocks.delete(idx);
                        closeTextBlock(entryScopeKey, block);
                    }
                }
            }
        };

        // Finds a still-streaming block of the same message and kind that no complete
        // assistant message has claimed yet (lowest content index first).
        const findOpenTextBlock = (
            scopeKey: string,
            messageId: string,
            kind: ActiveTextBlock["kind"],
        ): ActiveTextBlock | undefined => {
            const blocks = activeBlocksByScope.get(scopeKey);
            if (!blocks) return undefined;
            const candidates = [...blocks.entries()]
                .filter(
                    (entry): entry is [number, ActiveTextBlock] =>
                        entry[1].kind === kind &&
                        entry[1].messageId === messageId &&
                        entry[1].assistantText === undefined,
                )
                .sort((a, b) => a[0] - b[0]);
            return candidates[0]?.[1];
        };

        const cancelAllPendingRequests = (reason: string) => {
            for (const pending of [...pendingRequests.values()]) {
                pending.cancel(reason);
            }
            pendingRequests.clear();
        };

        let deferredExit: { exitCode: number; error?: string } | null = null;

        const notifyProcessExit = () => {
            if (processExitNotified) return;
            processExitNotified = true;
            backgroundWork = { commands: 0, other: 0 };
            callbacks.onProcessExit?.();
        };

        const notifyExit = (exitCode: number, error?: string) => {
            if (exitNotified || closing || !started) return;
            exitNotified = true;
            deferredExit = null;
            callbacks.onExit(exitCode, error);
        };

        const publishDeferredExitIfConfirmed = () => {
            if (!treeStopConfirmed || deferredExit === null || closing) return;
            const exitInfo = deferredExit;
            deferredExit = null;
            notifyExit(exitInfo.exitCode, exitInfo.error);
        };

        // Share one in-flight process-tree stop across close() / force interrupt so
        // concurrent callers wait for confirmed teardown, and capture the tree BEFORE
        // closing stdin/aborting the SDK. Retain timed-out operations in `pendingStopOps`
        // so a late `{ status: "stopped" }` still confirms teardown for subsequent retries.
        type TreeStopResult = { ok: true } | { ok: false; error: string };
        let inFlightTreeStop: Promise<TreeStopResult> | null = null;
        const pendingStopOps = new Set<Promise<TreeStopResult>>();
        const activeEscalateControllers = new Set<AbortController>();
        const pendingDiscoveryBarriers = new Set<Promise<void>>();
        const pendingForceEscalationBarriers = new Set<Promise<void>>();
        const pendingSignalBarriers = new Set<Promise<void>>();
        let treeCaptured = false;
        let treeStopConfirmed = false;
        let treeStopFailedError: string | null = null;

        const hasPendingSignals = (): boolean =>
            pendingDiscoveryBarriers.size > 0 ||
            pendingForceEscalationBarriers.size > 0 ||
            pendingSignalBarriers.size > 0;

        const waitForActiveSignalsOnly = async (): Promise<void> => {
            if (pendingSignalBarriers.size > 0) {
                await Promise.allSettled([...pendingSignalBarriers]);
            }
        };

        const waitForPendingSignals = async (): Promise<void> => {
            // Escalate any remaining graceful SIGTERM wait directly to SIGKILL so
            // descendants that ignore SIGTERM are killed before backend shutdown exits.
            for (const controller of activeEscalateControllers) {
                controller.abort();
            }
            if (pendingDiscoveryBarriers.size > 0) {
                let timer: ReturnType<typeof setTimeout> | undefined;
                await Promise.race([
                    Promise.allSettled([...pendingDiscoveryBarriers]),
                    new Promise<void>((resolve) => {
                        timer = setTimeout(resolve, this.discoveryWaitTimeoutMs);
                    }),
                ]).finally(() => {
                    clearTimeout(timer);
                });
            }
            if (pendingForceEscalationBarriers.size > 0) {
                let timer: ReturnType<typeof setTimeout> | undefined;
                await Promise.race([
                    Promise.allSettled([...pendingForceEscalationBarriers]),
                    new Promise<void>((resolve) => {
                        timer = setTimeout(resolve, this.discoveryWaitTimeoutMs);
                    }),
                ]).finally(() => {
                    clearTimeout(timer);
                });
            }
            await waitForActiveSignalsOnly();
        };

        const launchUnderlyingStopOp = (
            targetPid: number,
            startedAt: string,
        ): Promise<TreeStopResult> => {
            const signalToken = Symbol("claude-stop-signal");
            this.activeStopSignalTokens.add(signalToken);
            const syncDriverSignalToken = () => {
                if (!hasPendingSignals()) {
                    this.activeStopSignalTokens.delete(signalToken);
                }
            };
            const escalateController = new AbortController();
            activeEscalateControllers.add(escalateController);

            let discoveryBarrierResolve: (() => void) | null = null;
            const discoveryBarrierPromise = new Promise<void>((resolve) => {
                discoveryBarrierResolve = resolve;
            });
            pendingDiscoveryBarriers.add(discoveryBarrierPromise);
            const releaseDiscoveryBarrier = () => {
                if (discoveryBarrierResolve) {
                    const resolve = discoveryBarrierResolve;
                    discoveryBarrierResolve = null;
                    pendingDiscoveryBarriers.delete(discoveryBarrierPromise);
                    resolve();
                    syncDriverSignalToken();
                }
            };

            let forceEscalationResolve: (() => void) | null = null;
            let forceEscalationPromise: Promise<void> | null = null;
            const ensureForceEscalationBarrier = () => {
                if (!forceEscalationResolve) {
                    forceEscalationPromise = new Promise<void>((resolve) => {
                        forceEscalationResolve = resolve;
                    });
                    pendingForceEscalationBarriers.add(forceEscalationPromise);
                }
            };
            const releaseForceEscalationBarrier = () => {
                if (forceEscalationResolve) {
                    const resolve = forceEscalationResolve;
                    forceEscalationResolve = null;
                    if (forceEscalationPromise) {
                        pendingForceEscalationBarriers.delete(forceEscalationPromise);
                        forceEscalationPromise = null;
                    }
                    resolve();
                    syncDriverSignalToken();
                }
            };

            let activeBarrierResolve: (() => void) | null = null;
            let activeBarrierPromise: Promise<void> | null = null;
            const releaseActiveBarrier = () => {
                if (activeBarrierResolve) {
                    const resolve = activeBarrierResolve;
                    activeBarrierResolve = null;
                    if (activeBarrierPromise) {
                        pendingSignalBarriers.delete(activeBarrierPromise);
                        activeBarrierPromise = null;
                    }
                    resolve();
                    syncDriverSignalToken();
                }
            };
            const stopOptions: StopCallOptions = {
                escalateSignal: escalateController.signal,
                isolatedProcessGroup: process.platform !== "win32",
                scanOrphansOnExit: true,
                onTreeCaptured: () => {
                    treeCaptured = true;
                },
                onSignalStart: (force) => {
                    treeCaptured = true;
                    if (forceStopping) {
                        forceInterrupted = true;
                    }
                    this.activeStopSignalTokens.add(signalToken);
                    releaseActiveBarrier();
                    activeBarrierPromise = new Promise<void>((resolve) => {
                        activeBarrierResolve = resolve;
                    });
                    // Register downstream barriers BEFORE releasing upstream barriers so
                    // waiters transitioning phases never observe an empty barrier window.
                    pendingSignalBarriers.add(activeBarrierPromise);
                    if (force) {
                        releaseForceEscalationBarrier();
                    } else {
                        ensureForceEscalationBarrier();
                    }
                    releaseDiscoveryBarrier();
                },
                onSignaled: () => {
                    releaseActiveBarrier();
                },
            };
            const op: Promise<TreeStopResult> = (async (): Promise<TreeStopResult> => {
                try {
                    const outcome = await this.stopProcessTree(targetPid, startedAt, stopOptions);
                    if (treeStopConfirmed) {
                        return { ok: true };
                    }
                    if (outcome.status === "failed") {
                        treeCaptured = true;
                        treeStopFailedError = outcome.error;
                        return { ok: false, error: outcome.error };
                    }
                    if (outcome.status !== "stopped" && treeStopFailedError !== null) {
                        if (treeCaptured) {
                            // A tree was captured (or an earlier stop explicitly failed to
                            // terminate running processes), so "gone"/"reused" cannot prove
                            // previously-surviving descendants are gone.
                            return { ok: false, error: treeStopFailedError };
                        }
                        // Earlier stop failed before capturing any process tree (e.g. OS
                        // process lookup timed out). Once Claude exits on its own and a
                        // retry observes "gone"/"reused", recover rather than wedging
                        // session close / owner removal indefinitely.
                        console.warn(
                            `[claude-sdk] Recovering from pre-capture teardown failure after child exited (${outcome.status}): ${treeStopFailedError}`,
                        );
                    }
                    treeStopFailedError = null;
                    treeStopConfirmed = true;
                    publishDeferredExitIfConfirmed();
                    return { ok: true };
                } catch (error) {
                    if (treeStopConfirmed) {
                        return { ok: true };
                    }
                    const message = error instanceof Error ? error.message : String(error);
                    treeStopFailedError = message;
                    return { ok: false, error: message };
                } finally {
                    activeEscalateControllers.delete(escalateController);
                    releaseDiscoveryBarrier();
                    releaseForceEscalationBarrier();
                    releaseActiveBarrier();
                    this.activeStopSignalTokens.delete(signalToken);
                }
            })();
            pendingStopOps.add(op);
            void op.finally(() => {
                pendingStopOps.delete(op);
            });
            return op;
        };

        const stopRecordedProcessTree = async (): Promise<TreeStopResult> => {
            if (inFlightTreeStop) {
                return inFlightTreeStop;
            }
            if (treeStopConfirmed || childPid === null || childPid <= 0) {
                return { ok: true };
            }
            const targetPid = childPid;
            const startedAt = childStartedAt ?? new Date().toISOString();
            // Launch a fresh stop attempt when parent is alive, when no prior op is still
            // running, or when an earlier hung op never captured a tree. When parent exited
            // while an earlier op ALREADY captured descendants, await that op instead.
            const candidates: Array<Promise<TreeStopResult>> = [...pendingStopOps];
            if (!childExited || pendingStopOps.size === 0 || !treeCaptured) {
                candidates.push(launchUnderlyingStopOp(targetPid, startedAt));
            }
            const run = (async (): Promise<TreeStopResult> => {
                let timer: ReturnType<typeof setTimeout> | undefined;
                const timeoutPromise = new Promise<"timeout">((resolve) => {
                    timer = setTimeout(() => resolve("timeout"), this.stopTimeoutMs);
                });
                try {
                    const raced = await Promise.race([...candidates, timeoutPromise]);
                    if (raced === "timeout") {
                        // Never cut off an in-flight signal pass across captured descendants;
                        // once signaling finishes, skip remaining exit-verification waits.
                        await waitForActiveSignalsOnly();
                        if (treeStopConfirmed) {
                            return { ok: true };
                        }
                        const timeoutError = `Process-tree stop timed out after ${this.stopTimeoutMs}ms`;
                        treeStopFailedError = timeoutError;
                        return { ok: false, error: timeoutError };
                    }
                    return raced;
                } finally {
                    clearTimeout(timer);
                    inFlightTreeStop = null;
                }
            })();
            inFlightTreeStop = run;
            return run;
        };

        const waitForConfirmedTreeTeardown = async (): Promise<boolean> => {
            if (inFlightTreeStop) {
                const stopRes = await inFlightTreeStop;
                return stopRes.ok;
            }
            if (treeStopConfirmed) {
                return true;
            }
            if (treeStopFailedError !== null) {
                return false;
            }
            if (childPid !== null && childPid > 0) {
                // Verify and clean up any surviving descendants (e.g. reparented commands
                // in Claude's isolated process group) even if Claude exited on its own.
                const stopRes = await stopRecordedProcessTree();
                return stopRes.ok;
            }
            return true;
        };

        const spawnClaudeCodeProcess = (spawnOpts: SpawnOptions): SpawnedProcess => {
            const command = descriptor.kind === "js" ? descriptor.runtimePath : spawnOpts.command;
            const child = this.spawnProcess(command, spawnOpts.args, {
                cwd: spawnOpts.cwd,
                env: spawnOpts.env,
                stdio: ["pipe", "pipe", "pipe"],
                signal: spawnOpts.signal,
                windowsHide: true,
                // On POSIX, isolate Claude in its own process group (`setsid`) so
                // descendants reparented to PID 1 remain discoverable by PGID on teardown.
                ...(process.platform !== "win32" ? { detached: true } : {}),
            });

            if (child.pid !== undefined && child.pid > 0) {
                childPid = child.pid;
                childStartedAt = new Date().toISOString();
                callbacks.onChildPid?.(child.pid, childStartedAt);
                if (closed || ctx.signal?.aborted) {
                    void this.stopProcessTree(child.pid, childStartedAt, {
                        isolatedProcessGroup: process.platform !== "win32",
                        scanOrphansOnExit: true,
                    }).catch(() => undefined);
                }
            }

            if (child.stderr) {
                child.stderr.on("data", (chunk: Buffer | string) => {
                    const text = typeof chunk === "string" ? chunk : chunk.toString("utf8");
                    stderrTail = (stderrTail + text).slice(-STDERR_TAIL_MAX_CHARS);
                });
                child.stderr.on("error", () => {
                    // Ignore stream teardown errors on child stderr.
                });
            }

            child.once("exit", (code) => {
                childExited = true;
                childExitCode = code;
                notifyProcessExit();
            });

            return wrapChildProcess(child);
        };

        const awaitInteractiveResponse = (
            requestId: string,
            kind: "approval" | "user_input",
            signal: AbortSignal,
            allowedOptions?: readonly SdkApprovalDecision[],
        ): Promise<
            | { ok: true; payload: Omit<SdkSessionRespondRequestPayload, "sessionId"> }
            | { ok: false; reason: string }
        > => {
            if (signal.aborted || closed) {
                return Promise.resolve({
                    ok: false,
                    reason: closed ? "Session closed" : "Request aborted",
                });
            }
            return new Promise((resolve) => {
                let settled = false;
                const finish = (
                    result:
                        | { ok: true; payload: Omit<SdkSessionRespondRequestPayload, "sessionId"> }
                        | { ok: false; reason: string },
                ) => {
                    if (settled) return;
                    settled = true;
                    signal.removeEventListener("abort", onAbort);
                    pendingRequests.delete(requestId);
                    resolve(result);
                };

                const onAbort = () => {
                    finish({ ok: false, reason: "Request aborted" });
                };

                pendingRequests.set(requestId, {
                    requestId,
                    kind,
                    allowedOptions,
                    resolve: (payload) => finish({ ok: true, payload }),
                    cancel: (reason) => finish({ ok: false, reason }),
                });
                signal.addEventListener("abort", onAbort, { once: true });
            });
        };

        /** A setting that can't be read asks. */
        const neverAsks = () => this.neverAskInBypass().catch(() => false);

        /**
         * The answer to an ask that a chat started in bypass mode doesn't put to the owner; null
         * for the rest. As in a terminal, its plan mode runs commands without asking. A removal
         * that Claude can't check, but can write in a safer way, goes back to it to rewrite. With
         * "Never ask in bypass mode" everything runs that only Claude's own checks ask about.
         */
        const answerInBypass = async (
            toolName: string,
            ask: Parameters<CanUseTool>[2],
        ): Promise<PermissionResult | null> => {
            const mode = currentConfig.permissionMode;
            if (!bypassPermissionsEnabledAtLaunch) return null;
            if (mode !== "bypassPermissions" && mode !== "plan") return null;
            const reason = askReason(ask);
            if (reason.personOnly) return null;
            // In a compound command the check is nested, and only its text is passed on.
            const nested = reason.type === "subcommandResults" && Boolean(ask.decisionReason);
            const isCheck = reason.type === "safetyCheck" || nested;
            if (isCheck && ask.decisionReason?.includes("(rewrite it as ")) {
                return { behavior: "deny", message: ask.decisionReason };
            }
            if (await neverAsks()) {
                if (toolName.startsWith("mcp__") || reason.code === ORG_ASK_CODE) return null;
                if (reason.type === undefined || !CLAUDE_ASK_REASONS.has(reason.type)) return null;
                // One of the commands may be under an ask rule: the reason doesn't say.
                if (reason.type === "subcommandResults" && (await hasAskRules(queryRuntime))) {
                    return null;
                }
                return { behavior: "allow" };
            }
            if (isCheck) return null;
            if (mode !== "plan" || reason.code || reason.warns) return null;
            // Connectors have ask policies of their own, which look like any other ask.
            if (toolName.startsWith("mcp__")) return null;
            const allowed =
                reason.type === "subcommandResults"
                    ? // One of the commands may be under an ask rule: the reason doesn't say.
                      !(await hasAskRules(queryRuntime))
                    : reason.type !== undefined && PLAN_MODE_ASK_REASONS.has(reason.type);
            return allowed ? { behavior: "allow" } : null;
        };

        const canUseTool: CanUseTool = async (
            toolName,
            input,
            callbackOptions,
        ): Promise<PermissionResult> => {
            if (isOwnToolName(toolName)) return { behavior: "allow", updatedInput: input };
            const knownToolTurnId = callbackOptions.toolUseID
                ? toolItemsById.get(callbackOptions.toolUseID)?.turnId
                : undefined;
            const turnId =
                knownToolTurnId && knownToolTurnId !== AMBIGUOUS_TURN_ID
                    ? knownToolTurnId
                    : callbackOptions.agentID && activeTurnId === null
                      ? (lastCompletedTurnId ?? "background")
                      : ensureActiveTurn();
            if (ambiguousEvents.length > 0) {
                flushAmbiguousTurnBuffer(turnId);
            }
            const requestId = callbackOptions.requestId || randomUUID();
            const createdAt = new Date().toISOString();

            if (toolName === "AskUserQuestion") {
                const { questions, idToQuestionText } = parseUserInputQuestions(input.questions);
                const request: SdkPendingUserInputRequest = {
                    requestId,
                    sessionId: ctx.sessionId,
                    turnId,
                    kind: "user_input",
                    createdAt,
                    questions,
                };
                callbacks.onEvent({ type: "request.opened", request });

                const outcome = await awaitInteractiveResponse(
                    requestId,
                    "user_input",
                    callbackOptions.signal,
                );
                if (!outcome.ok || outcome.payload.decision === "deny") {
                    const message = !outcome.ok
                        ? outcome.reason
                        : outcome.payload.feedback?.trim() ||
                          "User declined to answer the question.";
                    callbacks.onEvent({
                        type: "request.resolved",
                        requestId,
                        decision: "deny",
                    });
                    return {
                        behavior: "deny",
                        message,
                        toolUseID: callbackOptions.toolUseID,
                    };
                }

                const rawAnswers = outcome.payload.answers ?? {};
                const claudeAnswers: Record<string, string> = {};
                for (const [key, value] of Object.entries(rawAnswers)) {
                    const questionKey = idToQuestionText.get(key) ?? key;
                    claudeAnswers[questionKey] = Array.isArray(value) ? value.join(", ") : value;
                }

                callbacks.onEvent({
                    type: "request.resolved",
                    requestId,
                    answers: rawAnswers,
                });
                return {
                    behavior: "allow",
                    updatedInput: { ...input, answers: claudeAnswers },
                    toolUseID: callbackOptions.toolUseID,
                };
            }

            if (toolName === "ExitPlanMode") {
                const planMarkdown = asString(input.plan) ?? callbackOptions.description ?? "";
                const planItemId = `plan:${callbackOptions.toolUseID}`;
                let planItem: SdkProposedPlanItem = {
                    id: planItemId,
                    turnId,
                    createdAt,
                    kind: "proposed_plan",
                    markdown: planMarkdown,
                    streaming: false,
                    status: "proposed",
                };
                planItemsByToolUseId.set(callbackOptions.toolUseID, planItem);
                callbacks.onEvent({ type: "item.upsert", item: planItem });

                const options: SdkApprovalDecision[] = ["allow_once", "deny"];
                const request: SdkPendingApprovalRequest = {
                    requestId,
                    sessionId: ctx.sessionId,
                    turnId,
                    kind: "approval",
                    requestKind: "plan",
                    title: callbackOptions.title ?? "Approve implementation plan",
                    ...(planMarkdown ? { detail: planMarkdown } : {}),
                    planItemId,
                    supportsFeedback: true,
                    createdAt,
                    options,
                };
                callbacks.onEvent({ type: "request.opened", request });

                const outcome = await awaitInteractiveResponse(
                    requestId,
                    "approval",
                    callbackOptions.signal,
                    options,
                );
                if (outcome.ok && outcome.payload.decision === "allow_once") {
                    planItem = { ...planItem, status: "approved" };
                    planItemsByToolUseId.set(callbackOptions.toolUseID, planItem);
                    callbacks.onEvent({ type: "item.upsert", item: planItem });
                    callbacks.onEvent({
                        type: "request.resolved",
                        requestId,
                        decision: "allow_once",
                    });
                    return {
                        behavior: "allow",
                        updatedInput: input,
                        toolUseID: callbackOptions.toolUseID,
                    };
                }

                const denyMessage = !outcome.ok
                    ? outcome.reason
                    : outcome.payload.feedback?.trim() ||
                      "User requested changes to the proposed plan.";
                planItem = { ...planItem, status: "rejected" };
                planItemsByToolUseId.set(callbackOptions.toolUseID, planItem);
                callbacks.onEvent({ type: "item.upsert", item: planItem });
                callbacks.onEvent({
                    type: "request.resolved",
                    requestId,
                    decision: "deny",
                });
                return {
                    behavior: "deny",
                    message: denyMessage,
                    toolUseID: callbackOptions.toolUseID,
                };
            }

            const unattended = await answerInBypass(toolName, callbackOptions);
            if (unattended) return { ...unattended, toolUseID: callbackOptions.toolUseID };

            // Standard tool approval: strictly restrict allow_session to session-scoped suggestions.
            const sessionSuggestions: PermissionUpdate[] =
                callbackOptions.autoModeUnchecked || callbackOptions.suppressAlwaysAllowRule
                    ? []
                    : (callbackOptions.suggestions ?? []).filter(
                          (suggestion) => suggestion.destination === "session",
                      );

            const approvalOptions: SdkApprovalDecision[] =
                sessionSuggestions.length > 0
                    ? ["allow_once", "allow_session", "deny"]
                    : ["allow_once", "deny"];

            const classified = classifyApprovalTool(toolName, input, callbackOptions);
            const request: SdkPendingApprovalRequest = {
                requestId,
                sessionId: ctx.sessionId,
                turnId,
                kind: "approval",
                requestKind: classified.requestKind,
                title: classified.title,
                ...(classified.detail ? { detail: classified.detail } : {}),
                ...(classified.command ? { command: classified.command } : {}),
                ...(classified.filePath ? { filePath: classified.filePath } : {}),
                supportsFeedback: true,
                createdAt,
                options: approvalOptions,
            };
            callbacks.onEvent({ type: "request.opened", request });

            const outcome = await awaitInteractiveResponse(
                requestId,
                "approval",
                callbackOptions.signal,
                approvalOptions,
            );

            if (
                outcome.ok &&
                outcome.payload.decision === "allow_session" &&
                sessionSuggestions.length > 0
            ) {
                callbacks.onEvent({
                    type: "request.resolved",
                    requestId,
                    decision: "allow_session",
                });
                return {
                    behavior: "allow",
                    updatedPermissions: sessionSuggestions,
                    toolUseID: callbackOptions.toolUseID,
                };
            }

            if (outcome.ok && outcome.payload.decision === "allow_once") {
                callbacks.onEvent({
                    type: "request.resolved",
                    requestId,
                    decision: "allow_once",
                });
                return {
                    behavior: "allow",
                    toolUseID: callbackOptions.toolUseID,
                };
            }

            const denyMessage = !outcome.ok
                ? outcome.reason
                : outcome.payload.feedback?.trim() || "User denied tool execution.";
            callbacks.onEvent({
                type: "request.resolved",
                requestId,
                decision: "deny",
            });
            return {
                behavior: "deny",
                message: denyMessage,
                toolUseID: callbackOptions.toolUseID,
            };
        };

        const sdkOptions: Options = {
            cwd: ctx.cwd,
            env,
            mcpServers: {
                [HTML_RENDER_MCP_SERVER]: {
                    type: "http",
                    url: ctx.mcp.url,
                    headers: { Authorization: ctx.mcp.authorization },
                    timeout: MCP_CALL_LIMIT_MS,
                },
            },
            allowedTools: TASKFLOW_TOOL_NAMES.map(
                (tool) => `mcp__${HTML_RENDER_MCP_SERVER}__${tool}`,
            ),
            abortController: queryAbortController,
            includePartialMessages: true,
            thinking: { type: "adaptive", display: "summarized" },
            systemPrompt: ctx.systemPrompt
                ? { type: "preset", preset: "claude_code", append: ctx.systemPrompt }
                : { type: "preset", preset: "claude_code" },
            canUseTool,
            spawnClaudeCodeProcess,
            ...(descriptor.kind === "js"
                ? {
                      executable: descriptor.runtimeName,
                      pathToClaudeCodeExecutable: descriptor.scriptPath,
                  }
                : {
                      pathToClaudeCodeExecutable: descriptor.executablePath,
                  }),
            ...(nativeSessionId
                ? resumesConversation
                    ? { resume: nativeSessionId }
                    : { sessionId: nativeSessionId }
                : {}),
            ...(claudeOptions?.model ? { model: claudeOptions.model } : {}),
            ...(claudeOptions?.effort === "ultracode"
                ? { settings: { ultracode: true } }
                : claudeOptions?.effort && isSdkEffortLevel(claudeOptions.effort)
                  ? { effort: claudeOptions.effort }
                  : {}),
            ...(mappedPermissionMode ? { permissionMode: mappedPermissionMode } : {}),
            ...(bypassPermissionsEnabledAtLaunch ? { allowDangerouslySkipPermissions: true } : {}),
        };

        let rejectStartAbort: (err: Error) => void = () => {};
        const startAbortPromise = new Promise<never>((_resolve, reject) => {
            rejectStartAbort = reject;
        });
        // Prevent unhandled rejection if startup completes or fails via another path.
        void startAbortPromise.catch(() => undefined);

        const onStartAbort = () => {
            rejectStartAbort(new Error("Claude SDK startup was aborted"));
        };
        ctx.signal?.addEventListener("abort", onStartAbort, { once: true });

        /**
         * Stops everything a failed start has left and gives the error to throw. `runtime` is
         * absent when the query itself failed, which can happen after it has spawned Claude.
         */
        const failStartup = async (
            error: unknown,
            runtime?: { query: Query; consumed: Promise<void> },
        ): Promise<Error> => {
            ctx.signal?.removeEventListener("abort", onStartAbort);
            closing = true;
            closed = true;
            pendingPrompts.length = 0;
            cancelAllPendingRequests("Startup failed");
            const closeTransport = async (): Promise<void> => {
                promptQueue.close();
                queryAbortController.abort();
                try {
                    runtime?.query.close();
                } catch {
                    // Ignore close errors on a failed startup.
                }
                if (!runtime) return;
                // A broken SDK may never end its messages. They are ignored by now.
                let timer: ReturnType<typeof setTimeout> | undefined;
                await Promise.race([
                    runtime.consumed.catch(() => undefined),
                    new Promise<void>((resolve) => {
                        timer = setTimeout(resolve, this.stopTimeoutMs);
                    }),
                ]).finally(() => clearTimeout(timer));
            };
            const stopResult = await stopRecordedProcessTree();
            if (!stopResult.ok) {
                const teardownErr = new Error(stopResult.error, { cause: error }) as Error & {
                    retryTeardown?: () => Promise<void>;
                    waitForPendingSignals?: () => Promise<void>;
                    hasPendingSignals?: () => boolean;
                };
                teardownErr.name = STARTUP_TEARDOWN_ERROR_NAME;
                teardownErr.waitForPendingSignals = waitForPendingSignals;
                teardownErr.hasPendingSignals = hasPendingSignals;
                teardownErr.retryTeardown = async () => {
                    const retryRes = await stopRecordedProcessTree();
                    if (!retryRes.ok) {
                        throw new Error(retryRes.error, { cause: error });
                    }
                    await closeTransport();
                };
                return teardownErr;
            }
            await closeTransport();
            const fallbackMessage = error instanceof Error ? error.message : String(error);
            const finalMessage =
                startupFailureMessage ||
                (stderrTail.trim().length > 0 && !fallbackMessage.includes(stderrTail.trim())
                    ? `${fallbackMessage}\n${stderrTail.trim()}`
                    : fallbackMessage);
            return new Error(finalMessage, { cause: error });
        };

        let queryRuntime: Query;
        try {
            queryRuntime = queryFn({
                prompt: promptQueue,
                options: sdkOptions,
            });
        } catch (error) {
            throw await failStartup(error);
        }

        const handleStreamEvent = (msg: SDKPartialAssistantMessage) => {
            const scopeKey = msg.parent_tool_use_id ?? "root";
            let blocks = activeBlocksByScope.get(scopeKey);
            if (!blocks) {
                blocks = new Map();
                activeBlocksByScope.set(scopeKey, blocks);
            }

            const rawEvent: unknown = msg.event;
            if (!isRecord(rawEvent)) return;
            const eventType = asString(rawEvent.type);
            if (eventType === "ping") return;
            const eventIndex = asNumber(rawEvent.index);
            const turnId = resolveTurnIdForMessage(msg.parent_tool_use_id, extractPromptUuids(msg));
            const now = new Date().toISOString();

            if (eventType === "message_start") {
                finalizeOpenTextBlocks(scopeKey);
                blocks.clear();
                const message = isRecord(rawEvent.message) ? rawEvent.message : null;
                const messageId = message ? (asString(message.id) ?? null) : null;
                currentMessageIdByScope.set(scopeKey, messageId);
                if (scopeKey === "root") rootMessageAsksOwner = false;
                if (scopeKey === "root" && message) {
                    const model = asString(message.model) ?? rootModel;
                    if (model !== rootModel) {
                        // A limit saved before a resume or a model change may be another model's;
                        // the next result reports this one's.
                        contextUsage = { ...contextUsage, contextWindowTokens: 0 };
                    }
                    rootModel = model;
                    if (currentMessageUsage) {
                        turnCompletedMessageUsage = addUsageTokens(
                            turnCompletedMessageUsage,
                            currentMessageUsage,
                        );
                        currentMessageUsage = null;
                    }
                    const usage = extractPartialUsage(message.usage);
                    if (usage) {
                        currentMessageUsage = usage;
                        emitLiveCumulativeUsage();
                    }
                }
                return;
            }

            if (eventType === "content_block_start") {
                if (eventIndex === undefined) return;
                const block = rawEvent.content_block;
                if (!isRecord(block)) return;
                const blockType = asString(block.type);
                const messageId = currentMessageIdByScope.get(scopeKey) ?? null;

                if (blockType === "text") {
                    const itemId = randomUUID();
                    const initialText = asString(block.text) ?? "";
                    blocks.set(eventIndex, {
                        kind: "assistant_message",
                        itemId,
                        turnId,
                        createdAt: now,
                        text: initialText,
                        messageId,
                    });
                    emitEvent({
                        type: "item.upsert",
                        item: {
                            id: itemId,
                            turnId,
                            createdAt: now,
                            kind: "assistant_message",
                            text: initialText,
                            streaming: true,
                        },
                    });
                    return;
                }

                if (blockType === "thinking") {
                    const itemId = randomUUID();
                    const initialThinking = asString(block.thinking) ?? "";
                    blocks.set(eventIndex, {
                        kind: "reasoning",
                        itemId,
                        turnId,
                        createdAt: now,
                        text: initialThinking,
                        messageId,
                    });
                    emitEvent({
                        type: "item.upsert",
                        item: {
                            id: itemId,
                            turnId,
                            createdAt: now,
                            kind: "reasoning",
                            text: initialThinking,
                            streaming: true,
                        },
                    });
                    return;
                }

                if (blockType === "tool_use") {
                    const toolUseId = asString(block.id) ?? randomUUID();
                    const toolName = asString(block.name) ?? "tool";
                    if (scopeKey === "root" && asksOwner(toolName)) rootMessageAsksOwner = true;
                    blocks.set(eventIndex, {
                        kind: "tool_use",
                        itemId: toolUseId,
                        turnId,
                        toolName,
                        createdAt: now,
                        partialInputJson: "",
                    });
                }
                return;
            }

            if (eventType === "content_block_delta") {
                if (eventIndex === undefined) return;
                const delta = rawEvent.delta;
                if (!isRecord(delta)) return;
                const deltaType = asString(delta.type);

                if (deltaType === "text_delta") {
                    const textChunk = asString(delta.text);
                    if (!textChunk) return;
                    let block = blocks.get(eventIndex);
                    if (!block || block.kind !== "assistant_message") {
                        const itemId = randomUUID();
                        block = {
                            kind: "assistant_message",
                            itemId,
                            turnId,
                            createdAt: now,
                            text: "",
                            messageId: currentMessageIdByScope.get(scopeKey) ?? null,
                        };
                        blocks.set(eventIndex, block);
                        emitEvent({
                            type: "item.upsert",
                            item: {
                                id: itemId,
                                turnId,
                                createdAt: now,
                                kind: "assistant_message",
                                text: "",
                                streaming: true,
                            },
                        });
                    }
                    block.text += textChunk;
                    emitEvent({
                        type: "item.delta",
                        turnId: block.turnId,
                        itemId: block.itemId,
                        field: "text",
                        delta: textChunk,
                    });
                    return;
                }

                if (deltaType === "thinking_delta") {
                    const thinkingChunk = asString(delta.thinking);
                    if (!thinkingChunk) return;
                    let block = blocks.get(eventIndex);
                    if (!block || block.kind !== "reasoning") {
                        const itemId = randomUUID();
                        block = {
                            kind: "reasoning",
                            itemId,
                            turnId,
                            createdAt: now,
                            text: "",
                            messageId: currentMessageIdByScope.get(scopeKey) ?? null,
                        };
                        blocks.set(eventIndex, block);
                        emitEvent({
                            type: "item.upsert",
                            item: {
                                id: itemId,
                                turnId,
                                createdAt: now,
                                kind: "reasoning",
                                text: "",
                                streaming: true,
                            },
                        });
                    }
                    block.text += thinkingChunk;
                    emitEvent({
                        type: "item.delta",
                        turnId: block.turnId,
                        itemId: block.itemId,
                        field: "text",
                        delta: thinkingChunk,
                    });
                    return;
                }

                if (deltaType === "input_json_delta") {
                    const partialJson = asString(delta.partial_json);
                    const block = blocks.get(eventIndex);
                    if (partialJson && block?.kind === "tool_use") {
                        block.partialInputJson += partialJson;
                    }
                }
                return;
            }

            if (eventType === "content_block_stop") {
                if (eventIndex === undefined) return;
                const block = blocks.get(eventIndex);
                if (!block) return;
                blocks.delete(eventIndex);

                if (block.kind === "assistant_message" || block.kind === "reasoning") {
                    closeTextBlock(scopeKey, block);
                    return;
                }

                if (block.kind === "tool_use") {
                    if (asksOwner(block.toolName)) {
                        return;
                    }
                    let parsedInput: Record<string, unknown> = {};
                    if (block.partialInputJson.trim().length > 0) {
                        try {
                            const parsed: unknown = JSON.parse(block.partialInputJson);
                            if (isRecord(parsed)) parsedInput = parsed;
                        } catch {
                            // Complete tool input will arrive on the assistant message.
                        }
                    }
                    if (block.toolName === "Grep") {
                        grepOptionsByToolUseId.set(block.itemId, {
                            lineNumbers: parsedInput["-n"] !== false,
                            hasContext: grepInputHasContext(parsedInput),
                        });
                    }
                    const item = buildToolItem(
                        block.itemId,
                        block.turnId,
                        block.toolName,
                        parsedInput,
                        "running",
                        block.createdAt,
                    );
                    toolItemsById.set(block.itemId, item);
                    toolParentById.set(block.itemId, msg.parent_tool_use_id);
                    emitEvent({ type: "item.upsert", item });
                }
                return;
            }

            if (eventType === "message_delta") {
                if (scopeKey === "root") {
                    const phase = phaseForStopReason(
                        isRecord(rawEvent.delta) ? rawEvent.delta.stop_reason : undefined,
                        rootMessageAsksOwner,
                    );
                    if (phase) markRootMessage(phase);
                    const usage = extractPartialUsage(rawEvent.usage);
                    if (usage) {
                        currentMessageUsage = { ...currentMessageUsage, ...usage };
                        emitLiveCumulativeUsage();
                    }
                }
                return;
            }

            if (eventType === "message_stop") {
                finalizeOpenTextBlocks(scopeKey);
            }
        };

        const handleAssistantMessage = (msg: SDKAssistantMessage) => {
            const turnId = resolveTurnIdForMessage(msg.parent_tool_use_id, extractPromptUuids(msg));
            const now = new Date().toISOString();
            const message: unknown = msg.message;
            const messageId = isRecord(message) ? asString(message.id) : undefined;
            const content =
                isRecord(message) && Array.isArray(message.content) ? message.content : [];
            const messagePhase =
                isRecord(message) && msg.parent_tool_use_id === null
                    ? phaseForStopReason(
                          message.stop_reason,
                          content.some(
                              (block) =>
                                  isRecord(block) &&
                                  block.type === "tool_use" &&
                                  asksOwner(asString(block.name)),
                          ),
                      )
                    : undefined;

            for (const block of content) {
                if (!isRecord(block)) continue;
                const blockType = asString(block.type);

                if (blockType === "text" || blockType === "thinking") {
                    const kind = blockType === "text" ? "assistant_message" : "reasoning";
                    const text =
                        blockType === "text"
                            ? (asString(block.text) ?? "")
                            : (asString(block.thinking) ?? "");
                    const streamedList = messageId
                        ? streamedTextByMessageId.get(messageId)
                        : undefined;
                    const matched = streamedList?.find(
                        (entry) => !entry.reconciled && entry.kind === kind,
                    );
                    if (matched) {
                        matched.reconciled = true;
                        const phase =
                            kind === "assistant_message"
                                ? (matched.phase ?? messagePhase)
                                : undefined;
                        if (matched.text !== text || matched.phase !== phase) {
                            matched.text = text;
                            matched.phase = phase;
                            emitStreamedText(matched);
                        }
                        continue;
                    }
                    const openBlock = messageId
                        ? findOpenTextBlock(msg.parent_tool_use_id ?? "root", messageId, kind)
                        : undefined;
                    if (openBlock) {
                        // Deltas keep streaming into the open item; its close emits this text.
                        openBlock.assistantText = text;
                        if (kind === "assistant_message") openBlock.phase ??= messagePhase;
                        continue;
                    }
                    if (text.length === 0) continue;
                    emitStreamedText({
                        scopeKey: msg.parent_tool_use_id ?? "root",
                        kind,
                        itemId: randomUUID(),
                        turnId,
                        text,
                        createdAt: now,
                        reconciled: true,
                        phase: kind === "assistant_message" ? messagePhase : undefined,
                    });
                    continue;
                }

                if (blockType === "tool_use") {
                    const toolUseId = asString(block.id) ?? randomUUID();
                    const toolName = asString(block.name) ?? "tool";
                    const input = isRecord(block.input) ? block.input : {};

                    if (toolName === "AskUserQuestion") {
                        continue;
                    }
                    if (toolName === "ExitPlanMode") {
                        if (!planItemsByToolUseId.has(toolUseId)) {
                            const planMarkdown = asString(input.plan) ?? "";
                            if (planMarkdown.length > 0) {
                                const planItem: SdkProposedPlanItem = {
                                    id: `plan:${toolUseId}`,
                                    turnId,
                                    createdAt: now,
                                    kind: "proposed_plan",
                                    markdown: planMarkdown,
                                    streaming: false,
                                    status: "proposed",
                                };
                                planItemsByToolUseId.set(toolUseId, planItem);
                                emitEvent({ type: "item.upsert", item: planItem });
                            }
                        }
                        continue;
                    }

                    if (toolName === "Grep") {
                        grepOptionsByToolUseId.set(toolUseId, {
                            lineNumbers: input["-n"] !== false,
                            hasContext: grepInputHasContext(input),
                        });
                    }
                    const existing = toolItemsById.get(toolUseId);
                    // Completed non-background tool items are compacted in memory after
                    // tool_result; a late reconciling assistant message must not overwrite
                    // the live UI or transcript with the compacted stub.
                    if (
                        existing &&
                        existing.kind !== "proposed_plan" &&
                        existing.kind !== "secret_request" &&
                        "status" in existing &&
                        existing.status !== "running" &&
                        !backgroundToolUseIds.has(toolUseId)
                    ) {
                        continue;
                    }
                    const createdAt = existing?.createdAt ?? now;
                    const preservedStatus: SdkItemStatus =
                        existing &&
                        existing.kind !== "proposed_plan" &&
                        existing.kind !== "secret_request" &&
                        "status" in existing
                            ? existing.status
                            : "running";
                    let nextItem = buildToolItem(
                        toolUseId,
                        turnId,
                        toolName,
                        input,
                        preservedStatus,
                        createdAt,
                    );
                    if (existing && existing.kind === nextItem.kind) {
                        if (
                            existing.kind === "command_execution" &&
                            nextItem.kind === "command_execution"
                        ) {
                            nextItem = {
                                ...nextItem,
                                output: existing.output,
                                ...(existing.exitCode !== undefined
                                    ? { exitCode: existing.exitCode }
                                    : {}),
                            };
                        } else if (existing.kind === "file_read" && nextItem.kind === "file_read") {
                            nextItem = {
                                ...nextItem,
                                ...(existing.content !== undefined
                                    ? { content: existing.content }
                                    : {}),
                            };
                        } else if (
                            existing.kind === "file_search" &&
                            nextItem.kind === "file_search"
                        ) {
                            nextItem = {
                                ...nextItem,
                                ...(existing.matches !== undefined
                                    ? { matches: existing.matches }
                                    : {}),
                                ...(existing.totalMatches !== undefined
                                    ? { totalMatches: existing.totalMatches }
                                    : {}),
                            };
                        } else if (existing.kind === "tool_call" && nextItem.kind === "tool_call") {
                            nextItem = {
                                ...nextItem,
                                ...(existing.output !== undefined
                                    ? { output: existing.output }
                                    : {}),
                                ...(existing.htmlRender ? { htmlRender: existing.htmlRender } : {}),
                                ...(existing.outputImages !== undefined
                                    ? { outputImages: existing.outputImages }
                                    : {}),
                            };
                        }
                    }
                    toolItemsById.set(toolUseId, nextItem);
                    toolParentById.set(toolUseId, msg.parent_tool_use_id);
                    emitEvent({ type: "item.upsert", item: nextItem });
                }
            }

            if (msg.error) {
                emitEvent({
                    type: "item.upsert",
                    item: {
                        id: randomUUID(),
                        turnId,
                        createdAt: now,
                        kind: "error",
                        message: `Claude API error: ${msg.error}`,
                        code: msg.error,
                    },
                });
            }
        };

        const handleUserToolResults = (msg: SDKUserMessage) => {
            const rawMessage: unknown = msg.message;
            const content =
                isRecord(rawMessage) && Array.isArray(rawMessage.content)
                    ? rawMessage.content
                    : null;
            if (!content) return;

            for (const block of content) {
                if (!isRecord(block) || block.type !== "tool_result") continue;
                const toolUseId = asString(block.tool_use_id);
                if (!toolUseId) continue;
                blockingToolUseIds.delete(toolUseId);

                const existing = toolItemsById.get(toolUseId);
                if (!existing) continue;

                const isError = Boolean(block.is_error);
                const status: SdkItemStatus = isError ? "failed" : "completed";
                const outputText = extractToolResultText(block.content);

                let updated: SdkTurnItem = existing;
                if (existing.kind === "command_execution") {
                    const backgroundTaskId =
                        !isError && isRecord(msg.tool_use_result)
                            ? asString(msg.tool_use_result.backgroundTaskId)
                            : undefined;
                    const endsWithFinalResponse =
                        isRecord(msg.tool_use_result) &&
                        msg.tool_use_result.backgroundEndsWithFinalResponse === true;
                    const bash = extractBashResult(outputText, msg.tool_use_result, isError);
                    if (backgroundTaskId) {
                        hasPendingBackgroundWork = true;
                        backgroundToolUseIds.add(toolUseId);
                        backgroundTaskToToolUseId.set(backgroundTaskId, toolUseId);
                        if (endsWithFinalResponse) {
                            const ownerKey = msg.parent_tool_use_id ?? "__turn__";
                            const set =
                                subagentBackgroundCommands.get(ownerKey) ?? new Set<string>();
                            set.add(toolUseId);
                            subagentBackgroundCommands.set(ownerKey, set);
                        }
                        updated = {
                            ...existing,
                            status: "running",
                            output: bash.output,
                            exitCode: null,
                        };
                    } else {
                        updated = {
                            ...existing,
                            status,
                            output: bash.output,
                            exitCode: bash.exitCode,
                        };
                    }
                } else if (existing.kind === "file_change") {
                    updated = reconcileFileChangeResult(existing, msg.tool_use_result, status);
                } else if (existing.kind === "file_read") {
                    updated = {
                        ...existing,
                        status,
                        content: outputText,
                    };
                } else if (existing.kind === "file_search") {
                    const grepOpts = grepOptionsByToolUseId.get(toolUseId);
                    grepOptionsByToolUseId.delete(toolUseId);
                    const parsed = parseSearchMatches(
                        outputText,
                        msg.tool_use_result,
                        grepOpts?.lineNumbers ?? true,
                        grepOpts?.hasContext ?? false,
                    );
                    updated = {
                        ...existing,
                        status,
                        matches: parsed.matches,
                        totalMatches: parsed.totalMatches,
                    };
                } else if (existing.kind === "tool_call") {
                    const structuredResult = isRecord(msg.tool_use_result)
                        ? msg.tool_use_result
                        : null;
                    const resultStatus = structuredResult
                        ? asString(structuredResult.status)
                        : undefined;
                    const isAsyncLaunched =
                        !isError &&
                        (resultStatus === "async_launched" ||
                            resultStatus === "remote_launched" ||
                            structuredResult?.isAsync === true);
                    const previewId =
                        !isError &&
                        !isAsyncLaunched &&
                        structuredResult?.isError !== true &&
                        isHtmlPreviewToolName(existing.toolName)
                            ? asString(readToolMetadata(outputText)?.previewId)
                            : undefined;
                    const merged = appendToolOutputImages(
                        ctx.media,
                        existing.id,
                        existing.outputImages,
                        toolImageBlocksSeen.get(toolUseId) ?? 0,
                        block.content,
                        previewId,
                    );
                    if (merged.blocksSeen > 0)
                        toolImageBlocksSeen.set(toolUseId, merged.blocksSeen);
                    const imageFields =
                        merged.images.length > 0 ? { outputImages: merged.images } : {};
                    const asyncTaskId = structuredResult
                        ? (asString(structuredResult.agentId) ??
                          asString(structuredResult.taskId) ??
                          asString(structuredResult.backgroundTaskId))
                        : undefined;
                    if (isAsyncLaunched) {
                        hasPendingBackgroundWork = true;
                        backgroundToolUseIds.add(toolUseId);
                        if (asyncTaskId) {
                            backgroundTaskToToolUseId.set(asyncTaskId, toolUseId);
                        }
                        updated = {
                            ...existing,
                            status: "running",
                            output: outputText,
                            ...imageFields,
                            htmlRender: resolveToolHtmlRender(ctx.htmlRenders.take, {
                                toolName: existing.toolName,
                                status: isAsyncLaunched ? "running" : status,
                                isError,
                                input: existing.inputJson
                                    ? JSON.parse(existing.inputJson)
                                    : undefined,
                                output: outputText,
                                previous: existing,
                            }),
                        };
                    } else {
                        updated = {
                            ...existing,
                            status,
                            output: outputText,
                            ...imageFields,
                            htmlRender: resolveToolHtmlRender(ctx.htmlRenders.take, {
                                toolName: existing.toolName,
                                status: isAsyncLaunched ? "running" : status,
                                isError,
                                input: existing.inputJson
                                    ? JSON.parse(existing.inputJson)
                                    : undefined,
                                output: outputText,
                                previous: existing,
                            }),
                        };
                    }
                } else {
                    continue;
                }

                grepOptionsByToolUseId.delete(toolUseId);
                const isNonBackgroundComplete =
                    "status" in updated &&
                    updated.status !== "running" &&
                    !backgroundToolUseIds.has(toolUseId);
                toolItemsById.set(
                    toolUseId,
                    isNonBackgroundComplete ? compactCompletedToolItem(updated) : updated,
                );
                emitEvent({ type: "item.upsert", item: updated });

                // If a subagent finished (not merely async-launched), settle any
                // `backgroundEndsWithFinalResponse` commands it launched: Claude terminates
                // them without a completion notification, so mark them failed rather than success.
                const ownedBgCommands =
                    "status" in updated && updated.status === "running"
                        ? undefined
                        : subagentBackgroundCommands.get(toolUseId);
                if (ownedBgCommands) {
                    subagentBackgroundCommands.delete(toolUseId);
                    for (const bgToolUseId of ownedBgCommands) {
                        const bgItem = toolItemsById.get(bgToolUseId);
                        if (bgItem?.kind === "command_execution" && bgItem.status === "running") {
                            const stopNote = "Command stopped when parent task finished.";
                            const nextOutput = bgItem.output
                                ? `${bgItem.output}\n${stopNote}`
                                : stopNote;
                            const settled: SdkTurnItem = {
                                ...bgItem,
                                status: "failed",
                                output: nextOutput,
                                exitCode: null,
                            };
                            toolItemsById.set(bgToolUseId, settled);
                            emitEvent({ type: "item.upsert", item: settled });
                        }
                        for (const [taskId, mappedId] of backgroundTaskToToolUseId) {
                            if (mappedId === bgToolUseId) {
                                backgroundTaskToToolUseId.delete(taskId);
                            }
                        }
                    }
                }
            }
        };

        const handleResultMessage = (msg: SDKResultMessage) => {
            if (!started) {
                if (
                    msg.subtype !== "success" &&
                    Array.isArray(msg.errors) &&
                    msg.errors.length > 0
                ) {
                    startupFailureMessage = msg.errors.join("\n");
                } else if (msg.is_error && msg.subtype === "success" && msg.result) {
                    startupFailureMessage = msg.result;
                }
                return;
            }

            const resultUuids = extractPromptUuids(msg);
            const hasQueuedTurns =
                typeof msg.queued_turn_count === "number" && msg.queued_turn_count > 0;
            if (resultUuids.length > 0) {
                producerEchoesPromptUuid = true;
            } else if (activePromptUuid !== null && !producerEchoesPromptUuid && !hasQueuedTurns) {
                producerIsLegacyNoUuid = true;
            }

            const matchesActivePrompt = (() => {
                if (activePromptUuid === null) return true;
                if (resultUuids.length > 0) {
                    return (
                        resultUuids.includes(activePromptUuid) ||
                        resultUuids.some((u) => activeSteerUuids.has(u as UUID))
                    );
                }
                if (hasQueuedTurns) {
                    return false;
                }
                if (currentTurnMatchedActivePrompt) {
                    return true;
                }
                if (producerEchoesPromptUuid) {
                    return (
                        msg.is_error || (msg.subtype === "success" && Boolean(msg.local_command))
                    );
                }
                return true;
            })();

            finalizeOpenTextBlocks("root");
            const resolvedTurnIdForBuffer = matchesActivePrompt
                ? (activeTurnId ?? ensureActiveTurn())
                : getOrCreateBackgroundTurnId(resultUuids[0]);
            flushAmbiguousTurnBuffer(resolvedTurnIdForBuffer);
            if (!matchesActivePrompt && liveUnstampedTurnItems.size > 0) {
                reattributeLiveUnstampedItems(resolvedTurnIdForBuffer);
            }
            activeBlocksByScope.delete("root");
            currentMessageIdByScope.delete("root");
            for (const [scopeKey] of [...activeBlocksByScope.entries()]) {
                if (!isBackgroundTool(scopeKey)) {
                    finalizeOpenTextBlocks(scopeKey);
                    activeBlocksByScope.delete(scopeKey);
                    currentMessageIdByScope.delete(scopeKey);
                }
            }
            for (const [messageId, entries] of [...streamedTextByMessageId.entries()]) {
                if (
                    entries.every(
                        (entry) => entry.scopeKey === "root" || !isBackgroundTool(entry.scopeKey),
                    )
                ) {
                    streamedTextByMessageId.delete(messageId);
                }
            }

            const turnUsage = extractTurnUsageFromResult(msg, lastKnownSessionCostUsd);
            const contextWindowTokens = contextWindowOfModel(msg, rootModel);
            if (contextWindowTokens !== undefined) {
                contextUsage = { ...contextUsage, contextWindowTokens };
            }
            const resultUsage = extractSessionUsageFromResult(msg);
            const sessionUsage = resultUsage ? { ...resultUsage, ...contextUsage } : undefined;
            const cumulativeCost = asNumber(msg.total_cost_usd);
            if (cumulativeCost !== undefined) {
                lastKnownSessionCostUsd = cumulativeCost;
            }
            turnCompletedMessageUsage = {
                inputTokens: 0,
                outputTokens: 0,
                cacheReadTokens: 0,
                cacheWriteTokens: 0,
            };
            currentMessageUsage = null;
            if (sessionUsage) {
                cumulativeSessionUsage = sessionUsage;
            }
            resetPerClaudeTurnTracking();

            if (!matchesActivePrompt) {
                // Background/meta turn finished while our user prompt is still pending
                // in Claude's queue: update session totals only and keep activeTurnId open.
                if (sessionUsage) {
                    callbacks.onEvent({ type: "session.usage", usage: sessionUsage });
                }
                return;
            }

            // Clear steer UUIDs confirmed by this result. Because older Claude CLIs echo only
            // the last consumed `user_message_uuid` (not `user_message_uuids`), matching steer
            // index `k` confirms all earlier steers `0..k` too. If unconsumed steers remain
            // (`hasQueuedTurns || resultUuids.length > 0`), keep the foreground turn open and
            // accumulate this intermediate result's per-turn usage until the displayed turn settles.
            const orderedSteers = [...activeSteerUuids];
            let lastMatchedSteerIdx = -1;
            for (let i = 0; i < orderedSteers.length; i += 1) {
                if (resultUuids.includes(orderedSteers[i])) {
                    lastMatchedSteerIdx = i;
                }
            }
            if (lastMatchedSteerIdx >= 0) {
                for (let i = 0; i <= lastMatchedSteerIdx; i += 1) {
                    activeSteerUuids.delete(orderedSteers[i]);
                    markSteerRead(orderedSteers[i]);
                }
            }
            if ((hasQueuedTurns || resultUuids.length > 0) && activeSteerUuids.size > 0) {
                accumulatedForegroundTurnUsage =
                    mergeTurnUsage(accumulatedForegroundTurnUsage, turnUsage) ??
                    accumulatedForegroundTurnUsage;
                if (activePromptUuid !== null && resultUuids.includes(activePromptUuid)) {
                    const nextSteerUuid = activeSteerUuids.values().next().value;
                    if (nextSteerUuid) {
                        activePromptUuid = nextSteerUuid;
                    }
                }
                if (sessionUsage) {
                    callbacks.onEvent({ type: "session.usage", usage: sessionUsage });
                }
                heldResult = msg;
                return;
            }

            settleForegroundTurn(msg, turnUsage, sessionUsage);
        };

        const settleForegroundTurn = (
            msg: SDKResultMessage,
            turnUsage: SdkUsageTotals | undefined,
            sessionUsage: SdkUsageTotals | undefined,
        ): void => {
            // Settle only foreground-turn-owned backgroundEndsWithFinalResponse commands.
            // Subagent-owned commands remain pending until their owning tool_result or
            // task_notification finishes so long-lived background agents keep real outcomes.
            const turnOwnedBgCommands = subagentBackgroundCommands.get("__turn__");
            if (turnOwnedBgCommands) {
                subagentBackgroundCommands.delete("__turn__");
                for (const bgToolUseId of turnOwnedBgCommands) {
                    const bgItem = toolItemsById.get(bgToolUseId);
                    if (bgItem?.kind === "command_execution" && bgItem.status === "running") {
                        const stopNote = "Command stopped when turn finished.";
                        const nextOutput = bgItem.output
                            ? `${bgItem.output}\n${stopNote}`
                            : stopNote;
                        const settled: SdkTurnItem = {
                            ...bgItem,
                            status: "failed",
                            output: nextOutput,
                            exitCode: null,
                        };
                        toolItemsById.set(bgToolUseId, settled);
                        callbacks.onEvent({ type: "item.upsert", item: settled });
                    }
                }
            }

            const explicitAbortReason =
                msg.terminal_reason === "aborted_streaming" ||
                msg.terminal_reason === "aborted_tools";
            const explicitNonAbortReason =
                typeof msg.terminal_reason === "string" &&
                msg.terminal_reason.length > 0 &&
                !explicitAbortReason;
            const targetedInterrupt =
                interruptedTurnId !== null && interruptedTurnId === activeTurnId;
            const isSuccess = msg.subtype === "success" && !msg.is_error;
            const aborted =
                explicitAbortReason ||
                (forceInterrupted && !isSuccess) ||
                (targetedInterrupt && msg.is_error && !explicitNonAbortReason);
            const status = aborted ? "interrupted" : isSuccess ? "completed" : "failed";

            let errorMessage: string | undefined;
            if (status === "failed") {
                if (
                    msg.subtype !== "success" &&
                    Array.isArray(msg.errors) &&
                    msg.errors.length > 0
                ) {
                    errorMessage = msg.errors.join("\n");
                } else if (msg.subtype === "success" && msg.result) {
                    errorMessage = msg.result;
                } else {
                    errorMessage = `Turn ended with ${msg.subtype}`;
                }
            }

            const turnId = activeTurnId;
            if (turnId !== null) {
                lastCompletedTurnId = turnId;
            }
            activeTurnId = null;
            activePromptUuid = null;
            activeSteerUuids.clear();
            unreadSteers.clear();
            heldResult = null;
            blockingToolUseIds.clear();
            interruptedTurnId = null;

            if (turnId !== null && status !== "completed") {
                const note =
                    status === "interrupted"
                        ? "Interrupted before tool completed."
                        : "Stopped when turn failed.";
                for (const [toolUseId, item] of toolItemsById) {
                    if (item.turnId !== turnId) continue;
                    if (!("status" in item) || item.status !== "running") continue;
                    if (isBackgroundTool(toolUseId)) continue;
                    let settled: SdkTurnItem;
                    if (item.kind === "command_execution") {
                        const nextOutput = item.output ? `${item.output}\n${note}` : note;
                        settled = {
                            ...item,
                            status: "failed",
                            output: nextOutput,
                            exitCode: null,
                        };
                    } else if (item.kind === "tool_call") {
                        const nextOutput = item.output ? `${item.output}\n${note}` : note;
                        settled = { ...item, status: "failed", output: nextOutput };
                    } else {
                        settled = { ...item, status: "failed" };
                    }
                    toolItemsById.set(toolUseId, settled);
                    callbacks.onEvent({ type: "item.upsert", item: settled });
                }
            }

            const finalTurnUsage = mergeTurnUsage(accumulatedForegroundTurnUsage, turnUsage);
            accumulatedForegroundTurnUsage = null;
            if (turnId !== null) {
                callbacks.onEvent({
                    type: "turn.completed",
                    turnId,
                    status,
                    finishedAt: new Date().toISOString(),
                    ...(finalTurnUsage ? { usage: finalTurnUsage } : {}),
                    ...(errorMessage ? { error: errorMessage } : {}),
                });
                recordTurnSettled(turnId, status);
            }

            // Emit cumulative session totals AFTER turn.completed so SdkSessionManager
            // preserves per-turn usage on the turn summary and cumulative totals on session.usage.
            if (sessionUsage) {
                callbacks.onEvent({ type: "session.usage", usage: sessionUsage });
            }

            if (!closed && !closing) {
                dispatchNextPendingPrompt();
            }
        };

        const handleSdkMessage = (msg: SDKMessage) => {
            // The SDK passes this frame on but has no type for it.
            const frame: unknown = msg;
            if (isRecord(frame) && frame.type === "command_lifecycle") {
                const uuid = asString(frame.command_uuid);
                const state = asString(frame.state);
                if (uuid && state) handleCommandLifecycle(uuid, state);
                return;
            }

            if (msg.type === "conversation_reset") {
                const nextConversationId =
                    (typeof msg.new_conversation_id === "string" &&
                    msg.new_conversation_id.length > 0
                        ? msg.new_conversation_id
                        : undefined) ??
                    (typeof msg.session_id === "string" && msg.session_id.length > 0
                        ? msg.session_id
                        : undefined);
                if (nextConversationId && nextConversationId !== nativeSessionId) {
                    nativeSessionId = nextConversationId;
                    if (started) {
                        callbacks.onNativeSessionId(nextConversationId);
                    }
                }
                emitContextUsage({ contextTokens: 0 });
                if (!started) return;

                const resetLabels: Record<string, string> = {
                    clear: "Conversation cleared. Claude started a fresh context.",
                    plan_mode_exit:
                        "Context cleared after exiting plan mode. Claude started a fresh context.",
                    fresh_session: "Fresh session started. Claude started a fresh context.",
                    onboarding: "Session reset. Claude started a fresh context.",
                };
                const label =
                    (msg.trigger ? resetLabels[msg.trigger] : undefined) ??
                    "Conversation reset. Claude started a fresh context.";
                const boundaryText = `---\n\n*${label}*\n\n---`;
                const createdAt = asString(msg.timestamp) ?? new Date().toISOString();
                const itemId =
                    msg.uuid || `conversation-reset:${nextConversationId ?? randomUUID()}`;

                if (activeTurnId !== null) {
                    const turnId = resolveTurnIdForMessage(null, extractPromptUuids(msg));
                    emitEvent({
                        type: "item.upsert",
                        item: {
                            id: itemId,
                            turnId,
                            createdAt,
                            kind: "assistant_message",
                            text: boundaryText,
                            streaming: false,
                        },
                    });
                } else {
                    const resetTurnId = randomUUID();
                    callbacks.onEvent({
                        type: "turn.started",
                        turnId: resetTurnId,
                        startedAt: createdAt,
                    });
                    callbacks.onEvent({
                        type: "item.upsert",
                        item: {
                            id: itemId,
                            turnId: resetTurnId,
                            createdAt,
                            kind: "assistant_message",
                            text: boundaryText,
                            streaming: false,
                        },
                    });
                    callbacks.onEvent({
                        type: "turn.completed",
                        turnId: resetTurnId,
                        status: "completed",
                        finishedAt: createdAt,
                    });
                }
                return;
            }

            if (
                "session_id" in msg &&
                typeof msg.session_id === "string" &&
                msg.session_id.length > 0 &&
                msg.session_id !== nativeSessionId
            ) {
                nativeSessionId = msg.session_id;
                if (started) {
                    callbacks.onNativeSessionId(msg.session_id);
                }
            }

            if (msg.type === "system" && msg.subtype === "init") {
                // Every turn starts with one, and after an update this process is still the old one.
                if (!cliVersionTold && msg.claude_code_version) {
                    cliVersionTold = true;
                    onCliVersion(msg.claude_code_version);
                }
                if (msg.model) currentConfig.model = msg.model;
                if (msg.permissionMode) currentConfig.permissionMode = msg.permissionMode;
                if (started) {
                    callbacks.onEvent({
                        type: "session.config",
                        config: snapshotConfig(),
                    });
                }
                return;
            }

            if (msg.type === "system" && msg.subtype === "background_tasks_changed") {
                // A frame can still be buffered when the process, and its tasks, are gone.
                if (processExitNotified) return;
                // Always the full set, so it replaces what was known.
                const tasks = msg.tasks.filter((task) => !task.ambient);
                const commands = tasks.filter((task) => task.task_type === "local_bash").length;
                backgroundWork = { commands, other: tasks.length - commands };
                if (started)
                    callbacks.onEvent({ type: "session.background", work: backgroundWork });
                return;
            }

            if (msg.type === "system" && msg.subtype === "commands_changed") {
                if (Array.isArray(msg.commands)) agentCommands = parseClaudeCommands(msg.commands);
                return;
            }

            if (msg.type === "system" && msg.subtype === "compact_boundary") {
                // No model call follows a manual /compact; without a count, hide the old size.
                emitContextUsage({ contextTokens: msg.compact_metadata.post_tokens ?? 0 });
                return;
            }

            if (msg.type === "system" && msg.subtype === "status") {
                if (msg.permissionMode && msg.permissionMode !== currentConfig.permissionMode) {
                    currentConfig.permissionMode = msg.permissionMode;
                    if (started) {
                        callbacks.onEvent({
                            type: "session.config",
                            config: snapshotConfig(),
                        });
                    }
                }
                return;
            }

            if (msg.type === "system" && msg.subtype === "local_command_output") {
                if (!started) return;
                const text = asString(msg.content) ?? "";
                if (text.trim().length === 0) return;
                const turnId = resolveTurnIdForMessage(null);
                emitEvent({
                    type: "item.upsert",
                    item: {
                        id: msg.uuid || randomUUID(),
                        turnId,
                        createdAt: new Date().toISOString(),
                        kind: "assistant_message",
                        text,
                        streaming: false,
                    },
                });
                return;
            }

            if (msg.type === "system" && msg.subtype === "task_started") {
                const toolUseId = msg.tool_use_id;
                // What a subagent runs holds up only that subagent.
                const isNested =
                    msg.parent_task_id !== undefined ||
                    (toolUseId !== undefined && Boolean(toolParentById.get(toolUseId)));
                if (toolUseId && msg.is_backgrounded === false && !isNested) {
                    blockingToolUseIds.add(toolUseId);
                    moveBlockingWork();
                }
                return;
            }

            if (msg.type === "system" && msg.subtype === "task_notification") {
                hasPendingBackgroundWork = true;
                const toolUseId = backgroundTaskToToolUseId.get(msg.task_id) ?? msg.tool_use_id;
                if (toolUseId) blockingToolUseIds.delete(toolUseId);
                backgroundTaskToToolUseId.delete(msg.task_id);
                const existing = toolUseId ? toolItemsById.get(toolUseId) : undefined;
                const isCompleted = msg.status === "completed";
                let exitCode: number | null = isCompleted ? 0 : msg.status === "stopped" ? null : 1;
                if (!isCompleted && msg.summary) {
                    const match = /exit code\s+(-?\d+)/i.exec(msg.summary);
                    if (match) {
                        const parsed = Number(match[1]);
                        if (Number.isFinite(parsed)) exitCode = parsed;
                    }
                }
                const fileOutput = readTaskNotificationOutputFile(msg.output_file);
                if (existing?.kind === "command_execution" && toolUseId) {
                    const outputParts: string[] = [];
                    if (existing.output) outputParts.push(existing.output);
                    if (fileOutput && !existing.output.includes(fileOutput)) {
                        outputParts.push(fileOutput);
                    }
                    if (
                        msg.summary &&
                        !existing.output.includes(msg.summary) &&
                        !(fileOutput && fileOutput.includes(msg.summary))
                    ) {
                        outputParts.push(msg.summary);
                    }
                    const nextOutput = outputParts.join("\n");
                    const updated: SdkTurnItem = {
                        ...existing,
                        status: isCompleted ? "completed" : "failed",
                        output: nextOutput,
                        exitCode,
                    };
                    toolItemsById.set(toolUseId, updated);
                    emitEvent({ type: "item.upsert", item: updated });
                } else if (existing?.kind === "tool_call" && toolUseId) {
                    const priorOutput = existing.output ?? "";
                    const outputParts: string[] = [];
                    if (priorOutput) outputParts.push(priorOutput);
                    if (fileOutput && !priorOutput.includes(fileOutput)) {
                        outputParts.push(fileOutput);
                    }
                    if (
                        msg.summary &&
                        !priorOutput.includes(msg.summary) &&
                        !(fileOutput && fileOutput.includes(msg.summary))
                    ) {
                        outputParts.push(msg.summary);
                    }
                    const updated: SdkTurnItem = {
                        ...existing,
                        status: isCompleted ? "completed" : "failed",
                        output: outputParts.join("\n"),
                    };
                    toolItemsById.set(toolUseId, updated);
                    emitEvent({ type: "item.upsert", item: updated });

                    const ownedBgCommands = subagentBackgroundCommands.get(toolUseId);
                    if (ownedBgCommands) {
                        subagentBackgroundCommands.delete(toolUseId);
                        for (const bgToolUseId of ownedBgCommands) {
                            const bgItem = toolItemsById.get(bgToolUseId);
                            if (
                                bgItem?.kind === "command_execution" &&
                                bgItem.status === "running"
                            ) {
                                const stopNote = "Command stopped when parent task finished.";
                                const nextOutput = bgItem.output
                                    ? `${bgItem.output}\n${stopNote}`
                                    : stopNote;
                                const settled: SdkTurnItem = {
                                    ...bgItem,
                                    status: "failed",
                                    output: nextOutput,
                                    exitCode: null,
                                };
                                toolItemsById.set(bgToolUseId, settled);
                                emitEvent({ type: "item.upsert", item: settled });
                            }
                            for (const [taskId, mappedId] of backgroundTaskToToolUseId) {
                                if (mappedId === bgToolUseId) {
                                    backgroundTaskToToolUseId.delete(taskId);
                                }
                            }
                        }
                    }
                } else if (
                    !existing &&
                    toolUseId &&
                    (!msg.task_type ||
                        msg.task_type === "local_bash" ||
                        msg.task_type === "local_agent" ||
                        msg.task_type === "local_workflow")
                ) {
                    // Reconcile a background shell command started before resume (whose
                    // full command_execution record lives in SdkSessionManager's hydrated state).
                    const outputParts: string[] = [];
                    if (fileOutput) outputParts.push(fileOutput);
                    if (msg.summary && !(fileOutput && fileOutput.includes(msg.summary))) {
                        outputParts.push(msg.summary);
                    }
                    const reconciled: SdkTurnItem = {
                        id: toolUseId,
                        turnId: activeTurnId ?? "resumed",
                        createdAt: new Date().toISOString(),
                        kind: "command_execution",
                        command: "",
                        status: isCompleted ? "completed" : "failed",
                        output: outputParts.join("\n"),
                        exitCode,
                    };
                    toolItemsById.set(toolUseId, reconciled);
                    callbacks.onEvent({ type: "item.upsert", item: reconciled });
                }
                return;
            }

            if (msg.type === "stream_event") {
                handleStreamEvent(msg);
                return;
            }

            if (msg.type === "assistant") {
                handleAssistantMessage(msg);
                return;
            }

            if (msg.type === "user") {
                handleUserToolResults(msg);
                return;
            }

            if (msg.type === "result") {
                handleResultMessage(msg);
            }
        };

        let rejectEarlyStartupExit: (err: Error) => void = () => {};
        const earlyStartupExitPromise = new Promise<never>((_resolve, reject) => {
            rejectEarlyStartupExit = reject;
        });
        void earlyStartupExitPromise.catch(() => undefined);

        const settleUnfinishedItemsAndTurn = (
            note: string,
            turnStatus: "interrupted" | "completed" | "failed",
            turnError?: string,
        ) => {
            if (!started) return;
            finalizeOpenTextBlocks();
            flushAmbiguousTurnBuffer(
                currentTurnMismatchPrompt
                    ? getOrCreateBackgroundTurnId()
                    : (activeTurnId ?? getOrCreateBackgroundTurnId()),
            );
            for (const [toolUseId, item] of toolItemsById) {
                if (!("status" in item) || item.status !== "running") continue;
                let settled: SdkTurnItem;
                if (item.kind === "command_execution") {
                    const nextOutput = item.output ? `${item.output}\n${note}` : note;
                    settled = { ...item, status: "failed", output: nextOutput, exitCode: null };
                } else if (item.kind === "tool_call") {
                    const nextOutput = item.output ? `${item.output}\n${note}` : note;
                    settled = { ...item, status: "failed", output: nextOutput };
                } else {
                    settled = { ...item, status: "failed" };
                }
                toolItemsById.set(toolUseId, settled);
                callbacks.onEvent({ type: "item.upsert", item: settled });
            }
            subagentBackgroundCommands.clear();
            backgroundTaskToToolUseId.clear();
            if (activeTurnId !== null) {
                const turnId = activeTurnId;
                const partialUsage = accumulatedForegroundTurnUsage;
                activeTurnId = null;
                activePromptUuid = null;
                activeSteerUuids.clear();
                unreadSteers.clear();
                heldResult = null;
                blockingToolUseIds.clear();
                accumulatedForegroundTurnUsage = null;
                callbacks.onEvent({
                    type: "turn.completed",
                    turnId,
                    status: turnStatus,
                    finishedAt: new Date().toISOString(),
                    ...(partialUsage ? { usage: partialUsage } : {}),
                    ...(turnError ? { error: turnError } : {}),
                });
                recordTurnSettled(turnId, turnStatus);
            }
        };

        const consumeLoop = (async () => {
            try {
                for await (const msg of queryRuntime) {
                    // Ignore incoming frames during teardown without breaking out of
                    // iteration: `break` calls `queryRuntime.return()` and closes stdin
                    // before process-tree discovery has captured descendants.
                    if (closing) continue;
                    handleSdkMessage(msg);
                }
                if (!started && !closing) {
                    const reason =
                        startupFailureMessage ||
                        stderrTail.trim() ||
                        "Claude CLI exited before completing initialization";
                    rejectEarlyStartupExit(new Error(reason));
                    return;
                }
                if (!closing) {
                    pendingPrompts.length = 0;
                    const wasInterrupted =
                        forceInterrupted ||
                        (activeTurnId !== null && interruptedTurnId === activeTurnId);
                    settleUnfinishedItemsAndTurn(
                        wasInterrupted
                            ? "Interrupted when session stopped."
                            : "Command stopped when session ended.",
                        wasInterrupted ? "interrupted" : "completed",
                    );
                    closed = true;
                    notifyProcessExit();
                    cancelAllPendingRequests("Claude session ended");
                    promptQueue.close();
                    if (!(await waitForConfirmedTreeTeardown())) {
                        deferredExit = { exitCode: childExitCode ?? 0 };
                        publishDeferredExitIfConfirmed();
                        return;
                    }
                    notifyExit(childExitCode ?? 0);
                }
            } catch (error) {
                const rawMessage = error instanceof Error ? error.message : String(error);
                const detail =
                    startupFailureMessage ||
                    (stderrTail.trim().length > 0 && !rawMessage.includes(stderrTail.trim())
                        ? `${rawMessage}\n${stderrTail.trim()}`
                        : rawMessage);
                if (!started && !closing) {
                    rejectEarlyStartupExit(new Error(detail));
                    return;
                }
                if (!closing) {
                    pendingPrompts.length = 0;
                    const wasInterrupted =
                        forceInterrupted ||
                        (activeTurnId !== null && interruptedTurnId === activeTurnId);
                    settleUnfinishedItemsAndTurn(
                        wasInterrupted
                            ? "Interrupted when session stopped."
                            : "Command stopped when session exited with error.",
                        wasInterrupted ? "interrupted" : "failed",
                        wasInterrupted ? undefined : detail,
                    );
                    closed = true;
                    notifyProcessExit();
                    cancelAllPendingRequests("Claude session exited with error");
                    promptQueue.close();
                    const errorExitCode =
                        childExitCode !== null && childExitCode !== 0 ? childExitCode : 1;
                    if (!(await waitForConfirmedTreeTeardown())) {
                        deferredExit = { exitCode: errorExitCode, error: detail };
                        publishDeferredExitIfConfirmed();
                        return;
                    }
                    notifyExit(errorExitCode, detail);
                }
            }
        })();

        // Wait for Claude CLI initialization to succeed before resolving start()
        // so failed launches or missing resume transcripts reject cleanly without
        // publishing and tearing down saved Taskflow history.
        let initTimer: ReturnType<typeof setTimeout> | undefined;
        try {
            if (ctx.signal?.aborted) {
                throw new Error("Claude SDK startup was aborted");
            }
            if (typeof queryRuntime.initializationResult === "function") {
                const timeoutMs = ctx.startTimeoutMs ?? this.initTimeoutMs;
                const initTimeoutPromise = new Promise<never>((_resolve, reject) => {
                    initTimer = setTimeout(() => {
                        reject(
                            new Error(`Claude SDK initialization timed out after ${timeoutMs}ms`),
                        );
                    }, timeoutMs);
                });
                const initResult: unknown = await Promise.race([
                    queryRuntime.initializationResult(),
                    startAbortPromise,
                    earlyStartupExitPromise,
                    initTimeoutPromise,
                ]);
                if (isRecord(initResult)) {
                    // A `commands_changed` that came first is newer than this list.
                    if (agentCommands === null && Array.isArray(initResult.commands)) {
                        agentCommands = parseClaudeCommands(initResult.commands);
                    }
                    const initMode = asString(initResult.current_permission_mode);
                    if (initMode && !currentConfig.permissionMode) {
                        currentConfig.permissionMode = initMode;
                    }
                    if (
                        typeof initResult.claude_code_version === "string" ||
                        typeof initResult.hook_on_failure_supported === "boolean" ||
                        isRecord(initResult.capabilities)
                    ) {
                        initHintsModernCli = true;
                    }
                }
            }
            if (ctx.signal?.aborted) {
                throw new Error("Claude SDK startup was aborted");
            }
        } catch (error) {
            throw await failStartup(error, { query: queryRuntime, consumed: consumeLoop });
        } finally {
            clearTimeout(initTimer);
        }

        // Remove startup-only abort listener once initialization succeeds.
        ctx.signal?.removeEventListener("abort", onStartAbort);
        started = true;

        if (
            nativeSessionId &&
            nativeSessionId !== (ctx.resumeNativeSessionId ?? ctx.initialNativeSessionId)
        ) {
            callbacks.onNativeSessionId(nativeSessionId);
        }

        const initialConfigEvent: SdkSessionConfig = snapshotConfig({
            ...(ctx.resumeNativeSessionId && !currentConfig.model ? { model: "" } : {}),
            ...(ctx.resumeNativeSessionId && !currentConfig.effort ? { effort: "" } : {}),
            ...(ctx.resumeNativeSessionId && !currentConfig.permissionMode
                ? { permissionMode: "" }
                : {}),
        });
        if (Object.keys(initialConfigEvent).length > 0) {
            callbacks.onEvent({
                type: "session.config",
                config: initialConfigEvent,
            });
        }

        let closePromise: Promise<void> | null = null;

        const handle: SdkDriverHandle = {
            managesProcessTree: true,
            imageInput: true,
            activeSteering: true,
            listCommands: async () => agentCommands ?? [],
            sendPrompt: async (text: string, images: SdkPromptImage[] = []): Promise<void> => {
                const assertCanSend = () => {
                    if (closed || forceStopping || pendingStopOps.size > 0 || treeStopConfirmed) {
                        throw new SdkDefinitivePreDeliveryError(
                            closed || treeStopConfirmed
                                ? "Claude SDK session is closed"
                                : "Claude SDK session is force-stopping",
                        );
                    }
                };
                assertCanSend();
                const entryInterruptGen = interruptGeneration;
                let preparedImageBlocks: ClaudePromptImageBlock[] | undefined;
                if (images.length > 0 && activeTurnId === null && !dispatchingPendingPrompt) {
                    try {
                        preparedImageBlocks = await readPromptImageBlocks(images);
                    } catch (err) {
                        throw new SdkDefinitivePreDeliveryError(
                            err instanceof Error ? err.message : String(err),
                            { cause: err },
                        );
                    }
                    assertCanSend();
                    if (interruptGeneration !== entryInterruptGen) {
                        throw new SdkDefinitivePreDeliveryError(
                            "Claude SDK prompt cancelled by interrupt",
                        );
                    }
                }
                const turnId = randomUUID();
                if (activeTurnId === null && !dispatchingPendingPrompt) {
                    dispatchPromptTurn(turnId, text, images, preparedImageBlocks ?? []);
                } else {
                    pendingPrompts.push({ turnId, text, images, preparedImageBlocks });
                }
            },

            steerPrompt: async (
                text: string,
                images: SdkPromptImage[] = [],
                opts?: SdkSteerOptions,
            ): Promise<void> => {
                const assertCanSteer = (): string => {
                    if (closed || forceStopping || pendingStopOps.size > 0 || treeStopConfirmed) {
                        throw new SdkDefinitivePreDeliveryError(
                            closed || treeStopConfirmed
                                ? "Claude SDK session is closed"
                                : "Claude SDK session is force-stopping",
                        );
                    }
                    const currentTurnId = activeTurnId;
                    if (currentTurnId === null) {
                        throw new SdkDefinitivePreDeliveryError("No active turn to steer");
                    }
                    if (isSdkSlashCommandPrompt(text)) {
                        throw new SdkDefinitivePreDeliveryError(
                            "Slash commands must start a new turn",
                        );
                    }
                    return currentTurnId;
                };
                const initialTurnId = assertCanSteer();
                const entryInterruptGen = interruptGeneration;
                let imageBlocks: ClaudePromptImageBlock[] = [];
                if (images.length > 0) {
                    try {
                        imageBlocks = await readPromptImageBlocks(images);
                    } catch (err) {
                        throw new SdkDefinitivePreDeliveryError(
                            err instanceof Error ? err.message : String(err),
                            { cause: err },
                        );
                    }
                }
                const targetTurnId = assertCanSteer();
                if (interruptGeneration !== entryInterruptGen || targetTurnId !== initialTurnId) {
                    throw new SdkDefinitivePreDeliveryError("No active turn to steer");
                }
                const content = buildPromptContent(text, imageBlocks);
                const steerUuid = randomUUID();
                const now = new Date().toISOString();
                activeSteerUuids.add(steerUuid);
                const item = emitPromptUserItem(
                    targetTurnId,
                    now,
                    text,
                    images,
                    reportsReads ? "waiting" : "sent",
                );
                unreadSteers.set(steerUuid, {
                    item,
                    readNow: opts?.readNow === true,
                    received: false,
                });
                promptQueue.push({
                    type: "user",
                    uuid: steerUuid,
                    priority: "next",
                    message: {
                        role: "user",
                        content,
                    },
                    parent_tool_use_id: null,
                    session_id: nativeSessionId ?? "",
                });
            },

            interrupt: async (opts?: { force?: boolean }): Promise<void> => {
                interruptGeneration += 1;
                pendingPrompts.length = 0;
                if (opts?.force) {
                    const previousForceInterrupted = forceInterrupted;
                    forceStopping = true;
                    const stopResult = await stopRecordedProcessTree();
                    if (!stopResult.ok) {
                        forceInterrupted = previousForceInterrupted;
                        forceStopping = false;
                        throw new Error(stopResult.error);
                    }
                    forceInterrupted = true;
                    closed = true;
                    forceStopping = false;
                    cancelAllPendingRequests("Session force-interrupted");
                    settleUnfinishedItemsAndTurn(
                        "Interrupted when session stopped.",
                        "interrupted",
                    );
                    promptQueue.close();
                    queryAbortController.abort();
                    try {
                        queryRuntime.close();
                    } catch {
                        // Ignore close errors when escalating to process tree kill.
                    }
                    publishDeferredExitIfConfirmed();
                    return;
                }

                const targetTurnId = activeTurnId;
                const targetPromptUuid = activePromptUuid;
                const targetSteerUuids = [...activeSteerUuids];
                const isFirstTurnPrewait = targetTurnId !== null && lastCompletedTurnId === null;
                const interruptDeadline = Date.now() + this.interruptTimeoutMs;
                const clearInterruptedMarker = () => {
                    if (targetTurnId !== null && interruptedTurnId === targetTurnId) {
                        interruptedTurnId = null;
                    }
                };
                if (targetTurnId !== null) {
                    interruptedTurnId = targetTurnId;
                }

                let timer: ReturnType<typeof setTimeout> | undefined;
                try {
                    const result = await Promise.race([
                        queryRuntime
                            .interrupt()
                            .then((receipt) => ({ kind: "ok" as const, receipt })),
                        new Promise<{ kind: "timeout" }>((resolve) => {
                            timer = setTimeout(
                                () => resolve({ kind: "timeout" }),
                                this.interruptTimeoutMs,
                            );
                        }),
                    ]);
                    if (result.kind === "timeout") {
                        clearInterruptedMarker();
                        throw new Error(
                            `Claude interrupt timed out after ${this.interruptTimeoutMs}ms`,
                        );
                    }
                    const stillQueuedList =
                        result.receipt && Array.isArray(result.receipt.still_queued)
                            ? result.receipt.still_queued
                            : [];
                    if (targetSteerUuids.some((id) => stillQueuedList.includes(id))) {
                        clearInterruptedMarker();
                        throw new Error(
                            "Claude kept a steered message still queued after interrupt; use Force Stop to terminate it",
                        );
                    }
                    if (targetPromptUuid !== null && stillQueuedList.includes(targetPromptUuid)) {
                        // During the first-command prewait window, Claude's interrupt receipt
                        // lists the prompt in `still_queued` even though the interrupt is latched
                        // and delivers an immediately-aborted turn result. Confirm whether the
                        // turn actually aborted before recommending Force Stop.
                        if (targetTurnId !== null && lastSettledTurn?.turnId === targetTurnId) {
                            if (lastSettledTurn.status === "interrupted") {
                                return;
                            }
                        } else if (
                            isFirstTurnPrewait &&
                            targetTurnId !== null &&
                            activeTurnId === targetTurnId
                        ) {
                            const confirmMs = Math.min(
                                Math.max(0, interruptDeadline - Date.now()),
                                this.stillQueuedConfirmMs,
                            );
                            const settled = await waitForTurnSettlement(targetTurnId, confirmMs);
                            if (settled === "interrupted") {
                                return;
                            }
                        }
                        clearInterruptedMarker();
                        throw new Error(
                            "Claude kept the active prompt still queued after interrupt; use Force Stop to terminate it",
                        );
                    }
                } catch (err) {
                    clearInterruptedMarker();
                    throw err;
                } finally {
                    clearTimeout(timer);
                }
            },

            respondRequest: async (
                payload: Omit<SdkSessionRespondRequestPayload, "sessionId">,
            ): Promise<void> => {
                const pending = pendingRequests.get(payload.requestId);
                if (!pending) {
                    throw new Error(`Pending Claude request not found: ${payload.requestId}`);
                }
                if (pending.kind === "approval") {
                    if (
                        !payload.decision ||
                        (pending.allowedOptions &&
                            !pending.allowedOptions.includes(payload.decision))
                    ) {
                        throw new Error(
                            `Invalid decision "${String(payload.decision)}" for request ${payload.requestId}`,
                        );
                    }
                }
                pending.resolve(payload);
            },

            setConfig: async (
                payload: Omit<SdkSessionSetConfigPayload, "sessionId">,
            ): Promise<void> => {
                if (closed || forceStopping || pendingStopOps.size > 0 || treeStopConfirmed) {
                    throw new Error(
                        closed || treeStopConfirmed
                            ? "Claude SDK session is closed"
                            : "Claude SDK session is force-stopping",
                    );
                }
                let updated = false;

                try {
                    if (payload.model !== undefined) {
                        const nextModel = payload.model.trim() || undefined;
                        await queryRuntime.setModel(nextModel);
                        // Emit explicit "" on reset so it survives JSON serialization/replay
                        // and tells SdkSessionManager to clear the previously stored model.
                        currentConfig.model = nextModel ?? "";
                        updated = true;
                    }

                    if (payload.permissionMode !== undefined) {
                        const nextMode = mapPermissionMode(payload.permissionMode);
                        if (!nextMode) {
                            throw new Error(
                                `Unsupported Claude permissionMode: ${payload.permissionMode}`,
                            );
                        }
                        if (nextMode === "bypassPermissions" && !bypassPermissionsEnabledAtLaunch) {
                            throw new Error(
                                "Switching to bypassPermissions requires relaunching the Claude session with bypass permissions explicitly enabled",
                            );
                        }
                        const response = await queryRuntime.setPermissionMode(nextMode);
                        currentConfig.permissionMode = response?.mode ?? nextMode;
                        updated = true;
                    }

                    if (
                        payload.effort !== undefined &&
                        typeof queryRuntime.applyFlagSettings === "function"
                    ) {
                        if (payload.effort === "ultracode") {
                            await queryRuntime.applyFlagSettings({ ultracode: true });
                            currentConfig.effort = "ultracode";
                            updated = true;
                        } else if (isSdkEffortLevel(payload.effort)) {
                            await queryRuntime.applyFlagSettings({
                                effortLevel: payload.effort,
                                ultracode: false,
                            });
                            currentConfig.effort = payload.effort;
                            updated = true;
                        } else {
                            throw new Error(`Unsupported Claude effort level: ${payload.effort}`);
                        }
                    }
                } finally {
                    if (updated) {
                        callbacks.onEvent({
                            type: "session.config",
                            config: snapshotConfig(),
                        });
                    }
                }
            },

            close: (): Promise<void> => {
                if (closePromise) return closePromise;
                closePromise = (async () => {
                    closing = true;
                    closed = true;
                    pendingPrompts.length = 0;
                    cancelAllPendingRequests("Session closed");
                    const stopResult = await stopRecordedProcessTree();
                    if (!stopResult.ok) {
                        closePromise = null;
                        throw new Error(stopResult.error);
                    }
                    settleUnfinishedItemsAndTurn("Interrupted when session closed.", "interrupted");
                    promptQueue.close();
                    queryAbortController.abort();
                    try {
                        queryRuntime.close();
                    } catch {
                        // Ignore close errors during teardown.
                    }
                    await consumeLoop.catch(() => undefined);
                })();
                return closePromise;
            },

            waitForPendingSignals,
            hasPendingSignals,

            getPid: () => childPid,
            backgroundWork: () => ({ ...backgroundWork }),
        };

        return handle;
    }
}
