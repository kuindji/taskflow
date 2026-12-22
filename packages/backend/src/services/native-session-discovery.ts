import { createHash, randomUUID } from "crypto";
import { existsSync } from "fs";
import { homedir, tmpdir } from "os";
import { basename, join, sep } from "path";
import { fileURLToPath, pathToFileURL } from "url";
import { mkdir, readdir, readFile, rm, stat } from "fs/promises";
import type { Dirent } from "fs";
import { Database } from "bun:sqlite";
import type { AgentType } from "@taskflow/shared";
import { inheritedAgentHome } from "./agent-accounts";
import { buildShellPath } from "./shell-path";
import { readFirstLine } from "./read-lines";
import { isMissingFileError } from "./task-store-helpers";

interface NativeSessionCandidate {
    id: string;
    cwd?: string;
    cwds?: string[];
    createdAt: number;
}

const DISCOVERY_TIMEOUT_MS = 15_000;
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
        const proc = Bun.spawn(["opencode", "session", "list", "--format", "json", "-n", "50"], {
            stdout: "pipe",
            stderr: "ignore",
            // It lists the sessions of the project it runs in.
            cwd,
            // The PATH sessions launch with: a desktop-launched backend inherits a minimal one.
            env: { ...process.env, PATH: buildShellPath() },
        });
        const output = await new Response(proc.stdout).text();
        if ((await proc.exited) !== 0) return [];
        const rows = JSON.parse(output) as Array<{
            id?: string;
            directory?: string;
            created?: number;
        }>;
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

function kimiSessionsDir(homeDir?: string): string {
    const home = homeDir ?? (process.env.KIMI_CODE_HOME || join(homedir(), ".kimi-code"));
    return join(home, "sessions");
}

/**
 * Kimi Code keeps each conversation in its own directory,
 * `<KIMI_CODE_HOME>/sessions/<workspace>/session_<uuid>/`, and `kimi --session`
 * takes that directory name. Every file under it belongs to that one conversation,
 * and its `state.json` records the conversation's `workDir`.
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
            };
            // Without its workDir the conversation could be another workspace's; retry next poll.
            if (typeof state.workDir !== "string") continue;
            const info = await stat(file);
            byId.set(id, { id, cwd: state.workDir, createdAt: info.birthtimeMs || info.mtimeMs });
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

function queryAntigravitySummaries(dbPath: string): AntigravitySummaryRow[] {
    const readFrom = (target: string): AntigravitySummaryRow[] => {
        const db = new Database(target, { readonly: true });
        try {
            return db.query<AntigravitySummaryRow, []>(ANTIGRAVITY_SUMMARY_QUERY).all();
        } finally {
            db.close();
        }
    };

    try {
        return readFrom(dbPath);
    } catch {
        // A cleanly closed WAL database has no -wal/-shm sidecars, so SQLite's
        // plain readonly open fails with SQLITE_CANTOPEN trying to create -shm.
        // Fall back to immutable only when no -wal sidecar exists so live WAL
        // rows are never bypassed.
        if (!existsSync(dbPath) || existsSync(`${dbPath}-wal`)) return [];
        try {
            return readFrom(`${pathToFileURL(dbPath).href}?mode=ro&immutable=1`);
        } catch {
            return [];
        }
    }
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
    const home = homeDir ?? join(homedir(), ".gemini", "antigravity-cli");
    const dbPath = join(home, "conversation_summaries.db");
    const rows = queryAntigravitySummaries(dbPath);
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
    if (candidate.cwds) return candidate.cwds.includes(cwd);
    return !candidate.cwd || candidate.cwd === cwd;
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

/** The launch lock, which works across instances, or null when it is taken. */
async function tryAcquireNativeSessionLaunchLock(
    type: AgentType,
    homeDir?: string,
): Promise<ReleaseLaunchLock | null> {
    const lockPath = launchLockPath(type, homeDir);
    const take = async (): Promise<ReleaseLaunchLock | null> => {
        try {
            await mkdir(lockPath);
            return async () => {
                await rm(lockPath, { recursive: true, force: true });
            };
        } catch {
            return null;
        }
    };
    const release = await take();
    if (release) return release;
    try {
        if (Date.now() - (await stat(lockPath)).mtimeMs <= LOCK_STALE_MS) return null;
        await rm(lockPath, { recursive: true, force: true });
    } catch {
        // Released since.
    }
    return take();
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

/** Whether a folder in `root` contains `name`. Throws when `root` can't be read. */
async function someFolderHas(root: string, name: string): Promise<boolean> {
    for (const entry of await readdir(root, { withFileTypes: true })) {
        if (entry.isDirectory() && (await pathExists(join(root, entry.name, name)))) return true;
    }
    return false;
}

/** Codex compresses older rollouts, so only the id in the name counts, not the extension. */
async function hasCodexRollout(root: string, id: string): Promise<boolean> {
    const files = await readdir(root, { recursive: true });
    return files.some((file) => basename(file).includes(id));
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
    try {
        switch (type) {
            case "pi":
                // The id is the file. Pi starts an empty chat, without an error, when it is gone.
                return await pathExists(id);
            case "claude":
                return await someFolderHas(
                    join(homeDir ?? inheritedAgentHome("claude"), "projects"),
                    `${id}.jsonl`,
                );
            case "codex": {
                const home = homeDir ?? inheritedAgentHome("codex");
                if (await hasCodexRollout(join(home, "sessions"), id)) return true;
                const archived = join(home, "archived_sessions");
                return (await pathExists(archived)) && (await hasCodexRollout(archived, id))
                    ? null
                    : false;
            }
            case "kimi":
                return id.startsWith("session_")
                    ? await someFolderHas(kimiSessionsDir(homeDir), id)
                    : null;
            default:
                return null;
        }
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
    captureNativeSessionIds,
    discoverNativeSessionId,
    findNativeSessionId,
    nativeConversationExists,
    newPiSessionPath,
    tryAcquireNativeSessionLaunchLock,
};
export type { ReleaseLaunchLock };
