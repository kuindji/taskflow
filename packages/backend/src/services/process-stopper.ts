import { darwinProcessTable, type DarwinProcessTable } from "./darwin-process-table";

type StopOutcome =
    | { status: "stopped" }
    | { status: "gone" }
    | { status: "reused" }
    | { status: "failed"; error: string };

interface StopCallOptions {
    /** Invoked once a process tree has been captured (or retained descendants loaded). */
    onTreeCaptured?: () => void;
    /**
     * When true, discover and retain the live process tree (and descendant PGIDs)
     * without sending any termination signals.
     */
    captureOnly?: boolean;
    /**
     * Optional graceful pre-signal hook invoked AFTER the process tree has been captured
     * and retained, but BEFORE sending SIGTERM/taskkill (e.g. closing stdin and waiting
     * briefly). Skipped when `skipTermSignal` or `escalateSignal` is already aborted.
     */
    beforeSignal?: () => Promise<void>;
    /** Invoked right before each `ops.signal(...)` batch starts; `force` is true on SIGKILL / single-phase force. */
    onSignalStart?: (force: boolean) => void;
    /** Invoked right after each `ops.signal(...)` batch finishes (even on throw). */
    onSignaled?: (force: boolean) => void;
    /**
     * When aborted (e.g. explicit Force Stop), skips `beforeSignal` and ends any remaining
     * graceful SIGTERM wait immediately to escalate to SIGKILL, while still allowing bounded
     * post-SIGKILL exit verification.
     */
    skipTermSignal?: AbortSignal;
    /**
     * When aborted (e.g. shutdown budget expired), skips `beforeSignal`, skips graceful
     * SIGTERM wait, escalates straight to SIGKILL, AND skips post-SIGKILL exit-verification polling.
     */
    escalateSignal?: AbortSignal;
    /**
     * When true (POSIX detached child spawned with `setsid()`), track the isolated
     * process group (`pgid === pid`) across polls and retries so reparented descendants
     * (`ppid === 1`) are still discovered and terminated.
     */
    isolatedProcessGroup?: boolean;
    /**
     * When true and the root process already exited before the first `startTime()` check
     * (`started === null`), scan the Windows process table for surviving children whose
     * `ppid === pid` and `startedMs >= registeredAt - 1000` (excluding stale pre-parent links).
     */
    scanOrphansOnExit?: boolean;
}

type StopProcess = ((
    pid: number,
    registeredAt: string,
    options?: StopCallOptions,
) => Promise<StopOutcome>) & {
    readonly supportsCaptureOnly?: boolean;
};

interface CommandResult {
    exitCode: number;
    stdout: string;
}

type CommandRunner = (command: string[]) => Promise<CommandResult>;

type Kill = (pid: number, signal: "SIGTERM" | "SIGKILL" | 0) => void;

/** One live process from a snapshot of the OS process table. */
interface ProcessRow {
    pid: number;
    ppid: number;
    /** Process group ID on POSIX (`ps -o pgid=`), used to track reparented descendants in isolated groups. */
    pgid?: number;
    /** Epoch ms. Windows only: there a ppid can name a parent that exited and whose pid was reused. */
    startedMs?: number;
    /** Whole epoch seconds from POSIX `ps -o lstart=` in UTC. */
    startedSec?: number;
}

/** The OS calls a stop needs. The real implementations are below; tests inject fakes. */
interface ProcessOps {
    /** Start time in whole epoch seconds; null when the pid isn't running. Throws when it can't tell. */
    startTime(pid: number): Promise<number | null>;
    /** Every live process, zombies left out, from one snapshot. Throws when the table can't be read. */
    processes(): Promise<ProcessRow[]>;
    /**
     * Ask the pids to exit (force = kill), in order, stopping at the first refusal.
     * The stopper passes the registered pid first, so a refused root signals nothing below it.
     */
    signal(pids: number[], force: boolean): Promise<"sent" | "denied">;
    /** True when the initial signal pass already forces termination (e.g. Windows `taskkill /F`). */
    readonly singlePhaseForce?: boolean;
}

const DEFAULT_COMMAND_TIMEOUT_MS = 2_500;

const runCommand: CommandRunner = async (command) => {
    // A command that can't be spawned throws, and the stop fails with it: it must
    // never read as "not running". Bound execution so a stalled OS query (such as
    // Windows Get-CimInstance) fails instead of hanging teardown indefinitely.
    const proc = Bun.spawn(command, {
        stdout: "pipe",
        stderr: "ignore",
        // `ps -o lstart=` then prints English names, in UTC.
        env: { ...process.env, LC_ALL: "C", TZ: "UTC" },
    });
    const stdoutPromise = new Response(proc.stdout).text();
    const waitPromise = Promise.all([stdoutPromise, proc.exited]).then(([stdout, exitCode]) => ({
        exitCode,
        stdout,
    }));
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeoutPromise = new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
            try {
                proc.kill("SIGKILL");
            } catch {
                // Process already exited.
            }
            reject(
                new Error(
                    `Process command "${command[0] ?? ""}" timed out after ${DEFAULT_COMMAND_TIMEOUT_MS}ms`,
                ),
            );
        }, DEFAULT_COMMAND_TIMEOUT_MS);
    });
    try {
        return await Promise.race([waitPromise, timeoutPromise]);
    } catch (error) {
        void waitPromise.catch(() => undefined);
        throw error;
    } finally {
        clearTimeout(timer);
    }
};

const realKill: Kill = (pid, signal) => {
    process.kill(pid, signal);
};

function errorCode(error: unknown): unknown {
    return error instanceof Error && "code" in error ? error.code : undefined;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

// `ps -o lstart=` under LC_ALL=C and TZ=UTC: "Sun Oct 11 17:58:30 2026".
function parseLstart(text: string): number | null {
    const match =
        /^[A-Z][a-z]{2}\s+([A-Z][a-z]{2})\s+(\d{1,2})\s+(\d{2}):(\d{2}):(\d{2})\s+(\d{4})$/.exec(
            text.trim(),
        );
    if (!match) return null;
    const [, month, day, hours, minutes, seconds, year] = match;
    const monthIndex = MONTHS.indexOf(month);
    if (monthIndex === -1) return null;
    return (
        Date.UTC(
            Number(year),
            monthIndex,
            Number(day),
            Number(hours),
            Number(minutes),
            Number(seconds),
        ) / 1000
    );
}

/** kill(pid, 0). EPERM means it exists but belongs to someone else. */
function processExists(pid: number, kill: Kill = realKill): boolean {
    try {
        kill(pid, 0);
        return true;
    } catch (error) {
        if (errorCode(error) === "ESRCH") return false;
        if (errorCode(error) === "EPERM") return true;
        throw error;
    }
}

function createPosixProcessOps(run: CommandRunner = runCommand, kill: Kill = realKill): ProcessOps {
    return {
        async startTime(pid) {
            const { exitCode, stdout } = await run(["ps", "-o", "lstart=", "-p", String(pid)]);
            const started = exitCode === 0 ? parseLstart(stdout) : null;
            if (started !== null) return started;
            // ps fails the same way for a pid that exited and for a broken ps.
            if (!processExists(pid, kill)) return null;
            throw new Error(`Could not read the start time of pid ${pid}`);
        },
        async processes() {
            const { exitCode, stdout } = await run([
                "ps",
                "-A",
                "-o",
                "pid=,ppid=,pgid=,stat=,lstart=",
            ]);
            const rows: ProcessRow[] = [];
            for (const line of stdout.split("\n")) {
                const match = /^(\d+)\s+(\d+)\s+(\d+)\s+(\S+)(?:\s+(.+))?$/.exec(line.trim());
                if (!match) continue;
                const [, pid, ppid, pgid, stat, lstart] = match;
                if (stat.startsWith("Z")) continue;
                const startedSec = lstart ? parseLstart(lstart) : null;
                rows.push({
                    pid: Number(pid),
                    ppid: Number(ppid),
                    pgid: Number(pgid),
                    ...(startedSec !== null ? { startedSec } : {}),
                });
            }
            // An empty table would read as "everything stopped". It always holds ps itself.
            if (exitCode !== 0 || rows.length === 0) throw new Error("Could not list processes");
            return rows;
        },
        signal(pids, force) {
            for (const pid of pids) {
                try {
                    kill(pid, force ? "SIGKILL" : "SIGTERM");
                } catch (error) {
                    if (errorCode(error) === "EPERM") return Promise.resolve("denied");
                    // ESRCH: it exited on its own.
                    if (errorCode(error) !== "ESRCH") throw error;
                }
            }
            return Promise.resolve("sent");
        },
    };
}

function powershell(script: string): string[] {
    return ["powershell", "-NoProfile", "-NonInteractive", "-Command", script];
}

function createWindowsProcessOps(run: CommandRunner = runCommand): ProcessOps {
    async function processes(): Promise<ProcessRow[]> {
        const { exitCode, stdout } = await run(
            powershell(
                "Get-CimInstance Win32_Process | ForEach-Object { $t = if ($_.CreationDate) { ([DateTimeOffset]$_.CreationDate).ToUnixTimeMilliseconds() } else { 0 }; '{0} {1} {2}' -f $_.ProcessId, $_.ParentProcessId, $t }",
            ),
        );
        const rows: ProcessRow[] = [];
        for (const line of stdout.split(/\r?\n/)) {
            const match = /^(\d+) (\d+) (\d+)$/.exec(line.trim());
            if (match) {
                rows.push({
                    pid: Number(match[1]),
                    ppid: Number(match[2]),
                    startedMs: Number(match[3]),
                });
            }
        }
        if (exitCode !== 0 || rows.length === 0) throw new Error("Could not list processes");
        return rows;
    }

    return {
        singlePhaseForce: true,
        async startTime(pid) {
            const { exitCode, stdout } = await run(
                powershell(
                    `$p = Get-Process -Id ${pid} -ErrorAction SilentlyContinue; if ($null -eq $p) { 'missing' } else { ([DateTimeOffset]$p.StartTime).ToUnixTimeSeconds() }`,
                ),
            );
            const text = stdout.trim();
            if (exitCode === 0 && text === "missing") return null;
            if (exitCode === 0 && /^\d+$/.test(text)) return Number(text);
            throw new Error(`Could not read the start time of pid ${pid}`);
        },
        processes,
        // Both phases force: taskkill without /F only asks windowed apps to close, and a
        // console dev server ignores it. No /T: the stopper already has the tree.
        async signal(pids) {
            for (const pid of pids) {
                const { exitCode } = await run(["taskkill", "/PID", String(pid), "/F"]);
                if (exitCode === 0) continue;
                // It may have exited on its own; if it's still there, the OS refused.
                if ((await processes()).some((row) => row.pid === pid)) return "denied";
            }
            return "sent";
        },
    };
}

/** POSIX, but reads the process table itself; `ps` only answers when that fails. */
function createDarwinProcessOps(
    table: Pick<DarwinProcessTable, "startTime" | "processes"> = darwinProcessTable,
    posix: ProcessOps = createPosixProcessOps(),
): ProcessOps {
    return {
        ...posix,
        async startTime(pid) {
            try {
                return table.startTime(pid);
            } catch {
                return posix.startTime(pid);
            }
        },
        async processes() {
            try {
                return table.processes();
            } catch {
                return posix.processes();
            }
        },
    };
}

function defaultProcessOps(): ProcessOps {
    if (process.platform === "win32") return createWindowsProcessOps();
    return process.platform === "darwin" ? createDarwinProcessOps() : createPosixProcessOps();
}

/** Long enough for repeated questions, too short for a pid to come round again. */
const CONFIRMED_FOR_MS = 10_000;
/** A restart asks this every second and gives up on an answer after two. */
const LOOK_UP_LIMIT_MS = 500;

type RegisteredProcessCheck = (pid: number, registeredAt: string) => Promise<boolean>;

/**
 * Whether a registered pid still runs and wasn't given to another process since. Made to be
 * asked again and again: a start time that was read counts for a while.
 */
function createRegisteredProcessCheck(
    ops: Pick<ProcessOps, "startTime"> = defaultProcessOps(),
    kill: Kill = realKill,
    now: () => number = Date.now,
): RegisteredProcessCheck {
    /** When each process was last recognized by its start time. */
    const confirmed = new Map<string, number>();
    const lookUps = new Map<string, Promise<number | null | undefined>>();

    /** Undefined when it can't be read, or not in time. */
    async function readStart(key: string, pid: number): Promise<number | null | undefined> {
        let lookUp = lookUps.get(key);
        if (!lookUp) {
            lookUp = ops
                .startTime(pid)
                .catch(() => undefined)
                .finally(() => lookUps.delete(key));
            lookUps.set(key, lookUp);
        }
        const limit = Promise.withResolvers<undefined>();
        const timer = setTimeout(() => limit.resolve(undefined), LOOK_UP_LIMIT_MS);
        try {
            return await Promise.race([lookUp, limit.promise]);
        } finally {
            clearTimeout(timer);
        }
    }

    return async (pid, registeredAt) => {
        const key = `${pid}:${registeredAt}`;
        if (!processExists(pid, kill)) {
            confirmed.delete(key);
            return false;
        }
        const confirmedAt = confirmed.get(key);
        if (confirmedAt !== undefined && now() - confirmedAt < CONFIRMED_FOR_MS) return true;
        confirmed.delete(key);
        const started = await readStart(key, pid);
        // It exists, and nothing says that it is another process.
        if (started === undefined) return true;
        if (started === null || started > Math.floor(Date.parse(registeredAt) / 1000)) return false;
        confirmed.set(key, now());
        return true;
    };
}

/**
 * The pid followed by its descendants. A child that started before its parent is
 * skipped: its ppid names an earlier holder of that pid (Windows keeps stale ppids).
 * So are non-positive pids and the backend, with their whole subtrees: the backend's
 * descendants are the sessions it runs.
 */
function collectTree(
    rows: ProcessRow[],
    pid: number,
    knownStartedMs?: ReadonlyMap<number, number>,
): number[] {
    const startedMs = new Map(rows.map((row) => [row.pid, row.startedMs]));
    const children = new Map<number, ProcessRow[]>();
    for (const row of rows) {
        const siblings = children.get(row.ppid) ?? [];
        siblings.push(row);
        children.set(row.ppid, siblings);
    }
    const result = [pid];
    // for..of sees the entries pushed while it runs, so this walks every generation.
    for (const current of result) {
        const parentStarted = startedMs.get(current) ?? knownStartedMs?.get(current);
        for (const child of children.get(current) ?? []) {
            if (child.pid <= 0 || child.pid === process.pid) continue;
            if (result.includes(child.pid)) continue;
            if (
                parentStarted !== undefined &&
                child.startedMs !== undefined &&
                child.startedMs < parentStarted
            ) {
                continue;
            }
            result.push(child.pid);
        }
    }
    return result;
}

function sleepOrAbort(ms: number, signal?: AbortSignal): Promise<void> {
    if (signal?.aborted || ms <= 0) return Promise.resolve();
    return new Promise<void>((resolve) => {
        const onAbort = () => {
            clearTimeout(timer);
            resolve();
        };
        const timer = setTimeout(() => {
            signal?.removeEventListener("abort", onAbort);
            resolve();
        }, ms);
        signal?.addEventListener("abort", onAbort, { once: true });
    });
}

interface StopperOptions {
    ops?: ProcessOps;
    termGraceMs?: number;
    killGraceMs?: number;
    pollMs?: number;
}

function createProcessStopper(options: StopperOptions = {}): StopProcess {
    const ops = options.ops ?? defaultProcessOps();
    const termGraceMs = options.termGraceMs ?? 3000;
    const killGraceMs = options.killGraceMs ?? 1000;
    const pollMs = options.pollMs ?? 100;

    const failed = (pid: number, reason: string): StopOutcome => ({
        status: "failed",
        error: `Could not stop pid ${pid}: ${reason}`,
    });

    // Retain captured process identities across transient verification failures so a
    // retry after the parent exits can still verify and stop surviving descendants.
    interface CapturedProcessEntry {
        pid: number;
        startedMs?: number;
        startedSec?: number;
    }
    const capturedTrees = new Map<string, CapturedProcessEntry[]>();
    const capturedPgids = new Map<string, Map<number, number>>();
    const capturedReusedPids = new Map<string, Set<number>>();
    const stopEpochs = new Map<string, number>();
    const MAX_CAPTURED_TREES = 100;

    const clearCapturedKey = (key: string) => {
        capturedTrees.delete(key);
        capturedPgids.delete(key);
        capturedReusedPids.delete(key);
    };

    const recordReusedPid = (key: string, reusedPid: number) => {
        let reused = capturedReusedPids.get(key);
        if (!reused) {
            reused = new Set<number>();
            capturedReusedPids.set(key, reused);
        }
        reused.add(reusedPid);
        capturedPgids.get(key)?.delete(reusedPid);
        const existing = capturedTrees.get(key);
        if (existing) {
            const filtered = existing.filter((entry) => entry.pid !== reusedPid);
            if (filtered.length !== existing.length) {
                capturedTrees.set(key, filtered);
            }
        }
    };

    async function discoverWindowsOrphans(
        pid: number,
        minStartMs: number,
        knownReusedPids?: ReadonlySet<number>,
    ): Promise<CapturedProcessEntry[]> {
        if (knownReusedPids?.has(pid)) return [];
        const rows = await ops.processes();
        if (rows.some((row) => row.pid === pid)) return [];
        const safeRows =
            knownReusedPids && knownReusedPids.size > 0
                ? rows.filter(
                      (row) => !knownReusedPids.has(row.pid) && !knownReusedPids.has(row.ppid),
                  )
                : rows;
        const rowByPid = new Map(safeRows.map((row) => [row.pid, row]));
        const orphanPids = collectTree(
            safeRows,
            pid,
            new Map<number, number>([[pid, minStartMs]]),
        ).filter((p) => p !== pid);
        const orphanEntries: CapturedProcessEntry[] = [];
        for (const p of orphanPids) {
            const row = rowByPid.get(p);
            if (!row || row.startedMs === undefined) continue;
            orphanEntries.push({ pid: p, startedMs: row.startedMs });
        }
        return orphanEntries;
    }

    async function runningCaptured(
        entries: CapturedProcessEntry[],
        verifyPosixIdentity: boolean,
        expandNewChildren = false,
        allKnownPids?: Set<number>,
        trackedPgids?: Map<number, number>,
        knownReusedPids?: ReadonlySet<number>,
        onReusedPid?: (pid: number) => void,
    ): Promise<CapturedProcessEntry[]> {
        const rows = await ops.processes();
        const byPid = new Map(rows.map((row) => [row.pid, row]));
        const backendPgid = byPid.get(process.pid)?.pgid;
        const alive: CapturedProcessEntry[] = [];
        const alivePids = new Set<number>();
        const reusedPids = new Set<number>(knownReusedPids);
        const exitedPids = new Set<number>();
        for (const entry of entries) {
            if (reusedPids.has(entry.pid)) {
                allKnownPids?.delete(entry.pid);
                trackedPgids?.delete(entry.pid);
                continue;
            }
            const row = byPid.get(entry.pid);
            if (!row) {
                exitedPids.add(entry.pid);
                continue;
            }
            if (
                entry.startedMs !== undefined &&
                row.startedMs !== undefined &&
                row.startedMs !== entry.startedMs
            ) {
                reusedPids.add(entry.pid);
                allKnownPids?.delete(entry.pid);
                trackedPgids?.delete(entry.pid);
                onReusedPid?.(entry.pid);
                continue;
            }
            if (entry.startedMs === undefined) {
                if (entry.startedSec !== undefined) {
                    const currentStartSec =
                        row.startedSec !== undefined
                            ? row.startedSec
                            : await ops.startTime(entry.pid);
                    if (currentStartSec === null) {
                        exitedPids.add(entry.pid);
                        continue;
                    }
                    if (currentStartSec !== entry.startedSec) {
                        reusedPids.add(entry.pid);
                        allKnownPids?.delete(entry.pid);
                        trackedPgids?.delete(entry.pid);
                        onReusedPid?.(entry.pid);
                        continue;
                    }
                } else if (verifyPosixIdentity) {
                    throw new Error(
                        `Could not verify start time of descendant pid ${entry.pid} after parent exited`,
                    );
                }
            }
            alive.push(entry);
            alivePids.add(entry.pid);
        }

        if (expandNewChildren) {
            // Only expand from verified live identities (plus entries that just exited
            // during the current first-pass teardown without being reused), and from
            // isolated session process groups so POSIX-reparented descendants remain
            // discoverable. Never expand from or traverse through a reused PID.
            const knownStartedMs = new Map<number, number>();
            for (const entry of entries) {
                if (entry.startedMs !== undefined && !reusedPids.has(entry.pid)) {
                    knownStartedMs.set(entry.pid, entry.startedMs);
                }
            }
            const seedPids = new Set<number>(alivePids);
            for (const pid of exitedPids) {
                // On first pass, expand exited entries; on retries, also expand exited
                // Windows entries whose captured `startedMs` lets `collectTree` follow
                // surviving child links while excluding stale pre-parent links.
                if (!verifyPosixIdentity || knownStartedMs.has(pid)) {
                    seedPids.add(pid);
                }
            }
            const knownPids = allKnownPids ?? new Set(entries.map((entry) => entry.pid));
            if (trackedPgids && trackedPgids.size > 0) {
                // Drop any tracked PGID whose leader PID was reused (either detected in
                // reusedPids or currently held by a live process that is NOT a verified
                // live member of this session).
                for (const [pgid] of [...trackedPgids.entries()]) {
                    if (reusedPids.has(pgid) || (byPid.has(pgid) && !alivePids.has(pgid))) {
                        trackedPgids.delete(pgid);
                        if (byPid.has(pgid) && !alivePids.has(pgid)) {
                            reusedPids.add(pgid);
                            onReusedPid?.(pgid);
                        }
                    }
                }
            }
            const safeRows =
                reusedPids.size > 0
                    ? rows.filter((row) => !reusedPids.has(row.pid) && !reusedPids.has(row.ppid))
                    : rows;
            const discoveredPids = new Set<number>();
            if (trackedPgids && trackedPgids.size > 0) {
                for (const row of safeRows) {
                    if (row.pid <= 0 || row.pid === process.pid) continue;
                    if (row.pgid === undefined || row.pgid <= 1 || row.pgid === backendPgid) {
                        continue;
                    }
                    const minStartSec = trackedPgids.get(row.pgid);
                    if (minStartSec === undefined) continue;
                    if (row.startedSec !== undefined && row.startedSec < minStartSec) continue;
                    seedPids.add(row.pid);
                    if (!knownPids.has(row.pid) && !alivePids.has(row.pid)) {
                        discoveredPids.add(row.pid);
                    }
                }
            }
            for (const seed of seedPids) {
                for (const descendantPid of collectTree(safeRows, seed, knownStartedMs)) {
                    if (
                        !knownPids.has(descendantPid) &&
                        !alivePids.has(descendantPid) &&
                        !reusedPids.has(descendantPid)
                    ) {
                        discoveredPids.add(descendantPid);
                    }
                }
            }
            for (const newPid of discoveredPids) {
                const row = byPid.get(newPid);
                if (!row) continue;
                let startedSec = row.startedSec;
                if (row.startedMs === undefined && startedSec === undefined) {
                    const lookedUp = await ops.startTime(newPid).catch(() => undefined);
                    if (lookedUp === null) continue;
                    startedSec = lookedUp;
                }
                if (
                    trackedPgids &&
                    row.pgid !== undefined &&
                    row.pgid === newPid &&
                    row.pgid > 1 &&
                    row.pgid !== backendPgid &&
                    startedSec !== undefined &&
                    !trackedPgids.has(row.pgid)
                ) {
                    trackedPgids.set(row.pgid, startedSec);
                }
                const newEntry: CapturedProcessEntry = {
                    pid: newPid,
                    ...(row.startedMs !== undefined ? { startedMs: row.startedMs } : {}),
                    ...(startedSec !== undefined ? { startedSec } : {}),
                };
                alive.push(newEntry);
                alivePids.add(newPid);
                knownPids.add(newPid);
            }
        }
        return alive;
    }

    async function waitForCapturedExit(
        entries: CapturedProcessEntry[],
        graceMs: number,
        verifyPosixIdentity: boolean,
        allKnownPids: Set<number>,
        onDiscovered: (current: CapturedProcessEntry[]) => void,
        escalateSignal?: AbortSignal,
        shouldStopEarly?: (current: CapturedProcessEntry[]) => boolean,
        trackedPgids?: Map<number, number>,
        knownReusedPids?: ReadonlySet<number>,
        onReusedPid?: (pid: number) => void,
    ): Promise<CapturedProcessEntry[]> {
        const deadline = Date.now() + graceMs;
        let tracked = entries.filter((entry) => !knownReusedPids?.has(entry.pid));
        const trackedPids = new Set(tracked.map((entry) => entry.pid));
        for (;;) {
            const left = await runningCaptured(
                tracked,
                verifyPosixIdentity,
                true,
                allKnownPids,
                trackedPgids,
                knownReusedPids,
                onReusedPid,
            );
            if (knownReusedPids && knownReusedPids.size > 0) {
                tracked = tracked.filter((entry) => {
                    if (knownReusedPids.has(entry.pid)) {
                        trackedPids.delete(entry.pid);
                        return false;
                    }
                    return true;
                });
            }
            let discoveredAny = false;
            for (const entry of left) {
                if (!trackedPids.has(entry.pid)) {
                    tracked.push(entry);
                    trackedPids.add(entry.pid);
                    discoveredAny = true;
                }
            }
            if (discoveredAny) {
                onDiscovered(left);
            }
            if (
                left.length === 0 ||
                Date.now() >= deadline ||
                escalateSignal?.aborted ||
                shouldStopEarly?.(left)
            ) {
                return left;
            }
            await sleepOrAbort(pollMs, escalateSignal);
        }
    }

    async function stopCapturedEntries(
        rootPid: number,
        key: string,
        entries: CapturedProcessEntry[],
        verifyOnRetry = false,
        callOptions?: StopCallOptions,
    ): Promise<StopOutcome> {
        const reusedPids = capturedReusedPids.get(key) ?? new Set<number>();
        const onReusedPid = (reusedPid: number) => {
            reusedPids.add(reusedPid);
            capturedReusedPids.set(key, reusedPids);
            recordReusedPid(key, reusedPid);
        };
        const initialEntries = entries.filter((e) => !reusedPids.has(e.pid));
        const allKnownPids = new Set(initialEntries.map((e) => e.pid));
        const sendSignal = async (pids: number[], force: boolean): Promise<"sent" | "denied"> => {
            const isForcePass = force || Boolean(ops.singlePhaseForce);
            callOptions?.onSignalStart?.(isForcePass);
            try {
                return await ops.signal(pids, force);
            } finally {
                callOptions?.onSignaled?.(isForcePass);
            }
        };
        const syncRetained = (current: CapturedProcessEntry[]) => {
            const existing = capturedTrees.get(key) ?? [];
            const byPid = new Map(
                existing.filter((e) => !reusedPids.has(e.pid)).map((e) => [e.pid, e]),
            );
            for (const entry of current) {
                if (reusedPids.has(entry.pid)) continue;
                if (!byPid.has(entry.pid)) byPid.set(entry.pid, entry);
            }
            capturedTrees.set(key, [...byPid.values()]);
        };

        const trackedPgids = capturedPgids.get(key);
        let active = verifyOnRetry
            ? await runningCaptured(
                  initialEntries,
                  true,
                  true,
                  allKnownPids,
                  trackedPgids,
                  reusedPids,
                  onReusedPid,
              )
            : initialEntries;
        if (active.length === 0) {
            clearCapturedKey(key);
            return { status: "stopped" };
        }
        const termAbortSignal =
            callOptions?.escalateSignal && callOptions?.skipTermSignal
                ? AbortSignal.any([callOptions.escalateSignal, callOptions.skipTermSignal])
                : (callOptions?.escalateSignal ?? callOptions?.skipTermSignal);

        syncRetained(active);
        if (callOptions?.beforeSignal && !termAbortSignal?.aborted) {
            await callOptions.beforeSignal();
            active = await runningCaptured(
                active,
                verifyOnRetry,
                true,
                allKnownPids,
                trackedPgids,
                reusedPids,
                onReusedPid,
            );
            if (active.length === 0) {
                clearCapturedKey(key);
                return { status: "stopped" };
            }
            syncRetained(active);
        }
        const killedPids = new Set<number>();
        let forcePassOpen = false;
        const beginForcePass = () => {
            if (!forcePassOpen) {
                forcePassOpen = true;
                callOptions?.onSignalStart?.(true);
            }
        };
        const endForcePass = () => {
            if (forcePassOpen) {
                forcePassOpen = false;
                callOptions?.onSignaled?.(true);
            }
        };

        try {
            // When explicit Force Stop (`skipTermSignal`) or shutdown budget expiration
            // (`escalateSignal`) already requested escalation, skip the graceful SIGTERM
            // pass and escalate straight to SIGKILL.
            if (!termAbortSignal?.aborted) {
                if (ops.singlePhaseForce) {
                    // Windows `taskkill /F` forces termination on the first pass; keep the
                    // force barrier open across signaling and the post-kill descendant scan.
                    beginForcePass();
                    if (
                        (await ops.signal(
                            active.map((e) => e.pid),
                            false,
                        )) === "denied"
                    ) {
                        return failed(rootPid, "operation not permitted");
                    }
                    for (const entry of active) {
                        killedPids.add(entry.pid);
                    }
                    const postFirstScan = await waitForCapturedExit(
                        active,
                        0,
                        verifyOnRetry,
                        allKnownPids,
                        syncRetained,
                        callOptions?.escalateSignal,
                        undefined,
                        trackedPgids,
                        reusedPids,
                        onReusedPid,
                    );
                    if (postFirstScan.length === 0) {
                        clearCapturedKey(key);
                        return { status: "stopped" };
                    }
                    syncRetained(postFirstScan);
                    active = postFirstScan;
                    if (!active.some((entry) => !killedPids.has(entry.pid))) {
                        endForcePass();
                        if (!termAbortSignal?.aborted) {
                            active = await waitForCapturedExit(
                                active,
                                termGraceMs,
                                verifyOnRetry,
                                allKnownPids,
                                syncRetained,
                                termAbortSignal,
                                (current) => current.some((entry) => !killedPids.has(entry.pid)),
                                trackedPgids,
                                reusedPids,
                                onReusedPid,
                            );
                            if (active.length === 0) {
                                clearCapturedKey(key);
                                return { status: "stopped" };
                            }
                            syncRetained(active);
                        }
                    }
                } else {
                    if (
                        (await sendSignal(
                            active.map((e) => e.pid),
                            false,
                        )) === "denied"
                    ) {
                        return failed(rootPid, "operation not permitted");
                    }
                    active = await waitForCapturedExit(
                        active,
                        termGraceMs,
                        verifyOnRetry,
                        allKnownPids,
                        syncRetained,
                        termAbortSignal,
                        undefined,
                        trackedPgids,
                        reusedPids,
                        onReusedPid,
                    );
                    if (active.length === 0) {
                        clearCapturedKey(key);
                        return { status: "stopped" };
                    }
                    syncRetained(active);
                }
            }

            const MAX_KILL_ESCALATION_PASSES = 10;
            const killLoopDeadline = Date.now() + killGraceMs;
            for (let pass = 0; pass < MAX_KILL_ESCALATION_PASSES; pass += 1) {
                const toKill =
                    pass === 0 && ops.singlePhaseForce && !termAbortSignal?.aborted
                        ? active
                        : active.filter((entry) => !killedPids.has(entry.pid));
                if (toKill.length > 0) {
                    beginForcePass();
                    if (
                        (await ops.signal(
                            toKill.map((e) => e.pid),
                            true,
                        )) === "denied"
                    ) {
                        return failed(rootPid, "operation not permitted");
                    }
                    for (const entry of toKill) {
                        killedPids.add(entry.pid);
                    }
                }
                // Always run one immediate discovery scan while the force-signal barrier
                // stays open, so any descendant forked before SIGKILL is discovered and
                // killed in a follow-up pass before shutdown can return.
                const scanLeft = await waitForCapturedExit(
                    active,
                    0,
                    verifyOnRetry,
                    allKnownPids,
                    syncRetained,
                    callOptions?.escalateSignal,
                    undefined,
                    trackedPgids,
                    reusedPids,
                    onReusedPid,
                );
                if (scanLeft.length === 0) {
                    clearCapturedKey(key);
                    return { status: "stopped" };
                }
                syncRetained(scanLeft);
                active = scanLeft;
                if (active.some((entry) => !killedPids.has(entry.pid))) {
                    continue;
                }
                // No newly discovered unsignaled descendants remain; release the force
                // barrier before any remaining exit-verification polling.
                endForcePass();
                if (callOptions?.escalateSignal?.aborted) {
                    return failed(rootPid, "process is still running");
                }
                const remainingKillMs = Math.max(0, killLoopDeadline - Date.now());
                if (remainingKillMs <= 0) {
                    return failed(rootPid, "process is still running");
                }
                const left = await waitForCapturedExit(
                    active,
                    remainingKillMs,
                    verifyOnRetry,
                    allKnownPids,
                    syncRetained,
                    callOptions?.escalateSignal,
                    (current) => current.some((entry) => !killedPids.has(entry.pid)),
                    trackedPgids,
                    reusedPids,
                    onReusedPid,
                );
                if (left.length === 0) {
                    clearCapturedKey(key);
                    return { status: "stopped" };
                }
                syncRetained(left);
                active = left;
                if (!active.some((entry) => !killedPids.has(entry.pid))) {
                    return failed(rootPid, "process is still running");
                }
            }
            return failed(rootPid, "process is still running");
        } finally {
            endForcePass();
        }
    }

    const stopProcess: StopProcess = async (pid, registeredAt, callOptions) => {
        // Not a process group, and not the backend: stopping it would take every
        // session down with it.
        if (pid <= 0 || pid === process.pid) return failed(pid, "operation not permitted");
        const key = `${pid}:${registeredAt}`;
        if (!callOptions?.captureOnly) {
            if (!stopEpochs.has(key) && stopEpochs.size >= MAX_CAPTURED_TREES) {
                const oldestEpochKey = stopEpochs.keys().next().value;
                if (oldestEpochKey !== undefined) stopEpochs.delete(oldestEpochKey);
            }
            stopEpochs.set(key, (stopEpochs.get(key) ?? 0) + 1);
        }
        const captureEpoch = stopEpochs.get(key) ?? 0;
        const registeredSec = Math.floor(Date.parse(registeredAt) / 1000);
        const started = await ops.startTime(pid);
        if (started === null || started > registeredSec) {
            if (callOptions?.captureOnly) {
                return started === null ? { status: "gone" } : { status: "reused" };
            }
            const retained = capturedTrees.get(key);
            if (retained && retained.length > 0) {
                // If the original root PID was reused by a new process, record it as reused
                // and stop tracking it as a process-group ID so neither it nor its replacement
                // children are ever matched on this or subsequent retries.
                if (started !== null) {
                    recordReusedPid(key, pid);
                }
                const knownReused = capturedReusedPids.get(key);
                // Parent already exited (or its pid was reused) after an earlier capture:
                // verify and stop only the retained descendants (excluding the exited root
                // and any previously reused PIDs), and on Windows also merge any uncaptured
                // orphans whose ppid still points at the exited (non-reused) root.
                const descendants = retained.filter(
                    (entry) => entry.pid !== pid && !knownReused?.has(entry.pid),
                );
                if (
                    started === null &&
                    !knownReused?.has(pid) &&
                    callOptions?.scanOrphansOnExit &&
                    ops.singlePhaseForce &&
                    pid > 1
                ) {
                    const retainedRootStartedMs = retained.find(
                        (entry) => entry.pid === pid,
                    )?.startedMs;
                    const registeredMs = Date.parse(registeredAt);
                    const minStartMs =
                        retainedRootStartedMs ??
                        (Number.isFinite(registeredMs) ? Math.max(0, registeredMs - 1_000) : 0);
                    const orphans = await discoverWindowsOrphans(pid, minStartMs, knownReused);
                    if (orphans.length > 0) {
                        const existingPids = new Set(descendants.map((e) => e.pid));
                        for (const orphan of orphans) {
                            if (!existingPids.has(orphan.pid)) {
                                descendants.push(orphan);
                                existingPids.add(orphan.pid);
                            }
                        }
                        const currentRetained = capturedTrees.get(key) ?? retained;
                        capturedTrees.set(key, [...currentRetained, ...orphans]);
                    }
                }
                callOptions?.onTreeCaptured?.();
                return stopCapturedEntries(pid, key, descendants, true, callOptions);
            }
            if (started === null && callOptions?.isolatedProcessGroup && pid > 1) {
                // Detached POSIX child already exited before the first capture (and is NOT
                // reused by a live process): check if any reparented orphans remain in its
                // isolated process group (pgid === pid).
                const rows = await ops.processes();
                const rootReappeared = rows.some((row) => row.pid === pid);
                const backendPgid = rows.find((row) => row.pid === process.pid)?.pgid;
                if (!rootReappeared && pid !== backendPgid) {
                    const minStartSec = Math.max(0, registeredSec - 1);
                    const groupRows = rows.filter(
                        (row) =>
                            row.pid > 0 &&
                            row.pid !== process.pid &&
                            row.pid !== pid &&
                            row.pgid === pid &&
                            (row.startedSec === undefined || row.startedSec >= minStartSec),
                    );
                    if (groupRows.length > 0) {
                        const rowByPid = new Map(rows.map((row) => [row.pid, row]));
                        const orphanPids = new Set<number>();
                        for (const gr of groupRows) {
                            for (const descPid of collectTree(rows, gr.pid)) {
                                if (descPid !== pid) orphanPids.add(descPid);
                            }
                        }
                        const orphanEntries: CapturedProcessEntry[] = [];
                        for (const p of orphanPids) {
                            const row = rowByPid.get(p);
                            if (!row) continue;
                            orphanEntries.push({
                                pid: p,
                                ...(row.startedMs !== undefined
                                    ? { startedMs: row.startedMs }
                                    : {}),
                                ...(row.startedSec !== undefined
                                    ? { startedSec: row.startedSec }
                                    : {}),
                            });
                        }
                        if (orphanEntries.length > 0) {
                            if (
                                !capturedTrees.has(key) &&
                                capturedTrees.size >= MAX_CAPTURED_TREES
                            ) {
                                const oldestKey = capturedTrees.keys().next().value;
                                if (oldestKey !== undefined) clearCapturedKey(oldestKey);
                            }
                            capturedTrees.set(key, orphanEntries);
                            capturedPgids.set(key, new Map([[pid, minStartSec]]));
                            callOptions?.onTreeCaptured?.();
                            return stopCapturedEntries(pid, key, orphanEntries, false, callOptions);
                        }
                    }
                }
            }
            if (
                started === null &&
                callOptions?.scanOrphansOnExit &&
                ops.singlePhaseForce &&
                pid > 1
            ) {
                // Windows parent exited before the first startTime() lookup: surviving
                // children still retain `ppid === pid` and `startedMs`. Verify no live
                // replacement holds `pid` and filter out stale pre-parent links.
                const registeredMs = Date.parse(registeredAt);
                const minStartMs = Number.isFinite(registeredMs)
                    ? Math.max(0, registeredMs - 1_000)
                    : 0;
                const orphanEntries = await discoverWindowsOrphans(pid, minStartMs);
                if (orphanEntries.length > 0) {
                    if (!capturedTrees.has(key) && capturedTrees.size >= MAX_CAPTURED_TREES) {
                        const oldestKey = capturedTrees.keys().next().value;
                        if (oldestKey !== undefined) clearCapturedKey(oldestKey);
                    }
                    capturedTrees.set(key, orphanEntries);
                    callOptions?.onTreeCaptured?.();
                    return stopCapturedEntries(pid, key, orphanEntries, false, callOptions);
                }
            }
            return started === null ? { status: "gone" } : { status: "reused" };
        }

        // Registered pid first: signal stops at the first refusal, so a pid we may
        // not signal (PID 1, another user's) never gets its descendants signalled.
        // Never 0 or a negative pid (a process group: background jobs share the
        // agent's group, so a group kill could take the agent down), never the backend.
        const rows = await ops.processes();
        const rowByPid = new Map(rows.map((row) => [row.pid, row]));
        const backendPgid = rowByPid.get(process.pid)?.pgid;
        const trackedPgids = new Map<number, number>(capturedPgids.get(key) ?? []);
        const rootRow = rowByPid.get(pid);
        if (rootRow && rootRow.startedSec !== undefined && rootRow.startedSec !== started) {
            return { status: "reused" };
        }
        if (
            callOptions?.isolatedProcessGroup &&
            pid > 1 &&
            pid !== backendPgid &&
            (rootRow === undefined || rootRow.pgid === pid)
        ) {
            trackedPgids.set(pid, started);
        }

        // Even when the parent exits between startTime() and processes(), walk its
        // descendants using its verified start time so Windows children (whose ppid
        // still points at the exited parent) are captured while stale pre-parent links
        // are excluded.
        const rootKnownStartedMs = rootRow
            ? undefined
            : new Map<number, number>([[pid, started * 1000]]);
        const pids = collectTree(rows, pid, rootKnownStartedMs).filter(
            (candidate) => rootRow !== undefined || candidate !== pid,
        );
        if (trackedPgids.size > 0) {
            const seenPids = new Set(pids);
            // Validate every cached PGID leader before expanding: if a live process holds
            // PID `pgid` whose start time no longer matches `minStartSec`, that leader PID
            // was reused by an unrelated process group and must be invalidated.
            for (const [pgid, minStartSec] of [...trackedPgids.entries()]) {
                const leaderRow = rowByPid.get(pgid);
                if (!leaderRow) continue;
                const leaderStartSec =
                    leaderRow.startedSec !== undefined
                        ? leaderRow.startedSec
                        : await ops.startTime(pgid).catch(() => null);
                if (leaderStartSec === null || leaderStartSec !== minStartSec) {
                    trackedPgids.delete(pgid);
                    if (leaderStartSec !== null && leaderStartSec !== minStartSec) {
                        recordReusedPid(key, pgid);
                    }
                }
            }
            for (const row of rows) {
                if (row.pid <= 0 || row.pid === process.pid || seenPids.has(row.pid)) continue;
                if (row.pgid === undefined || row.pgid <= 1 || row.pgid === backendPgid) continue;
                const minStartSec = trackedPgids.get(row.pgid);
                if (minStartSec === undefined) continue;
                if (row.startedSec !== undefined && row.startedSec < minStartSec) continue;
                for (const descPid of collectTree(rows, row.pid)) {
                    if ((rootRow || descPid !== pid) && !seenPids.has(descPid)) {
                        seenPids.add(descPid);
                        pids.push(descPid);
                    }
                }
            }
        }
        const entries: CapturedProcessEntry[] = [];
        for (const p of pids) {
            const row = rowByPid.get(p);
            const startedMs = row?.startedMs;
            const startedSec = row?.startedSec;
            let resolvedStartedSec = p === pid ? started : startedSec;
            if (p === pid) {
                entries.push({ pid: p, startedMs, startedSec: started });
            } else if (startedMs !== undefined) {
                entries.push({ pid: p, startedMs });
            } else if (startedSec !== undefined) {
                entries.push({ pid: p, startedSec });
            } else {
                const descendantStartedSec = await ops.startTime(p).catch(() => undefined);
                if (descendantStartedSec === null) {
                    continue;
                }
                resolvedStartedSec = descendantStartedSec;
                entries.push({
                    pid: p,
                    ...(descendantStartedSec !== undefined
                        ? { startedSec: descendantStartedSec }
                        : {}),
                });
            }
            if (
                callOptions?.isolatedProcessGroup &&
                row?.pgid === p &&
                p > 1 &&
                p !== backendPgid &&
                resolvedStartedSec !== undefined &&
                !trackedPgids.has(p)
            ) {
                trackedPgids.set(p, resolvedStartedSec);
            }
        }
        const priorRetained = capturedTrees.get(key);
        if (priorRetained && priorRetained.length > 0) {
            const seenPids = new Set(entries.map((entry) => entry.pid));
            const knownReused = capturedReusedPids.get(key);
            const extrasToVerify = priorRetained.filter(
                (entry) => !seenPids.has(entry.pid) && !knownReused?.has(entry.pid),
            );
            if (extrasToVerify.length > 0) {
                const verifiedExtras = await runningCaptured(
                    extrasToVerify,
                    true,
                    false,
                    undefined,
                    undefined,
                    knownReused,
                    (reusedPid) => recordReusedPid(key, reusedPid),
                );
                entries.push(...verifiedExtras);
            }
        }
        if (entries.length === 0) {
            if (!callOptions?.captureOnly) {
                clearCapturedKey(key);
            }
            return { status: "stopped" };
        }
        if (callOptions?.captureOnly) {
            if ((stopEpochs.get(key) ?? 0) !== captureEpoch) {
                return { status: "stopped" };
            }
            // Prune extinct descendant PGIDs (no live process holds that pgid) so
            // long-lived sessions do not accumulate exited command process groups.
            const livePgids = new Set<number>();
            for (const row of rows) {
                if (row.pgid !== undefined && row.pgid > 1) {
                    livePgids.add(row.pgid);
                }
            }
            for (const pgid of [...trackedPgids.keys()]) {
                if (pgid !== pid && !livePgids.has(pgid)) {
                    trackedPgids.delete(pgid);
                }
            }
        }
        if (!capturedTrees.has(key) && capturedTrees.size >= MAX_CAPTURED_TREES) {
            const oldestKey = capturedTrees.keys().next().value;
            if (oldestKey !== undefined) clearCapturedKey(oldestKey);
        }
        capturedTrees.set(key, entries);
        if (trackedPgids.size > 0) {
            capturedPgids.set(key, trackedPgids);
        } else {
            capturedPgids.delete(key);
        }
        callOptions?.onTreeCaptured?.();
        if (callOptions?.captureOnly) {
            return { status: "stopped" };
        }

        return stopCapturedEntries(pid, key, entries, false, callOptions);
    };
    return Object.assign(stopProcess, { supportsCaptureOnly: true as const });
}

export {
    createDarwinProcessOps,
    createPosixProcessOps,
    createProcessStopper,
    createRegisteredProcessCheck,
    createWindowsProcessOps,
    processExists,
    runCommand,
};
export type {
    CommandResult,
    CommandRunner,
    Kill,
    ProcessOps,
    ProcessRow,
    RegisteredProcessCheck,
    StopCallOptions,
    StopOutcome,
    StopProcess,
};
