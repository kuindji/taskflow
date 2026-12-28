import type { SessionOwnerRef, SessionRef } from "@taskflow/shared";
import { mkdir, readFile, readdir, rm, stat } from "fs/promises";
import { join } from "path";
import type { MediaStore } from "./media/media-store";
import { readChatStarter } from "./first-message";
import { ownerIdOf, sameOwner } from "./session-owner";
import type { TaskStore } from "./task-store";
import { isJsonParseError, isMissingFileError } from "./task-store-helpers";
import { defaultFileOperations, removeFileOrWrite, writeJsonAtomic } from "./write-file-atomic";
import type { FileOperations } from "./write-file-atomic";

const DAY_MS = 24 * 60 * 60 * 1000;
/** How long a closed chat is kept. */
const CLOSED_CHAT_MAX_AGE_MS = 30 * DAY_MS;
/** Deletion marks outlive every entry of their owner, so no instance misses one. */
const DELETED_OWNER_MARK_MAX_AGE_MS = 31 * DAY_MS;
/** Session and owner ids become path components. */
const PATH_SAFE_ID = /^[\w-]+$/;
const DELETED_OWNERS_DIR = "deleted-owners";

export interface ClosedChatEntry {
    version: 1;
    ref: SessionRef;
    owner: SessionOwnerRef;
    closedAt: string;
    restoreError?: string;
    /** Set before a restore copies the transcript back: the history copy is the good one while it has content. */
    returning?: true;
}

/**
 * The closed chats of one instance: `<root>/<instanceId>/<sessionId>/` holds
 * `entry.json` and, for SDK chats, the transcript. It has no lock of its own:
 * whoever changes an entry holds that session's lifecycle queue.
 */
export interface ClosedChatStore {
    /** Loads the index. Skips entries it can't read and never deletes them. */
    init(): Promise<void>;
    /** Newest first. */
    list(owner: SessionOwnerRef): ClosedChatEntry[];
    readStarter(sessionId: string): Promise<string | null>;
    get(sessionId: string): ClosedChatEntry | undefined;
    all(): ClosedChatEntry[];
    /** Every session with an entry here, including the entries `init` could not read. */
    sessionIds(): ReadonlySet<string>;
    /** Stores the entry, then takes the SDK transcript out of `session-logs`. */
    put(entry: ClosedChatEntry): Promise<void>;
    patch(sessionId: string, change: (entry: ClosedChatEntry) => ClosedChatEntry): Promise<void>;
    /**
     * Marks the entry `returning`, then moves the transcript back to `session-logs`.
     * `owner` is where the chat is open, when that is no longer the entry's owner.
     */
    returnTranscript(sessionId: string, owner?: SessionOwnerRef): Promise<void>;
    /** Undoes a return, finished or not: history has the transcript again. */
    cancelReturn(sessionId: string): Promise<void>;
    /** Drops the entry after a restore. The media stays. */
    forget(sessionId: string): Promise<void>;
    /**
     * Deletes the entry, its transcript and its media. Also finishes a `forget`
     * that failed, so call it for an open chat that is deleted, too.
     */
    remove(sessionId: string): Promise<ClosedChatEntry | undefined>;
    ofOwners(ownerIds: ReadonlySet<string>): ClosedChatEntry[];
    /** Tells every instance that these owners are being deleted. Call before deleting them. */
    markOwnersDeleted(ownerIds: string[]): Promise<void>;
    /** The marked owners. Drops marks older than 31 days. */
    deletedOwners(now: number): Promise<Set<string>>;
    /** Closed more than 30 days ago. */
    expired(now: number): ClosedChatEntry[];
}

interface ClosedChatStoreDeps {
    root: string;
    instanceId: string;
    taskStore: TaskStore;
    mediaStore?: MediaStore;
    /** Tests inject failures. */
    fileOperations?: FileOperations;
}

function assertPathSafe(id: string): void {
    if (!PATH_SAFE_ID.test(id)) throw new Error(`Invalid id: ${id}`);
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isClosedChatEntry(value: unknown, sessionId: string): value is ClosedChatEntry {
    if (!isRecord(value) || value.version !== 1) return false;
    const { ref, owner, closedAt } = value;
    if (!isRecord(ref) || ref.id !== sessionId || !isRecord(owner)) return false;
    const { taskId, projectId, master } = owner;
    if (typeof taskId !== "string" && typeof projectId !== "string" && !master) return false;
    return typeof closedAt === "string" && Number.isFinite(Date.parse(closedAt));
}

async function hasContent(path: string): Promise<boolean> {
    try {
        return (await stat(path)).size > 0;
    } catch (error) {
        if (isMissingFileError(error)) return false;
        throw error;
    }
}

async function readdirOrEmpty(dir: string): Promise<string[]> {
    try {
        return await readdir(dir);
    } catch (error) {
        if (isMissingFileError(error)) return [];
        throw error;
    }
}

export function createClosedChatStore(deps: ClosedChatStoreDeps): ClosedChatStore {
    const { taskStore, mediaStore, fileOperations = defaultFileOperations } = deps;
    const instanceDir = join(deps.root, deps.instanceId);
    const deletedOwnersDir = join(deps.root, DELETED_OWNERS_DIR);
    const entries = new Map<string, ClosedChatEntry>();
    const unreadable = new Set<string>();
    /** Chats whose last `entry.json` write failed: only their `entry.next.json` is sure to be whole. */
    const torn = new Set<string>();
    /** Out of the index, but `forget` could not delete the files. */
    const forgotten = new Set<string>();

    const chatDir = (sessionId: string) => {
        assertPathSafe(sessionId);
        return join(instanceDir, sessionId);
    };
    const entryPath = (sessionId: string) => join(chatDir(sessionId), "entry.json");
    const nextEntryPath = (sessionId: string) => join(chatDir(sessionId), "entry.next.json");
    const transcriptPath = (sessionId: string) => join(chatDir(sessionId), "transcript.sdk.jsonl");

    /**
     * In a Dropbox folder files are overwritten in place, so a crash can tear
     * the one being written. The complete copy in `entry.next.json` then
     * replaces it at the next start.
     */
    async function writeEntry(entry: ClosedChatEntry): Promise<void> {
        const sessionId = entry.ref.id;
        await mkdir(chatDir(sessionId), { recursive: true });
        if (!torn.has(sessionId)) {
            await writeJsonAtomic(nextEntryPath(sessionId), entry, fileOperations);
        }
        await commitEntry(entry);
    }

    /** The second half of `writeEntry`: `entry.next.json` stays until `entry.json` is complete. */
    async function commitEntry(entry: ClosedChatEntry): Promise<void> {
        const sessionId = entry.ref.id;
        torn.add(sessionId);
        await writeJsonAtomic(entryPath(sessionId), entry, fileOperations);
        torn.delete(sessionId);
        await removeFileOrWrite(nextEntryPath(sessionId), "", fileOperations).catch(
            (error: unknown) => {
                // It equals the entry, and the next write replaces it.
                console.error(`[closed-chats] Could not clear ${nextEntryPath(sessionId)}:`, error);
            },
        );
    }

    /**
     * `entry.next.json` goes first, so it can't bring the entry back. Once this
     * resolves the chat is out of history, also after a restart.
     */
    async function deleteEntry(sessionId: string): Promise<void> {
        await removeFileOrWrite(nextEntryPath(sessionId), "", fileOperations);
        await removeFileOrWrite(entryPath(sessionId), "", fileOperations);
        torn.delete(sessionId);
    }

    /** What stays without an entry. If this fails, the next start tries again. */
    async function deleteLeftovers(sessionId: string): Promise<void> {
        try {
            await removeFileOrWrite(transcriptPath(sessionId), "", fileOperations);
            // Where the folder refuses deletion, the emptied files stay and mean "no entry".
            await rm(chatDir(sessionId), { recursive: true, force: true }).catch(() => undefined);
        } catch (error) {
            console.error(`[closed-chats] Could not clear ${chatDir(sessionId)}:`, error);
        }
    }

    async function dropFiles(sessionId: string): Promise<void> {
        await deleteEntry(sessionId);
        await deleteLeftovers(sessionId);
    }

    async function dropForgotten(sessionId: string): Promise<void> {
        forgotten.add(sessionId);
        await dropFiles(sessionId);
        forgotten.delete(sessionId);
    }

    async function readEntry(
        path: string,
        sessionId: string,
    ): Promise<ClosedChatEntry | "none" | "unreadable"> {
        try {
            const raw = await readFile(path, "utf-8");
            if (raw.length === 0) return "none";
            const parsed: unknown = JSON.parse(raw);
            return isClosedChatEntry(parsed, sessionId) ? parsed : "unreadable";
        } catch (error) {
            if (isMissingFileError(error)) return "none";
            if (!isJsonParseError(error)) console.error(`[closed-chats] ${path}:`, error);
            return "unreadable";
        }
    }

    async function loadEntry(sessionId: string): Promise<void> {
        const current = await readEntry(entryPath(sessionId), sessionId);
        if (typeof current === "object") {
            entries.set(sessionId, current);
            return;
        }
        const next = await readEntry(nextEntryPath(sessionId), sessionId);
        if (typeof next === "object") {
            entries.set(sessionId, next);
            await commitEntry(next).catch((error: unknown) => {
                console.error(`[closed-chats] Could not repair ${entryPath(sessionId)}:`, error);
            });
            return;
        }
        if (current === "unreadable" || next === "unreadable") {
            unreadable.add(sessionId);
            console.error(`[closed-chats] Skipping unreadable entry ${entryPath(sessionId)}`);
            return;
        }
        // An entry is written before anything else and deleted before anything else,
        // so what is here is the rest of a deletion.
        await deleteLeftovers(sessionId);
    }

    async function patch(
        sessionId: string,
        change: (entry: ClosedChatEntry) => ClosedChatEntry,
    ): Promise<void> {
        const entry = entries.get(sessionId);
        if (!entry) throw new Error(`Chat is no longer in history: ${sessionId}`);
        const changed = change(entry);
        await writeEntry(changed);
        entries.set(sessionId, changed);
    }

    const clearReturning = (sessionId: string) =>
        patch(sessionId, (entry) => {
            const next = { ...entry };
            delete next.returning;
            return next;
        });

    async function cancelReturn(sessionId: string): Promise<void> {
        const entry = entries.get(sessionId);
        if (!entry?.returning) return;
        const ownerId = ownerIdOf(entry.owner);
        if (await hasContent(transcriptPath(sessionId))) {
            // The copy out failed. While `returning` is set, the history copy counts.
            await taskStore.discardSdkTranscript(ownerId, sessionId);
            await clearReturning(sessionId);
            return;
        }
        // It had succeeded. Without `returning` the `session-logs` copy counts until it is empty.
        await clearReturning(sessionId);
        await taskStore.detachSdkTranscript(ownerId, sessionId, transcriptPath(sessionId));
    }

    const newestFirst = (list: ClosedChatEntry[]) =>
        list.sort((a, b) => Date.parse(b.closedAt) - Date.parse(a.closedAt));

    return {
        async init() {
            entries.clear();
            unreadable.clear();
            torn.clear();
            forgotten.clear();
            await mkdir(instanceDir, { recursive: true });
            const ids = (await readdir(instanceDir)).filter((name) => PATH_SAFE_ID.test(name));
            await Promise.all(ids.map(loadEntry));
        },
        list: (owner) =>
            newestFirst([...entries.values()].filter((entry) => sameOwner(entry.owner, owner))),
        readStarter: (sessionId) => readChatStarter(transcriptPath(sessionId)),
        get: (sessionId) => entries.get(sessionId),
        all: () => [...entries.values()],
        sessionIds: () => new Set([...entries.keys(), ...unreadable]),
        async put(entry) {
            const sessionId = entry.ref.id;
            const ownerId = ownerIdOf(entry.owner);
            assertPathSafe(sessionId);
            assertPathSafe(ownerId);
            // After a failed return the history copy may be the only complete one.
            await cancelReturn(sessionId);
            try {
                await writeEntry(entry);
                await taskStore.detachSdkTranscript(ownerId, sessionId, transcriptPath(sessionId));
            } catch (error) {
                // The chat stays open, so it must not be listed here too. Without an
                // earlier entry, whatever got here is a copy of what is still there.
                if (!entries.has(sessionId) && !unreadable.has(sessionId)) {
                    await dropFiles(sessionId).catch((cleanupError: unknown) => {
                        console.error(
                            `[closed-chats] Could not undo the entry of ${sessionId}:`,
                            cleanupError,
                        );
                    });
                }
                throw error;
            }
            unreadable.delete(sessionId);
            forgotten.delete(sessionId);
            entries.set(sessionId, entry);
        },
        patch,
        async returnTranscript(sessionId, owner) {
            await patch(sessionId, (entry) => ({
                ...entry,
                owner: owner ?? entry.owner,
                returning: true,
            }));
            const entry = entries.get(sessionId);
            if (!entry) return;
            await taskStore.attachSdkTranscript(
                transcriptPath(sessionId),
                ownerIdOf(entry.owner),
                sessionId,
            );
        },
        cancelReturn,
        async forget(sessionId) {
            // First, so a failed deletion can't leave an open chat to expiry or Delete.
            entries.delete(sessionId);
            await dropForgotten(sessionId);
        },
        async remove(sessionId) {
            const entry = entries.get(sessionId);
            if (!entry) {
                if (forgotten.has(sessionId)) await dropForgotten(sessionId);
                return undefined;
            }
            // First, so a crash can't leave a chat to restore without its transcript or media.
            await deleteEntry(sessionId);
            entries.delete(sessionId);
            await deleteLeftovers(sessionId);
            await mediaStore?.remove(sessionId).catch((error: unknown) => {
                // The chat is gone either way, and the orphan sweep takes its media.
                console.error(`[closed-chats] Could not delete the media of ${sessionId}:`, error);
            });
            return entry;
        },
        ofOwners: (ownerIds) =>
            [...entries.values()].filter((entry) => ownerIds.has(ownerIdOf(entry.owner))),
        async markOwnersDeleted(ownerIds) {
            for (const ownerId of ownerIds) assertPathSafe(ownerId);
            await mkdir(deletedOwnersDir, { recursive: true });
            const deletedAt = new Date().toISOString();
            await Promise.all(
                ownerIds.map((ownerId) =>
                    writeJsonAtomic(
                        join(deletedOwnersDir, `${ownerId}.json`),
                        { deletedAt },
                        fileOperations,
                    ),
                ),
            );
        },
        async deletedOwners(now) {
            const owners = new Set<string>();
            for (const file of await readdirOrEmpty(deletedOwnersDir)) {
                if (!file.endsWith(".json")) continue;
                const path = join(deletedOwnersDir, file);
                let deletedAt: number;
                try {
                    const mark: unknown = JSON.parse(await readFile(path, "utf-8"));
                    deletedAt = isRecord(mark) ? Date.parse(String(mark.deletedAt)) : NaN;
                } catch (error) {
                    // Emptied (dropped where the folder refuses deletion), or torn: the
                    // deletion it announces had not started.
                    if (isMissingFileError(error) || isJsonParseError(error)) continue;
                    throw error;
                }
                if (now - deletedAt > DELETED_OWNER_MARK_MAX_AGE_MS) {
                    await removeFileOrWrite(path, "", fileOperations);
                } else if (Number.isFinite(deletedAt)) {
                    owners.add(file.slice(0, -".json".length));
                }
            }
            return owners;
        },
        expired: (now) =>
            [...entries.values()].filter(
                (entry) => now - Date.parse(entry.closedAt) > CLOSED_CHAT_MAX_AGE_MS,
            ),
    };
}
