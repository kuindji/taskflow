import { MSG } from "@taskflow/shared";
import type {
    DevServer,
    DevServerListResponse,
    DevServerStopResult,
    WsEvent,
} from "@taskflow/shared";
import { type DevServerInput, type DevServerStore } from "./dev-server-store";
import {
    createProcessStopper,
    createRegisteredProcessCheck,
    processExists,
} from "./process-stopper";
import type { RegisteredProcessCheck, StopProcess } from "./process-stopper";

const MAX_LABEL_LENGTH = 80;

class DevServerInputError extends Error {}

interface DevServerService {
    list(): Promise<DevServer[]>;
    /** Pids of the sessions' dev servers that still run, by session id. */
    listRunningPids(sessionIds: ReadonlySet<string>): Promise<Map<string, number[]>>;
    /**
     * How many of the session's dev servers run, going by their pids. A pid that is another
     * process's by now is found out a moment later, and `onChange` runs.
     */
    countRunning(sessionId: string): number;
    add(input: DevServerInput, assertAuthorized?: () => void): Promise<DevServer>;
    remove(id: string, assertAuthorized?: () => void): Promise<boolean>;
    removeByPid(pid: number, assertAuthorized?: () => void): Promise<boolean>;
    stop(id: string): Promise<DevServerStopResult>;
}

interface DevServerServiceDeps {
    store: DevServerStore;
    /** Runs after every change of the list, or of what `countRunning` counts. */
    onChange?: () => void;
    broadcast: (event: WsEvent) => void;
    stopProcess?: StopProcess;
    isRunning?: RegisteredProcessCheck;
    pidExists?: (pid: number) => boolean;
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
    const pidExists = deps.pidExists ?? ((pid: number) => processExists(pid));

    /** As last read. */
    let known: DevServer[] = [];
    /** Those of `known` whose process has ended, whatever has their pid now. */
    const ended = new WeakSet<DevServer>();
    store.list().then(
        (servers) => {
            if (known.length === 0) known = servers;
        },
        (error: unknown) => console.warn("[dev-server] Couldn't read the dev servers:", error),
    );

    // The store queues this read behind every write already queued, so the
    // lists go out in mutation order and never step back.
    async function publish(): Promise<void> {
        known = await store.list();
        const payload: DevServerListResponse = { devServers: known };
        broadcast({ type: MSG.DEV_SERVER_LIST, payload });
        deps.onChange?.();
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

        countRunning(sessionId) {
            const running = known.filter((server) => {
                if (server.sessionId !== sessionId || ended.has(server)) return false;
                if (pidExists(server.pid)) return true;
                ended.add(server);
                return false;
            });
            for (const server of running) {
                void isRunning(server.pid, server.registeredAt).then((runs) => {
                    if (runs || ended.has(server)) return;
                    ended.add(server);
                    deps.onChange?.();
                });
            }
            return running.length;
        },

        async add(input, assertAuthorized) {
            const server = await store.add(validate(input), assertAuthorized);
            await publish();
            return server;
        },

        async remove(id, assertAuthorized) {
            const removed = await store.remove(id, assertAuthorized);
            if (removed) await publish();
            return removed;
        },

        async removeByPid(pid, assertAuthorized) {
            const removed = await store.removeByPid(pid, assertAuthorized);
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

export { createDevServerService, DevServerInputError };
export type { DevServerService };
