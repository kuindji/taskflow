import { createHash, randomUUID } from "crypto";
import { homedir, tmpdir } from "os";
import { basename, join, resolve, sep } from "path";
import { fileURLToPath } from "url";
import { mkdir, readdir, readFile, rm, stat, utimes } from "fs/promises";
import type { Dirent } from "fs";
import type { AgentType } from "@taskflow/shared";
import { realFolder } from "../utils/real-folder";
import { inheritedAgentHome } from "./agent-accounts";
import { captureCliOutput } from "./cli-probe";
import { buildShellPath } from "./shell-path";
import { readFirstLine } from "./read-lines";
import { queryReadOnly } from "./read-only-db";
import { isMissingFileError } from "./task-store-helpers";

interface NativeSessionCandidate {
    id: string;
    cwd?: string;
    cwds?: string[];
    createdAt: number;
}

const DISCOVERY_TIMEOUT_MS = 15_000;
const OPENCODE_LIST_TIMEOUT_MS = 5_000;
const LAUNCH_LOCK_TIMEOUT_MS = 35_000;
const LOCK_STALE_MS = 30_000;

/** Agents that write their conversation when they start, not at the first message. */
const WRITES_AT_LAUNCH: ReadonlySet<AgentType> = new Set<AgentType>(["kimi"]);

type ReleaseLaunchLock = () => Promise<void>;

interface NativeSessionQuery {
    type: AgentType;
    cwd: string;
    homeDir?: string;
    startedAt: number;
    /** Conversations that belong to another chat or are older than this launch. */
    exclude: ReadonlySet<string>;
}

function delay(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

async function recentFiles(root: string, since: number, depth = 0): Promise<string[]> {
    if (depth > 5) return [];
    let entries: Dirent[];
    try {
        entries = await readdir(root, { withFileTypes: true });
    } catch {
        return [];
    }
    const files: string[] = [];
    for (const entry of entries) {
        const path = join(root, entry.name);
        if (entry.isDirectory()) {
            files.push(...(await recentFiles(path, since, depth + 1)));
            continue;
        }
        if (!entry.isFile()) continue;
        try {
            if ((await stat(path)).mtimeMs >= since) files.push(path);
        } catch {
            // The agent may still be replacing its session file; retry on the next poll.
        }
    }
    return files;
}

async function codexCandidates(
    since: number,
    home = join(homedir(), ".codex"),
): Promise<NativeSessionCandidate[]> {
    const files = await recentFiles(join(home, "sessions"), since);
    const candidates: NativeSessionCandidate[] = [];
    for (const file of files.filter((path) => path.endsWith(".jsonl"))) {
        try {
            const firstLine = await readFirstLine(file);
            if (!firstLine) continue;
            const entry = JSON.parse(firstLine) as {
                type?: string;
                payload?: {
                    id?: string;
                    session_id?: string;
                    cwd?: string;
                    timestamp?: string;
                    source?: unknown;
                };
            };
            if (entry.type !== "session_meta") continue;
            // `codex exec`, SDK chats and subagents write here too.
            const source = entry.payload?.source;
            if (source !== undefined && source !== "cli") continue;
            const id = entry.payload?.id ?? entry.payload?.session_id;
            if (!id) continue;
            candidates.push({
                id,
                cwd: entry.payload?.cwd,
                createdAt: entry.payload?.timestamp
                    ? Date.parse(entry.payload.timestamp)
                    : (await stat(file)).birthtimeMs,
            });
        } catch {
            continue;
        }
    }
    return candidates;
}

async function openCodeCandidates(since: number, cwd: string): Promise<NativeSessionCandidate[]> {
    try {
        const result = await captureCliOutput(
            ["opencode", "session", "list", "--format", "json", "-n", "50"],
            {
                // It lists the sessions of the project it runs in.
                cwd,
                // The PATH sessions launch with: a desktop-launched backend inherits a minimal one.
                env: { ...process.env, PATH: buildShellPath() },
                timeoutMs: OPENCODE_LIST_TIMEOUT_MS,
            },
        );
        if (!result || result.exitCode !== 0) return [];
        const rows = JSON.parse(result.stdout) as Array<{
            id?: string;
            directory?: string;
            created?: number;
        }>;
        if (!Array.isArray(rows)) return [];
        return rows.flatMap((row) =>
            row.id && typeof row.created === "number" && row.created >= since
                ? [{ id: row.id, cwd: row.directory, createdAt: row.created }]
                : [],
        );
    } catch {
        return [];
    }
}

/**
 * A path for a new Pi conversation, in Pi's own per-directory store
 * (`~/.pi/agent/sessions/--<cwd>--/`). `pi --session <path>` starts a new
 * conversation there when the file does not exist yet, so Taskflow knows the
 * conversation from launch instead of discovering it: Pi writes the file only
 * after the first assistant reply, which may come long after launch.
 */
function newPiSessionPath(cwd: string): string {
    const encodedCwd = `--${cwd.replace(/^[/\\]/, "").replace(/[/\\:]/g, "-")}--`;
    const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
    return join(
        homedir(),
        ".pi",
        "agent",
        "sessions",
        encodedCwd,
        `${timestamp}_${randomUUID()}.jsonl`,
    );
}

function openCodeDbPath(homeDir?: string): string {
    if (homeDir) return join(homeDir, "opencode.db");
    const dataHome = process.env.XDG_DATA_HOME || join(homedir(), ".local", "share");
    return resolve(dataHome, "opencode", process.env.OPENCODE_DB || "opencode.db");
}

/**
 * Whether OpenCode's database has the session: in `session_v2` since version 2, before
 * that in `session`. Null when it can't be read.
 */
function openCodeSessionExists(id: string, homeDir?: string): boolean | null {
    return queryReadOnly(openCodeDbPath(homeDir), (db) => {
        const tables = ["session_v2", "session"].filter((name) =>
            db.query("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name),
        );
        if (tables.length === 0) return null;
        return tables.some((name) => db.query(`SELECT 1 FROM ${name} WHERE id = ?`).get(id));
    });
}

/** Throws when Antigravity's folder can't be read. */
async function antigravityConversationExists(id: string, homeDir?: string): Promise<boolean> {
    const files = await readdir(join(antigravityHome(homeDir), "conversations"));
    return files.some((file) => file.startsWith(`${id}.`));
}

function kimiSessionsDir(homeDir?: string): string {
    const home = homeDir ?? (process.env.KIMI_CODE_HOME || join(homedir(), ".kimi-code"));
    return join(home, "sessions");
}

/**
 * Kimi Code keeps each conversation in its own directory,
 * `<KIMI_CODE_HOME>/sessions/<workspace>/session_<uuid>/`, and `kimi --session`
 * takes that directory name. Every file under it belongs to that one conversation,
 * and its `state.json` records the folder the conversation runs in: `workDir`, or
 * `cwd` since Kimi 2.
 */
async function kimiCandidates(since: number, homeDir?: string): Promise<NativeSessionCandidate[]> {
    const files = await recentFiles(kimiSessionsDir(homeDir), since);
    const byId = new Map<string, NativeSessionCandidate>();
    for (const file of files) {
        const parts = file.split(/[\\/]/);
        const idIndex = parts.findIndex((part) => part.startsWith("session_"));
        if (idIndex < 0) continue;
        const id = parts[idIndex];
        if (byId.has(id)) continue;
        try {
            const sessionDir = parts.slice(0, idIndex + 1).join(sep);
            const state = JSON.parse(await readFile(join(sessionDir, "state.json"), "utf-8")) as {
                workDir?: unknown;
                cwd?: unknown;
            };
            const cwd = state.workDir ?? state.cwd;
            // Without its folder the conversation could be another workspace's; retry next poll.
            if (typeof cwd !== "string") continue;
            const info = await stat(file);
            byId.set(id, { id, cwd, createdAt: info.birthtimeMs || info.mtimeMs });
        } catch {
            continue;
        }
    }
    return [...byId.values()];
}

interface AntigravitySummaryRow {
    conversation_id: string;
    workspace_uris: string;
    last_modified_time: string;
}

const ANTIGRAVITY_SUMMARY_QUERY =
    "SELECT conversation_id, workspace_uris, last_modified_time FROM conversation_summaries WHERE parent_conversation_id = ''";

function antigravityHome(homeDir?: string): string {
    return homeDir ?? join(homedir(), ".gemini", "antigravity-cli");
}

/**
 * Antigravity CLI records conversations in `<home>/conversation_summaries.db`
 * (`workspace_uris` holds a JSON array of `file://` URIs, including any `--add-dir`
 * directories), and `agy --conversation <id>` resumes by `conversation_id`.
 */
async function antigravityCandidates(
    since: number,
    homeDir?: string,
): Promise<NativeSessionCandidate[]> {
    const home = antigravityHome(homeDir);
    const rows =
        queryReadOnly(join(home, "conversation_summaries.db"), (db) =>
            db.query<AntigravitySummaryRow, []>(ANTIGRAVITY_SUMMARY_QUERY).all(),
        ) ?? [];
    const candidates: NativeSessionCandidate[] = [];
    for (const row of rows) {
        if (!row.conversation_id) continue;
        let cwds: string[] = [];
        try {
            const uris = JSON.parse(row.workspace_uris) as unknown;
            if (Array.isArray(uris)) {
                cwds = uris.flatMap((uri) => {
                    if (typeof uri !== "string") return [];
                    try {
                        return [fileURLToPath(uri)];
                    } catch {
                        return [];
                    }
                });
            }
        } catch {
            // Ignore malformed URI lists
        }
        const parsedTime = Date.parse(row.last_modified_time.replace(" ", "T"));
        let createdAt = Number.isFinite(parsedTime) && parsedTime > 0 ? parsedTime : 0;
        if (createdAt === 0) {
            try {
                const info = await stat(join(home, "conversations", `${row.conversation_id}.db`));
                createdAt = info.birthtimeMs || info.mtimeMs;
            } catch {
                continue;
            }
        }
        if (createdAt < since) continue;
        candidates.push({
            id: row.conversation_id,
            cwd: cwds[0],
            cwds: cwds.length > 0 ? cwds : undefined,
            createdAt,
        });
    }
    return candidates;
}

function matchesCwd(candidate: NativeSessionCandidate, cwd: string): boolean {
    const isCwd = (folder: string) => folder === cwd || realFolder(folder) === cwd;
    if (candidate.cwds) return candidate.cwds.some(isCwd);
    return !candidate.cwd || isCwd(candidate.cwd);
}

async function candidatesFor(
    type: AgentType,
    since: number,
    cwd: string,
    homeDir?: string,
): Promise<NativeSessionCandidate[]> {
    if (type === "codex") return codexCandidates(since, homeDir);
    if (type === "opencode") return openCodeCandidates(since, cwd);
    if (type === "kimi") return kimiCandidates(since, homeDir);
    if (type === "antigravity") return antigravityCandidates(since, homeDir);
    return [];
}

function launchLockPath(type: AgentType, homeDir?: string): string {
    // Accounts have their own session stores, so their launches never race; keying
    // the lock by home dir lets two accounts of the same agent start concurrently.
    const homeKey = homeDir
        ? `-${createHash("sha256").update(homeDir).digest("hex").slice(0, 12)}`
        : "";
    return join(tmpdir(), `taskflow-native-session-launch-${type}${homeKey}.lock`);
}

async function removeLock(path: string): Promise<void> {
    await rm(path, { recursive: true, force: true });
}

/**
 * A lock is a folder, kept fresh while it is held. Its release leaves the lock alone
 * that somebody else took since.
 */
async function takeLock(path: string): Promise<ReleaseLaunchLock | null> {
    try {
        await mkdir(path);
        const { ino } = await stat(path);
        const refresh = setInterval(() => {
            const now = new Date();
            utimes(path, now, now).catch(() => clearInterval(refresh));
        }, LOCK_STALE_MS / 3);
        refresh.unref();
        return async () => {
            clearInterval(refresh);
            const current = await stat(path).catch(() => null);
            if (current?.ino === ino) await removeLock(path);
        };
    } catch {
        return null;
    }
}

/** Whether it was left behind, by a backend that crashed. */
async function isStaleLock(path: string): Promise<boolean> {
    const current = await stat(path).catch(() => null);
    return current !== null && Date.now() - current.mtimeMs > LOCK_STALE_MS;
}

/** The launch lock, which works across instances, or null when it is taken. */
async function tryAcquireNativeSessionLaunchLock(
    type: AgentType,
    homeDir?: string,
): Promise<ReleaseLaunchLock | null> {
    const lockPath = launchLockPath(type, homeDir);
    const release = await takeLock(lockPath);
    if (release || !(await isStaleLock(lockPath))) return release;
    // Only one may clear it, and looks again first: another may have cleared and
    // taken it since.
    const recoveryPath = `${lockPath}.recovery`;
    const endRecovery = await takeLock(recoveryPath);
    if (!endRecovery) {
        if (await isStaleLock(recoveryPath)) await removeLock(recoveryPath);
        return null;
    }
    try {
        if (await isStaleLock(lockPath)) await removeLock(lockPath);
        return await takeLock(lockPath);
    } finally {
        await endRecovery();
    }
}

async function acquireNativeSessionLaunchLock(
    type: AgentType,
    homeDir?: string,
): Promise<ReleaseLaunchLock> {
    const deadline = Date.now() + LAUNCH_LOCK_TIMEOUT_MS;
    while (Date.now() < deadline) {
        const release = await tryAcquireNativeSessionLaunchLock(type, homeDir);
        if (release) return release;
        await delay(100);
    }
    throw new Error(`Timed out waiting to identify a new ${type} session`);
}

/** The ids of the new conversations in this folder. */
async function newConversationIds({
    type,
    cwd,
    homeDir,
    startedAt,
    exclude,
}: NativeSessionQuery): Promise<string[]> {
    const recent = await candidatesFor(type, startedAt - 2_000, cwd, homeDir);
    const ids = recent.filter((found) => matchesCwd(found, cwd)).map((found) => found.id);
    return [...new Set(ids)].filter((id) => !exclude.has(id));
}

/** One look, no waiting. Null when there is none or more than one new conversation in this folder. */
async function findNativeSessionId(query: NativeSessionQuery): Promise<string | null> {
    const ids = await newConversationIds(query);
    return ids.length === 1 ? ids[0] : null;
}

/** Looks until a new conversation shows up, for as long as a launch may take. */
async function discoverNativeSessionId(
    type: AgentType,
    cwd: string,
    baselineIds: ReadonlySet<string>,
    startedAt: number,
    homeDir?: string,
): Promise<string | null> {
    const query = { type, cwd, homeDir, startedAt, exclude: baselineIds };
    const deadline = Date.now() + DISCOVERY_TIMEOUT_MS;
    while (Date.now() < deadline) {
        const ids = await newConversationIds(query);
        if (ids.length > 0) return ids.length === 1 ? ids[0] : null;
        await delay(200);
    }
    return null;
}

async function captureNativeSessionIds(
    type: AgentType,
    cwd: string,
    homeDir?: string,
): Promise<Set<string>> {
    const existing = await candidatesFor(type, 0, cwd, homeDir);
    return new Set(
        existing.filter((candidate) => matchesCwd(candidate, cwd)).map((candidate) => candidate.id),
    );
}

async function pathExists(path: string): Promise<boolean> {
    try {
        await stat(path);
        return true;
    } catch (error) {
        if (isMissingFileError(error)) return false;
        throw error;
    }
}

/** The path of `name` in one of the folders in `root`. Throws when `root` can't be read. */
async function findInFolders(root: string, name: string): Promise<string | null> {
    for (const entry of await readdir(root, { withFileTypes: true })) {
        const path = join(root, entry.name, name);
        if (entry.isDirectory() && (await pathExists(path))) return path;
    }
    return null;
}

/** Codex compresses older rollouts, so only the id in the name counts, not the extension. */
async function findCodexRollout(root: string, id: string): Promise<string | null> {
    const files = (await readdir(root, { recursive: true })).filter((file) =>
        basename(file).includes(id),
    );
    const found = files.find((file) => file.endsWith(".jsonl")) ?? files[0];
    return found === undefined ? null : join(root, found);
}

/**
 * The file an agent keeps this conversation in, or null when it is gone. Throws
 * when the agent's folder can't be read.
 */
async function findConversationFile(
    type: Exclude<AgentType, "opencode" | "antigravity">,
    id: string,
    homeDir?: string,
): Promise<string | null> {
    switch (type) {
        case "pi":
            // The id is the file.
            return (await pathExists(id)) ? id : null;
        case "claude":
            return findInFolders(
                join(homeDir ?? inheritedAgentHome("claude"), "projects"),
                `${id}.jsonl`,
            );
        case "codex":
            return findCodexRollout(join(homeDir ?? inheritedAgentHome("codex"), "sessions"), id);
        case "kimi": {
            const folder = await findInFolders(kimiSessionsDir(homeDir), id);
            return folder && join(folder, "agents", "main", "wire.jsonl");
        }
    }
}

/**
 * Whether the agent still has a conversation it can resume. False only when it is
 * certainly gone; null when this can't tell, and starting the agent will show.
 */
async function nativeConversationExists(
    type: AgentType,
    id: string,
    { homeDir }: { homeDir?: string },
): Promise<boolean | null> {
    if (type === "opencode") return openCodeSessionExists(id, homeDir);
    if (type === "kimi" && !id.startsWith("session_")) return null;
    try {
        // Pi, OpenCode and Antigravity start an empty chat when theirs is gone.
        if (type === "antigravity") return await antigravityConversationExists(id, homeDir);
        if (await findConversationFile(type, id, homeDir)) return true;
        if (type !== "codex") return false;
        const archived = join(homeDir ?? inheritedAgentHome("codex"), "archived_sessions");
        return (await pathExists(archived)) && (await findCodexRollout(archived, id))
            ? null
            : false;
    } catch (error) {
        if (!isMissingFileError(error)) {
            console.error(`[session] Could not look for ${type} conversation ${id}:`, error);
        }
        return null;
    }
}

export {
    WRITES_AT_LAUNCH,
    acquireNativeSessionLaunchLock,
    antigravityHome,
    captureNativeSessionIds,
    discoverNativeSessionId,
    findConversationFile,
    findNativeSessionId,
    nativeConversationExists,
    newPiSessionPath,
    openCodeDbPath,
    tryAcquireNativeSessionLaunchLock,
};
export type { ReleaseLaunchLock };
