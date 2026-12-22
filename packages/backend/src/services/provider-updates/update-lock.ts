import { randomUUID } from "crypto";
import { link, readFile, rename, rm, writeFile } from "fs/promises";
import { isAgentType, type AgentType } from "@taskflow/shared";
import { acquireFileMutationLock } from "../file-mutation-lock";
import { isPidAlive } from "../pid-alive";
import { createPosixProcessOps } from "../process-stopper";

interface LockProcess {
    pid: number;
    /** Tells a reused process id apart; null when it could not be read. */
    startedSec: number | null;
}

/** Holds while either process lives: the backend still reads the result of an ended installer. */
interface UpdateLockRecord {
    /** One per acquisition. */
    id: string;
    type: AgentType;
    backend: LockProcess;
    installer: LockProcess | null;
}

interface HeldUpdateLock {
    /** The lock now also outlives the backend with this process. Throws when it was lost. */
    setInstaller(pid: number): Promise<void>;
    release(): Promise<void>;
}

/** One agent CLI update per machine, across backends and their restarts. */
interface UpdateLock {
    /** null: someone else holds it. */
    acquire(type: AgentType): Promise<HeldUpdateLock | null>;
    /** The live holder, or null. Removes a stale file. */
    holder(): Promise<UpdateLockRecord | null>;
}

interface UpdateLockDeps {
    /** null when the process is gone. Throws when it can't tell. */
    startTime?: (pid: number) => Promise<number | null>;
    /** The backend's own process. */
    pid?: number;
    guard?: typeof acquireFileMutationLock;
    removeTemp?: (path: string) => Promise<void>;
}

function errorCode(error: unknown): unknown {
    return error instanceof Error && "code" in error ? error.code : undefined;
}

function parseProcess(value: unknown): LockProcess | null {
    const { pid, startedSec } = value as Record<string, unknown>;
    if (typeof pid !== "number" || !Number.isInteger(pid) || pid <= 0) return null;
    if (typeof startedSec !== "number" && startedSec !== null) return null;
    return { pid, startedSec };
}

function parseRecord(raw: string): UpdateLockRecord | null {
    try {
        const record = JSON.parse(raw) as Record<string, unknown>;
        const { id, type } = record;
        const backend = parseProcess(record.backend);
        if (typeof id !== "string" || !isAgentType(type) || !backend) return null;
        const installer = record.installer === null ? null : parseProcess(record.installer);
        return { id, type, backend, installer };
    } catch {
        return null;
    }
}

function createUpdateLock(file: string, deps: UpdateLockDeps = {}): UpdateLock {
    const {
        startTime = createPosixProcessOps().startTime,
        pid: ownPid = process.pid,
        guard = acquireFileMutationLock,
        removeTemp = (path) => rm(path, { force: true }),
    } = deps;
    /** Our acquisitions that are over. A record that could not be removed then goes later. */
    const released = new Set<string>();

    async function identify(pid: number): Promise<LockProcess> {
        return { pid, startedSec: await startTime(pid).catch(() => null) };
    }

    async function readRaw(): Promise<string | null> {
        try {
            return await readFile(file, "utf-8");
        } catch (error) {
            if (errorCode(error) === "ENOENT") return null;
            throw error;
        }
    }

    async function writeTemp(record: UpdateLockRecord): Promise<string> {
        const temp = `${file}.${randomUUID()}.tmp`;
        await writeFile(temp, JSON.stringify(record), { mode: 0o600 });
        return temp;
    }

    /** Never fails: the lock is what it is by then, and its owner must hear of it. */
    async function dropTemp(temp: string): Promise<void> {
        await removeTemp(temp).catch((error: unknown) => {
            console.error("[updates] Could not remove a temporary file:", error);
        });
    }

    /** Changes the file only while `isExpected` still accepts it. False: it no longer did. */
    async function change(
        isExpected: (raw: string) => boolean,
        apply: () => Promise<void>,
    ): Promise<boolean> {
        const unlock = await guard(file);
        try {
            const raw = await readRaw();
            if (raw === null || !isExpected(raw)) return false;
            await apply();
            return true;
        } finally {
            await unlock();
        }
    }

    async function isRunning({ pid, startedSec }: LockProcess): Promise<boolean> {
        if (!isPidAlive(pid)) return false;
        if (startedSec === null) return true;
        try {
            return (await startTime(pid)) === startedSec;
        } catch {
            return true;
        }
    }

    async function isHeld({ id, backend, installer }: UpdateLockRecord): Promise<boolean> {
        if (released.has(id)) return false;
        return (await isRunning(backend)) || (installer !== null && (await isRunning(installer)));
    }

    async function holder(): Promise<UpdateLockRecord | null> {
        for (;;) {
            const raw = await readRaw();
            if (raw === null) return null;
            const record = parseRecord(raw);
            if (record && (await isHeld(record))) return record;
            // The whole text: `setInstaller` keeps the id.
            await change(
                (current) => current === raw,
                () => rm(file),
            );
        }
    }

    function hold({ id, type, backend }: UpdateLockRecord): HeldUpdateLock {
        const isOwn = (raw: string) => parseRecord(raw)?.id === id;
        return {
            async setInstaller(pid) {
                const installer = await identify(pid);
                const temp = await writeTemp({ id, type, backend, installer });
                try {
                    if (!(await change(isOwn, () => rename(temp, file)))) {
                        throw new Error("The update lock is no longer held");
                    }
                } finally {
                    await dropTemp(temp);
                }
            },
            async release() {
                released.add(id);
                try {
                    await change(isOwn, () => rm(file));
                } catch (error) {
                    console.error("[updates] Could not release the update lock:", error);
                }
            },
        };
    }

    return {
        holder,
        async acquire(type) {
            const backend = await identify(ownPid);
            const record: UpdateLockRecord = { id: randomUUID(), type, backend, installer: null };
            const temp = await writeTemp(record);
            try {
                for (;;) {
                    try {
                        // Fails when the lock exists, and never shows it without its owner.
                        await link(temp, file);
                        return hold(record);
                    } catch (error) {
                        if (errorCode(error) !== "EEXIST") throw error;
                    }
                    if (await holder()) return null;
                }
            } finally {
                await dropTemp(temp);
            }
        },
    };
}

export { createUpdateLock };
export type { HeldUpdateLock, UpdateLock, UpdateLockRecord };
