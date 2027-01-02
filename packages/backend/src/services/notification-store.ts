import type { Notification } from "@taskflow/shared";
import { copyFile, mkdir, readFile } from "fs/promises";
import { dirname } from "path";
import { randomUUID } from "crypto";
import { acquireFileMutationLock } from "./file-mutation-lock";
import { defaultFileOperations, writeJsonAtomic } from "./write-file-atomic";
import type { FileOperations } from "./write-file-atomic";

function isMissingFileError(error: unknown): error is NodeJS.ErrnoException {
    return error instanceof Error && "code" in error && error.code === "ENOENT";
}

const TORN_READ_RETRIES = 2;
const TORN_READ_DELAY_MS = 25;

export class NotificationStore {
    private filePath: string;
    private mutation: Promise<void> = Promise.resolve();

    constructor(
        filePath: string,
        private readonly fileOperations: FileOperations = defaultFileOperations,
    ) {
        this.filePath = filePath;
    }

    private async withMutation<T>(fn: () => Promise<T>): Promise<T> {
        const previous = this.mutation;
        let release!: () => void;
        const gate = new Promise<void>((resolve) => {
            release = resolve;
        });
        this.mutation = previous.catch(() => undefined).then(() => gate);
        await previous.catch(() => undefined);

        try {
            await mkdir(dirname(this.filePath), { recursive: true });
            const releaseLock = await acquireFileMutationLock(this.filePath);
            try {
                return await fn();
            } finally {
                await releaseLock().catch(() => undefined);
            }
        } finally {
            release();
        }
    }

    private async readAll(): Promise<Notification[]> {
        for (let attempt = 0; attempt <= TORN_READ_RETRIES; attempt++) {
            try {
                const raw = await readFile(this.filePath, "utf-8");
                const parsed: unknown = JSON.parse(raw);
                if (!Array.isArray(parsed)) {
                    throw new SyntaxError("Notifications file is not a JSON array");
                }
                return parsed as Notification[];
            } catch (error) {
                if (isMissingFileError(error)) return [];
                if (error instanceof SyntaxError) {
                    if (attempt < TORN_READ_RETRIES) {
                        await new Promise((resolve) => setTimeout(resolve, TORN_READ_DELAY_MS));
                        continue;
                    }
                    const backupPath = `${this.filePath}.corrupt.${Date.now()}`;
                    await copyFile(this.filePath, backupPath).catch(() => undefined);
                    console.error(
                        `Corrupt notifications file ${this.filePath} (copied to ${backupPath}); returning empty list:`,
                        error,
                    );
                    return [];
                }
                throw error;
            }
        }
        return [];
    }

    private async writeAll(notifications: Notification[]): Promise<void> {
        await writeJsonAtomic(this.filePath, notifications, this.fileOperations);
    }

    async list(): Promise<Notification[]> {
        return this.readAll();
    }

    /** Returns the notification that already has `id`, if there is one. */
    async create(
        projectId: string,
        sessionId: string,
        message: string,
        taskId?: string,
        id?: string,
    ): Promise<Notification> {
        return this.withMutation(async () => {
            const notifications = await this.readAll();
            const existing = notifications.find((n) => n.id === id);
            if (existing) return existing;
            const notification: Notification = {
                id: id ?? randomUUID(),
                projectId,
                sessionId,
                message,
                read: false,
                createdAt: new Date().toISOString(),
                ...(taskId ? { taskId } : {}),
            };
            notifications.push(notification);
            await this.writeAll(notifications);
            return notification;
        });
    }

    async markAsRead(id: string): Promise<Notification | null> {
        return this.withMutation(async () => {
            const notifications = await this.readAll();
            const notification = notifications.find((n) => n.id === id);
            if (!notification) return null;
            notification.read = true;
            await this.writeAll(notifications);
            return notification;
        });
    }

    async delete(id: string): Promise<boolean> {
        return this.withMutation(async () => {
            const notifications = await this.readAll();
            const index = notifications.findIndex((n) => n.id === id);
            if (index === -1) return false;
            notifications.splice(index, 1);
            await this.writeAll(notifications);
            return true;
        });
    }

    async deleteAll(): Promise<void> {
        return this.withMutation(async () => {
            await this.writeAll([]);
        });
    }
}
