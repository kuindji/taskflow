import { findAgentJobs, findServers, type FoundServer } from "./agent-servers";
import { darwinProcessTable, type DarwinProcessTable } from "./darwin-process-table";
import { readListeningPorts, readWorkingDirs } from "./listening-ports";

/** How long a port or a command has to stay as it is before it counts. */
const SETTLE_MS = 15_000;

interface ServerScan {
    servers: (FoundServer & { cwd?: string })[];
    /** By session: one server's pid for each settled server command. */
    serverCommands: Map<string, number[]>;
    /** When the next port or command reaches the settle time; null when none is waiting. */
    settlesInMs: number | null;
}

interface ServerScanner {
    /** Scans must not overlap. Rejects when the processes or their ports can't be read. */
    scan(): Promise<ServerScan>;
}

interface ServerScannerDeps {
    table?: DarwinProcessTable["processes"];
    launch?: DarwinProcessTable["launch"];
    ports?: (pids: number[]) => Promise<Map<number, number[]>>;
    workingDirs?: (pids: number[]) => Promise<Map<number, string>>;
    /** In milliseconds, from any starting point. */
    now?: () => number;
    platform?: string;
    backendPid?: number;
}

/** Tells a process from a later one with its pid. */
const processKey = (pid: number, startedSec: number) => `${pid}-${startedSec}`;

function createServerScanner(deps: ServerScannerDeps = {}): ServerScanner {
    const {
        table = darwinProcessTable.processes,
        launch = darwinProcessTable.launch,
        ports: readPorts = (pids) => readListeningPorts(pids),
        workingDirs = (pids) => readWorkingDirs(pids),
        // Unlike the date, it doesn't jump when the Mac wakes up.
        now = () => performance.now(),
        platform = process.platform,
        backendPid = process.pid,
    } = deps;

    /** When each port and command that was there in the last scan was first seen. */
    let firstSeen = new Map<string, number>();
    /** By process; undefined for one whose folder is unknown. */
    let folders = new Map<string, string | undefined>();

    async function findFolders(servers: FoundServer[]): Promise<void> {
        const known = new Map<string, string | undefined>();
        const unknown: FoundServer[] = [];
        for (const server of servers) {
            const key = processKey(server.pid, server.startedSec);
            if (folders.has(key)) known.set(key, folders.get(key));
            else unknown.push(server);
        }
        folders = known;
        if (unknown.length === 0) return;
        try {
            const found = await workingDirs(unknown.map(({ pid }) => pid));
            for (const { pid, startedSec } of unknown) {
                known.set(processKey(pid, startedSec), found.get(pid));
            }
        } catch {
            // The list does without; the next scan asks again.
        }
    }

    return {
        async scan() {
            if (platform !== "darwin") {
                return { servers: [], serverCommands: new Map(), settlesInMs: null };
            }
            const jobs = findAgentJobs(table(), launch, backendPid);
            const pids = jobs.candidates.map(({ pid }) => pid);
            const ports = pids.length > 0 ? await readPorts(pids) : new Map<number, number[]>();
            const time = now();
            const seen = new Map<string, number>();
            let settlesInMs: number | null = null;
            const isSettled = (key: string) => {
                const since = firstSeen.get(key) ?? time;
                seen.set(key, since);
                const left = since + SETTLE_MS - time;
                if (left <= 0) return true;
                settlesInMs = Math.min(settlesInMs ?? left, left);
                return false;
            };

            // By the process that holds the port: which one stands for the server can change.
            const settledPorts = new Map<number, number[]>();
            for (const { pid, startedSec } of jobs.candidates) {
                const key = processKey(pid, startedSec);
                const settled = (ports.get(pid) ?? []).filter((port) =>
                    isSettled(`${key}:${port}`),
                );
                if (settled.length > 0) settledPorts.set(pid, settled);
            }
            const { servers } = findServers(jobs, settledPorts);

            // A command is judged by everything that listens now, and settles by itself.
            const found = findServers(jobs, ports).serverCommands;
            const serverCommands = new Map<string, number[]>();
            for (const { sessionId, rootPid, rootStartedSec, serverPid } of found) {
                if (!isSettled(`command ${processKey(rootPid, rootStartedSec)}`)) continue;
                serverCommands.set(sessionId, [
                    ...(serverCommands.get(sessionId) ?? []),
                    serverPid,
                ]);
            }
            firstSeen = seen;

            await findFolders(servers);
            return {
                servers: servers.map((server) => {
                    const cwd = folders.get(processKey(server.pid, server.startedSec));
                    return cwd === undefined ? server : { ...server, cwd };
                }),
                serverCommands,
                settlesInMs,
            };
        },
    };
}

export { createServerScanner, processKey };
export type { ServerScan, ServerScanner };
