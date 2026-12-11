import { backendHttpOrigin } from "@taskflow/shared";

export interface ShutdownTargetProcess {
    exitCode: number | null;
    once(event: "exit", listener: () => void): unknown;
    off(event: "exit", listener: () => void): unknown;
    kill(signal?: NodeJS.Signals | number): unknown;
}

export interface GracefulStopBackendOpts {
    proc: ShutdownTargetProcess;
    port: number | null;
    token: string | null;
    timeoutMs?: number;
    fetchFn?: (url: string, init?: RequestInit) => Promise<Response>;
}

/**
 * Ask the local backend to run its graceful shutdown routine via
 * `POST /api/system/shutdown` and wait up to `timeoutMs` for the child to exit
 * before falling back to `proc.kill()`. Avoids Windows `TerminateProcess`
 * skipping shutdown handlers.
 */
export async function stopBackendProcessGracefully(opts: GracefulStopBackendOpts): Promise<void> {
    const { proc, port, token, timeoutMs = 5_000, fetchFn = fetch } = opts;
    if (proc.exitCode !== null) return;

    let timer: ReturnType<typeof setTimeout> | undefined;
    let onExit: (() => void) | undefined;
    const exited = new Promise<boolean>((resolve) => {
        onExit = () => resolve(true);
        proc.once("exit", onExit);
    });
    const timedOut = new Promise<boolean>((resolve) => {
        timer = setTimeout(() => resolve(false), timeoutMs);
    });

    const controller = new AbortController();
    if (port !== null && token) {
        // Do not await the HTTP response before racing against timeoutMs: a stalled
        // backend connection must still hit the deadline and fall back to proc.kill().
        void fetchFn(`${backendHttpOrigin(port)}/api/system/shutdown`, {
            method: "POST",
            headers: { Authorization: `Bearer ${token}` },
            signal: controller.signal,
        }).catch(() => {
            // Backend may already be exiting or unreachable; exit/timeout race handles it.
        });
    }

    const exitedCleanly = await Promise.race([exited, timedOut]);
    controller.abort();
    clearTimeout(timer);
    if (onExit) proc.off("exit", onExit);
    if (!exitedCleanly && proc.exitCode === null) {
        // On POSIX, proc.kill() defaults to SIGTERM, which a stalled shutdown handler ignores.
        // Force-terminate once the grace period expires; on Windows proc.kill() uses TerminateProcess.
        if (process.platform === "win32") {
            proc.kill();
        } else {
            proc.kill("SIGKILL");
        }
    }
}

/**
 * Coordinates Electron's `before-quit` event so repeated quit requests while
 * window state is saving or the backend is shutting down remain blocked until
 * cleanup finishes, then allows the final `app.quit()` through.
 */
export function createBeforeQuitCoordinator(opts: {
    confirmQuit?: () => boolean;
    cleanup: () => Promise<void>;
    quit: () => void;
}): (event: { preventDefault: () => void }) => void {
    let state: "idle" | "shutting_down" | "ready" = "idle";
    return (event) => {
        if (state === "ready") return;
        if (state === "shutting_down") {
            event.preventDefault();
            return;
        }
        if (opts.confirmQuit && !opts.confirmQuit()) {
            event.preventDefault();
            return;
        }
        state = "shutting_down";
        event.preventDefault();
        void opts
            .cleanup()
            .catch(() => undefined)
            .finally(() => {
                state = "ready";
                opts.quit();
            });
    };
}
