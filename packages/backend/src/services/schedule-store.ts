import { copyFile, mkdir, readFile } from "fs/promises";
import { dirname } from "path";
import type { Schedule } from "@taskflow/shared";
import { acquireFileMutationLock } from "./file-mutation-lock";
import { writeJsonAtomic } from "./write-file-atomic";

function isMissingFileError(error: unknown): error is NodeJS.ErrnoException {
    return error instanceof Error && "code" in error && error.code === "ENOENT";
}

const TORN_READ_RETRIES = 2;
const TORN_READ_DELAY_MS = 25;

class ScheduleStore {
    private mutations = new Map<string, Promise<void>>();

    constructor(private schedulesFile: string) {}

    // Reads queue behind writes: under a File Provider mount writeJsonAtomic
    // falls back to an in-place write, which a concurrent read could see torn.
    async getAll(): Promise<Schedule[]> {
        return await this.withMutation("schedules", () => this.readAll());
    }

    async getById(id: string): Promise<Schedule | null> {
        const schedules = await this.getAll();
        return schedules.find((s) => s.id === id) ?? null;
    }

    async findBySessionId(sessionId: string): Promise<Schedule | null> {
        const schedules = await this.getAll();
        return schedules.find((s) => s.runningSessionId === sessionId) ?? null;
    }

    async save(schedule: Schedule): Promise<void> {
        await this.withMutation("schedules", async () => {
            const schedules = await this.readAll();
            const index = schedules.findIndex((s) => s.id === schedule.id);
            if (index >= 0) {
                schedules[index] = schedule;
            } else {
                schedules.push(schedule);
            }
            await writeJsonAtomic(this.schedulesFile, schedules);
        });
    }

    async delete(id: string): Promise<void> {
        await this.withMutation("schedules", async () => {
            const schedules = await this.readAll();
            const filtered = schedules.filter((s) => s.id !== id);
            await writeJsonAtomic(this.schedulesFile, filtered);
        });
    }

    async update(id: string, updater: (schedule: Schedule) => Schedule): Promise<Schedule> {
        return await this.withMutation("schedules", async () => {
            const schedules = await this.readAll();
            const index = schedules.findIndex((s) => s.id === id);
            if (index < 0) throw new Error(`Schedule not found: ${id}`);
            schedules[index] = updater(schedules[index]);
            await writeJsonAtomic(this.schedulesFile, schedules);
            return schedules[index];
        });
    }

    async updateDefinition(
        id: string,
        updater: (schedule: Schedule) => Schedule,
    ): Promise<{ schedule: Schedule; timingChanged: boolean }> {
        let timingChanged = false;
        const schedule = await this.update(id, (current) => {
            const proposed = updater(current);
            timingChanged =
                current.expressionType !== proposed.expressionType ||
                current.expression !== proposed.expression ||
                current.enabled !== proposed.enabled;
            return { ...proposed, nextRunAt: timingChanged ? null : current.nextRunAt };
        });
        return { schedule, timingChanged };
    }

    private async readAll(): Promise<Schedule[]> {
        return (await this.readJsonFile<Schedule[]>(this.schedulesFile)) ?? [];
    }

    private async readJsonFile<T>(filePath: string): Promise<T | null> {
        for (let attempt = 0; attempt <= TORN_READ_RETRIES; attempt++) {
            let data: string;
            try {
                data = await readFile(filePath, "utf-8");
            } catch (error) {
                if (isMissingFileError(error)) {
                    return null;
                }
                throw error;
            }
            try {
                const parsed: unknown = JSON.parse(data);
                if (!Array.isArray(parsed)) {
                    throw new SyntaxError("Schedules file is not a JSON array");
                }
                return parsed as T;
            } catch (error) {
                if (error instanceof SyntaxError) {
                    if (attempt < TORN_READ_RETRIES) {
                        await new Promise((resolve) => setTimeout(resolve, TORN_READ_DELAY_MS));
                        continue;
                    }
                    const backupPath = `${filePath}.corrupt.${Date.now()}`;
                    await copyFile(filePath, backupPath).catch(() => undefined);
                    console.error(
                        `Corrupt schedules file ${filePath} (copied to ${backupPath}); returning empty list:`,
                        error,
                    );
                    return null;
                }
                throw error;
            }
        }
        return null;
    }

    private async withMutation<T>(key: string, mutation: () => Promise<T>): Promise<T> {
        const previous = this.mutations.get(key) ?? Promise.resolve();
        let release!: () => void;
        const gate = new Promise<void>((resolve) => {
            release = resolve;
        });
        const queued = previous.catch(() => undefined).then(() => gate);
        this.mutations.set(key, queued);
        await previous.catch(() => undefined);
        try {
            await mkdir(dirname(this.schedulesFile), { recursive: true });
            const releaseLock = await acquireFileMutationLock(this.schedulesFile);
            try {
                return await mutation();
            } finally {
                await releaseLock().catch(() => undefined);
            }
        } finally {
            release();
            if (this.mutations.get(key) === queued) {
                this.mutations.delete(key);
            }
        }
    }
}

export { ScheduleStore };
