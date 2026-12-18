import { parsePortHandshake, type PortHandshake } from "@taskflow/shared";
import { spawn, type ChildProcess } from "child_process";
import { readFile } from "fs/promises";
import { rmSync } from "fs";
import { randomUUID } from "crypto";
import { join } from "path";
import { tmpdir } from "os";

interface StartBackendOptions {
    binary: string;
    args: string[];
    devBranch: string | null;
    timeoutMs?: number;
    /**
     * How long the out-of-process reaper waits for the child to honour `stop()`'s
     * SIGTERM before it SIGKILLs it. Generous by default: the backend's shutdown
     * handler persists interrupted sessions and tears down its watchers, and
     * cutting that short costs real work.
     */
    reapGraceSeconds?: number;
    /**
     * Handed the child's terminator the moment it is spawned, long before startup
     * has succeeded or failed. `startBackend` cleans up after its own failures,
     * but it cannot see the calling process ending underneath it: a signal that
     * lands while the port file is still being awaited would otherwise leave the
     * backend running with nothing left holding a handle on it.
     */
    onSpawn?: (stop: () => void) => void;
}

interface BackendHandle {
    port: number;
    token: string;
    stop(): void;
    stopGracefully?(): Promise<void>;
}

const DEFAULT_TIMEOUT_MS = 10_000;
const POLL_INTERVAL_MS = 50;
const STDERR_TAIL_BYTES = 8192;
const KILL_GRACE_MS = 1000;
const DEFAULT_REAP_GRACE_SECONDS = 10;

/**
 * Escalate `stop()`'s SIGTERM from outside this process. Every caller of `stop()`
 * runs `process.exit` on the next line, so nothing in here can watch whether the
 * child actually went: a backend that ignores SIGTERM, or that wedges part-way
 * through its own async shutdown handler, would simply be left running with
 * nothing holding a handle on it. A detached reaper outlives the exit and does
 * what `terminate()` does on the startup paths, which can afford to wait.
 *
 * It polls rather than sleeping out the whole grace so that the common case — a
 * backend that shuts down cleanly in a moment — leaves a stray process behind for
 * about a second rather than for the whole window. Exiting on the first failed
 * `kill -0` is also what keeps it off a recycled pid: once this process is gone
 * the child is reparented and reaped promptly, so a dead pid reads as dead.
 */
function armReaper(pid: number, graceSeconds: number): void {
    const target = String(pid);
    const script =
        `i=0\n` +
        `while [ $i -lt ${String(graceSeconds)} ]; do\n` +
        `  kill -0 ${target} 2>/dev/null || exit 0\n` +
        `  sleep 1\n` +
        `  i=$((i+1))\n` +
        `done\n` +
        `kill -9 ${target} 2>/dev/null\n`;
    try {
        // Detached so that a SIGHUP to the TUI's process group — a closed terminal
        // window, which is one of the ways `stop()` is reached — does not take the
        // reaper down with the thing it was armed to outlive.
        const reaper = spawn("/bin/sh", ["-c", script], { detached: true, stdio: "ignore" });
        reaper.unref();
    } catch {
        // Best effort. The child has had its SIGTERM either way, and this runs from
        // an exit handler with nothing left that could report a failure.
    }
}

// Cleanup runs on paths that are already reporting a failure, so it must never throw:
// a child that left a directory at the port-file path would make a plain `rmSync` fail
// with EISDIR and replace the backend's own error message with a filesystem one.
function removePortFile(portFile: string): void {
    try {
        rmSync(portFile, { force: true, recursive: true });
    } catch {
        // Nothing useful to do here — the caller is already reporting the real error.
    }
}

// Even a partial handshake reads as "not written yet"; startup needs both lines.
async function readHandshake(portFile: string): Promise<PortHandshake | null> {
    try {
        return parsePortHandshake(await readFile(portFile, "utf-8"));
    } catch {
        return null;
    }
}

async function startBackend(opts: StartBackendOptions): Promise<BackendHandle> {
    const portFile = join(tmpdir(), `taskflow-tui-port-${process.pid}-${randomUUID()}`);
    const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;

    // Agents the backend spawns refuse to launch when they see the two Claude Code
    // markers, so they are stripped here exactly as electron/src/backend-manager.ts
    // does. Both dev-instance selectors are stripped too so that `devBranch` is the
    // only thing deciding the child's instance: TASKFLOW_DEV_BRANCH names one
    // directly, and TASKFLOW_DEV makes the backend derive one from the current git
    // branch (packages/backend/src/config.ts:44-61). Inheriting either would put the
    // backend on a dev instance the caller explicitly asked not to use.
    const {
        CLAUDECODE: _cc,
        CLAUDE_CODE_ENTRYPOINT: _cce,
        TASKFLOW_DEV_BRANCH: _devBranch,
        TASKFLOW_DEV: _dev,
        ...safeEnv
    } = process.env;

    const child: ChildProcess = spawn(opts.binary, opts.args, {
        stdio: ["ignore", "ignore", "pipe"],
        env: {
            ...safeEnv,
            TASKFLOW_PORT_FILE: portFile,
            ...(opts.devBranch === null ? {} : { TASKFLOW_DEV_BRANCH: opts.devBranch }),
        },
    });

    // Held in an object: TypeScript narrows a plain `let` to `never` here,
    // because it cannot see the assignment that happens inside the callback.
    const outcome: {
        exit: { code: number | null; signal: NodeJS.Signals | null } | null;
        spawnError: Error | null;
        stderr: string;
    } = {
        exit: null,
        spawnError: null,
        stderr: "",
    };
    // The stderr pipe must be drained or the child blocks once it fills, which
    // wedges the backend permanently. Only the tail is kept, for error messages.
    child.stderr?.on("data", (chunk: Buffer) => {
        outcome.stderr = (outcome.stderr + chunk.toString("utf-8")).slice(-STDERR_TAIL_BYTES);
    });
    // A child killed by a signal reports a null code, so the exit is recorded as an
    // object: `code` alone cannot distinguish "exited with 0" from "not exited yet".
    child.once("exit", (code: number | null, signal: NodeJS.Signals | null) => {
        outcome.exit = { code, signal };
    });
    // Without this listener Node throws on ENOENT instead of rejecting.
    child.once("error", (err: Error) => {
        outcome.spawnError = err;
    });

    // Removal is synchronous so that a caller which exits right after `stop()`
    // still leaves no port file behind, and `stop()` itself stays synchronous for
    // the same reason: its callers run `process.exit` on the next line, so any
    // escalation timer this scheduled would never fire. The escalation is handed
    // to a process that outlives the exit instead — SIGTERM alone leaks a backend
    // that ignores it.
    const stop = (): void => {
        child.kill();
        // A child already known to be gone needs no reaper, and arming one for a
        // pid the OS has finished with is how a reaper ends up on a recycled pid.
        if (outcome.exit === null && child.pid !== undefined) {
            armReaper(child.pid, opts.reapGraceSeconds ?? DEFAULT_REAP_GRACE_SECONDS);
        }
        removePortFile(portFile);
    };
    // The startup paths can wait, so they escalate: SIGTERM gives the backend its
    // shutdown handler, and a child that ignores it or has wedged is SIGKILLed
    // rather than left alive holding the port a retry needs.
    const terminate = async (): Promise<void> => {
        if (outcome.exit !== null) return;
        child.kill("SIGTERM");
        const graceUntil = Date.now() + KILL_GRACE_MS;
        while (outcome.exit === null) {
            const left = graceUntil - Date.now();
            if (left <= 0) break;
            await Bun.sleep(Math.min(POLL_INTERVAL_MS, left));
        }
        if (outcome.exit === null) child.kill("SIGKILL");
    };

    // Handing the terminator over is the last thing that can fail before the poll
    // loop, and it is the one failure the loop's own cleanup cannot see. A hook
    // that throws would otherwise leave the child running with nothing holding a
    // handle on it — exactly the leak the hook exists to prevent.
    try {
        opts.onSpawn?.(stop);
    } catch (err) {
        await terminate();
        removePortFile(portFile);
        throw err;
    }

    const stderrSuffix = (): string => {
        const tail = outcome.stderr.trim();
        return tail === "" ? "" : `: ${tail}`;
    };

    // Null while the child is still a candidate; an Error once it has failed for a
    // reason of its own. Built on demand so that the message reflects the state at
    // the moment it is thrown.
    const failure = (): Error | null => {
        if (outcome.spawnError !== null) {
            return new Error(`Backend failed to start: ${outcome.spawnError.message}`);
        }
        if (outcome.exit !== null) {
            const { code, signal } = outcome.exit;
            const how = signal === null ? `code ${String(code ?? 0)}` : `signal ${signal}`;
            return new Error(`Backend exited before startup (${how})` + stderrSuffix());
        }
        return null;
    };

    const deadline = Date.now() + timeoutMs;
    for (;;) {
        // Failure is checked before the port file: a child that wrote a port and then
        // died has not started up, and its handle would point at a dead backend.
        const failedEarly = failure();
        if (failedEarly !== null) {
            removePortFile(portFile);
            throw failedEarly;
        }
        const handshake = await readHandshake(portFile);
        // The read is an await, so the child can fail during it. That failure is the
        // real reason startup did not happen, and it is checked before both the port
        // and the deadline so it is never reported as a timeout.
        const failedDuringRead = failure();
        if (failedDuringRead !== null) {
            removePortFile(portFile);
            throw failedDuringRead;
        }
        if (handshake !== null) {
            const stopGracefully = async (): Promise<void> => {
                if (outcome.exit !== null) {
                    removePortFile(portFile);
                    return;
                }
                let acknowledged = false;
                try {
                    const resp = await fetch(`http://127.0.0.1:${handshake.port}/api/system/shutdown`, {
                        method: "POST",
                        headers: { Authorization: `Bearer ${handshake.token}` },
                        signal: AbortSignal.timeout(1500),
                    });
                    if (resp.ok) {
                        const body = (await resp.json().catch(() => null)) as { ok?: unknown } | null;
                        acknowledged = body?.ok === true;
                    }
                } catch {
                    acknowledged = false;
                }
                if (!acknowledged && process.platform !== "win32") {
                    child.kill("SIGTERM");
                }
                const graceUntil = Date.now() + 7000;
                while (outcome.exit === null) {
                    const left = graceUntil - Date.now();
                    if (left <= 0) break;
                    await Bun.sleep(Math.min(POLL_INTERVAL_MS, left));
                }
                if (outcome.exit === null) {
                    if (process.platform === "win32") child.kill();
                    else child.kill("SIGKILL");
                }
                removePortFile(portFile);
            };
            return { ...handshake, stop, stopGracefully };
        }
        // The wait is clamped to what is left of the budget, so the last poll lands on
        // the deadline instead of up to one whole interval past it.
        const remaining = deadline - Date.now();
        if (remaining <= 0) {
            await terminate();
            removePortFile(portFile);
            throw new Error(
                `Backend startup timeout after ${String(timeoutMs)}ms` + stderrSuffix(),
            );
        }
        await Bun.sleep(Math.min(POLL_INTERVAL_MS, remaining));
    }
}

export { startBackend };
export type { BackendHandle };
