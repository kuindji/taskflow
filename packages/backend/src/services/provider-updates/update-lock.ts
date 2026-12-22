import { randomUUID } from "crypto";
import { link, readFile, rename, rm, writeFile } from "fs/promises";
import { isAgentType, type AgentType } from "@taskflow/shared";
import { acquireFileMutationLock } from "../file-mutation-lock";
import { isPidAlive } from "../pid-alive";
import { createPosixProcessOps } from "../process-stopper";

interface UpdateLockRecord {
    /** One per acquisition. */
    id: string;
    type: AgentType;
    /** The backend that took the lock, then the installer it started. */
    pid: number;
    /** Tells a reused process id apart; null when it could not be read. */
    startedSec: number | null;
}

interface HeldUpdateLock {
    /** From now on the lock lives as long as this process. Throws when the lock was lost. */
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
    pid?: number;
}

function errorCode(error: unknown): unknown {
    return error instanceof Error && "code" in error ? error.code : undefined;
}

function parseRecord(raw: string): UpdateLockRecord | null {
    try {
        const { id, type, pid, startedSec } = JSON.parse(raw) as Record<string, unknown>;
        if (typeof id !== "string" || !isAgentType(type)) return null;
        if (typeof pid !== "number" || !Number.isInteger(pid) || pid <= 0) return null;
        if (typeof startedSec !== "number" && startedSec !== null) return null;
        return { id, type, pid, startedSec };
    } catch {
        return null;
    }
}

function createUpdateLock(file: string, deps: UpdateLockDeps = {}): UpdateLock {
    const { startTime = createPosixProcessOps().startTime, pid: ownPid = process.pid } = deps;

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

    /** Changes the file only while `isExpected` still accepts it. False: it no longer did. */
    async function change(
        isExpected: (raw: string) => boolean,
        apply: () => Promise<void>,
    ): Promise<boolean> {
        const unlock = await acquireFileMutationLock(file);
        try {
            const raw = await readRaw();
            if (raw === null || !isExpected(raw)) return false;
            await apply();
            return true;
        } finally {
            await unlock();
        }
    }

    async function isLive({ pid, startedSec }: UpdateLockRecord): Promise<boolean> {
        if (!isPidAlive(pid)) return false;
        if (startedSec === null) return true;
        try {
            return (await startTime(pid)) === startedSec;
        } catch {
            return true;
        }
    }

    async function holder(): Promise<UpdateLockRecord | null> {
        for (;;) {
            const raw = await readRaw();
            if (raw === null) return null;
            const record = parseRecord(raw);
            if (record && (await isLive(record))) return record;
            // The whole text: `setInstaller` keeps the id.
            await change(
                (current) => current === raw,
                () => rm(file),
            );
        }
    }

    function hold(id: string, type: AgentType): HeldUpdateLock {
        const isOwn = (raw: string) => parseRecord(raw)?.id === id;
        return {
            async setInstaller(pid) {
                const startedSec = await startTime(pid).catch(() => null);
                const temp = await writeTemp({ id, type, pid, startedSec });
                try {
                    if (!(await change(isOwn, () => rename(temp, file)))) {
                        throw new Error("The update lock is no longer held");
                    }
                } finally {
                    await rm(temp, { force: true });
                }
            },
            async release() {
                try {
                    await change(isOwn, () => rm(file));
                } catch (error) {
                    // It goes stale once the process it names has exited.
                    console.error("[updates] Could not release the update lock:", error);
                }
            },
        };
    }

    return {
        holder,
        async acquire(type) {
            const id = randomUUID();
            const startedSec = await startTime(ownPid).catch(() => null);
            const temp = await writeTemp({ id, type, pid: ownPid, startedSec });
            try {
                for (;;) {
                    try {
                        // Fails when the lock exists, and never shows it without its owner.
                        await link(temp, file);
                        return hold(id, type);
                    } catch (error) {
                        if (errorCode(error) !== "EEXIST") throw error;
                    }
                    if (await holder()) return null;
                }
            } finally {
                await rm(temp, { force: true });
            }
        },
    };
}

export { createUpdateLock };
export type { HeldUpdateLock, UpdateLock, UpdateLockRecord };
