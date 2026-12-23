import { MSG } from "@taskflow/shared";
import type {
    DevServer,
    DevServerListResponse,
    DevServerStopResult,
    WsEvent,
} from "@taskflow/shared";
import {
    DevServerForbiddenError,
    type DevServerInput,
    type DevServerOwnerScope,
    type DevServerStore,
} from "./dev-server-store";
import { createProcessStopper, createRegisteredProcessCheck } from "./process-stopper";
import type { RegisteredProcessCheck, StopProcess } from "./process-stopper";

const MAX_LABEL_LENGTH = 80;

class DevServerInputError extends Error {}

interface DevServerService {
    list(): Promise<DevServer[]>;
    /** Pids of the sessions' dev servers that still run, by session id. */
    listRunningPids(sessionIds: ReadonlySet<string>): Promise<Map<string, number[]>>;
    add(input: DevServerInput, scope?: DevServerOwnerScope): Promise<DevServer>;
    remove(id: string, scope?: DevServerOwnerScope): Promise<boolean>;
    removeByPid(pid: number, scope?: DevServerOwnerScope): Promise<boolean>;
    stop(id: string): Promise<DevServerStopResult>;
}

interface DevServerServiceDeps {
    store: DevServerStore;
    broadcast: (event: WsEvent) => void;
    stopProcess?: StopProcess;
    isRunning?: RegisteredProcessCheck;
}

function validate(input: DevServerInput): DevServerInput {
    if (!Number.isInteger(input.pid) || input.pid <= 0) {
        throw new DevServerInputError("Field 'pid' must be a positive integer");
    }
    const label = input.label.trim();
    if (!label) {
        throw new DevServerInputError("Field 'label' is required and must be a non-empty string");
    }
    if (label.length > MAX_LABEL_LENGTH) {
        throw new DevServerInputError(
            `Field 'label' must be at most ${MAX_LABEL_LENGTH} characters`,
        );
    }
    return { ...input, label };
}

function createDevServerService(deps: DevServerServiceDeps): DevServerService {
    const { store, broadcast } = deps;
    const stopProcess = deps.stopProcess ?? createProcessStopper();
    const isRunning = deps.isRunning ?? createRegisteredProcessCheck();

    // The store queues this read behind every write already queued, so the
    // lists go out in mutation order and never step back.
    async function publish(): Promise<void> {
        const payload: DevServerListResponse = { devServers: await store.list() };
        broadcast({ type: MSG.DEV_SERVER_LIST, payload });
    }

    return {
        list: () => store.list(),

        async listRunningPids(sessionIds) {
            const running = new Map<string, number[]>();
            const servers = await Promise.all(
                (await store.list()).map(async ({ pid, registeredAt, sessionId }) =>
                    sessionId && sessionIds.has(sessionId) && (await isRunning(pid, registeredAt))
                        ? { pid, sessionId }
                        : null,
                ),
            );
            for (const server of servers) {
                if (!server) continue;
                const { pid, sessionId } = server;
                running.set(sessionId, [...(running.get(sessionId) ?? []), pid]);
            }
            return running;
        },

        async add(input, scope) {
            const server = await store.add(validate(input), scope);
            await publish();
            return server;
        },

        async remove(id, scope) {
            const removed = await store.remove(id, scope);
            if (removed) await publish();
            return removed;
        },

        async removeByPid(pid, scope) {
            const removed = await store.removeByPid(pid, scope);
            if (removed) await publish();
            return removed;
        },

        async stop(id) {
            const server = await store.get(id);
            if (!server) return { ok: true };
            const outcome = await stopProcess(server.pid, server.registeredAt);
            if (outcome.status === "failed") return { ok: false, error: outcome.error };
            // Not remove(id): a re-add of the pid while the stop ran keeps the id.
            if (await store.removeIfUnchanged(server)) await publish();
            return { ok: true };
        },
    };
}

export { createDevServerService, DevServerInputError, DevServerForbiddenError };
export type { DevServerService };
