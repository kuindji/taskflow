import { MEDIA_LIMITS } from "@taskflow/shared";
import { chmodSync, mkdirSync, realpathSync } from "fs";
import { lstat, readdir, rm, stat, unlink } from "fs/promises";
import { join } from "path";

type MediaArea = "tool" | "att" | "pending" | "html";

const AREAS: readonly MediaArea[] = ["tool", "att", "pending", "html"];
const SESSION_ID = /^[A-Za-z0-9-]{1,128}$/;
const FILE_NAME = /^[A-Za-z0-9-]+\.(png|jpg|gif|webp|json|part|html)$/;
const SESSION_BUDGET_BYTES = MEDIA_LIMITS.storeBudgetBytes;
const INSTANCE_BUDGET_BYTES = 5 * 1024 * 1024 * 1024;

/** The store's file extension for each image type it keeps. */
export const IMAGE_EXTENSIONS = {
    "image/png": "png",
    "image/jpeg": "jpg",
    "image/gif": "gif",
    "image/webp": "webp",
} as const;

export interface Reservation {
    readonly bytes: number;
    /** Aborted when the session is fenced: a writer stops and releases. */
    readonly signal: AbortSignal;
    /**
     * Marks a file open for writing until the returned function is called;
     * `remove` waits for it. Null once the reservation is settled or fenced.
     */
    openWriter(): (() => void) | null;
    /** Moves the bytes into the session's usage. False when already settled or fenced. */
    commit(): boolean;
    /** Frees the bytes. No-op once settled. */
    release(): void;
}

export interface MediaStore {
    /** `<dataDir>/sdk-media/<instanceId>`, canonical, pinned at creation. */
    readonly root: string;
    sessionDir(sessionId: string): string;
    path(sessionId: string, area: MediaArea, name: string): string;
    /** Startup scan: rebuilds the ledger and deletes stray `.part` files. Await before serving. */
    init(): Promise<void>;
    /** Synchronous: null when the session is fenced or a budget would be exceeded. */
    reserve(sessionId: string, bytes: number): Reservation | null;
    /** Fenced writer guard for moving bytes already committed to this session. */
    openCommittedWriter(sessionId: string): { signal: AbortSignal; close(): void } | null;
    /** Gives back committed bytes whose files were deleted; clamped at zero. */
    releaseCommitted(sessionId: string, bytes: number): void;
    /** New reservations refused; unused ones cancelled; active writers aborted. No-op for an id that cannot name a store. */
    fence(sessionId: string): void;
    /** Fences, waits for writers holding open files, then deletes the session's store. Resolves when there is none. */
    remove(sessionId: string): Promise<void>;
    /** Removes stores of sessions not in `knownSessionIds` untouched for `olderThanMs`. Returns how many. */
    sweepOrphans(knownSessionIds: Set<string>, olderThanMs: number): Promise<number>;
}

interface SessionLedger {
    committed: number;
    reservations: Set<ReservationState>;
    writers: number;
    writersDone: Array<() => void>;
}

interface ReservationState {
    bytes: number;
    settled: boolean;
    writers: number;
    controller: AbortController;
}

function assertSessionId(sessionId: string): void {
    if (!SESSION_ID.test(sessionId)) throw new Error("Invalid media session id");
}

function isMissing(error: unknown): boolean {
    return error instanceof Error && "code" in error && error.code === "ENOENT";
}

async function readdirOrEmpty(dir: string): Promise<string[]> {
    try {
        return await readdir(dir);
    } catch (error) {
        if (isMissing(error)) return [];
        throw error;
    }
}

/**
 * The instance's media store. Every path component under the root is
 * server-generated and validated here, and the byte ledger is in-process and
 * synchronous: the backend is a single process, so reservations are atomic.
 */
export function createMediaStore(dataDir: string, instanceId: string): MediaStore {
    const unpinned = join(dataDir, "sdk-media", instanceId);
    mkdirSync(unpinned, { recursive: true, mode: 0o700 });
    if (process.platform !== "win32") chmodSync(unpinned, 0o700);
    const root = realpathSync(unpinned);

    const ledgers = new Map<string, SessionLedger>();
    const fenced = new Set<string>();
    let instanceUsed = 0;

    const ledgerOf = (sessionId: string): SessionLedger => {
        let ledger = ledgers.get(sessionId);
        if (!ledger) {
            ledger = { committed: 0, reservations: new Set(), writers: 0, writersDone: [] };
            ledgers.set(sessionId, ledger);
        }
        return ledger;
    };

    const sessionUsed = (ledger: SessionLedger): number => {
        let used = ledger.committed;
        for (const reservation of ledger.reservations) used += reservation.bytes;
        return used;
    };

    const settle = (ledger: SessionLedger, state: ReservationState): void => {
        if (state.settled) return;
        state.settled = true;
        ledger.reservations.delete(state);
        instanceUsed -= state.bytes;
    };

    const endWriter = (ledger: SessionLedger, state: ReservationState): void => {
        state.writers -= 1;
        ledger.writers -= 1;
        if (ledger.writers === 0) {
            const waiting = ledger.writersDone.splice(0);
            for (const resolve of waiting) resolve();
        }
    };

    const sessionDir = (sessionId: string): string => {
        assertSessionId(sessionId);
        return join(root, sessionId);
    };

    const fence = (sessionId: string): void => {
        // An id that cannot name a store has nothing to fence.
        if (!SESSION_ID.test(sessionId)) return;
        fenced.add(sessionId);
        const ledger = ledgers.get(sessionId);
        if (!ledger) return;
        for (const state of [...ledger.reservations]) {
            if (state.writers === 0) settle(ledger, state);
            state.controller.abort();
        }
    };

    const forget = (sessionId: string): void => {
        const ledger = ledgers.get(sessionId);
        if (!ledger) return;
        for (const state of [...ledger.reservations]) settle(ledger, state);
        instanceUsed -= ledger.committed;
        ledger.committed = 0;
        if (ledger.writers === 0) ledgers.delete(sessionId);
    };

    const remove = async (sessionId: string): Promise<void> => {
        if (!SESSION_ID.test(sessionId)) return;
        fence(sessionId);
        const ledger = ledgers.get(sessionId);
        if (ledger && ledger.writers > 0) {
            await new Promise<void>((resolve) => ledger.writersDone.push(resolve));
        }
        await rm(sessionDir(sessionId), { recursive: true, force: true });
        forget(sessionId);
    };

    /** Newest mtime of the session dir and its area dirs (files land in the areas). */
    const lastTouched = async (dir: string): Promise<number | null> => {
        const info = await lstat(dir).catch(() => null);
        if (!info?.isDirectory()) return null;
        let newest = info.mtimeMs;
        for (const area of AREAS) {
            const areaInfo = await stat(join(dir, area)).catch(() => null);
            if (areaInfo) newest = Math.max(newest, areaInfo.mtimeMs);
        }
        return newest;
    };

    return {
        root,
        sessionDir,
        path(sessionId, area, name) {
            if (!AREAS.includes(area)) throw new Error("Invalid media area");
            if (!FILE_NAME.test(name)) throw new Error("Invalid media file name");
            return join(sessionDir(sessionId), area, name);
        },
        async init() {
            const usage = new Map<string, number>();
            for (const sessionId of await readdirOrEmpty(root)) {
                if (!SESSION_ID.test(sessionId)) continue;
                let used = 0;
                for (const area of AREAS) {
                    const areaDir = join(root, sessionId, area);
                    for (const name of await readdirOrEmpty(areaDir)) {
                        const file = join(areaDir, name);
                        if (
                            name.endsWith(".part") ||
                            (area === "pending" && /^preview-[a-f0-9-]{36}\.png$/.test(name))
                        ) {
                            await unlink(file).catch((error: unknown) => {
                                if (!isMissing(error)) throw error;
                            });
                            continue;
                        }
                        const info = await lstat(file).catch(() => null);
                        if (info?.isFile()) used += info.size;
                    }
                }
                if (used > 0) usage.set(sessionId, used);
            }
            for (const ledger of ledgers.values()) {
                instanceUsed -= ledger.committed;
                ledger.committed = 0;
            }
            for (const [sessionId, used] of usage) {
                ledgerOf(sessionId).committed = used;
                instanceUsed += used;
            }
        },
        reserve(sessionId, bytes) {
            assertSessionId(sessionId);
            if (!Number.isSafeInteger(bytes) || bytes <= 0) {
                throw new Error("Reservation size must be a positive safe integer");
            }
            if (fenced.has(sessionId)) return null;
            const ledger = ledgerOf(sessionId);
            if (sessionUsed(ledger) + bytes > SESSION_BUDGET_BYTES) return null;
            if (instanceUsed + bytes > INSTANCE_BUDGET_BYTES) return null;

            const state: ReservationState = {
                bytes,
                settled: false,
                writers: 0,
                controller: new AbortController(),
            };
            ledger.reservations.add(state);
            instanceUsed += bytes;
            return {
                bytes,
                signal: state.controller.signal,
                openWriter() {
                    if (state.settled || state.controller.signal.aborted) return null;
                    state.writers += 1;
                    ledger.writers += 1;
                    let done = false;
                    return () => {
                        if (done) return;
                        done = true;
                        endWriter(ledger, state);
                    };
                },
                commit() {
                    if (state.settled || state.controller.signal.aborted) {
                        settle(ledger, state);
                        return false;
                    }
                    settle(ledger, state);
                    ledger.committed += bytes;
                    instanceUsed += bytes;
                    return true;
                },
                release() {
                    settle(ledger, state);
                },
            };
        },
        openCommittedWriter(sessionId) {
            assertSessionId(sessionId);
            if (fenced.has(sessionId)) return null;
            const ledger = ledgerOf(sessionId);
            const state: ReservationState = {
                bytes: 0,
                settled: false,
                writers: 1,
                controller: new AbortController(),
            };
            ledger.reservations.add(state);
            ledger.writers += 1;
            let closed = false;
            return {
                signal: state.controller.signal,
                close() {
                    if (closed) return;
                    closed = true;
                    settle(ledger, state);
                    endWriter(ledger, state);
                },
            };
        },
        releaseCommitted(sessionId, bytes) {
            const ledger = ledgers.get(sessionId);
            if (!ledger || !Number.isFinite(bytes) || bytes <= 0) return;
            const released = Math.min(ledger.committed, bytes);
            ledger.committed -= released;
            instanceUsed -= released;
        },
        fence,
        remove,
        async sweepOrphans(knownSessionIds, olderThanMs) {
            const now = Date.now();
            let removed = 0;
            for (const sessionId of await readdirOrEmpty(root)) {
                if (!SESSION_ID.test(sessionId) || knownSessionIds.has(sessionId)) continue;
                const ledger = ledgers.get(sessionId);
                if (ledger && (ledger.reservations.size > 0 || ledger.writers > 0)) continue;
                const touched = await lastTouched(join(root, sessionId));
                if (touched === null || now - touched < olderThanMs) continue;
                await remove(sessionId);
                removed += 1;
            }
            return removed;
        },
    };
}
