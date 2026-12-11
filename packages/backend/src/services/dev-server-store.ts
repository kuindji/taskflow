import type { DevServer } from "@taskflow/shared";
import { readFile } from "fs/promises";
import { randomUUID } from "crypto";
import { KeyedQueue } from "./keyed-queue";
import { writeJsonAtomic } from "./write-file-atomic";

interface DevServerInput {
    pid: number;
    label: string;
    projectId: string;
    taskId?: string;
    sessionId?: string;
}

interface DevServerOwnerScope {
    projectId: string;
    taskId?: string;
    /** Re-checked inside the serialized mutation right before writing. */
    assertAuthorized?: () => void;
}

class DevServerForbiddenError extends Error {}

function matchesDevServerScope(server: DevServer, scope: DevServerOwnerScope): boolean {
    return scope.taskId
        ? server.taskId === scope.taskId
        : server.projectId === scope.projectId && !server.taskId;
}

// One key for the whole file: reads and writes run in call order, so a list
// read after a write sees it. DevServerService relies on that to broadcast
// lists in mutation order.
const FILE_KEY = "file";

function isMissingFileError(error: unknown): boolean {
    return error instanceof Error && "code" in error && error.code === "ENOENT";
}

class DevServerStore {
    private readonly filePath: string;
    private readonly queue = new KeyedQueue();

    constructor(filePath: string) {
        this.filePath = filePath;
    }

    private async readAll(): Promise<DevServer[]> {
        let raw: string;
        try {
            raw = await readFile(this.filePath, "utf-8");
        } catch (error) {
            if (isMissingFileError(error)) return [];
            throw error;
        }
        try {
            const parsed: unknown = JSON.parse(raw);
            return Array.isArray(parsed) ? (parsed as DevServer[]) : [];
        } catch {
            // Records are disposable: a torn or hand-edited file must not block the feature.
            return [];
        }
    }

    list(): Promise<DevServer[]> {
        return this.queue.run(FILE_KEY, () => this.readAll());
    }

    get(id: string): Promise<DevServer | null> {
        return this.queue.run(
            FILE_KEY,
            async () => (await this.readAll()).find((server) => server.id === id) ?? null,
        );
    }

    add(input: DevServerInput, scope?: DevServerOwnerScope): Promise<DevServer> {
        return this.queue.run(FILE_KEY, async () => {
            const servers = await this.readAll();
            scope?.assertAuthorized?.();
            const index = servers.findIndex((server) => server.pid === input.pid);
            if (index !== -1 && scope && !matchesDevServerScope(servers[index], scope)) {
                throw new DevServerForbiddenError(
                    "Cannot overwrite a dev server registered by another owner",
                );
            }
            const server: DevServer = {
                id: index === -1 ? randomUUID() : servers[index].id,
                pid: input.pid,
                label: input.label,
                registeredAt: new Date().toISOString(),
                projectId: input.projectId,
                ...(input.taskId ? { taskId: input.taskId } : {}),
                ...(input.sessionId ? { sessionId: input.sessionId } : {}),
            };
            if (index === -1) servers.push(server);
            else servers[index] = server;
            await writeJsonAtomic(this.filePath, servers);
            return server;
        });
    }

    remove(id: string, scope?: DevServerOwnerScope): Promise<boolean> {
        return this.removeWhere((server) => server.id === id, scope);
    }

    removeByPid(pid: number, scope?: DevServerOwnerScope): Promise<boolean> {
        return this.removeWhere((server) => server.pid === pid, scope);
    }

    /** Only while it is still that registration: a re-add of its pid keeps the id but not `registeredAt`. */
    removeIfUnchanged(target: DevServer): Promise<boolean> {
        return this.removeWhere(
            (server) => server.id === target.id && server.registeredAt === target.registeredAt,
        );
    }

    private removeWhere(
        match: (server: DevServer) => boolean,
        scope?: DevServerOwnerScope,
    ): Promise<boolean> {
        return this.queue.run(FILE_KEY, async () => {
            const servers = await this.readAll();
            scope?.assertAuthorized?.();
            const matched = servers.filter(match);
            if (matched.length === 0) return false;
            if (scope && matched.some((server) => !matchesDevServerScope(server, scope))) {
                throw new DevServerForbiddenError(
                    "Cannot remove a dev server registered by another owner",
                );
            }
            const kept = servers.filter((server) => !match(server));
            await writeJsonAtomic(this.filePath, kept);
            return true;
        });
    }
}

export { DevServerStore, DevServerForbiddenError };
export type { DevServerInput, DevServerOwnerScope };
