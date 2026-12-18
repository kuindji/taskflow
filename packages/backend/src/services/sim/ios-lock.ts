import { constants as fsConstants } from "fs";
import { mkdir, open, readFile, unlink } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import { SimTabConflictError } from "./types";

interface LockRecord {
    pid: number;
    instanceId: string;
    tabId: string;
    acquiredAt: string;
}

export interface IosLockHandle {
    release(): Promise<void>;
}

export interface IosLockOptions {
    lockDir?: string;
    pid?: number;
    isPidAlive?: (pid: number) => boolean;
}

function defaultIsPidAlive(pid: number): boolean {
    if (!Number.isInteger(pid) || pid <= 0) return false;
    try {
        process.kill(pid, 0);
        return true;
    } catch (error) {
        const code = error instanceof Error && "code" in error ? error.code : undefined;
        if (code === "ESRCH") return false;
        return true;
    }
}

function sanitizeLockName(key: string): string {
    return key.replace(/[^A-Za-z0-9._-]/g, "_");
}

function parseLockRecord(raw: string): LockRecord | null {
    try {
        const parsed = JSON.parse(raw) as Partial<LockRecord>;
        if (
            typeof parsed.pid === "number" &&
            typeof parsed.instanceId === "string" &&
            typeof parsed.tabId === "string"
        ) {
            return {
                pid: parsed.pid,
                instanceId: parsed.instanceId,
                tabId: parsed.tabId,
                acquiredAt: typeof parsed.acquiredAt === "string" ? parsed.acquiredAt : "",
            };
        }
    } catch {
        // Corrupt lock file
    }
    return null;
}

export async function acquireIosLock(
    udid: string,
    owner: { instanceId: string; tabId: string },
    options: IosLockOptions = {},
): Promise<IosLockHandle> {
    const lockDir = options.lockDir ?? join(tmpdir(), "taskflow-sim-locks");
    const pid = options.pid ?? process.pid;
    const isPidAlive = options.isPidAlive ?? defaultIsPidAlive;
    await mkdir(lockDir, { recursive: true });
    const filePath = join(lockDir, `${sanitizeLockName(udid)}.lock`);

    const record: LockRecord = {
        pid,
        instanceId: owner.instanceId,
        tabId: owner.tabId,
        acquiredAt: new Date().toISOString(),
    };
    const body = JSON.stringify(record);

    for (let attempt = 0; attempt < 2; attempt++) {
        try {
            const fh = await open(
                filePath,
                fsConstants.O_CREAT | fsConstants.O_EXCL | fsConstants.O_WRONLY,
                0o600,
            );
            try {
                await fh.writeFile(body, "utf-8");
            } finally {
                await fh.close();
            }

            let released = false;
            return {
                async release(): Promise<void> {
                    if (released) return;
                    released = true;
                    try {
                        const existing = parseLockRecord(await readFile(filePath, "utf-8"));
                        if (existing && existing.tabId === owner.tabId && existing.pid === pid) {
                            await unlink(filePath);
                        }
                    } catch {
                        // Lock already removed
                    }
                },
            };
        } catch (error) {
            const code = error instanceof Error && "code" in error ? error.code : undefined;
            if (code !== "EEXIST") throw error;

            let existing: LockRecord | null = null;
            try {
                existing = parseLockRecord(await readFile(filePath, "utf-8"));
            } catch {
                // Disappeared between open and read — retry once
                continue;
            }

            if (existing && isPidAlive(existing.pid)) {
                throw new SimTabConflictError(
                    `Simulator ${udid} is already owned by Taskflow instance "${existing.instanceId}" (tab ${existing.tabId})`,
                );
            }

            // Stale lock from a dead process — remove and retry once
            try {
                await unlink(filePath);
            } catch {
                // Another waiter may have unlinked it
            }
        }
    }

    throw new SimTabConflictError(`Simulator ${udid} is locked by another Taskflow instance`);
}
