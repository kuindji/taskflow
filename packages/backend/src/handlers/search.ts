import { MSG } from "@taskflow/shared";
import type {
    SearchQueryPayload,
    SearchCancelPayload,
    SearchReplacePayload,
    SearchReplaceAllPayload,
    SearchQueryResponse,
    SearchReplaceResponse,
    SearchReplaceAllResponse,
} from "@taskflow/shared";
import type { SearchFileResult, SearchMatch } from "@taskflow/shared";
import type { Router } from "../ws/router";
import type { TaskStore } from "../services/task-store";
import {
    assertWorkspacePath,
    assertMutableWorkspacePath,
    findSecretsDirBelow,
} from "../utils/path-validation";
import { readFile, writeFile } from "fs/promises";
import { spawn, type ChildProcess } from "child_process";
import { buildShellPath } from "../services/shell-path";
import { getRgPath } from "../services/ripgrep";
import { randomUUID } from "crypto";
import { StringDecoder } from "string_decoder";
import { join, resolve as resolvePath, sep } from "path";

interface SearchHandlerDeps {
    router: Router;
    taskStore: TaskStore;
}

interface ActiveSearch {
    cancelled: boolean;
    child: ChildProcess | null;
}

const activeSearches = new Map<string, ActiveSearch>();

function searchKey(clientId: string, searchId: string): string {
    return `${clientId}:${searchId}`;
}

function toForwardSlash(p: string): string {
    return p.replace(/\\/g, "/");
}

/**
 * Translates the replacement's JS-style references (`$1`, `$&`, `$<name>`,
 * `$$`) into rg's syntax. rg reads a reference greedily (`$1a` is group `1a`)
 * and drops an unknown one (`$x` becomes empty), so references are braced
 * and any other `$` is escaped.
 */
function toRgReplacement(replacement: string): string {
    return replacement.replace(
        /\$(?:\$|(&)|<([A-Za-z_]\w*)>|(\d{1,2}))?/g,
        (_all, whole?: string, name?: string, group?: string) => {
            if (whole) return "${0}";
            const ref = name ?? group;
            // `$$` and a `$` that starts no reference are both a literal `$`.
            return ref ? `\${${ref}}` : "$$";
        },
    );
}

/**
 * The path to search, inside a workspace. Without `..`, so that the check, rg
 * and the pattern for the owner's keys all mean the same folder.
 */
async function checkSearchPath(taskStore: TaskStore, path: string): Promise<string> {
    const searchPath = resolvePath(path);
    await assertWorkspacePath(taskStore, searchPath);
    return searchPath;
}

/**
 * rg patterns that leave out exactly this folder. rg matches a pattern against
 * the path as it is, or without its working directory when the path starts with
 * that, even in the middle of a name (`/a/b` in `/a/b-c`).
 */
function toRgFolderExcludes(folder: string): string[] {
    const toGlob = (path: string) =>
        path
            .split(sep)
            .filter(Boolean)
            .map((name) => name.replace(/[\\*?[\]{}!]/g, "\\$&"))
            .join("/");
    const excludes = [`!**/${toGlob(folder)}`];
    const cwd = process.cwd();
    // In any case: on Windows `c:` is `C:`. A pattern too many matches nothing.
    if (folder.toLowerCase().startsWith(cwd.toLowerCase()))
        excludes.push(`!/${toGlob(folder.slice(cwd.length))}`);
    return excludes;
}

/**
 * rg arguments for a search. With `replacement` (a regex replace all), rg also
 * reports each match's replacement, expanded by the same PCRE2 match that
 * found it.
 */
async function buildRgArgs(payload: SearchQueryPayload, replacement?: string): Promise<string[]> {
    const args = ["--json", "--line-number", "--column", "--path-separator", "/"];

    if (!payload.caseSensitive) {
        args.push("--ignore-case");
    }
    if (payload.wholeWord) {
        args.push("--word-regexp");
    }
    // Without a flag rg treats the query as a regex; the UI's literal mode must not.
    args.push(payload.useRegex ? "--pcre2" : "--fixed-strings");
    if (replacement !== undefined) {
        args.push(`--replace=${toRgReplacement(replacement)}`);
    }
    if (payload.includePattern) {
        for (const pattern of payload.includePattern.split(",")) {
            const trimmed = pattern.trim();
            if (trimmed) args.push("--glob", trimmed);
        }
    }
    if (payload.excludePattern) {
        for (const pattern of payload.excludePattern.split(",")) {
            const trimmed = pattern.trim();
            if (trimmed) args.push("--glob", `!${trimmed}`);
        }
    }

    // Last, so that no include pattern brings the owner's keys back.
    const secretsDir = await findSecretsDirBelow(payload.path);
    if (secretsDir) {
        for (const exclude of toRgFolderExcludes(join(payload.path, secretsDir))) {
            args.push("--glob", exclude);
        }
    }

    args.push("--", payload.query, payload.path);
    return args;
}

/** rg sends `bytes` (base64) instead of `text` for data that is not valid UTF-8. */
interface RgData {
    text?: string;
    bytes?: string;
}

interface RgMatchData {
    path: RgData;
    lines: RgData;
    line_number: number;
    submatches: Array<{ start: number; end: number; replacement?: RgData }>;
}

/** A match as rg reported it; `replacement` is set when rg ran with `--replace`. */
interface RgSearchMatch extends SearchMatch {
    replacement?: string;
}

interface RgFileResult extends SearchFileResult {
    matches: RgSearchMatch[];
}

function decodeRgData(data: RgData): Buffer {
    return data.text !== undefined
        ? Buffer.from(data.text, "utf-8")
        : Buffer.from(data.bytes ?? "", "base64");
}

interface RgResult {
    files: RgFileResult[];
    totalMatches: number;
    truncated: boolean;
}

interface RgLimits {
    matches: number;
    /** Of all matched lines together: each match carries its whole line, and one can be megabytes. */
    lineChars: number;
}

/** What a search answers with. The panel draws every match, and more than this can't be read. */
const SEARCH_LIMITS: RgLimits = { matches: 2_000, lineChars: 4_000_000 };
const NO_LIMITS: RgLimits = { matches: Infinity, lineChars: Infinity };

/** Collects rg's matches from its JSON lines, up to the limits. */
function createRgCollector(limits: RgLimits) {
    const fileMap = new Map<string, RgSearchMatch[]>();
    let totalMatches = 0;
    let lineChars = 0;
    let truncated = false;

    /** Takes one line of rg's output. Once it returns false, the rest isn't wanted. */
    function add(line: string): boolean {
        if (!line) return true;
        let parsed: { type: string; data: RgMatchData } | undefined;
        try {
            parsed = JSON.parse(line) as { type: string; data: RgMatchData };
        } catch {
            return true;
        }
        if (parsed.type !== "match") return true;

        const data = parsed.data;
        // A path that is not UTF-8 cannot be named back to the file system as a JS string.
        if (data.path.text === undefined) return true;
        const filePath = toForwardSlash(data.path.text);
        const rawLine = decodeRgData(data.lines);
        const lineContent = rawLine.toString("utf-8").replace(/\r?\n$/, "");

        // Convert byte offsets from rg to character offsets for JS string operations. Each one
        // from the one before: a minified line can have thousands of matches.
        let bytes = 0;
        let chars = 0;
        const toChars = (offset: number) => {
            chars += rawLine.subarray(bytes, offset).toString("utf-8").length;
            bytes = offset;
            return chars;
        };
        for (const sub of data.submatches) {
            if (totalMatches >= limits.matches) {
                truncated = true;
                return false;
            }
            // Only this line is left out: one minified file must not hide all the others.
            if (lineChars + lineContent.length > limits.lineChars) {
                truncated = true;
                break;
            }
            let matches = fileMap.get(filePath);
            if (!matches) {
                matches = [];
                fileMap.set(filePath, matches);
            }
            const charStart = toChars(sub.start);
            const charEnd = toChars(sub.end);
            matches.push({
                line: data.line_number,
                column: charStart + 1,
                matchLength: charEnd - charStart,
                lineContent,
                ...(sub.replacement && {
                    replacement: decodeRgData(sub.replacement).toString("utf-8"),
                }),
            });
            totalMatches++;
            lineChars += lineContent.length;
        }
        return true;
    }

    function result(): RgResult {
        const files = [...fileMap].map(([path, matches]) => ({ path, matches }));
        files.sort((a, b) => a.path.localeCompare(b.path));
        return { files, totalMatches, truncated };
    }

    return { add, result };
}

const REPLACE_ALL_TIMEOUT_MS = 60_000;

/** Runs rg and stops it at the limits. An rg that can't start finds nothing. */
function runRg(
    args: string[],
    limits: RgLimits,
    onStart?: (child: ChildProcess) => void,
    timeoutMs?: number,
): Promise<RgResult> {
    return new Promise((resolve, reject) => {
        const child = spawn(getRgPath(), args, {
            env: { ...process.env, PATH: buildShellPath() },
            stdio: ["ignore", "pipe", "ignore"],
        });
        onStart?.(child);

        const collector = createRgCollector(limits);
        const decoder = new StringDecoder("utf-8");
        /** The parts of a line whose end hasn't come yet. */
        let pending: string[] = [];
        let isFull = false;
        let settled = false;
        let timer: ReturnType<typeof setTimeout> | null = null;

        const clearTimer = () => {
            if (timer) {
                clearTimeout(timer);
                timer = null;
            }
        };

        if (timeoutMs !== undefined && timeoutMs > 0) {
            timer = setTimeout(() => {
                if (settled) return;
                settled = true;
                isFull = true;
                child.kill("SIGTERM");
                reject(new Error("Search timed out before replacements were applied"));
            }, timeoutMs);
        }

        child.stdout.on("data", (chunk: Buffer) => {
            if (isFull) return;
            const [rest, ...lines] = decoder.write(chunk).split("\n");
            pending.push(rest);
            for (const line of lines) {
                if (!collector.add(pending.join(""))) {
                    isFull = true;
                    child.kill("SIGTERM");
                    return;
                }
                pending = [line];
            }
        });
        child.on("close", () => {
            clearTimer();
            if (settled) return;
            settled = true;
            if (!isFull) collector.add(pending.join(""));
            resolve(collector.result());
        });
        child.on("error", () => {
            clearTimer();
            if (settled) return;
            settled = true;
            resolve(collector.result());
        });
    });
}

/** rg's matches that the user still sees, by file and position. */
function keepShown(files: RgFileResult[], shown: SearchFileResult[]): RgFileResult[] {
    const positions = new Map(
        shown.map((file) => [file.path, new Set(file.matches.map((m) => `${m.line}:${m.column}`))]),
    );
    return files.flatMap((file) => {
        const kept = positions.get(file.path);
        if (!kept) return [];
        const matches = file.matches.filter((m) => kept.has(`${m.line}:${m.column}`));
        return matches.length > 0 ? [{ ...file, matches }] : [];
    });
}

const utf8Decoder = new TextDecoder("utf-8", { fatal: true });

/**
 * Replaces the given rg matches with `replacement`, or with the replacement rg
 * expanded for a match. Replace all passes the matches its own rg run just
 * found, so it changes exactly what the search lists; re-matching with a JS
 * regex would disagree with rg on word boundaries, Unicode and capture groups.
 */
async function replaceInFile(
    filePath: string,
    replacement: string,
    matches: RgSearchMatch[],
): Promise<number> {
    const bytes = await readFile(filePath);
    let content: string;
    try {
        // Decoding a non-UTF-8 file and writing it back would replace every
        // undecodable byte with U+FFFD, so such files are left alone.
        content = utf8Decoder.decode(bytes);
    } catch {
        return 0;
    }
    // rg strips a UTF-8 BOM before counting columns; the decoder drops it too,
    // and it is written back unchanged.
    const bom = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf ? "\uFEFF" : "";
    const lines = content.split("\n");
    const originalLines = [...lines];
    let replacedCount = 0;

    // Right to left, so each splice leaves the columns of the ones still to come.
    const sorted = [...matches].sort((a, b) =>
        a.line !== b.line ? b.line - a.line : b.column - a.column,
    );
    for (const match of sorted) {
        const lineIdx = match.line - 1;
        if (lineIdx < 0 || lineIdx >= lines.length) continue;
        const original = originalLines[lineIdx];
        // Coordinates are only valid for the line the search saw; once the
        // file changed they would overwrite unrelated text.
        if (original.replace(/\r$/, "") !== match.lineContent) continue;
        const colIdx = match.column - 1;
        if (colIdx < 0 || colIdx > original.length) continue;
        const text = match.replacement ?? replacement;
        const line = lines[lineIdx];
        lines[lineIdx] = line.slice(0, colIdx) + text + line.slice(colIdx + match.matchLength);
        replacedCount++;
    }

    if (replacedCount > 0) {
        await writeFile(filePath, bom + lines.join("\n"), "utf-8");
    }
    return replacedCount;
}

export function registerSearchHandlers(deps: SearchHandlerDeps): void {
    const { router, taskStore } = deps;

    router.register(MSG.SEARCH_QUERY, async (payload, ctx) => {
        const p = payload as SearchQueryPayload;
        if (!p.query) return { result: { files: [], totalMatches: 0, searchId: "" } };

        const searchId =
            typeof p.searchId === "string" && p.searchId.length > 0 ? p.searchId : randomUUID();
        const key = searchKey(ctx.clientId, searchId);
        const entry: ActiveSearch = { cancelled: false, child: null };
        activeSearches.set(key, entry);

        try {
            const path = await checkSearchPath(taskStore, p.path);
            if (entry.cancelled) {
                return {
                    result: { files: [], totalMatches: 0, searchId },
                } satisfies SearchQueryResponse;
            }

            const args = await buildRgArgs({ ...p, path });
            if (entry.cancelled) {
                return {
                    result: { files: [], totalMatches: 0, searchId },
                } satisfies SearchQueryResponse;
            }

            const result = await runRg(args, SEARCH_LIMITS, (child) => {
                entry.child = child;
                if (entry.cancelled) {
                    child.kill("SIGTERM");
                }
            });
            return { result: { ...result, searchId } } satisfies SearchQueryResponse;
        } finally {
            if (activeSearches.get(key) === entry) {
                activeSearches.delete(key);
            }
        }
    });

    router.register(MSG.SEARCH_CANCEL, async (payload, ctx) => {
        const { searchId } = payload as SearchCancelPayload;
        const key = searchKey(ctx.clientId, searchId);
        const entry = activeSearches.get(key);
        if (entry) {
            entry.cancelled = true;
            entry.child?.kill("SIGTERM");
            activeSearches.delete(key);
        }
        return {};
    });

    router.register(MSG.SEARCH_REPLACE, async (payload) => {
        const p = payload as SearchReplacePayload;
        await assertWorkspacePath(taskStore, p.path);
        await assertMutableWorkspacePath(taskStore, p.filePath);

        // Inserted as typed: the UI shifts the line's later matches by the
        // typed replacement's length, which `$` expansion would change.
        const replacedCount = await replaceInFile(p.filePath, p.replacement, p.matches);
        return { replacedCount } satisfies SearchReplaceResponse;
    });

    router.register(MSG.SEARCH_REPLACE_ALL, async (payload) => {
        const p = payload as SearchReplaceAllPayload;
        const path = await checkSearchPath(taskStore, p.path);

        const args = await buildRgArgs(
            {
                path,
                query: p.query,
                caseSensitive: p.caseSensitive,
                wholeWord: p.wholeWord,
                useRegex: p.useRegex,
                includePattern: p.includePattern,
                excludePattern: p.excludePattern,
            },
            p.useRegex ? p.replacement : undefined,
        );

        // All of them: `shown` picks from these, and rg finds its matches in any order.
        const searchResult = await runRg(args, NO_LIMITS, undefined, REPLACE_ALL_TIMEOUT_MS);

        const found = p.shown ? keepShown(searchResult.files, p.shown) : searchResult.files;
        const filesToProcess = p.filePath ? found.filter((f) => f.path === p.filePath) : found;

        let totalReplaced = 0;
        let filesModified = 0;

        for (const file of filesToProcess) {
            await assertMutableWorkspacePath(taskStore, file.path);
            const count = await replaceInFile(file.path, p.replacement, file.matches);
            if (count > 0) {
                totalReplaced += count;
                filesModified++;
            }
        }

        return { replacedCount: totalReplaced, filesModified } satisfies SearchReplaceAllResponse;
    });
}
