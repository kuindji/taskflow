import { MSG } from "@taskflow/shared";
import type {
    DevServer,
    DevServerListResponse,
    DevServerStopResult,
    Project,
    SessionOwnerRef,
    Task,
    WsEvent,
} from "@taskflow/shared";
import { homedir } from "os";
import { isDeepStrictEqual } from "util";
import type { FoundServer, SessionMark } from "./agent-servers";
import { createProcessStopper, processExists, type StopProcess } from "./process-stopper";
import { describeCommand, describeFolder } from "./server-label";
import { processKey, type ServerScan, type ServerScanner } from "./server-scanner";

const SCAN_INTERVAL_MS = 10_000;
/** A restart asks every second and gives up on an answer after two. */
const COMMANDS_LIMIT_MS = 500;

interface ServerOwner {
    /** Neither for the master workspace. */
    projectId?: string;
    taskId?: string;
    /** The folders a server's folder is shown relative to. */
    roots: string[];
}

interface DevServerService {
    /** Scans, then gives the list. */
    list(): Promise<DevServer[]>;
    /** How many of a session's background commands only keep a server running, by the last scan. */
    countServerCommands(sessionId: string): number;
    /**
     * One server's pid for each of the sessions' server commands, from a new scan. Empty when it
     * fails or takes too long, so that a restart waits.
     */
    listServerCommandPids(sessionIds: ReadonlySet<string>): Promise<Map<string, number[]>>;
    stop(id: string): Promise<DevServerStopResult>;
    dispose(): void;
}

interface DevServerServiceDeps {
    scanner: ServerScanner;
    /** Null for a server of another Taskflow. */
    resolveOwner: (mark: SessionMark) => Promise<ServerOwner | null>;
    /** False: the timer skips its scan. */
    isNeeded: () => boolean;
    broadcast: (event: WsEvent) => void;
    /** Runs after a change of the server commands. */
    onChange?: () => void;
    stopProcess?: StopProcess;
    pidExists?: (pid: number) => boolean;
}

interface Round {
    /** The server commands it found; null when the scan failed. */
    commands: Promise<ServerScan["serverCommands"] | null>;
    /** Settles once the list is up to date too. Never rejects. */
    done: Promise<void>;
}

const isoTime = (epochSec: number) => new Date(epochSec * 1000).toISOString();
const idOf = ({ pid, startedSec }: FoundServer) => processKey(pid, startedSec);

function createDevServerService(deps: DevServerServiceDeps): DevServerService {
    const { scanner, resolveOwner, isNeeded, broadcast, onChange } = deps;
    const stopProcess = deps.stopProcess ?? createProcessStopper();
    const pidExists = deps.pidExists ?? ((pid: number) => processExists(pid));

    let servers: DevServer[] = [];
    /** What Stop ends, by server id. */
    let stopTargets = new Map<string, FoundServer["stop"]>();
    let serverCommands: ServerScan["serverCommands"] = new Map();
    /** Servers stopped since the running round began: it may still have seen them. */
    const stopped = new Set<string>();
    let running: Round | null = null;
    /** Begins when `running` is done. */
    let next: Round | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let disposed = false;

    function setServers(changed: DevServer[]): void {
        if (isDeepStrictEqual(changed, servers)) return;
        servers = changed;
        const payload: DevServerListResponse = { devServers: servers };
        broadcast({ type: MSG.DEV_SERVER_LIST, payload });
    }

    async function toDevServer(found: ServerScan["servers"][number]): Promise<DevServer | null> {
        const owner = await resolveOwner(found.mark);
        if (!owner) return null;
        const { pid, startedSec, argv, ports, mark, cwd } = found;
        const { projectId, taskId, roots } = owner;
        const folder = cwd === undefined ? undefined : describeFolder(cwd, roots, homedir());
        return {
            id: idOf(found),
            pid,
            ports,
            command: describeCommand(argv, cwd),
            ...(folder ? { folder } : {}),
            startedAt: isoTime(startedSec),
            sessionId: mark.sessionId,
            ...(projectId ? { projectId } : {}),
            ...(taskId ? { taskId } : {}),
        };
    }

    async function updateServers(found: ServerScan["servers"]): Promise<void> {
        const described = await Promise.all(found.map(toDevServer));
        if (disposed) return;
        const isStopped = (id: string) => stopped.has(id);
        stopTargets = new Map(
            found
                .map((server) => [idOf(server), server.stop] as const)
                .filter(([id]) => !isStopped(id)),
        );
        setServers(
            described
                .filter((server) => server !== null)
                .filter((server) => !isStopped(server.id))
                .sort((a, b) => a.startedAt.localeCompare(b.startedAt) || a.pid - b.pid),
        );
    }

    function schedule(delayMs: number): void {
        clearTimeout(timer);
        if (disposed) return;
        timer = setTimeout(() => {
            // A round that is running schedules the next one itself.
            if (running || next) return;
            if (isNeeded()) startRound();
            else schedule(SCAN_INTERVAL_MS);
        }, delayMs);
        timer.unref?.();
    }

    async function scanOnce(): Promise<ServerScan | null> {
        try {
            const scan = await scanner.scan();
            if (disposed) return null;
            if (!isDeepStrictEqual(scan.serverCommands, serverCommands)) {
                serverCommands = scan.serverCommands;
                onChange?.();
            }
            return scan;
        } catch (error) {
            console.warn("[dev-server] Couldn't look for running servers:", error);
            return null;
        }
    }

    function startRound(): Round {
        clearTimeout(timer);
        stopped.clear();
        const scanning = scanOnce();
        const finish = async () => {
            const scan = await scanning;
            try {
                if (scan) await updateServers(scan.servers);
            } catch (error) {
                console.warn("[dev-server] Couldn't look up whose servers run:", error);
            }
            running = null;
            schedule(Math.min(SCAN_INTERVAL_MS, Math.ceil(scan?.settlesInMs ?? SCAN_INTERVAL_MS)));
        };
        running = {
            commands: scanning.then((scan) => scan?.serverCommands ?? null),
            done: finish(),
        };
        return running;
    }

    /** A round that begins from now on. */
    function newRound(): Round {
        if (next) return next;
        if (!running) return startRound();
        const started = running.done.then(() => {
            next = null;
            return startRound();
        });
        next = {
            commands: started.then((round) => round.commands),
            done: started.then((round) => round.done),
        };
        return next;
    }

    schedule(SCAN_INTERVAL_MS);

    return {
        async list() {
            await (running ?? next ?? startRound()).done;
            return servers;
        },

        countServerCommands: (sessionId) =>
            (serverCommands.get(sessionId) ?? []).filter(pidExists).length,

        async listServerCommandPids(sessionIds) {
            const limit = Promise.withResolvers<null>();
            const limitTimer = setTimeout(() => limit.resolve(null), COMMANDS_LIMIT_MS);
            const commands = await Promise.race([newRound().commands, limit.promise]);
            clearTimeout(limitTimer);
            const alive = new Map<string, number[]>();
            for (const [sessionId, pids] of commands ?? []) {
                const left = sessionIds.has(sessionId) ? pids.filter(pidExists) : [];
                if (left.length > 0) alive.set(sessionId, left);
            }
            return alive;
        },

        async stop(id) {
            const target = stopTargets.get(id);
            if (!target) return { ok: true };
            const outcome = await stopProcess(target.pid, isoTime(target.startedSec));
            if (outcome.status === "failed") return { ok: false, error: outcome.error };
            stopped.add(id);
            stopTargets.delete(id);
            setServers(servers.filter((server) => server.id !== id));
            return { ok: true };
        },

        dispose() {
            disposed = true;
            clearTimeout(timer);
        },
    };
}

interface ServerOwnerLookupDeps {
    getSessionOwner: (sessionId: string) => Promise<SessionOwnerRef | null>;
    getClosedChatOwner: (sessionId: string) => SessionOwnerRef | null;
    getTask: (id: string) => Promise<Task | null>;
    getProject: (id: string) => Promise<Project | null>;
}

/** Whose a server is: its session's current owner, else what the process itself says. */
function createServerOwnerLookup(deps: ServerOwnerLookupDeps) {
    /** Owners of sessions without a mark of their own, which begin in the master workspace. */
    const lastSeen = new Map<string, SessionOwnerRef>();

    async function locate({ taskId, projectId }: SessionOwnerRef): Promise<ServerOwner | null> {
        const task = taskId ? await deps.getTask(taskId) : null;
        const ownerId = task?.projectId ?? projectId;
        const project = ownerId ? await deps.getProject(ownerId) : null;
        if (!task && !project) return null;
        const worktree = task?.worktree.enabled ? task.worktree.path : null;
        return {
            ...(ownerId ? { projectId: ownerId } : {}),
            ...(task ? { taskId: task.id } : {}),
            roots: [worktree, project?.path].filter((root) => typeof root === "string"),
        };
    }

    return async (mark: SessionMark): Promise<ServerOwner | null> => {
        const { sessionId, taskId, projectId } = mark;
        const find = async (owner: SessionOwnerRef) =>
            owner.master ? { roots: [] } : locate(owner);
        const isMarked = Boolean(taskId || projectId);
        const current = await deps.getSessionOwner(sessionId);
        // Nothing is found when the task's file can't be read for a moment.
        const found = current && (await find(current));
        if (found) {
            if (!isMarked) lastSeen.set(sessionId, current);
            return found;
        }
        const last = isMarked
            ? { taskId, projectId }
            : (lastSeen.get(sessionId) ?? deps.getClosedChatOwner(sessionId));
        return last && find(last);
    };
}

export { createDevServerService, createServerOwnerLookup };
export type { DevServerService };
