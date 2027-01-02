import type {
    Attribute,
    AttributeLayer,
    Project,
    SessionOwnerRef,
    SessionRef,
    Task,
    TaskLogEntry,
    TaskLogEntryType,
    TaskWorktree,
    TerminalGrid,
} from "@taskflow/shared";
import {
    readHtmlRenderReference,
    isAgentType,
    MEDIA_LIMITS,
    orderProjectsByIds,
    pickSdkContextUsage,
    SDK_STEER_STATES,
    sortTasksByCreatedAtDesc,
} from "@taskflow/shared";
import type { SdkImageAttachment, SdkOutputImage } from "@taskflow/shared";
import { appendFile, open, readFile, readdir, mkdir, realpath, rm, stat } from "fs/promises";
import { basename, dirname, join } from "path";
import { randomUUID } from "crypto";
import { isMissingFileError, isJsonParseError } from "./task-store-helpers";
import { addAttribute, editAttribute, removeAttribute } from "./attribute-mutations";
import { ConflictError, NotFoundError } from "./errors";
import { acquireFileMutationLock } from "./file-mutation-lock";
import { ownerKey } from "./session-owner";
import { readChatStarter } from "./first-message";
import { isTerminalGrid } from "./terminal-grid";
import { joinTerminalHistory, type TerminalHistoryEntry } from "./terminal-history";
import { parseMessageSender } from "./sdk/agent-message";
import type { MediaStore } from "./media/media-store";
import {
    advanceSearchGroupState,
    isSearchGroupMatchLine,
    type SearchGroupTrackState,
} from "./sdk/acp-protocol";
import {
    defaultFileOperations,
    type FileOperations,
    isPermissionError,
    removeFileOrWrite,
    removeFileOrWriteJson,
    writeFileAtomic,
    writeJsonAtomic,
} from "./write-file-atomic";
import { isUnsettledSecretRequest, readSecretRequestRecord } from "./secrets/secret-request-state";

/** How much of a session log getSessionHistory reads back, from the end. */
const SESSION_HISTORY_TAIL_BYTES = 256 * 1024;
/** A session log is compacted once an append pushes it past this size. */
const SESSION_LOG_MAX_BYTES = 4 * 1024 * 1024;
/** What compaction keeps, measured from the end and cut at a line boundary. */
const SESSION_LOG_KEEP_BYTES = 1024 * 1024;
/** Per-session SDK transcript cap (32 MiB). */
const SDK_SESSION_LOG_MAX_BYTES = 32 * 1024 * 1024;
/** What SDK transcript compaction keeps when exceeding the 32 MiB cap. */
const SDK_SESSION_LOG_KEEP_BYTES = 24 * 1024 * 1024;
/** A media store no SessionRef refers to is swept once untouched this long. */
const ORPHAN_MEDIA_STORE_AGE_MS = 24 * 60 * 60 * 1000;

/** Codex generated images per assistant message (`SdkAssistantMessageItem.generatedImages`). */
const MAX_GENERATED_IMAGES = 8;
/** Display names in media metadata are capped in UTF-8 bytes. */
const MAX_MEDIA_NAME_BYTES = 100;
const MAX_MEDIA_ID_LENGTH = 256;
const MAX_MEDIA_MIME_LENGTH = 128;
const MAX_MEDIA_PATH_LENGTH = 4096;

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isByteCount(value: unknown): value is number {
    return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function isBoundedString(value: unknown, maxLength: number): value is string {
    return typeof value === "string" && value.length > 0 && value.length <= maxLength;
}

/** `value` cut to at most `maxBytes` of UTF-8, never inside a character. */
function capUtf8Bytes(value: string, maxBytes: number): string {
    if (Buffer.byteLength(value, "utf-8") <= maxBytes) return value;
    let bytes = 0;
    let end = 0;
    for (const char of value) {
        const size = Buffer.byteLength(char, "utf-8");
        if (bytes + size > maxBytes) break;
        bytes += size;
        end += char.length;
    }
    return value.slice(0, end);
}

/** The valid entries of an untrusted media array, at most `max`; undefined when none. */
function boundedMediaArray<T>(
    value: unknown,
    max: number,
    parse: (entry: unknown) => T | null,
): T[] | undefined {
    if (!Array.isArray(value)) return undefined;
    const entries: T[] = [];
    for (const entry of value) {
        if (entries.length >= max) break;
        const parsed = parse(entry);
        if (parsed !== null) entries.push(parsed);
    }
    return entries.length > 0 ? entries : undefined;
}

function parseImageAttachment(entry: unknown): SdkImageAttachment | null {
    if (!isRecord(entry)) return null;
    const { id, name, mimeType, sizeBytes, width, height } = entry;
    if (!isBoundedString(id, MAX_MEDIA_ID_LENGTH) || typeof name !== "string") return null;
    if (!isBoundedString(mimeType, MAX_MEDIA_MIME_LENGTH) || !isByteCount(sizeBytes)) return null;
    const attachment: SdkImageAttachment = {
        id,
        name: capUtf8Bytes(name, MAX_MEDIA_NAME_BYTES),
        mimeType,
        sizeBytes,
    };
    if (isByteCount(width)) attachment.width = width;
    if (isByteCount(height)) attachment.height = height;
    return attachment;
}

function parseOutputImage(entry: unknown): SdkOutputImage | null {
    if (!isRecord(entry)) return null;
    const { index, mimeType, sizeBytes } = entry;
    if (!isByteCount(index) || !isBoundedString(mimeType, MAX_MEDIA_MIME_LENGTH)) return null;
    if (!isByteCount(sizeBytes)) return null;
    return { index, mimeType, sizeBytes };
}

function parseGeneratedImage(entry: unknown): { path: string } | null {
    if (!isRecord(entry) || !isBoundedString(entry.path, MAX_MEDIA_PATH_LENGTH)) return null;
    return { path: entry.path };
}

type TaskUpdates = Partial<
    Pick<Task, "title" | "description" | "notes" | "worktree" | "sessions" | "pinned" | "collapsed">
>;

interface ParsedSessionHistoryFile {
    ownerId: string;
    sessionId: string;
    kind: "pty" | "sdk";
}

/**
 * Parse a flat session log filename under `sessionLogsDir`.
 * Checks `.sdk.jsonl` before `.jsonl` so SDK transcripts are never misclassified as PTY logs.
 */
function parseSessionHistoryFile(filename: string): ParsedSessionHistoryFile | null {
    let kind: "pty" | "sdk";
    let stem: string;
    if (filename.endsWith(".sdk.jsonl")) {
        kind = "sdk";
        stem = filename.slice(0, -".sdk.jsonl".length);
    } else if (filename.endsWith(".jsonl")) {
        kind = "pty";
        stem = filename.slice(0, -".jsonl".length);
    } else {
        return null;
    }
    const separator = stem.indexOf("--");
    if (separator <= 0) return null;
    const ownerId = stem.slice(0, separator);
    const sessionId = stem.slice(separator + 2);
    if (!sessionId) return null;
    return { ownerId, sessionId, kind };
}

/**
 * The last `maxBytes` of `buffer`, advanced to the first line boundary so the
 * result never starts inside a record. A buffer shorter than `maxBytes` is
 * returned whole.
 */
function tailAtLineBoundary(buffer: Buffer, maxBytes: number): Buffer {
    if (buffer.byteLength <= maxBytes) return buffer;
    const start = buffer.byteLength - maxBytes;
    const newline = buffer.indexOf(0x0a, start);
    return newline === -1 ? Buffer.alloc(0) : buffer.subarray(newline + 1);
}

/**
 * Read about the last `maxBytes` of a file as UTF-8, starting at a line
 * boundary. The window widens until it holds at least one complete line, so a
 * single record larger than the window still comes back whole instead of
 * yielding an empty result.
 */
async function readFileTail(filePath: string, maxBytes: number): Promise<string> {
    const handle = await open(filePath, "r");
    try {
        const { size } = await handle.stat();
        let window = maxBytes;
        for (;;) {
            const start = Math.max(0, size - window);
            const buffer = Buffer.alloc(size - start);
            await handle.read(buffer, 0, buffer.byteLength, start);
            if (start === 0) return buffer.toString("utf-8");
            // The first byte of the window is never known to start a record,
            // so the boundary search must skip past it.
            const tail = tailAtLineBoundary(buffer, window - 1);
            if (tail.byteLength > 0) return tail.toString("utf-8");
            window *= 2;
        }
    } finally {
        await handle.close();
    }
}

interface TaskStoreConfig {
    projectsFile: string;
    tasksDir: string;
    archiveDir: string;
    taskLogsDir: string;
    sessionLogsDir: string;
    masterSessionsFile?: string;
    /** Session media lives and dies with its session. */
    mediaStore?: MediaStore;
}

interface TaskTombstone extends Task {
    kind: "taskflow-task-tombstone";
    version: 1;
}

function isTaskTombstone(value: unknown): value is TaskTombstone {
    return (
        typeof value === "object" &&
        value !== null &&
        "kind" in value &&
        value.kind === "taskflow-task-tombstone"
    );
}

export class TaskStore {
    private readonly config: TaskStoreConfig;
    private taskMutations = new Map<string, Promise<void>>();
    private sessionLogMutations = new Map<string, Promise<void>>();
    private masterSessions: SessionRef[] = [];
    /** Its file was torn at some point, so chats may be missing from the list. */
    private masterSessionsUnreadable = false;
    private projectsMutation: Promise<unknown> = Promise.resolve();
    private masterSessionsMutation: Promise<unknown> = Promise.resolve();

    constructor(
        config: TaskStoreConfig,
        /** The Master list's write and session log moves use these; tests inject failures. */
        private readonly fileOperations: FileOperations = defaultFileOperations,
    ) {
        this.config = config;
    }

    async init(): Promise<void> {
        await mkdir(this.config.tasksDir, { recursive: true });
        await mkdir(this.config.archiveDir, { recursive: true });
        await mkdir(this.config.sessionLogsDir, { recursive: true });
        await mkdir(this.config.taskLogsDir, { recursive: true });
        await mkdir(dirname(this.masterSessionsFile), { recursive: true });
        await this.readMasterSessions();
    }

    private async readMasterSessions(): Promise<void> {
        try {
            this.masterSessions = JSON.parse(
                await readFile(this.masterSessionsFile, "utf-8"),
            ) as SessionRef[];
        } catch (error) {
            if (isJsonParseError(error)) this.masterSessionsUnreadable = true;
            else if (!isMissingFileError(error)) throw error;
            this.masterSessions = [];
        }
    }

    private get masterSessionsFile(): string {
        return (
            this.config.masterSessionsFile ??
            join(dirname(this.config.projectsFile), "sessions", "main", "master.json")
        );
    }

    async clearAllSessions(instanceId?: string): Promise<void> {
        const [tasks, projects] = await Promise.all([this.listTasks(), this.listProjects()]);
        const keep = (s: SessionRef) =>
            instanceId !== undefined && s.instance !== undefined && s.instance !== instanceId;
        for (const task of tasks) {
            if (task.sessions.length === 0) continue;
            const remaining = task.sessions.filter(keep);
            if (remaining.length !== task.sessions.length) {
                await this.updateTask(task.id, { sessions: remaining });
                await this.deleteSessionHistories(
                    task.id,
                    task.sessions.filter((s) => !keep(s)).map((s) => s.id),
                );
            }
        }
        for (const project of projects) {
            if (project.sessions.length === 0) continue;
            const remaining = project.sessions.filter(keep);
            if (remaining.length !== project.sessions.length) {
                await this.updateProject(project.id, { sessions: remaining });
                await this.deleteSessionHistories(
                    project.id,
                    project.sessions.filter((s) => !keep(s)).map((s) => s.id),
                );
            }
        }
    }

    /**
     * Finish what an interrupted session move left behind. A move renames the
     * log, then adds the ref to its target, then removes it from its source,
     * so a session listed by two owners keeps the copy whose log exists, and a
     * log filed under an owner that does not list its session is re-filed
     * under the one owner that does. Runs at boot, before reconcile and the
     * orphan sweep.
     */
    async repairMovedSessions(instanceId: string): Promise<void> {
        let files: string[];
        try {
            files = await readdir(this.config.sessionLogsDir);
        } catch (error) {
            if (isMissingFileError(error)) return;
            throw error;
        }
        // An empty log is what a refused rename leaves at the source: no log.
        const sized = await Promise.all(
            files.map(async (file) => {
                const parsed = parseSessionHistoryFile(file);
                if (!parsed) return null;
                const info = await stat(join(this.config.sessionLogsDir, file)).catch(() => null);
                return info && info.size > 0 ? parsed : null;
            }),
        );
        const nonEmptyLogs = sized.filter(
            (entry): entry is ParsedSessionHistoryFile => entry !== null,
        );
        const logKeysByOwnerSession = new Set(
            nonEmptyLogs.map((entry) => `${entry.ownerId}--${entry.sessionId}`),
        );
        const logKeysByKind = new Set(
            nonEmptyLogs.map((entry) => `${entry.ownerId}--${entry.sessionId}::${entry.kind}`),
        );
        const [tasks, projects] = await Promise.all([this.listTasks(), this.listProjects()]);
        type Holder = { kind: "task" | "project" | "master"; id: string };
        const holders = new Map<string, Holder[]>();
        const note = (holder: Holder, sessions: SessionRef[]) => {
            for (const session of sessions) {
                if (session.instance !== instanceId) continue;
                holders.set(session.id, [...(holders.get(session.id) ?? []), holder]);
            }
        };
        for (const task of tasks) note({ kind: "task", id: task.id }, task.sessions);
        for (const project of projects) note({ kind: "project", id: project.id }, project.sessions);
        note({ kind: "master", id: "master" }, this.masterSessions);

        for (const [sessionId, owners] of holders) {
            if (owners.length < 2) continue;
            const keep =
                owners.find((owner) => logKeysByOwnerSession.has(`${owner.id}--${sessionId}`)) ??
                owners[0];
            for (const owner of owners) {
                if (owner === keep) continue;
                const without = (sessions: SessionRef[]) =>
                    sessions.filter((session) => session.id !== sessionId);
                if (owner.kind === "task") {
                    await this.updateTask(owner.id, (task) => ({
                        sessions: without(task.sessions),
                    }));
                } else if (owner.kind === "project") {
                    await this.updateProject(owner.id, (project) => ({
                        sessions: without(project.sessions),
                    }));
                } else {
                    await this.removeMasterSession(sessionId);
                }
            }
            holders.set(sessionId, [keep]);
        }

        const movedPairs = new Set<string>();
        for (const entry of nonEmptyLogs) {
            const { ownerId, sessionId, kind } = entry;
            const owners = holders.get(sessionId);
            if (owners?.length !== 1 || owners[0].id === ownerId) continue;
            const targetOwnerId = owners[0].id;
            if (logKeysByKind.has(`${targetOwnerId}--${sessionId}::${kind}`)) continue;
            const pairKey = `${ownerId}->${targetOwnerId}--${sessionId}`;
            if (movedPairs.has(pairKey)) continue;
            movedPairs.add(pairKey);
            await this.moveSessionHistory(ownerId, targetOwnerId, sessionId);
        }
    }

    /**
     * Remove session logs that no task, archived task, project, or master
     * session references any more. Sessions are dropped from their owners on
     * several paths (archive, restart reconciliation, internal sessions that
     * were never registered), so a boot-time sweep is what keeps the log
     * directory bounded regardless of which path leaked. Closed chats keep
     * their media here, so the caller names them. A crash can tear a task or
     * projects file that is written in place: what such a file refers to is
     * unknown, so it is left for a later sweep.
     */
    async sweepOrphanSessionLogs(extraKnownMediaIds?: ReadonlySet<string>): Promise<number> {
        let files: string[];
        try {
            files = await readdir(this.config.sessionLogsDir);
        } catch (error) {
            if (!isMissingFileError(error)) throw error;
            files = [];
        }
        const { tasks, archived, projects, unreadable } = await this.listAllOwners();
        if (unreadable.has(this.config.projectsFile)) return 0;
        const referenced = new Set<string>();
        for (const owner of [...tasks, ...archived, ...projects]) {
            for (const session of owner.sessions) referenced.add(`${owner.id}--${session.id}`);
        }
        for (const session of this.masterSessions) referenced.add(`master--${session.id}`);
        // Only a chat whose repair failed is still listed there. Its transcript may
        // be under another owner, where a crashed move left it.
        const unsettled = new Set(archived.flatMap((task) => task.sessions.map(({ id }) => id)));
        if (unreadable.size === 0) {
            await this.sweepOrphanMediaStores(
                [...tasks, ...archived, ...projects],
                extraKnownMediaIds,
            );
        }

        const orphans = files.filter((file) => {
            const parsed = parseSessionHistoryFile(file);
            return (
                parsed !== null &&
                !referenced.has(`${parsed.ownerId}--${parsed.sessionId}`) &&
                !unsettled.has(parsed.sessionId) &&
                !unreadable.has(this.taskPath(parsed.ownerId)) &&
                !unreadable.has(this.archivePath(parsed.ownerId))
            );
        });
        await Promise.all(
            orphans.map((file) => {
                const logPath = join(this.config.sessionLogsDir, file);
                return this.withSessionLogMutation(logPath, () => this.unlinkIfPresent(logPath));
            }),
        );
        return orphans.length;
    }

    /** Every record that lists sessions, except Master's. A task can be in it twice. */
    private async listAllOwners() {
        // Noted by the reads themselves: another instance may finish its write
        // between a first look at a file and a second.
        const unreadable = new Set<string>();
        // The active tasks twice: a task that another instance archives or unarchives
        // meanwhile is written to its new folder first, so one of the reads has it.
        const tasks = await this.listTasks(undefined, unreadable);
        const archived = await this.listArchived(unreadable);
        tasks.push(...(await this.listTasks(undefined, unreadable)));
        const projects = await this.listProjects(unreadable);
        return { tasks, archived, projects, unreadable };
    }

    /** The ids of all sessions that some owner lists; null when a file can't be read. */
    async knownSessionIds(): Promise<Set<string> | null> {
        const { tasks, archived, projects, unreadable } = await this.listAllOwners();
        const master = { sessions: this.getMasterSessions(unreadable) };
        if (unreadable.size > 0) return null;
        const owners = [...tasks, ...archived, ...projects, master];
        return new Set(owners.flatMap(({ sessions }) => sessions.map(({ id }) => id)));
    }

    async cleanupAllSessionLogs(): Promise<void> {
        await rm(this.config.sessionLogsDir, { recursive: true, force: true });
        await mkdir(this.config.sessionLogsDir, { recursive: true });
        await this.config.mediaStore?.sweepOrphans(new Set(), 0);
    }

    /** Media stores with no SessionRef anywhere, untouched for a day. This instance's only. */
    private async sweepOrphanMediaStores(
        owners: Array<{ sessions: SessionRef[] }>,
        extraKnownIds: ReadonlySet<string> = new Set(),
    ): Promise<void> {
        const mediaStore = this.config.mediaStore;
        if (!mediaStore) return;
        const known = new Set(extraKnownIds);
        for (const owner of owners) for (const session of owner.sessions) known.add(session.id);
        for (const session of this.masterSessions) known.add(session.id);
        const swept = await mediaStore.sweepOrphans(known, ORPHAN_MEDIA_STORE_AGE_MS);
        if (swept > 0) console.log(`Removed ${swept} orphaned session media store(s)`);
    }

    private async removeMediaStores(sessionIds: string[]): Promise<void> {
        const mediaStore = this.config.mediaStore;
        if (!mediaStore) return;
        await Promise.all(sessionIds.map((id) => mediaStore.remove(id)));
    }

    // --- Master Sessions ---

    /** Write the list, then make it the cache, so a failed write leaves the cache as on disk. */
    private async commitMasterSessions(next: SessionRef[]): Promise<void> {
        await writeJsonAtomic(this.masterSessionsFile, next, this.fileOperations);
        this.masterSessions = next;
    }

    private async withMasterSessionsMutation<T>(mutation: () => Promise<T>): Promise<T> {
        const run = this.masterSessionsMutation.then(async () => {
            const release = await acquireFileMutationLock(this.masterSessionsFile);
            try {
                await this.readMasterSessions();
                return await mutation();
            } finally {
                await release();
            }
        });
        this.masterSessionsMutation = run.catch(() => undefined);
        return run;
    }

    async addMasterSession(session: SessionRef): Promise<void> {
        await this.withMasterSessionsMutation(() =>
            this.commitMasterSessions([...this.masterSessions, session]),
        );
    }

    async removeMasterSession(sessionId: string): Promise<void> {
        await this.withMasterSessionsMutation(() =>
            this.commitMasterSessions(this.masterSessions.filter((s) => s.id !== sessionId)),
        );
    }

    getMasterSessions(unreadable?: Set<string>): SessionRef[] {
        if (this.masterSessionsUnreadable) unreadable?.add(this.masterSessionsFile);
        return [...this.masterSessions];
    }

    async updateMasterSession(sessionId: string, updates: Partial<SessionRef>): Promise<void> {
        await this.withMasterSessionsMutation(() =>
            this.commitMasterSessions(
                this.masterSessions.map((s) => (s.id === sessionId ? { ...s, ...updates } : s)),
            ),
        );
    }

    private reconcileSessionList(
        sessions: SessionRef[],
        instanceId: string,
        bootId: string,
        onlyBootId?: string,
    ): { sessions: SessionRef[]; changed: boolean; dropped: string[] } {
        let changed = false;
        const next: SessionRef[] = [];
        const dropped: string[] = [];
        for (const session of sessions) {
            if (
                session.instance !== instanceId ||
                (onlyBootId !== undefined && session.bootId !== onlyBootId)
            ) {
                next.push(session);
                continue;
            }
            if (session.bootId === bootId && isAgentType(session.type)) {
                next.push(session);
                continue;
            }
            // The remote agent starts a fresh session on its own, so a stale one
            // is dropped like a shell rather than offered for restore.
            if (!isAgentType(session.type) || session.remoteControl) {
                changed = true;
                dropped.push(session.id);
                continue;
            }
            const reconciled: SessionRef = {
                ...session,
                state: "interrupted",
            };
            next.push(reconciled);
            if (session.state !== "interrupted") changed = true;
        }
        return { sessions: next, changed, dropped };
    }

    /**
     * Apply reconcileSessionList to every owner, re-running it inside each
     * owner's own read-modify-write so a concurrent update is not lost, and
     * delete the logs of the sessions it dropped.
     */
    private async reconcileAllSessionLists(
        instanceId: string,
        bootId: string,
        onlyBootId?: string,
    ): Promise<void> {
        const reconcile = (sessions: SessionRef[]) =>
            this.reconcileSessionList(sessions, instanceId, bootId, onlyBootId);
        const [tasks, projects] = await Promise.all([this.listTasks(), this.listProjects()]);
        for (const task of tasks) {
            if (!reconcile(task.sessions).changed) continue;
            let dropped: string[] = [];
            await this.updateTask(task.id, (current) => {
                const latest = reconcile(current.sessions);
                dropped = latest.dropped;
                return { sessions: latest.sessions };
            });
            await this.deleteSessionHistories(task.id, dropped);
        }
        for (const project of projects) {
            if (!reconcile(project.sessions).changed) continue;
            let dropped: string[] = [];
            await this.updateProject(project.id, (current) => {
                const latest = reconcile(current.sessions);
                dropped = latest.dropped;
                return { sessions: latest.sessions };
            });
            await this.deleteSessionHistories(project.id, dropped);
        }
        if (reconcile(this.masterSessions).changed) {
            let dropped: string[] = [];
            await this.withMasterSessionsMutation(async () => {
                const latest = reconcile(this.masterSessions);
                dropped = latest.dropped;
                if (latest.changed) await this.commitMasterSessions(latest.sessions);
            });
            await this.deleteSessionHistories("master", dropped);
        }
    }

    async reconcileInterruptedSessions(instanceId: string, bootId: string): Promise<void> {
        await this.reconcileAllSessionLists(instanceId, bootId);
    }

    async markBootSessionsInterrupted(instanceId: string, bootId: string): Promise<void> {
        await this.reconcileAllSessionLists(instanceId, "__next_boot__", bootId);
    }

    // --- Projects ---

    private stripEphemeralFields(projects: Project[]): Omit<Project, "locationValid">[] {
        return projects.map(({ locationValid: _, ...rest }) => rest);
    }

    private async readProjectsRaw(unreadable?: Set<string>): Promise<Project[]> {
        let data: string;
        try {
            data = await readFile(this.config.projectsFile, "utf-8");
        } catch (error) {
            if (isMissingFileError(error)) {
                return [];
            }
            throw error;
        }

        try {
            const parsed = JSON.parse(data) as Array<Project & { sessions?: Project["sessions"] }>;
            return parsed.map((project) => ({
                ...project,
                sessions: project.sessions ?? [],
                attributes: project.attributes ?? [],
            }));
        } catch (error) {
            if (isJsonParseError(error)) {
                unreadable?.add(this.config.projectsFile);
                return [];
            }
            throw error;
        }
    }

    /** `unreadable` collects the projects file when it can't be parsed. */
    async listProjects(unreadable?: Set<string>): Promise<Project[]> {
        const projects = await this.readProjectsRaw(unreadable);

        await Promise.all(
            projects.map(async (project) => {
                try {
                    const info = await stat(project.path);
                    project.locationValid = info.isDirectory();
                } catch {
                    project.locationValid = false;
                }
            }),
        );

        return projects;
    }

    private async unlinkIfPresent(filePath: string): Promise<void> {
        await removeFileOrWrite(filePath, "");
    }

    private async removeTaskRecord(filePath: string, id: string): Promise<void> {
        const deletedAt = new Date().toISOString();
        await removeFileOrWriteJson(filePath, {
            kind: "taskflow-task-tombstone",
            version: 1,
            id,
            // Keep tombstones structurally compatible with older Taskflow
            // backends that share this directory but do not know the marker.
            // The reserved project keeps the record out of every real project.
            projectId: "__taskflow_deleted__",
            title: "Deleted task",
            description: "",
            notes: "",
            worktree: { enabled: false, path: null, branch: null, pr: null },
            sessions: [],
            attributes: [],
            createdAt: deletedAt,
            status: "archived",
            archivedAt: deletedAt,
            pinned: false,
        } satisfies TaskTombstone);
    }

    private async readTask(filePath: string): Promise<Task | null> {
        const record = await this.readTaskRecord(filePath);
        return typeof record === "object" ? record : null;
    }

    private async readTaskRecord(filePath: string): Promise<Task | "absent" | "unreadable"> {
        let data: string;
        try {
            data = await readFile(filePath, "utf-8");
        } catch (error) {
            if (isMissingFileError(error)) {
                return "absent";
            }
            throw error;
        }

        try {
            const parsed = JSON.parse(data) as unknown;
            if (isTaskTombstone(parsed)) {
                return "absent";
            }
            const task = parsed as Task;
            return {
                ...task,
                pinned: task.pinned ?? false,
                attributes: task.attributes ?? [],
                worktree: { ...task.worktree, pr: task.worktree.pr ?? null },
            };
        } catch (error) {
            if (isJsonParseError(error)) {
                // Never delete the file: reading is not a mutation, and a parse
                // failure can be transient (a half-materialised file from cloud
                // storage, a write from another process). Deleting here destroyed
                // real tasks. Leave it on disk so the next write repairs it and a
                // genuinely corrupt file stays recoverable by hand.
                console.error(`[task-store] Unparsable task file, skipping: ${filePath}`);
                return "unreadable";
            }
            throw error;
        }
    }

    /** `unreadable` collects the paths of files that can't be parsed. */
    private async readTasksFromDir(
        dirPath: string,
        projectId?: string,
        unreadable?: Set<string>,
    ): Promise<Task[]> {
        const tasks: Task[] = [];
        let files: string[];

        try {
            files = await readdir(dirPath);
        } catch (error) {
            if (isMissingFileError(error)) {
                return [];
            }
            throw error;
        }

        const jsonFiles = files.filter((file) => file.endsWith(".json"));
        const batchSize = 16;
        for (let i = 0; i < jsonFiles.length; i += batchSize) {
            const batch = jsonFiles.slice(i, i + batchSize);
            const records = await Promise.all(
                batch.map(async (file) => {
                    const path = join(dirPath, file);
                    return { path, task: await this.readTaskRecord(path) };
                }),
            );
            for (const { path, task } of records) {
                if (task === "unreadable") unreadable?.add(path);
                if (typeof task === "object" && (!projectId || task.projectId === projectId)) {
                    tasks.push(task);
                }
            }
        }

        return sortTasksByCreatedAtDesc(tasks);
    }

    async addProject(input: {
        name?: string;
        path: string;
        defaultInitCommand?: string;
    }): Promise<Project> {
        const resolvedPath = await realpath(input.path).catch(() => input.path);
        const info = await stat(resolvedPath);
        if (!info.isDirectory()) {
            throw new Error(`Project path is not a directory: ${resolvedPath}`);
        }

        return this.withProjectsMutation(async () => {
            const projects = await this.listProjects();
            const duplicate = projects.find((p) => p.path === resolvedPath);
            if (duplicate) {
                if (duplicate.hidden) {
                    duplicate.hidden = false;
                    await writeJsonAtomic(
                        this.config.projectsFile,
                        this.stripEphemeralFields(projects),
                    );
                    return duplicate;
                }
                throw new Error(`A project already exists at this path: ${duplicate.name}`);
            }
            const project: Project = {
                id: randomUUID(),
                name: input.name?.trim() || basename(resolvedPath),
                path: resolvedPath,
                sessions: [],
                attributes: [],
                createdAt: new Date().toISOString(),
                ...(input.defaultInitCommand?.trim()
                    ? { defaultInitCommand: input.defaultInitCommand.trim() }
                    : {}),
            };
            projects.push(project);
            await writeJsonAtomic(this.config.projectsFile, this.stripEphemeralFields(projects));
            return project;
        });
    }

    async getProject(id: string): Promise<Project | null> {
        const projects = await this.readProjectsRaw();
        const project = projects.find((entry) => entry.id === id) ?? null;
        if (!project) return null;
        try {
            const info = await stat(project.path);
            project.locationValid = info.isDirectory();
        } catch {
            project.locationValid = false;
        }
        return project;
    }

    async updateProject(
        id: string,
        updates:
            | Partial<
                  Pick<
                      Project,
                      | "name"
                      | "path"
                      | "sessions"
                      | "hidden"
                      | "defaultInitCommand"
                      | "prompt"
                      | "linkedProjects"
                      | "attributes"
                      | "agentAccounts"
                  >
              >
            | ((
                  project: Project,
              ) => Partial<
                  Pick<
                      Project,
                      | "name"
                      | "path"
                      | "sessions"
                      | "hidden"
                      | "defaultInitCommand"
                      | "prompt"
                      | "linkedProjects"
                      | "attributes"
                      | "agentAccounts"
                  >
              >),
    ): Promise<Project> {
        return this.withProjectsMutation(async () => {
            const projects = await this.listProjects();
            const index = projects.findIndex((p) => p.id === id);
            if (index === -1) {
                throw new NotFoundError(`Project not found: ${id}`);
            }
            const resolvedUpdates =
                typeof updates === "function" ? updates(projects[index]) : updates;

            let resolvedPath = projects[index].path;
            if (resolvedUpdates.path) {
                const rawPath = resolvedUpdates.path;
                resolvedPath = await realpath(rawPath).catch(() => rawPath);
                const info = await stat(resolvedPath);
                if (!info.isDirectory()) {
                    throw new Error(`Project path is not a directory: ${resolvedPath}`);
                }
                const duplicate = projects.find((p) => p.id !== id && p.path === resolvedPath);
                if (duplicate) {
                    throw new Error(`A project already exists at this path: ${duplicate.name}`);
                }
            }

            projects[index] = {
                ...projects[index],
                ...resolvedUpdates,
                name: resolvedUpdates.name ? resolvedUpdates.name.trim() : projects[index].name,
                path: resolvedPath,
                sessions: resolvedUpdates.sessions ?? projects[index].sessions,
                defaultInitCommand:
                    "defaultInitCommand" in resolvedUpdates
                        ? resolvedUpdates.defaultInitCommand?.trim() || undefined
                        : projects[index].defaultInitCommand,
                prompt:
                    "prompt" in resolvedUpdates
                        ? resolvedUpdates.prompt?.trim() || undefined
                        : projects[index].prompt,
                linkedProjects:
                    "linkedProjects" in resolvedUpdates
                        ? resolvedUpdates.linkedProjects
                        : projects[index].linkedProjects,
            };
            await writeJsonAtomic(this.config.projectsFile, this.stripEphemeralFields(projects));

            // Re-validate location after path change
            try {
                const info = await stat(projects[index].path);
                projects[index].locationValid = info.isDirectory();
            } catch {
                projects[index].locationValid = false;
            }

            return projects[index];
        });
    }

    async removeProject(id: string): Promise<void> {
        const project = await this.getProject(id);
        // The active ones twice, so a task that is archived or unarchived meanwhile is seen.
        const before = await this.listTasks(id);
        const archivedForProject = (await this.listArchived()).filter(
            (task) => task.projectId === id,
        );
        const taskIds = new Set([...before, ...(await this.listTasks(id))].map((task) => task.id));

        // One after the other: `deleteTask` also takes the archived copy of a task that has both.
        await Promise.all([...taskIds].map((taskId) => this.deleteTask(taskId)));
        await Promise.all(archivedForProject.map((task) => this.deleteArchived(task.id)));

        await this.withProjectsMutation(async () => {
            const projects = await this.listProjects();
            const filtered = projects.filter((p) => p.id !== id);
            await writeJsonAtomic(this.config.projectsFile, this.stripEphemeralFields(filtered));
        });
        // Last: while the project can still stay, its chats need their transcripts.
        await Promise.all(
            (project?.sessions ?? []).map((session) => this.deleteSessionHistory(id, session.id)),
        );
    }

    async reorderProjects(orderedIds: string[]): Promise<Project[]> {
        return this.withProjectsMutation(async () => {
            const projects = await this.listProjects();
            const reordered = orderProjectsByIds(projects, orderedIds);
            await writeJsonAtomic(this.config.projectsFile, this.stripEphemeralFields(reordered));
            return reordered;
        });
    }

    // --- Tasks ---

    private isSafeId(id: string): boolean {
        return /^[\w-]+$/.test(id);
    }

    private assertSafeId(id: string, label: string): void {
        if (!this.isSafeId(id)) {
            throw new Error(`Invalid ${label}: "${id}"`);
        }
    }

    private taskPath(id: string): string {
        this.assertSafeId(id, "task id");
        return join(this.config.tasksDir, `${id}.json`);
    }

    private archivePath(id: string): string {
        this.assertSafeId(id, "task id");
        return join(this.config.archiveDir, `${id}.json`);
    }

    private sessionLogPath(taskId: string, sessionId: string): string {
        this.assertSafeId(taskId, "owner id");
        this.assertSafeId(sessionId, "session id");
        return join(this.config.sessionLogsDir, `${taskId}--${sessionId}.jsonl`);
    }

    private sdkSessionLogPath(ownerId: string, sessionId: string): string {
        this.assertSafeId(ownerId, "owner id");
        this.assertSafeId(sessionId, "session id");
        return join(this.config.sessionLogsDir, `${ownerId}--${sessionId}.sdk.jsonl`);
    }

    private async writeTask(filePath: string, task: Task): Promise<void> {
        await writeJsonAtomic(filePath, task);
    }

    private async withSessionLogMutation<T>(key: string, mutation: () => Promise<T>): Promise<T> {
        const previous = this.sessionLogMutations.get(key) ?? Promise.resolve();
        let release!: () => void;
        const gate = new Promise<void>((resolve) => {
            release = resolve;
        });
        const queued = previous.catch(() => undefined).then(() => gate);

        this.sessionLogMutations.set(key, queued);
        await previous.catch(() => undefined);

        try {
            return await mutation();
        } finally {
            release();
            if (this.sessionLogMutations.get(key) === queued) {
                this.sessionLogMutations.delete(key);
            }
        }
    }

    /**
     * Byte size of each session log this process has appended to, so the
     * compaction check does not stat the file on every PTY batch. Seeded from
     * disk on first append and dropped when the log is deleted.
     */
    private sessionLogSizes = new Map<string, number>();
    // Owner lock tails: the promise each owner key's last holder resolves on release.
    private readonly ownerLockTails = new Map<string, Promise<void>>();

    async appendSessionOutput(
        taskId: string,
        sessionId: string,
        sequence: number,
        data: string,
        { grid, restart }: Pick<TerminalHistoryEntry, "grid" | "restart"> = {},
    ): Promise<void> {
        const logPath = this.sessionLogPath(taskId, sessionId);
        const entry = JSON.stringify({ sequence, data, restart, ...grid }) + "\n";
        await this.withSessionLogMutation(logPath, async () => {
            await appendFile(logPath, entry, "utf-8");
            let size = this.sessionLogSizes.get(logPath);
            if (size === undefined) {
                size = await stat(logPath).then(
                    (info) => info.size,
                    () => Buffer.byteLength(entry),
                );
            } else {
                size += Buffer.byteLength(entry);
            }
            if (size > SESSION_LOG_MAX_BYTES) {
                size = await this.compactSessionLog(logPath);
            }
            this.sessionLogSizes.set(logPath, size);
        });
    }

    /**
     * Rewrite a session log keeping only its last SESSION_LOG_KEEP_BYTES, cut
     * at a line boundary. Sequences are monotonic, so dropping the head loses
     * nothing a client can replay, and the in-memory scrollback the PTY
     * manager keeps is far smaller than what is retained here.
     */
    private async compactSessionLog(logPath: string): Promise<number> {
        const raw = await readFile(logPath);
        if (raw.byteLength <= SESSION_LOG_KEEP_BYTES) return raw.byteLength;
        const tail = tailAtLineBoundary(raw, SESSION_LOG_KEEP_BYTES);
        await writeFileAtomic(logPath, tail.toString("utf-8"));
        return tail.byteLength;
    }

    async getSessionHistory(
        taskId: string,
        sessionId: string,
    ): Promise<{ data: string; lastSequence: number }> {
        return joinTerminalHistory(await this.getSessionHistoryEntries(taskId, sessionId));
    }

    /** The end of a terminal session's log. */
    async getSessionHistoryEntries(
        taskId: string,
        sessionId: string,
    ): Promise<TerminalHistoryEntry[]> {
        const logPath = this.sessionLogPath(taskId, sessionId);

        // Only the tail is read: a long session's log can reach tens of MB and
        // a client can only ever display the last few thousand lines of it.
        // The read takes its turn in the log's mutation queue so it can never
        // overlap a compaction, which rewrites the file in place on some mounts.
        let raw: string;
        try {
            raw = await this.withSessionLogMutation(logPath, () =>
                readFileTail(logPath, SESSION_HISTORY_TAIL_BYTES),
            );
        } catch (error) {
            if (isMissingFileError(error)) return [];
            throw error;
        }

        const entries: TerminalHistoryEntry[] = [];
        for (const line of raw.split("\n")) {
            if (!line.trim()) continue;
            let saved: Partial<Omit<TerminalHistoryEntry, "grid"> & TerminalGrid> | null;
            try {
                saved = JSON.parse(line) as typeof saved;
            } catch {
                continue;
            }
            const { sequence, data, restart, cols, rows } = saved ?? {};
            const grid = { cols: cols ?? 0, rows: rows ?? 0 };
            entries.push({
                data: typeof data === "string" ? data : "",
                sequence: typeof sequence === "number" ? sequence : 0,
                ...(isTerminalGrid(grid) && { grid }),
                ...(restart && { restart }),
            });
        }
        return entries;
    }

    private async fileEndsWithNewline(filePath: string): Promise<boolean> {
        let handle: Awaited<ReturnType<typeof open>> | null = null;
        try {
            handle = await open(filePath, "r");
            const { size } = await handle.stat();
            if (size === 0) return true;
            const buf = Buffer.alloc(1);
            await handle.read(buf, 0, 1, size - 1);
            return buf[0] === 0x0a;
        } catch (error) {
            if (isMissingFileError(error)) return true;
            throw error;
        } finally {
            await handle?.close();
        }
    }

    async appendSdkSessionEvents(
        ownerId: string,
        sessionId: string,
        lines: string[],
    ): Promise<void> {
        if (lines.length === 0) return;
        const logPath = this.sdkSessionLogPath(ownerId, sessionId);
        const normalized = lines.map((line) => line.replace(/\r?\n$/, "")).filter(Boolean);
        if (normalized.length === 0) return;
        const baseChunk = normalized.join("\n") + "\n";
        await this.withSessionLogMutation(logPath, async () => {
            // If a prior crash left a torn trailing line without a newline, delimit it
            // so the first resumed record starts cleanly on its own line.
            let prefix = "";
            if (!this.sessionLogSizes.has(logPath)) {
                const endsWithNewline = await this.fileEndsWithNewline(logPath);
                if (!endsWithNewline) prefix = "\n";
            }
            const chunk = prefix + baseChunk;
            await appendFile(logPath, chunk, "utf-8");
            let size = this.sessionLogSizes.get(logPath);
            if (size === undefined) {
                size = await stat(logPath).then(
                    (info) => info.size,
                    () => Buffer.byteLength(chunk),
                );
            } else {
                size += Buffer.byteLength(chunk);
            }
            if (size > SDK_SESSION_LOG_MAX_BYTES) {
                try {
                    size = await this.compactLogToLimit(logPath, SDK_SESSION_LOG_KEEP_BYTES);
                } catch (err) {
                    console.error(`[task-store] Failed to compact SDK log ${logPath}:`, err);
                }
            }
            this.sessionLogSizes.set(logPath, size);
        });
    }

    /** Size and mtime of a session's `.sdk.jsonl`, or null when it does not exist. */
    async statSdkSessionLog(
        ownerId: string,
        sessionId: string,
    ): Promise<{ size: number; mtimeMs: number } | null> {
        try {
            const info = await stat(this.sdkSessionLogPath(ownerId, sessionId));
            return { size: info.size, mtimeMs: info.mtimeMs };
        } catch (error) {
            if (isMissingFileError(error)) return null;
            throw error;
        }
    }

    /** Whether this owner's folder of logs has anything of the session, terminal or SDK. */
    async hasSessionLog(ownerId: string, sessionId: string): Promise<boolean> {
        const sizes = await Promise.all(
            [
                this.sessionLogPath(ownerId, sessionId),
                this.sdkSessionLogPath(ownerId, sessionId),
            ].map((path) =>
                stat(path).then(
                    (info) => info.size,
                    () => 0,
                ),
            ),
        );
        return sizes.some((size) => size > 0);
    }

    readSdkChatStarter(ownerId: string, sessionId: string): Promise<string | null> {
        return readChatStarter(this.sdkSessionLogPath(ownerId, sessionId));
    }

    async readSdkSessionEvents(ownerId: string, sessionId: string): Promise<string[]> {
        const logPath = this.sdkSessionLogPath(ownerId, sessionId);
        let raw: string;
        try {
            raw = await this.withSessionLogMutation(logPath, async () => {
                const info = await stat(logPath);
                if (info.size > SDK_SESSION_LOG_MAX_BYTES) {
                    return readFileTail(logPath, SDK_SESSION_LOG_MAX_BYTES);
                }
                return readFile(logPath, "utf-8");
            });
        } catch (error) {
            if (isMissingFileError(error)) {
                return [];
            }
            throw error;
        }

        const validLines: string[] = [];
        for (const line of raw.split("\n")) {
            const trimmed = line.trim();
            if (!trimmed) continue;
            try {
                JSON.parse(trimmed);
                validLines.push(trimmed);
            } catch {
                // Tolerate a torn trailing line (or any malformed line) after a crash.
                continue;
            }
        }
        return validLines;
    }

    private async compactLogToLimit(logPath: string, keepBytes: number): Promise<number> {
        const raw = await readFile(logPath);
        if (raw.byteLength <= keepBytes) return raw.byteLength;
        if (logPath.endsWith(".sdk.jsonl")) {
            const compacted = TaskStore.compactSdkLogBuffer(raw, keepBytes);
            await writeFileAtomic(logPath, compacted.toString("utf-8"));
            return compacted.byteLength;
        }
        const tail = tailAtLineBoundary(raw, keepBytes);
        if (tail.byteLength > 0) {
            await writeFileAtomic(logPath, tail.toString("utf-8"));
            return tail.byteLength;
        }
        // Fallback when an individual trailing line exceeds `keepBytes`:
        // walk line-by-line from the end, skipping only oversized lines so
        // earlier retained history is never erased.
        const keptLines: Buffer[] = [];
        let total = 0;
        let end = raw.byteLength;
        while (end > 0) {
            const nlPos = raw.lastIndexOf(0x0a, end - 1);
            const lineStart = nlPos === -1 ? 0 : nlPos + 1;
            const lineBuf = raw.subarray(lineStart, end);
            end = nlPos === -1 ? 0 : nlPos;
            if (lineBuf.byteLength === 0) continue;
            const needed = lineBuf.byteLength + 1; // + '\n'
            if (needed > keepBytes) continue;
            if (total + needed > keepBytes) break;
            keptLines.push(lineBuf);
            total += needed;
        }
        keptLines.reverse();
        const compacted =
            keptLines.length > 0
                ? Buffer.concat([...keptLines.flatMap((line) => [line, Buffer.from("\n")])])
                : Buffer.alloc(0);
        await writeFileAtomic(logPath, compacted.toString("utf-8"));
        return compacted.byteLength;
    }

    /**
     * Compact an `.sdk.jsonl` buffer to `keepBytes` while prepending pinned
     * `session.config` / `session.usage` state checkpoints plus bounded metadata-only
     * `item.upsert` (and `turn.started`) checkpoints for any retained `item.delta` records.
     */
    static compactSdkLogBuffer(raw: Buffer, keepBytes: number): Buffer {
        const allLines: Buffer[] = [];
        let start = 0;
        while (start < raw.byteLength) {
            const nlPos = raw.indexOf(0x0a, start);
            const lineEnd = nlPos === -1 ? raw.byteLength : nlPos;
            if (lineEnd > start) {
                allLines.push(raw.subarray(start, lineEnd));
            }
            if (nlPos === -1) break;
            start = nlPos + 1;
        }

        // Walk backward to select the largest suffix of lines that fits within `keepBytes`,
        // skipping any individual line that itself exceeds `keepBytes`.
        const retainedIndices: number[] = [];
        let retainedBytes = 0;
        for (let i = allLines.length - 1; i >= 0; i -= 1) {
            const needed = allLines[i].byteLength + 1;
            if (needed > keepBytes) continue;
            if (retainedBytes + needed > keepBytes) break;
            retainedIndices.push(i);
            retainedBytes += needed;
        }
        retainedIndices.reverse();
        const retainedSet = new Set(retainedIndices);
        const retainedLines = retainedIndices.map((idx) => allLines[idx]);

        const capMetaString = (value: unknown, maxLen: number): string | undefined => {
            if (typeof value !== "string") return undefined;
            return value.length <= maxLen ? value : value.slice(0, maxLen);
        };

        const buildBoundedItemMetadataCheckpoint = (
            rawLine: Buffer,
        ): {
            itemId: string;
            kind: string;
            turnId: string;
            seq: number;
            timestamp: string;
            line: Buffer;
        } | null => {
            try {
                const parsed = JSON.parse(rawLine.toString("utf-8")) as {
                    seq?: number;
                    timestamp?: string;
                    event?: { type?: string; item?: Record<string, unknown> };
                };
                if (parsed.event?.type !== "item.upsert" || !parsed.event.item) return null;
                const item = parsed.event.item;
                if (typeof item.id !== "string" || typeof item.kind !== "string") return null;
                const base: Record<string, unknown> = {
                    id: item.id,
                    turnId: typeof item.turnId === "string" ? item.turnId : "",
                    createdAt:
                        typeof item.createdAt === "string"
                            ? item.createdAt
                            : (parsed.timestamp ?? new Date().toISOString()),
                    kind: item.kind,
                };
                switch (item.kind) {
                    case "user_message": {
                        base.text = "";
                        const attachments = boundedMediaArray(
                            item.attachments,
                            MEDIA_LIMITS.maxAttachments,
                            parseImageAttachment,
                        );
                        if (attachments) base.attachments = attachments;
                        const sender = parseMessageSender(item.sender);
                        if (sender) base.sender = sender;
                        const steer = SDK_STEER_STATES.find((state) => state === item.steer);
                        if (steer) base.steer = steer;
                        break;
                    }
                    case "assistant_message": {
                        base.text = "";
                        base.streaming = Boolean(item.streaming);
                        const generatedImages = boundedMediaArray(
                            item.generatedImages,
                            MAX_GENERATED_IMAGES,
                            parseGeneratedImage,
                        );
                        if (generatedImages) base.generatedImages = generatedImages;
                        break;
                    }
                    case "reasoning":
                        base.text = "";
                        base.streaming = Boolean(item.streaming);
                        break;
                    case "command_execution":
                        base.command = capMetaString(item.command, 4096) ?? "";
                        if (typeof item.cwd === "string") base.cwd = capMetaString(item.cwd, 2048);
                        base.status = typeof item.status === "string" ? item.status : "running";
                        base.output = "";
                        if (item.exitCode !== undefined) base.exitCode = item.exitCode;
                        break;
                    case "tool_call": {
                        base.toolName = capMetaString(item.toolName, 512) ?? "";
                        if (typeof item.inputSummary === "string") {
                            base.inputSummary = capMetaString(item.inputSummary, 1024);
                        }
                        if (typeof item.inputJson === "string") {
                            base.inputJson = capMetaString(item.inputJson, 2048);
                        }
                        base.status = typeof item.status === "string" ? item.status : "running";
                        base.output = "";
                        const outputImages = boundedMediaArray(
                            item.outputImages,
                            MEDIA_LIMITS.maxOutputImages,
                            parseOutputImage,
                        );
                        if (outputImages) base.outputImages = outputImages;
                        const htmlRender = readHtmlRenderReference(item.htmlRender);
                        if (htmlRender) base.htmlRender = htmlRender;
                        break;
                    }
                    case "file_change":
                        base.path = capMetaString(item.path, 2048) ?? "";
                        base.operation =
                            typeof item.operation === "string" ? item.operation : "edit";
                        if (typeof item.additions === "number") base.additions = item.additions;
                        if (typeof item.deletions === "number") base.deletions = item.deletions;
                        base.diff = "";
                        base.status = typeof item.status === "string" ? item.status : "running";
                        break;
                    case "file_read":
                        base.path = capMetaString(item.path, 2048) ?? "";
                        if (typeof item.startLine === "number") base.startLine = item.startLine;
                        if (typeof item.endLine === "number") base.endLine = item.endLine;
                        base.content = "";
                        base.status = typeof item.status === "string" ? item.status : "running";
                        break;
                    case "proposed_plan":
                        base.markdown = "";
                        base.streaming = Boolean(item.streaming);
                        base.status = typeof item.status === "string" ? item.status : "proposed";
                        break;
                    case "file_search":
                        base.query = capMetaString(item.query, 4096) ?? "";
                        if (typeof item.pattern === "string") {
                            base.pattern = capMetaString(item.pattern, 4096);
                        }
                        if (typeof item.totalMatches === "number") {
                            base.totalMatches = item.totalMatches;
                        }
                        base.status = typeof item.status === "string" ? item.status : "running";
                        break;
                    default:
                        return null;
                }
                const seq = typeof parsed.seq === "number" ? parsed.seq : 0;
                const timestamp = parsed.timestamp ?? new Date().toISOString();
                const checkpoint = JSON.stringify({
                    seq,
                    timestamp,
                    event: { type: "item.upsert", item: base },
                });
                return {
                    itemId: item.id,
                    kind: item.kind,
                    turnId: typeof base.turnId === "string" ? base.turnId : "",
                    seq,
                    timestamp,
                    line: Buffer.from(checkpoint, "utf-8"),
                };
            } catch {
                return null;
            }
        };

        // Identify items whose first retained event is an `item.delta` (metadata trimmed away)
        // and any turns referenced in the retained suffix without a retained `turn.started`.
        const definedItemIds = new Set<string>();
        const orphanedItemIds = new Set<string>();
        const retainedDeltaCounts = new Map<string, number>();
        const definedTurnIds = new Set<string>();
        const referencedTurnIds = new Set<string>();
        for (const line of retainedLines) {
            const text = line.toString("utf-8");
            if (
                !text.includes('"item.delta"') &&
                !text.includes('"item.upsert"') &&
                !text.includes('"turn.started"') &&
                !text.includes('"turn.completed"')
            ) {
                continue;
            }
            try {
                const parsed = JSON.parse(text) as {
                    event?: {
                        type?: string;
                        turnId?: string;
                        itemId?: string;
                        item?: { id?: string; turnId?: string };
                    };
                };
                const ev = parsed.event;
                if (!ev) continue;
                if (ev.type === "turn.started" && typeof ev.turnId === "string") {
                    definedTurnIds.add(ev.turnId);
                } else if (ev.type === "turn.completed" && typeof ev.turnId === "string") {
                    referencedTurnIds.add(ev.turnId);
                } else if (ev.type === "item.upsert" && typeof ev.item?.id === "string") {
                    definedItemIds.add(ev.item.id);
                    if (typeof ev.item.turnId === "string") referencedTurnIds.add(ev.item.turnId);
                } else if (ev.type === "item.delta" && typeof ev.itemId === "string") {
                    if (typeof ev.turnId === "string") referencedTurnIds.add(ev.turnId);
                    retainedDeltaCounts.set(
                        ev.itemId,
                        (retainedDeltaCounts.get(ev.itemId) ?? 0) + 1,
                    );
                    if (!definedItemIds.has(ev.itemId)) {
                        orphanedItemIds.add(ev.itemId);
                    }
                }
            } catch {
                continue;
            }
        }

        const missingTurnIds = new Set<string>();
        for (const turnId of referencedTurnIds) {
            if (!definedTurnIds.has(turnId)) missingTurnIds.add(turnId);
        }

        const turnCheckpoints = new Map<string, Buffer>();
        const itemCheckpoints = new Map<string, Buffer>();
        const orphanedFileSearchMeta = new Map<
            string,
            { turnId: string; seq: number; timestamp: string }
        >();
        const discardedSearchGroupStates = new Map<string, SearchGroupTrackState>();
        const trackDiscardedSearchDelta = (rawLine: Buffer): string | undefined => {
            if (orphanedFileSearchMeta.size === 0 || !rawLine.includes('"item.delta"')) {
                return undefined;
            }
            try {
                const parsed = JSON.parse(rawLine.toString("utf-8")) as {
                    event?: {
                        type?: unknown;
                        itemId?: unknown;
                        field?: unknown;
                        delta?: unknown;
                    };
                };
                const ev = parsed.event;
                if (
                    ev?.type === "item.delta" &&
                    ev.field === "output" &&
                    typeof ev.itemId === "string" &&
                    typeof ev.delta === "string" &&
                    orphanedFileSearchMeta.has(ev.itemId)
                ) {
                    const nextState = advanceSearchGroupState(
                        discardedSearchGroupStates.get(ev.itemId),
                        ev.delta,
                    );
                    if (
                        nextState.activeGroup !== undefined ||
                        nextState.pendingGroup !== undefined ||
                        nextState.partialLine.length > 0 ||
                        nextState.partialLineOversized
                    ) {
                        discardedSearchGroupStates.set(ev.itemId, nextState);
                    } else {
                        discardedSearchGroupStates.delete(ev.itemId);
                    }
                    return ev.itemId;
                }
            } catch {
                // Ignore malformed discarded lines
            }
            return undefined;
        };
        const buildSearchGroupHeaderDelta = (itemId: string, groupPath: string): Buffer | null => {
            const meta = orphanedFileSearchMeta.get(itemId);
            if (!meta) return null;
            const cappedPath = capMetaString(groupPath, 2048);
            if (!cappedPath) return null;
            return Buffer.from(
                JSON.stringify({
                    seq: meta.seq,
                    timestamp: meta.timestamp,
                    event: {
                        type: "item.delta",
                        turnId: meta.turnId,
                        itemId,
                        field: "output",
                        delta: `${cappedPath}:\n`,
                    },
                }),
                "utf-8",
            );
        };
        if (orphanedItemIds.size > 0 || missingTurnIds.size > 0) {
            for (let i = 0; i < allLines.length; i += 1) {
                if (retainedSet.has(i)) continue;
                const line = allLines[i];
                const hasUpsert = line.includes('"item.upsert"');
                const hasTurnStart = line.includes('"turn.started"');
                const hasDelta = orphanedFileSearchMeta.size > 0 && line.includes('"item.delta"');
                if (!hasUpsert && !hasTurnStart && !hasDelta) continue;
                if (hasUpsert && orphanedItemIds.size > 0) {
                    const cp = buildBoundedItemMetadataCheckpoint(line);
                    if (cp && orphanedItemIds.has(cp.itemId)) {
                        itemCheckpoints.set(cp.itemId, cp.line);
                        if (cp.kind === "file_search") {
                            orphanedFileSearchMeta.set(cp.itemId, {
                                turnId: cp.turnId,
                                seq: cp.seq,
                                timestamp: cp.timestamp,
                            });
                            discardedSearchGroupStates.delete(cp.itemId);
                        } else {
                            orphanedFileSearchMeta.delete(cp.itemId);
                            discardedSearchGroupStates.delete(cp.itemId);
                        }
                    }
                } else if (hasDelta) {
                    trackDiscardedSearchDelta(line);
                } else if (hasTurnStart && missingTurnIds.size > 0) {
                    try {
                        const parsed = JSON.parse(line.toString("utf-8")) as {
                            event?: { type?: string; turnId?: string };
                        };
                        if (
                            parsed.event?.type === "turn.started" &&
                            typeof parsed.event.turnId === "string" &&
                            missingTurnIds.has(parsed.event.turnId) &&
                            line.byteLength <= 4096
                        ) {
                            turnCheckpoints.set(parsed.event.turnId, line);
                        }
                    } catch {
                        // Ignore malformed discarded lines
                    }
                }
            }
        }

        // Preserve the latest effective `session.config` (policy/mode/model/effort) and
        // cumulative `session.usage` from any discarded prefix lines so compaction can never
        // revert a mid-session approval-policy change or drop cumulative usage on resume.
        let discardedConfig: Map<string, string> | undefined;
        let discardedContextDelivered: boolean | undefined;
        let discardedDefaultModel: string | undefined;
        let discardedDefaultEffort: string | undefined;
        let discardedConfigMeta: { seq: number; timestamp: string } | undefined;
        const discardedActiveTurnIds = new Set<string>();
        const discardedTurnStartLines = new Map<string, Buffer>();
        const discardedCompletedTurnLines = new Map<string, Buffer>();
        let discardedSessionUsage: Record<string, unknown> | undefined;
        let discardedLiveSessionUsage: Record<string, unknown> | undefined;
        let discardedPendingTurnUsage: Record<string, unknown> | undefined;
        let discardedSettledUsageMeta: { seq: number; timestamp: string } | undefined;
        let discardedLiveUsageMeta: { seq: number; timestamp: string } | undefined;
        let discardedQueueCheckpointLine: Buffer | undefined;
        const isQueueCheckpointLine = (rawLine: Buffer): boolean => {
            if (!rawLine.includes('"queue.checkpoint"')) return false;
            try {
                const parsed = JSON.parse(rawLine.toString("utf-8")) as { kind?: unknown };
                return parsed.kind === "queue.checkpoint";
            } catch {
                return false;
            }
        };
        let lastRetainedQueueCheckpointIndex = -1;
        for (let i = retainedLines.length - 1; i >= 0; i -= 1) {
            if (isQueueCheckpointLine(retainedLines[i])) {
                lastRetainedQueueCheckpointIndex = i;
                break;
            }
        }

        // A key request that isn't settled is kept whole: its card or its answer would be lost.
        const discardedSecretRequestLines = new Map<string, Buffer>();
        const lastRetainedSecretRequestIndex = new Map<string, number>();
        retainedLines.forEach((line, i) => {
            const request = readSecretRequestRecord(line);
            if (request) lastRetainedSecretRequestIndex.set(request.id, i);
        });

        const addUsageRecords = (
            base: Record<string, unknown> | undefined,
            delta: Record<string, unknown>,
        ): Record<string, unknown> => {
            const next: Record<string, unknown> = { ...(base ?? {}), ...delta };
            for (const key of [
                "inputTokens",
                "outputTokens",
                "cacheReadTokens",
                "cacheWriteTokens",
                "totalCostUsd",
            ] as const) {
                const a = base?.[key];
                const b = delta[key];
                const numA = typeof a === "number" && Number.isFinite(a) ? a : undefined;
                const numB = typeof b === "number" && Number.isFinite(b) ? b : undefined;
                if (numA !== undefined || numB !== undefined) {
                    next[key] = (numA ?? 0) + (numB ?? 0);
                }
            }
            return next;
        };

        const absorbDiscardedSessionState = (rawLine: Buffer): void => {
            if (rawLine.includes('"queue.checkpoint"')) {
                try {
                    const parsed = JSON.parse(rawLine.toString("utf-8")) as { kind?: unknown };
                    if (parsed.kind === "queue.checkpoint" && rawLine.byteLength <= keepBytes) {
                        discardedQueueCheckpointLine = rawLine;
                    }
                } catch {
                    // Ignore malformed discarded lines
                }
                return;
            }
            const request = readSecretRequestRecord(rawLine);
            if (request) {
                if (isUnsettledSecretRequest(request)) {
                    discardedSecretRequestLines.set(request.id, rawLine);
                } else {
                    discardedSecretRequestLines.delete(request.id);
                }
                return;
            }
            const hasConfig = rawLine.includes('"session.config"');
            const hasUsage =
                rawLine.includes('"session.usage"') ||
                rawLine.includes('"turn.started"') ||
                rawLine.includes('"turn.completed"');
            if (!hasConfig && !hasUsage) return;
            try {
                const parsed = JSON.parse(rawLine.toString("utf-8")) as {
                    seq?: unknown;
                    timestamp?: unknown;
                    event?: {
                        type?: unknown;
                        turnId?: unknown;
                        config?: unknown;
                        usage?: unknown;
                    };
                };
                const ev = parsed.event;
                if (!ev) return;
                const seq = typeof parsed.seq === "number" ? parsed.seq : 0;
                const timestamp =
                    typeof parsed.timestamp === "string"
                        ? parsed.timestamp
                        : new Date().toISOString();
                if (ev.type === "turn.started" && typeof ev.turnId === "string") {
                    if (discardedActiveTurnIds.size > 0) {
                        // A new turn starting supersedes any crashed turn lacking `turn.completed`.
                        if (discardedLiveSessionUsage !== undefined) {
                            discardedSessionUsage = {
                                ...(discardedSessionUsage ?? {}),
                                ...discardedLiveSessionUsage,
                            };
                            discardedPendingTurnUsage = undefined;
                            discardedLiveSessionUsage = undefined;
                            discardedSettledUsageMeta = discardedLiveUsageMeta ?? {
                                seq,
                                timestamp,
                            };
                            discardedLiveUsageMeta = undefined;
                        }
                        discardedActiveTurnIds.clear();
                        discardedTurnStartLines.clear();
                    }
                    discardedActiveTurnIds.add(ev.turnId);
                    if (rawLine.byteLength <= 4096) {
                        discardedTurnStartLines.set(ev.turnId, rawLine);
                    }
                    return;
                }
                if (
                    ev.type === "session.config" &&
                    typeof ev.config === "object" &&
                    ev.config !== null &&
                    !Array.isArray(ev.config)
                ) {
                    const cfg = ev.config as Record<string, unknown>;
                    const next = new Map<string, string>(discardedConfig ?? []);
                    for (const key of [
                        "model",
                        "effort",
                        "mode",
                        "permissionMode",
                        "approvalPolicy",
                        "sandbox",
                    ] as const) {
                        const val = cfg[key];
                        if (val === "") {
                            if (key === "effort") {
                                // Preserve explicit effort reset/clear sentinel across compaction.
                                next.set(key, "");
                            } else {
                                next.delete(key);
                            }
                        } else if (typeof val === "string") {
                            const capped = capMetaString(val, 256);
                            if (capped !== undefined) next.set(key, capped);
                        }
                    }
                    const rawOpts = cfg.options;
                    if (
                        typeof rawOpts === "object" &&
                        rawOpts !== null &&
                        !Array.isArray(rawOpts)
                    ) {
                        const optsRec = rawOpts as Record<string, unknown>;
                        if (typeof optsRec.taskflowContextDelivered === "boolean") {
                            discardedContextDelivered = optsRec.taskflowContextDelivered;
                        }
                        if (optsRec.taskflowDefaultModel === "") {
                            discardedDefaultModel = undefined;
                        } else if (typeof optsRec.taskflowDefaultModel === "string") {
                            const capped = capMetaString(optsRec.taskflowDefaultModel, 256);
                            if (capped !== undefined) discardedDefaultModel = capped;
                        }
                        if (optsRec.taskflowDefaultEffort === "") {
                            discardedDefaultEffort = undefined;
                        } else if (typeof optsRec.taskflowDefaultEffort === "string") {
                            const capped = capMetaString(optsRec.taskflowDefaultEffort, 256);
                            if (capped !== undefined) discardedDefaultEffort = capped;
                        }
                    }
                    discardedConfig = next;
                    discardedConfigMeta = { seq, timestamp };
                } else if (
                    ev.type === "session.usage" &&
                    typeof ev.usage === "object" &&
                    ev.usage !== null &&
                    !Array.isArray(ev.usage)
                ) {
                    const usageRec = ev.usage as Record<string, unknown>;
                    if (discardedActiveTurnIds.size > 0) {
                        discardedLiveSessionUsage = {
                            ...(discardedLiveSessionUsage ?? {}),
                            ...usageRec,
                        };
                        discardedLiveUsageMeta = { seq, timestamp };
                    } else {
                        discardedSessionUsage = {
                            ...(discardedSessionUsage ?? {}),
                            ...usageRec,
                        };
                        discardedPendingTurnUsage = undefined;
                        discardedLiveSessionUsage = undefined;
                        discardedLiveUsageMeta = undefined;
                        discardedSettledUsageMeta = { seq, timestamp };
                    }
                } else if (ev.type === "turn.completed") {
                    if (typeof ev.turnId === "string") {
                        discardedActiveTurnIds.delete(ev.turnId);
                        discardedTurnStartLines.delete(ev.turnId);
                        const status =
                            typeof (ev as Record<string, unknown>).status === "string"
                                ? ((ev as Record<string, unknown>).status as string)
                                : "completed";
                        const finishedAt =
                            typeof (ev as Record<string, unknown>).finishedAt === "string"
                                ? ((ev as Record<string, unknown>).finishedAt as string)
                                : timestamp;
                        discardedCompletedTurnLines.set(
                            ev.turnId,
                            Buffer.from(
                                JSON.stringify({
                                    seq,
                                    timestamp,
                                    event: {
                                        type: "turn.completed",
                                        turnId: ev.turnId,
                                        status,
                                        finishedAt,
                                    },
                                }),
                                "utf-8",
                            ),
                        );
                    }
                    if (
                        typeof ev.usage === "object" &&
                        ev.usage !== null &&
                        !Array.isArray(ev.usage)
                    ) {
                        const usageRec = ev.usage as Record<string, unknown>;
                        if (discardedLiveSessionUsage !== undefined) {
                            discardedSessionUsage = {
                                ...(discardedSessionUsage ?? {}),
                                ...pickSdkContextUsage(discardedLiveSessionUsage),
                                ...(usageRec.totalCostUsd === undefined &&
                                discardedLiveSessionUsage.totalCostUsd !== undefined
                                    ? { totalCostUsd: discardedLiveSessionUsage.totalCostUsd }
                                    : {}),
                            };
                        }
                        discardedPendingTurnUsage = addUsageRecords(
                            discardedPendingTurnUsage,
                            usageRec,
                        );
                        discardedLiveSessionUsage = undefined;
                        discardedLiveUsageMeta = undefined;
                        discardedSettledUsageMeta = { seq, timestamp };
                    } else if (discardedLiveSessionUsage !== undefined) {
                        discardedSessionUsage = {
                            ...(discardedSessionUsage ?? {}),
                            ...discardedLiveSessionUsage,
                        };
                        discardedLiveSessionUsage = undefined;
                        discardedLiveUsageMeta = undefined;
                        discardedSettledUsageMeta = { seq, timestamp };
                    }
                }
            } catch {
                // Ignore malformed discarded lines
            }
        };

        for (let i = 0; i < allLines.length; i += 1) {
            if (!retainedSet.has(i)) {
                absorbDiscardedSessionState(allLines[i]);
            }
        }

        let tailStart = 0;

        const buildPinnedStateLines = (): { lines: Buffer[]; pinnedTurnIds: Set<string> } => {
            const pinned: Buffer[] = [];
            const pinnedTurnIds = new Set<string>();
            if (lastRetainedQueueCheckpointIndex < tailStart && discardedQueueCheckpointLine) {
                pinned.push(discardedQueueCheckpointLine);
            }
            for (const [requestId, line] of discardedSecretRequestLines) {
                const retainedAt = lastRetainedSecretRequestIndex.get(requestId) ?? -1;
                if (retainedAt < tailStart) pinned.push(line);
            }
            if (
                ((discardedConfig && discardedConfig.size > 0) ||
                    discardedContextDelivered !== undefined ||
                    discardedDefaultModel !== undefined ||
                    discardedDefaultEffort !== undefined) &&
                discardedConfigMeta
            ) {
                const pinnedConfig: Record<string, unknown> = discardedConfig
                    ? Object.fromEntries(discardedConfig)
                    : {};
                const pinnedOptions: Record<string, unknown> = {};
                if (discardedContextDelivered !== undefined) {
                    pinnedOptions.taskflowContextDelivered = discardedContextDelivered;
                }
                if (discardedDefaultModel !== undefined) {
                    pinnedOptions.taskflowDefaultModel = discardedDefaultModel;
                }
                if (discardedDefaultEffort !== undefined) {
                    pinnedOptions.taskflowDefaultEffort = discardedDefaultEffort;
                }
                if (Object.keys(pinnedOptions).length > 0) {
                    pinnedConfig.options = pinnedOptions;
                }
                pinned.push(
                    Buffer.from(
                        JSON.stringify({
                            seq: discardedConfigMeta.seq,
                            timestamp: discardedConfigMeta.timestamp,
                            event: {
                                type: "session.config",
                                config: pinnedConfig,
                            },
                        }),
                        "utf-8",
                    ),
                );
            }
            const reconciledSettledUsage =
                discardedPendingTurnUsage !== undefined
                    ? discardedSessionUsage !== undefined
                        ? addUsageRecords(discardedSessionUsage, discardedPendingTurnUsage)
                        : discardedPendingTurnUsage
                    : discardedSessionUsage;
            // Always emit settled pre-turn usage BEFORE any active `turn.started` checkpoint, and
            // emit live in-turn usage AFTER `turn.started` so recovery retains live cumulative cost
            // when a turn completes in the tail without ever double-counting active-turn tokens.
            if (
                reconciledSettledUsage &&
                Object.keys(reconciledSettledUsage).length > 0 &&
                discardedSettledUsageMeta
            ) {
                pinned.push(
                    Buffer.from(
                        JSON.stringify({
                            seq: discardedSettledUsageMeta.seq,
                            timestamp: discardedSettledUsageMeta.timestamp,
                            event: { type: "session.usage", usage: reconciledSettledUsage },
                        }),
                        "utf-8",
                    ),
                );
            }
            if (discardedActiveTurnIds.size > 0) {
                for (const turnId of discardedActiveTurnIds) {
                    const turnStartBuf = discardedTurnStartLines.get(turnId);
                    if (turnStartBuf) {
                        pinned.push(turnStartBuf);
                        pinnedTurnIds.add(turnId);
                    }
                }
                if (
                    pinnedTurnIds.size > 0 &&
                    discardedLiveSessionUsage &&
                    Object.keys(discardedLiveSessionUsage).length > 0 &&
                    discardedLiveUsageMeta
                ) {
                    const liveUsage = {
                        ...(reconciledSettledUsage ?? {}),
                        ...discardedLiveSessionUsage,
                    };
                    pinned.push(
                        Buffer.from(
                            JSON.stringify({
                                seq: discardedLiveUsageMeta.seq,
                                timestamp: discardedLiveUsageMeta.timestamp,
                                event: { type: "session.usage", usage: liveUsage },
                            }),
                            "utf-8",
                        ),
                    );
                }
            }
            return { lines: pinned, pinnedTurnIds };
        };

        const maxPrefixBytes = Math.floor(keepBytes / 4);
        let pinnedState = buildPinnedStateLines();
        let pinnedStateLines = pinnedState.lines;
        let pinnedStateBytes = pinnedStateLines.reduce((sum, buf) => sum + buf.byteLength + 1, 0);
        // Historical turn checkpoints MUST precede `pinnedStateLines` (and close completed turns
        // without replaying usage) so they can never be parsed as a new turn after active live usage.
        const historicalTurnLines: Buffer[] = [];
        let historicalTurnBytes = 0;
        for (const [turnId, cp] of turnCheckpoints.entries()) {
            if (pinnedState.pinnedTurnIds.has(turnId)) continue;
            const completionBuf = discardedCompletedTurnLines.get(turnId);
            const needed = cp.byteLength + 1 + (completionBuf ? completionBuf.byteLength + 1 : 0);
            if (pinnedStateBytes + historicalTurnBytes + needed > maxPrefixBytes) break;
            historicalTurnLines.push(cp);
            if (completionBuf) historicalTurnLines.push(completionBuf);
            historicalTurnBytes += needed;
        }
        const itemPrefixLines: Buffer[] = [];
        const presentItemCheckpoints = new Map<string, Buffer>();
        const itemCheckpointPrefixIndex = new Map<string, number>();
        const searchHeaderPrefixIndex = new Map<string, number>();
        let itemPrefixBytes = 0;
        for (const [itemId, cp] of itemCheckpoints.entries()) {
            const groupPath = discardedSearchGroupStates.get(itemId)?.activeGroup;
            const headerDelta =
                groupPath !== undefined ? buildSearchGroupHeaderDelta(itemId, groupPath) : null;
            const needed = cp.byteLength + 1 + (headerDelta ? headerDelta.byteLength + 1 : 0);
            if (
                pinnedStateBytes + historicalTurnBytes + itemPrefixBytes + needed >
                maxPrefixBytes
            ) {
                break;
            }
            itemCheckpointPrefixIndex.set(itemId, itemPrefixLines.length);
            itemPrefixLines.push(cp);
            presentItemCheckpoints.set(itemId, cp);
            itemPrefixBytes += cp.byteLength + 1;
            if (headerDelta) {
                searchHeaderPrefixIndex.set(itemId, itemPrefixLines.length);
                itemPrefixLines.push(headerDelta);
                itemPrefixBytes += headerDelta.byteLength + 1;
            }
        }

        const syncSearchHeaderDelta = (itemId: string, enforceKeepBytes = false): void => {
            const groupPath = discardedSearchGroupStates.get(itemId)?.activeGroup;
            const existingIdx = searchHeaderPrefixIndex.get(itemId);
            const nextBuf =
                groupPath !== undefined ? buildSearchGroupHeaderDelta(itemId, groupPath) : null;
            if (existingIdx !== undefined) {
                const prevBuf = itemPrefixLines[existingIdx];
                const growth = nextBuf ? nextBuf.byteLength - prevBuf.byteLength : 0;
                if (
                    nextBuf &&
                    (growth <= 0 ||
                        (pinnedStateBytes + historicalTurnBytes + itemPrefixBytes + growth <=
                            maxPrefixBytes &&
                            (!enforceKeepBytes ||
                                pinnedStateBytes +
                                    historicalTurnBytes +
                                    itemPrefixBytes +
                                    growth +
                                    retainedBytes <=
                                    keepBytes)))
                ) {
                    itemPrefixBytes += growth;
                    itemPrefixLines[existingIdx] = nextBuf;
                } else {
                    itemPrefixBytes -= prevBuf.byteLength + 1;
                    itemPrefixLines.splice(existingIdx, 1);
                    searchHeaderPrefixIndex.delete(itemId);
                    for (const [key, idx] of searchHeaderPrefixIndex.entries()) {
                        if (idx > existingIdx) searchHeaderPrefixIndex.set(key, idx - 1);
                    }
                    for (const [key, idx] of itemCheckpointPrefixIndex.entries()) {
                        if (idx > existingIdx) itemCheckpointPrefixIndex.set(key, idx - 1);
                    }
                }
            } else if (
                nextBuf &&
                presentItemCheckpoints.has(itemId) &&
                pinnedStateBytes + historicalTurnBytes + itemPrefixBytes + nextBuf.byteLength + 1 <=
                    maxPrefixBytes &&
                (!enforceKeepBytes ||
                    pinnedStateBytes +
                        historicalTurnBytes +
                        itemPrefixBytes +
                        nextBuf.byteLength +
                        1 +
                        retainedBytes <=
                        keepBytes)
            ) {
                searchHeaderPrefixIndex.set(itemId, itemPrefixLines.length);
                itemPrefixLines.push(nextBuf);
                itemPrefixBytes += nextBuf.byteLength + 1;
            }
        };

        const reservedHeaderGrowthBytes = (): number => {
            let reserve = 0;
            for (const [itemId, st] of discardedSearchGroupStates.entries()) {
                if (
                    presentItemCheckpoints.has(itemId) &&
                    (st.partialLine.length > 0 ||
                        st.partialLineOversized ||
                        st.pendingGroup !== undefined ||
                        (st.activeGroup !== undefined && !searchHeaderPrefixIndex.has(itemId)))
                ) {
                    reserve += 2560;
                }
            }
            return reserve;
        };

        // Trim oldest retained lines if prepending checkpoints pushed total over keepBytes.
        while (
            pinnedStateBytes +
                historicalTurnBytes +
                itemPrefixBytes +
                reservedHeaderGrowthBytes() +
                retainedBytes >
                keepBytes &&
            tailStart < retainedLines.length - 1
        ) {
            const dropped = retainedLines[tailStart];
            tailStart += 1;
            retainedBytes -= dropped.byteLength + 1;
            absorbDiscardedSessionState(dropped);
            pinnedState = buildPinnedStateLines();
            pinnedStateLines = pinnedState.lines;
            pinnedStateBytes = pinnedStateLines.reduce((sum, buf) => sum + buf.byteLength + 1, 0);
            // If we just dropped an `item.upsert` whose item still has deltas in the remaining tail
            // (or already has an older checkpoint in `itemPrefixLines`), keep or replace its bounded
            // metadata checkpoint with the latest discarded upsert so kind/status upgrades survive.
            if (dropped.includes('"item.upsert"')) {
                const cp = buildBoundedItemMetadataCheckpoint(dropped);
                if (cp) {
                    const existingIdx = itemCheckpointPrefixIndex.get(cp.itemId);
                    const updateSearchCheckpointMeta = (): void => {
                        if (cp.kind === "file_search") {
                            orphanedFileSearchMeta.set(cp.itemId, {
                                turnId: cp.turnId,
                                seq: cp.seq,
                                timestamp: cp.timestamp,
                            });
                        } else {
                            orphanedFileSearchMeta.delete(cp.itemId);
                        }
                        discardedSearchGroupStates.delete(cp.itemId);
                        syncSearchHeaderDelta(cp.itemId);
                    };
                    if (existingIdx !== undefined) {
                        const prevBuf = itemPrefixLines[existingIdx];
                        const deltaBytes = cp.line.byteLength - prevBuf.byteLength;
                        if (
                            pinnedStateBytes + historicalTurnBytes + itemPrefixBytes + deltaBytes <=
                            maxPrefixBytes
                        ) {
                            itemCheckpoints.set(cp.itemId, cp.line);
                            presentItemCheckpoints.set(cp.itemId, cp.line);
                            itemPrefixLines[existingIdx] = cp.line;
                            itemPrefixBytes += deltaBytes;
                            updateSearchCheckpointMeta();
                        }
                    } else if (
                        (retainedDeltaCounts.get(cp.itemId) ?? 0) > 0 &&
                        pinnedStateBytes +
                            historicalTurnBytes +
                            itemPrefixBytes +
                            cp.line.byteLength +
                            1 <=
                            maxPrefixBytes
                    ) {
                        itemCheckpoints.set(cp.itemId, cp.line);
                        presentItemCheckpoints.set(cp.itemId, cp.line);
                        itemCheckpointPrefixIndex.set(cp.itemId, itemPrefixLines.length);
                        itemPrefixLines.push(cp.line);
                        itemPrefixBytes += cp.line.byteLength + 1;
                        updateSearchCheckpointMeta();
                    }
                }
            } else if (dropped.includes('"item.delta"')) {
                try {
                    const parsed = JSON.parse(dropped.toString("utf-8")) as {
                        event?: { type?: unknown; itemId?: unknown };
                    };
                    if (
                        parsed.event?.type === "item.delta" &&
                        typeof parsed.event.itemId === "string"
                    ) {
                        const remaining = (retainedDeltaCounts.get(parsed.event.itemId) ?? 0) - 1;
                        if (remaining > 0) {
                            retainedDeltaCounts.set(parsed.event.itemId, remaining);
                        } else {
                            retainedDeltaCounts.delete(parsed.event.itemId);
                        }
                    }
                } catch {
                    // Ignore malformed line
                }
                const updatedSearchId = trackDiscardedSearchDelta(dropped);
                if (updatedSearchId !== undefined) {
                    syncSearchHeaderDelta(updatedSearchId);
                }
            }
        }
        while (
            pinnedStateBytes + historicalTurnBytes + itemPrefixBytes + retainedBytes > keepBytes &&
            itemPrefixLines.length > 0
        ) {
            const dropped = itemPrefixLines.shift();
            if (dropped) {
                itemPrefixBytes -= dropped.byteLength + 1;
                for (const [itemId, cpBuf] of presentItemCheckpoints.entries()) {
                    if (cpBuf === dropped) {
                        presentItemCheckpoints.delete(itemId);
                        break;
                    }
                }
            }
            for (const [key, idx] of [...searchHeaderPrefixIndex.entries()]) {
                if (idx === 0) searchHeaderPrefixIndex.delete(key);
                else searchHeaderPrefixIndex.set(key, idx - 1);
            }
            for (const [key, idx] of [...itemCheckpointPrefixIndex.entries()]) {
                if (idx === 0) itemCheckpointPrefixIndex.delete(key);
                else itemCheckpointPrefixIndex.set(key, idx - 1);
            }
        }
        while (
            pinnedStateBytes + historicalTurnBytes + itemPrefixBytes + retainedBytes > keepBytes &&
            historicalTurnLines.length > 0
        ) {
            const dropped = historicalTurnLines.shift();
            if (dropped) historicalTurnBytes -= dropped.byteLength + 1;
        }
        while (pinnedStateBytes + retainedBytes > keepBytes && tailStart < retainedLines.length) {
            const dropped = retainedLines[tailStart];
            tailStart += 1;
            retainedBytes -= dropped.byteLength + 1;
            absorbDiscardedSessionState(dropped);
            pinnedState = buildPinnedStateLines();
            pinnedStateLines = pinnedState.lines;
            pinnedStateBytes = pinnedStateLines.reduce((sum, buf) => sum + buf.byteLength + 1, 0);
        }

        // Retry any active search group header that was deferred while the tail was still trimming.
        for (const [itemId, st] of discardedSearchGroupStates.entries()) {
            if (
                presentItemCheckpoints.has(itemId) &&
                st.activeGroup !== undefined &&
                !searchHeaderPrefixIndex.has(itemId)
            ) {
                syncSearchHeaderDelta(itemId, true);
            }
        }

        const midLineTrimStates = new Map<string, SearchGroupTrackState>();
        for (const [itemId, st] of discardedSearchGroupStates.entries()) {
            if (
                presentItemCheckpoints.has(itemId) &&
                (st.partialLine.length > 0 || st.partialLineOversized)
            ) {
                midLineTrimStates.set(itemId, st);
            }
        }
        const rawTail = retainedLines.slice(tailStart);
        let finalTail = rawTail;
        if (midLineTrimStates.size > 0) {
            finalTail = [];
            for (const line of rawTail) {
                if (midLineTrimStates.size === 0) {
                    finalTail.push(line);
                    continue;
                }
                if (!line.includes('"item.delta"') && !line.includes('"item.upsert"')) {
                    finalTail.push(line);
                    continue;
                }
                try {
                    const parsed = JSON.parse(line.toString("utf-8")) as {
                        event?: {
                            type?: unknown;
                            itemId?: unknown;
                            field?: unknown;
                            delta?: unknown;
                            item?: { id?: unknown };
                        };
                    };
                    const ev = parsed.event;
                    if (
                        ev?.type === "item.upsert" &&
                        typeof ev.item?.id === "string" &&
                        midLineTrimStates.has(ev.item.id)
                    ) {
                        midLineTrimStates.delete(ev.item.id);
                        finalTail.push(line);
                        continue;
                    }
                    if (
                        ev?.type === "item.delta" &&
                        ev.field === "output" &&
                        typeof ev.itemId === "string" &&
                        typeof ev.delta === "string" &&
                        midLineTrimStates.has(ev.itemId)
                    ) {
                        const prevSt = midLineTrimStates.get(ev.itemId);
                        const nlIdx = ev.delta.indexOf("\n");
                        if (nlIdx === -1) {
                            midLineTrimStates.set(
                                ev.itemId,
                                advanceSearchGroupState(prevSt, ev.delta),
                            );
                            continue;
                        }
                        // Reassemble the split line across the compaction boundary before trimming
                        // it so a split filename header (e.g. `src/ne` + `w.ts:\n`) updates the
                        // active group header instead of leaving the previous file's header active.
                        const nextSt = advanceSearchGroupState(
                            prevSt,
                            ev.delta.slice(0, nlIdx + 1),
                        );
                        midLineTrimStates.delete(ev.itemId);
                        if (nextSt.activeGroup !== undefined || nextSt.pendingGroup !== undefined) {
                            discardedSearchGroupStates.set(ev.itemId, nextSt);
                        } else {
                            discardedSearchGroupStates.delete(ev.itemId);
                        }
                        syncSearchHeaderDelta(ev.itemId, true);
                        const trimmed = ev.delta.slice(nlIdx + 1);
                        if (trimmed.length > 0) {
                            ev.delta = trimmed;
                            finalTail.push(Buffer.from(JSON.stringify(parsed), "utf-8"));
                        }
                        continue;
                    }
                } catch {
                    // Keep unparseable line as-is
                }
                finalTail.push(line);
            }
        }

        // Resolve any extensionless header candidate (e.g. `Dockerfile:`) whose confirming
        // `Line N:` row starts inside `finalTail` without modifying `finalTail` lines.
        const pendingGroupProbes = new Map<
            string,
            { candidate: string; partialLine: string; partialLineOversized: boolean }
        >();
        for (const [itemId, st] of discardedSearchGroupStates.entries()) {
            if (presentItemCheckpoints.has(itemId) && st.pendingGroup !== undefined) {
                pendingGroupProbes.set(itemId, {
                    candidate: st.pendingGroup,
                    partialLine: "",
                    partialLineOversized: false,
                });
            }
        }
        if (pendingGroupProbes.size > 0) {
            const settlePendingGroup = (itemId: string, candidate: string, firstLine: string) => {
                pendingGroupProbes.delete(itemId);
                if (isSearchGroupMatchLine(firstLine)) {
                    discardedSearchGroupStates.set(itemId, {
                        activeGroup: candidate,
                        partialLine: "",
                        partialLineOversized: false,
                    });
                } else {
                    discardedSearchGroupStates.delete(itemId);
                }
                syncSearchHeaderDelta(itemId, true);
            };
            for (const line of finalTail) {
                if (pendingGroupProbes.size === 0) break;
                if (!line.includes('"item.delta"') && !line.includes('"item.upsert"')) {
                    continue;
                }
                try {
                    const parsed = JSON.parse(line.toString("utf-8")) as {
                        event?: {
                            type?: unknown;
                            itemId?: unknown;
                            field?: unknown;
                            delta?: unknown;
                            item?: { id?: unknown };
                        };
                    };
                    const ev = parsed.event;
                    if (
                        ev?.type === "item.upsert" &&
                        typeof ev.item?.id === "string" &&
                        pendingGroupProbes.has(ev.item.id)
                    ) {
                        pendingGroupProbes.delete(ev.item.id);
                        continue;
                    }
                    if (
                        ev?.type === "item.delta" &&
                        ev.field === "output" &&
                        typeof ev.itemId === "string" &&
                        typeof ev.delta === "string" &&
                        pendingGroupProbes.has(ev.itemId)
                    ) {
                        const probe = pendingGroupProbes.get(ev.itemId);
                        if (!probe) continue;
                        let pos = 0;
                        const text = ev.delta;
                        const len = text.length;
                        while (pos < len) {
                            const nl = text.indexOf("\n", pos);
                            if (nl === -1) {
                                const tail = text.slice(pos);
                                if (!probe.partialLineOversized) {
                                    if (probe.partialLine.length + tail.length <= 4096) {
                                        probe.partialLine += tail;
                                    } else {
                                        probe.partialLine = (probe.partialLine + tail).slice(0, 64);
                                        probe.partialLineOversized = true;
                                    }
                                }
                                break;
                            }
                            const seg = text.slice(pos, nl);
                            pos = nl + 1;
                            const fullLine = probe.partialLineOversized
                                ? probe.partialLine
                                : probe.partialLine + seg;
                            probe.partialLine = "";
                            probe.partialLineOversized = false;
                            const trimmed = fullLine.trim();
                            if (trimmed.length === 0 || trimmed === "--") continue;
                            settlePendingGroup(ev.itemId, probe.candidate, trimmed);
                            break;
                        }
                    }
                } catch {
                    continue;
                }
            }
            for (const [itemId, probe] of pendingGroupProbes.entries()) {
                const trimmed = probe.partialLine.trim();
                if (trimmed.length > 0 && trimmed !== "--") {
                    settlePendingGroup(itemId, probe.candidate, trimmed);
                }
            }
        }

        const finalLines = [
            ...historicalTurnLines,
            ...pinnedStateLines,
            ...itemPrefixLines,
            ...finalTail,
        ];
        if (finalLines.length === 0) return Buffer.alloc(0);
        const nl = Buffer.from("\n");
        const parts: Buffer[] = [];
        for (const line of finalLines) {
            parts.push(line, nl);
        }
        return Buffer.concat(parts);
    }

    async deleteSessionHistory(taskId: string, sessionId: string): Promise<void> {
        await Promise.all([
            this.discardSessionOutput(taskId, sessionId),
            this.discardSdkTranscript(taskId, sessionId),
            this.removeMediaStores([sessionId]),
        ]);
    }

    /** Delete only a terminal session's output log. */
    async discardSessionOutput(ownerId: string, sessionId: string): Promise<void> {
        await this.discardSessionLog(this.sessionLogPath(ownerId, sessionId));
    }

    private async discardSessionLog(logPath: string): Promise<void> {
        await this.withSessionLogMutation(logPath, async () => {
            this.sessionLogSizes.delete(logPath);
            await removeFileOrWrite(logPath, "", this.fileOperations);
        });
    }

    /**
     * Re-key a session's log to a new owner. Holds both paths' mutation
     * queues (in a fixed order, so two opposite moves cannot deadlock), so an
     * append already queued on the old path lands before the rename.
     */
    async moveSessionHistory(
        fromOwnerId: string,
        toOwnerId: string,
        sessionId: string,
    ): Promise<void> {
        const pairs: Array<[string, string]> = [
            [
                this.sessionLogPath(fromOwnerId, sessionId),
                this.sessionLogPath(toOwnerId, sessionId),
            ],
            [
                this.sdkSessionLogPath(fromOwnerId, sessionId),
                this.sdkSessionLogPath(toOwnerId, sessionId),
            ],
        ];
        for (const [from, to] of pairs) {
            if (from === to) continue;
            const [first, second] = from < to ? [from, to] : [to, from];
            await this.withSessionLogMutation(first, () =>
                this.withSessionLogMutation(second, async () => {
                    await this.renameSessionLog(from, to);
                    const size = this.sessionLogSizes.get(from);
                    this.sessionLogSizes.delete(from);
                    if (size === undefined) this.sessionLogSizes.delete(to);
                    else this.sessionLogSizes.set(to, size);
                }),
            );
        }
    }

    /** Move a closed session's SDK transcript out of `session-logs`. No-op when there is none. */
    async detachSdkTranscript(ownerId: string, sessionId: string, toPath: string): Promise<void> {
        const logPath = this.sdkSessionLogPath(ownerId, sessionId);
        await this.withSessionLogMutation(logPath, async () => {
            await this.renameSessionLog(logPath, toPath);
            this.sessionLogSizes.delete(logPath);
        });
    }

    /** Move a transcript that was detached back into `session-logs`. No-op when there is none. */
    async attachSdkTranscript(fromPath: string, ownerId: string, sessionId: string): Promise<void> {
        const logPath = this.sdkSessionLogPath(ownerId, sessionId);
        await this.withSessionLogMutation(logPath, async () => {
            this.sessionLogSizes.delete(logPath);
            await this.renameSessionLog(fromPath, logPath);
        });
    }

    /**
     * A move that crashed can leave the transcript filed under the owner it was
     * going to. Take it to the owner that lists the session, unless that has one
     * of its own which is more than an unfinished copy of it.
     */
    async reclaimSdkTranscript(ownerId: string, sessionId: string): Promise<void> {
        const own = await this.readSdkTranscript(ownerId, sessionId);
        let best: { ownerId: string; size: number } | undefined;
        for (const file of await readdir(this.config.sessionLogsDir)) {
            const parsed = parseSessionHistoryFile(file);
            if (parsed?.kind !== "sdk" || parsed.sessionId !== sessionId) continue;
            const other = await this.readSdkTranscript(parsed.ownerId, sessionId);
            if (other.length <= own.length || !other.subarray(0, own.length).equals(own)) continue;
            if (best && other.length <= best.size) continue;
            best = { ownerId: parsed.ownerId, size: other.length };
        }
        if (best) await this.moveSessionHistory(best.ownerId, ownerId, sessionId);
    }

    /** The transcript's bytes, empty when there is none. */
    private async readSdkTranscript(ownerId: string, sessionId: string): Promise<Buffer> {
        try {
            return await readFile(this.sdkSessionLogPath(ownerId, sessionId));
        } catch (error) {
            if (isMissingFileError(error)) return Buffer.alloc(0);
            throw error;
        }
    }

    /** Delete only the SDK transcript; the PTY log and the media stay. */
    async discardSdkTranscript(ownerId: string, sessionId: string): Promise<void> {
        await this.discardSessionLog(this.sdkSessionLogPath(ownerId, sessionId));
    }

    /**
     * Some macOS File Provider mounts (Dropbox) refuse rename and unlink but
     * allow writes: copy the log instead and empty the source, once the copy
     * is known to be complete. An empty source is what such a move leaves
     * behind, so it counts as no log and never replaces the target. Boot
     * repair ignores the empty file; the orphan sweep clears it like any other.
     */
    private async renameSessionLog(from: string, to: string): Promise<void> {
        const hasContent = () =>
            stat(from).then(
                (info) => info.size > 0,
                (error: unknown) => {
                    if (isMissingFileError(error)) return false;
                    throw error;
                },
            );
        if (!(await hasContent())) return;
        try {
            await this.fileOperations.rename(from, to);
            return;
        } catch (error) {
            if (!isPermissionError(error)) throw error;
        }
        const data = await readFile(from);
        await this.fileOperations.writeFile(to, data);
        if (!(await readFile(to)).equals(data)) {
            throw new Error(`Incomplete copy of the transcript ${from}`);
        }
        try {
            await removeFileOrWrite(from, "", this.fileOperations);
        } catch (error) {
            // The error may come after the source was emptied. Then the copy is the
            // only one left, and the caller must not take the move for undone.
            if (await hasContent()) throw error;
        }
    }

    /**
     * Serialize work that changes which sessions an owner holds: a session
     * move, and archiving, deleting or removing its source or target. Keys
     * come from ownerKey(). Every key is reserved synchronously when this is
     * called, so each key serves its callers in call order and two calls can
     * never hold each other's keys (no deadlock). Not reentrant, and nothing
     * run under it may wait on a session's queue.
     */
    async withOwnerLocks<T>(keys: string[], work: () => Promise<T>): Promise<T> {
        const unique = [...new Set(keys)];
        let release!: () => void;
        const held = new Promise<void>((resolve) => {
            release = resolve;
        });
        const previous = unique.map((key) => {
            const tail = this.ownerLockTails.get(key) ?? Promise.resolve();
            this.ownerLockTails.set(key, held);
            return tail;
        });
        try {
            await Promise.all(previous);
            return await work();
        } finally {
            release();
            for (const key of unique) {
                if (this.ownerLockTails.get(key) === held) this.ownerLockTails.delete(key);
            }
        }
    }

    /** Lock a task and its subtasks (active and archived) for an archive or delete cascade. */
    async withTaskCascadeLock<T>(taskId: string, work: () => Promise<T>): Promise<T> {
        const [subtasks, archived] = await Promise.all([
            this.getSubtasks(taskId),
            this.getArchivedSubtasks(taskId),
        ]);
        const keys = [taskId, ...subtasks.map((t) => t.id), ...archived.map((t) => t.id)].map(
            (id) => ownerKey({ taskId: id }),
        );
        return this.withOwnerLocks(keys, work);
    }

    /** Lock a project and its tasks for removal. */
    async withProjectRemovalLock<T>(projectId: string, work: () => Promise<T>): Promise<T> {
        const tasks = await this.listTasks(projectId);
        const keys = [
            ownerKey({ projectId }),
            ...tasks.map((task) => ownerKey({ taskId: task.id })),
        ];
        return this.withOwnerLocks(keys, work);
    }

    private async deleteSessionHistories(ownerId: string, sessionIds: string[]): Promise<void> {
        await Promise.all(sessionIds.map((id) => this.deleteSessionHistory(ownerId, id)));
    }

    async deleteTaskSessionHistory(taskId: string): Promise<void> {
        let files: string[];
        try {
            files = await readdir(this.config.sessionLogsDir);
        } catch (error) {
            if (isMissingFileError(error)) {
                return;
            }
            throw error;
        }

        await Promise.all(
            files
                .filter((file) => {
                    const parsed = parseSessionHistoryFile(file);
                    return parsed !== null && parsed.ownerId === taskId;
                })
                .map((file) => {
                    const logPath = join(this.config.sessionLogsDir, file);
                    return this.withSessionLogMutation(logPath, async () => {
                        this.sessionLogSizes.delete(logPath);
                        await this.unlinkIfPresent(logPath);
                    });
                }),
        );
    }

    // --- Task Logs ---

    private taskLogPath(taskId: string): string {
        this.assertSafeId(taskId, "task id");
        return join(this.config.taskLogsDir, `${taskId}.jsonl`);
    }

    private taskLogMutations = new Map<string, Promise<void>>();

    private async withTaskLogMutation<T>(key: string, mutation: () => Promise<T>): Promise<T> {
        const previous = this.taskLogMutations.get(key) ?? Promise.resolve();
        let release!: () => void;
        const gate = new Promise<void>((resolve) => {
            release = resolve;
        });
        const queued = previous.catch(() => undefined).then(() => gate);

        this.taskLogMutations.set(key, queued);
        await previous.catch(() => undefined);

        try {
            return await mutation();
        } finally {
            release();
            if (this.taskLogMutations.get(key) === queued) {
                this.taskLogMutations.delete(key);
            }
        }
    }

    async appendTaskLog(
        taskId: string,
        sessionId: string,
        type: TaskLogEntryType,
        message: string,
        meta?: Record<string, string>,
        assertAuthorized?: () => void,
    ): Promise<TaskLogEntry> {
        const entry: TaskLogEntry = {
            id: randomUUID(),
            sessionId,
            timestamp: new Date().toISOString(),
            type,
            message,
            ...(meta ? { meta } : {}),
        };
        const logPath = this.taskLogPath(taskId);
        const line = JSON.stringify(entry) + "\n";
        await this.withTaskLogMutation(logPath, async () => {
            assertAuthorized?.();
            await appendFile(logPath, line, "utf-8");
        });
        return entry;
    }

    async getTaskLog(taskId: string): Promise<TaskLogEntry[]> {
        if (!this.isSafeId(taskId)) return [];
        const logPath = this.taskLogPath(taskId);
        await this.taskLogMutations.get(logPath)?.catch(() => undefined);

        let raw: string;
        try {
            raw = await readFile(logPath, "utf-8");
        } catch (error) {
            if (isMissingFileError(error)) {
                return [];
            }
            throw error;
        }

        const entries: TaskLogEntry[] = [];
        for (const line of raw.split("\n")) {
            if (!line.trim()) continue;
            try {
                entries.push(JSON.parse(line) as TaskLogEntry);
            } catch {
                continue;
            }
        }
        return entries;
    }

    async deleteTaskLog(taskId: string): Promise<void> {
        const logPath = this.taskLogPath(taskId);
        await this.withTaskLogMutation(logPath, async () => {
            await this.unlinkIfPresent(logPath);
        });
    }

    async createTask(input: {
        projectId: string;
        parentId?: string;
        title: string;
        description: string;
        worktree?: TaskWorktree;
        initCommand?: string;
    }): Promise<Task> {
        const task: Task = {
            id: randomUUID(),
            projectId: input.projectId,
            parentId: input.parentId,
            title: input.title,
            description: input.description,
            notes: "",
            worktree: input.worktree ?? { enabled: false, path: null, branch: null, pr: null },
            sessions: [],
            attributes: [],
            createdAt: new Date().toISOString(),
            status: "active",
            archivedAt: null,
            pinned: false,
            ...(input.initCommand && { initCommand: input.initCommand }),
        };
        await this.writeTask(this.taskPath(task.id), task);
        return task;
    }

    async listTasks(projectId?: string, unreadable?: Set<string>): Promise<Task[]> {
        return this.readTasksFromDir(this.config.tasksDir, projectId, unreadable);
    }

    async getTask(id: string): Promise<Task | null> {
        if (!this.isSafeId(id)) return null;
        return this.readTask(this.taskPath(id));
    }

    async getArchived(id: string): Promise<Task | null> {
        if (!this.isSafeId(id)) return null;
        return this.readTask(this.archivePath(id));
    }

    /**
     * Whether the owner still has a record. A torn file, and a projects file that
     * is not there, say nothing: only a deletion that is certain is `absent`.
     */
    async ownerRecordState(owner: SessionOwnerRef): Promise<"present" | "absent" | "unreadable"> {
        if (owner.taskId) {
            if (!this.isSafeId(owner.taskId)) return "absent";
            // The active one twice: a task that is archived or unarchived meanwhile is
            // written to its new folder first, so one of the reads has it.
            const active = this.taskPath(owner.taskId);
            const records: Array<Task | "absent" | "unreadable"> = [];
            for (const path of [active, this.archivePath(owner.taskId), active]) {
                records.push(await this.readTaskRecord(path));
            }
            if (records.some((record) => typeof record === "object")) return "present";
            return records.includes("unreadable") ? "unreadable" : "absent";
        }
        if (!owner.projectId) return "present";
        try {
            const projects: unknown = JSON.parse(await readFile(this.config.projectsFile, "utf-8"));
            if (!Array.isArray(projects)) return "unreadable";
            return (projects as Project[]).some((project) => project.id === owner.projectId)
                ? "present"
                : "absent";
        } catch (error) {
            if (isMissingFileError(error) || isJsonParseError(error)) return "unreadable";
            throw error;
        }
    }

    /**
     * Serializes read-modify-write cycles over the single projects file. Not
     * reentrant — never call a locked method from inside another one.
     */
    private withProjectsMutation<T>(mutation: () => Promise<T>): Promise<T> {
        const lockedMutation = async () => {
            const release = await acquireFileMutationLock(this.config.projectsFile);
            try {
                return await mutation();
            } finally {
                await release();
            }
        };
        const run = this.projectsMutation.then(lockedMutation, lockedMutation);
        this.projectsMutation = run.catch(() => undefined);
        return run;
    }

    private async withTaskMutation<T>(id: string, mutation: () => Promise<T>): Promise<T> {
        const lockTarget = this.taskPath(id);
        const previous = this.taskMutations.get(id) ?? Promise.resolve();
        let release!: () => void;
        const gate = new Promise<void>((resolve) => {
            release = resolve;
        });
        const queued = previous.catch(() => undefined).then(() => gate);

        this.taskMutations.set(id, queued);
        await previous.catch(() => undefined);

        try {
            const releaseFileLock = await acquireFileMutationLock(lockTarget);
            try {
                return await mutation();
            } finally {
                await releaseFileLock();
            }
        } finally {
            release();
            if (this.taskMutations.get(id) === queued) {
                this.taskMutations.delete(id);
            }
        }
    }

    async updateTask(
        id: string,
        updates: TaskUpdates | ((task: Task) => TaskUpdates),
    ): Promise<Task> {
        return this.withTaskMutation(id, async () => {
            const task = await this.readTask(this.taskPath(id));
            if (!task) throw new Error(`Task not found: ${id}`);
            const resolvedUpdates = typeof updates === "function" ? updates(task) : updates;
            const updated = { ...task, ...resolvedUpdates };
            await this.writeTask(this.taskPath(id), updated);
            return updated;
        });
    }

    private async mutateTaskAttributes(
        taskId: string,
        mutate: (list: Attribute[]) => Attribute[],
        assertAuthorized?: () => void,
    ): Promise<Task> {
        return this.withTaskMutation(taskId, async () => {
            const task = await this.readTask(this.taskPath(taskId));
            if (!task) throw new NotFoundError(`Task not found: ${taskId}`);
            assertAuthorized?.();
            const updated: Task = { ...task, attributes: mutate(task.attributes) };
            await this.writeTask(this.taskPath(taskId), updated);
            return updated;
        });
    }

    async createTaskAttribute(
        taskId: string,
        name: string,
        value: string,
        assertAuthorized?: () => void,
    ): Promise<Task> {
        const id = randomUUID();
        return this.mutateTaskAttributes(
            taskId,
            (list) => addAttribute(list, id, name, value),
            assertAuthorized,
        );
    }

    async updateTaskAttribute(
        taskId: string,
        attrId: string,
        updates: { name?: string; value?: string },
        assertAuthorized?: () => void,
    ): Promise<Task> {
        return this.mutateTaskAttributes(
            taskId,
            (list) => editAttribute(list, attrId, updates),
            assertAuthorized,
        );
    }

    async deleteTaskAttribute(
        taskId: string,
        attrId: string,
        assertAuthorized?: () => void,
    ): Promise<Task> {
        return this.mutateTaskAttributes(
            taskId,
            (list) => removeAttribute(list, attrId),
            assertAuthorized,
        );
    }

    private async mutateProjectAttributes(
        projectId: string,
        mutate: (list: Attribute[]) => Attribute[],
        assertAuthorized?: () => void,
    ): Promise<Project> {
        // The function form reads inside updateProject's own read-modify-write,
        // which Step 9a makes atomic. Reading separately here would reintroduce
        // the lost-update race.
        return this.updateProject(projectId, (project) => {
            assertAuthorized?.();
            return {
                attributes: mutate(project.attributes),
            };
        });
    }

    async createProjectAttribute(
        projectId: string,
        name: string,
        value: string,
        assertAuthorized?: () => void,
    ): Promise<Project> {
        const id = randomUUID();
        return this.mutateProjectAttributes(
            projectId,
            (list) => addAttribute(list, id, name, value),
            assertAuthorized,
        );
    }

    async updateProjectAttribute(
        projectId: string,
        attrId: string,
        updates: { name?: string; value?: string },
        assertAuthorized?: () => void,
    ): Promise<Project> {
        return this.mutateProjectAttributes(
            projectId,
            (list) => editAttribute(list, attrId, updates),
            assertAuthorized,
        );
    }

    async deleteProjectAttribute(
        projectId: string,
        attrId: string,
        assertAuthorized?: () => void,
    ): Promise<Project> {
        return this.mutateProjectAttributes(
            projectId,
            (list) => removeAttribute(list, attrId),
            assertAuthorized,
        );
    }

    async resolveTaskAttributeLayers(taskId: string): Promise<AttributeLayer[]> {
        const task = await this.getTask(taskId);
        if (!task) throw new NotFoundError(`Task not found: ${taskId}`);
        const project = await this.getProject(task.projectId);
        const layers: AttributeLayer[] = [
            { scope: "project", attributes: project?.attributes ?? [] },
        ];
        if (task.parentId) {
            const parent = await this.getTask(task.parentId);
            layers.push({ scope: "parent", attributes: parent?.attributes ?? [] });
        }
        layers.push({ scope: "task", attributes: task.attributes });
        return layers;
    }

    async resolveProjectAttributeLayers(projectId: string): Promise<AttributeLayer[]> {
        const project = await this.getProject(projectId);
        if (!project) throw new NotFoundError(`Project not found: ${projectId}`);
        return [{ scope: "project", attributes: project.attributes }];
    }

    async archiveTask(id: string): Promise<Task> {
        return this.withTaskMutation(id, async () => {
            const task = await this.readTask(this.taskPath(id));
            if (!task) throw new Error(`Task not found: ${id}`);
            const archived: Task = {
                ...task,
                status: "archived",
                archivedAt: new Date().toISOString(),
                pinned: false,
            };
            await this.writeTask(this.archivePath(id), archived);
            await this.removeTaskRecord(this.taskPath(id), id);
            return archived;
        });
    }

    /**
     * Also takes the archived copy that an interrupted unarchive left: it could bring
     * the task back. The sessions it names may have moved to another task since.
     */
    async deleteTask(id: string): Promise<void> {
        await this.deleteTaskRecordAndHistory(id, this.taskPath(id), this.archivePath(id));
    }

    async deleteArchived(id: string): Promise<void> {
        await this.deleteTaskRecordAndHistory(id, this.archivePath(id));
    }

    /**
     * The task's session ids are read from its SessionRefs before the record
     * goes: a session that never wrote a transcript has no log to find it by,
     * but may still have media.
     */
    private async deleteTaskRecordAndHistory(
        id: string,
        filePath: string,
        copyPath?: string,
    ): Promise<void> {
        let sessionIds: string[] = [];
        await this.withTaskMutation(id, async () => {
            // Its transcripts are those of the active task now, also while both records exist.
            if (!copyPath && (await this.readTaskRecord(this.taskPath(id))) !== "absent") {
                throw new ConflictError("The task was unarchived meanwhile");
            }
            const task = await this.readTask(filePath);
            sessionIds = task?.sessions.map((session) => session.id) ?? [];
            // First, so a crash between the two can't leave only the copy.
            if (copyPath && (await this.readTaskRecord(copyPath)) !== "absent") {
                await this.removeTaskRecord(copyPath, id);
            }
            await this.removeTaskRecord(filePath, id);
        });
        await this.deleteTaskSessionHistory(id);
        await this.removeMediaStores(sessionIds);
        await this.deleteTaskLog(id);
    }

    async listArchived(unreadable?: Set<string>): Promise<Task[]> {
        return this.readTasksFromDir(this.config.archiveDir, undefined, unreadable);
    }

    async getSubtasks(parentId: string): Promise<Task[]> {
        const tasks = await this.listTasks();
        return tasks.filter((t) => t.parentId === parentId);
    }

    /** The task a new subtask may be created under; throws if there is none. */
    async getSubtaskParent(parentId: string): Promise<Task> {
        const parent = await this.getTask(parentId);
        if (!parent) {
            throw new Error(`Parent task not found: ${parentId}`);
        }
        if (parent.parentId) {
            throw new Error("Cannot create a subtask of a subtask");
        }
        return parent;
    }

    async getArchivedSubtasks(parentId: string): Promise<Task[]> {
        const tasks = await this.listArchived();
        return tasks.filter((t) => t.parentId === parentId);
    }

    /**
     * Saves the worktree wherever the task's record is now: it can be archived, restored
     * or deleted while its worktree is being set up. Returns the updated active task, or
     * what has become of it.
     */
    async setWorktree(id: string, worktree: TaskWorktree): Promise<Task | "archived" | "deleted"> {
        const orNull = async <T>(update: Promise<T>): Promise<T | null> => {
            try {
                return await update;
            } catch (error) {
                const message = error instanceof Error ? error.message : "";
                if (/^(Archived task|Task) not found:/.test(message)) return null;
                throw error;
            }
        };
        const updates = { worktree: { ...worktree } };
        const saveActive = () => orNull(this.updateTask(id, updates));
        const saveArchived = async () =>
            orNull(this.updateArchived(id, updates).then(() => "archived" as const));
        return (
            (await saveActive()) ??
            (await saveArchived()) ??
            // Restored in between.
            (await saveActive()) ??
            "deleted"
        );
    }

    /**
     * Subtasks carry a copy of their parent's worktree; give every subtask
     * (active and archived) the parent's new one. Returns the updated active
     * subtasks for the caller to broadcast.
     */
    async syncSubtaskWorktrees(parentId: string, worktree: TaskWorktree): Promise<Task[]> {
        const [subtasks, archivedSubtasks] = await Promise.all([
            this.getSubtasks(parentId),
            this.getArchivedSubtasks(parentId),
        ]);
        const updated: Task[] = [];
        for (const id of new Set([...subtasks, ...archivedSubtasks].map((task) => task.id))) {
            const saved = await this.setWorktree(id, worktree);
            if (typeof saved !== "string") updated.push(saved);
        }
        return updated;
    }

    async unarchiveTask(id: string): Promise<Task> {
        return this.withTaskMutation(id, async () => {
            const task = await this.readTask(this.archivePath(id));
            if (!task) throw new Error(`Archived task not found: ${id}`);
            // Clients list an active subtask only under its active parent, so a
            // subtask restored alone would vanish from both the task list and the archive.
            if (task.parentId && (await this.getArchived(task.parentId))) {
                throw new ConflictError(
                    `Restore the parent task first: ${task.parentId} is archived`,
                );
            }
            // An earlier attempt that stopped halfway: the active record is the newer one.
            const active = await this.readTaskRecord(this.taskPath(id));
            if (active === "unreadable") {
                throw new ConflictError("The task can't be read right now. Try again.");
            }
            if (active !== "absent") {
                await this.removeTaskRecord(this.archivePath(id), id);
                return active;
            }
            const restored: Task = {
                ...task,
                status: "active",
                archivedAt: null,
            };
            await this.writeTask(this.taskPath(id), restored);
            await this.removeTaskRecord(this.archivePath(id), id);
            return restored;
        });
    }

    /**
     * An unarchive that crashed leaves the task in both folders. The active one
     * counts, so the archived one loses these sessions. Under the task's lock: while
     * another instance is archiving the task, both are there for a moment too.
     */
    async dropArchivedRefsOfActiveTask(id: string, sessionIds: ReadonlySet<string>): Promise<void> {
        await this.withTaskMutation(id, async () => {
            if (!(await this.readTask(this.taskPath(id)))) return;
            const archived = await this.readTask(this.archivePath(id));
            if (!archived) return;
            const sessions = archived.sessions.filter((session) => !sessionIds.has(session.id));
            if (sessions.length === archived.sessions.length) return;
            await this.writeTask(this.archivePath(id), { ...archived, sessions });
        });
    }

    async updateArchived(
        id: string,
        updates: Partial<Task> | ((task: Task) => Partial<Task>),
    ): Promise<void> {
        await this.withTaskMutation(id, async () => {
            const task = await this.readTask(this.archivePath(id));
            if (!task) throw new Error(`Archived task not found: ${id}`);
            const resolvedUpdates = typeof updates === "function" ? updates(task) : updates;
            await this.writeTask(this.archivePath(id), { ...task, ...resolvedUpdates });
        });
    }
}

export { parseSessionHistoryFile, SDK_SESSION_LOG_MAX_BYTES };
export type { ParsedSessionHistoryFile };
