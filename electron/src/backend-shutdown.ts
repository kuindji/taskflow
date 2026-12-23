import { backendHttpOrigin } from "@taskflow/shared";

export interface ShutdownTargetProcess {
    exitCode: number | null;
    /** Set instead of `exitCode` when a signal ended the process. */
    signalCode: NodeJS.Signals | null;
    once(event: "exit", listener: () => void): unknown;
    off(event: "exit", listener: () => void): unknown;
    kill(signal?: NodeJS.Signals | number): unknown;
}

export interface GracefulStopBackendOpts {
    proc: ShutdownTargetProcess;
    port: number | null;
    token: string | null;
    timeoutMs?: number;
    /** Maximum extra time to wait while the backend reports active descendant signaling. */
    maxSignalingExtensionMs?: number;
    /** Interval between shutdown-status probes during signaling extension. */
    signalingPollMs?: number;
    /** How long to wait for the exit after a kill. */
    exitAfterKillMs?: number;
    fetchFn?: (url: string, init?: RequestInit) => Promise<Response>;
}

/**
 * Ask the local backend to run its graceful shutdown routine via
 * `POST /api/system/shutdown` and wait up to `timeoutMs` for the child to exit
 * before falling back to `proc.kill()`. When `timeoutMs` expires while the
 * backend is still actively signaling SDK descendants (e.g. a large Windows
 * process tree), extends the wait up to `maxSignalingExtensionMs` as long as
 * the backend responds with `{ signaling: true }`.
 *
 * Returns whether the process has really exited.
 */
export async function stopBackendProcessGracefully(
    opts: GracefulStopBackendOpts,
): Promise<boolean> {
    const {
        proc,
        port,
        token,
        timeoutMs = 10_000,
        maxSignalingExtensionMs = 20_000,
        signalingPollMs = 250,
        exitAfterKillMs = 5_000,
        fetchFn = fetch,
    } = opts;
    const hasExited = () => proc.exitCode !== null || proc.signalCode !== null;
    if (hasExited()) return true;

    let timer: ReturnType<typeof setTimeout> | undefined;
    let onExit: (() => void) | undefined;
    const exited = new Promise<boolean>((resolve) => {
        onExit = () => resolve(true);
        proc.once("exit", onExit);
    });
    const timedOut = new Promise<boolean>((resolve) => {
        timer = setTimeout(() => resolve(false), timeoutMs);
    });

    const shutdownUrl = port !== null ? `${backendHttpOrigin(port)}/api/system/shutdown` : null;
    const controller = new AbortController();
    let initialRequestResponded = false;
    if (shutdownUrl && token) {
        // Do not await the HTTP response before racing against timeoutMs: a stalled
        // backend connection must still hit the deadline and fall back to proc.kill().
        void fetchFn(shutdownUrl, {
            method: "POST",
            headers: { Authorization: `Bearer ${token}` },
            signal: controller.signal,
        })
            .then((res) => {
                if (res.ok || res.status === 202) {
                    initialRequestResponded = true;
                }
            })
            .catch(() => {
                // Backend may already be exiting or unreachable; exit/timeout race handles it.
            });
    }

    let exitedCleanly = await Promise.race([exited, timedOut]);
    controller.abort();
    clearTimeout(timer);

    if (
        !exitedCleanly &&
        !hasExited() &&
        shutdownUrl &&
        token &&
        initialRequestResponded &&
        maxSignalingExtensionMs > 0
    ) {
        const extensionDeadline = Date.now() + maxSignalingExtensionMs;
        while (!hasExited()) {
            const remainingMs = extensionDeadline - Date.now();
            if (remainingMs <= 0) break;

            const probeController = new AbortController();
            let probeTimer: ReturnType<typeof setTimeout> | undefined;
            const probeTimeoutMs = Math.min(1_000, remainingMs);
            const probePromise = (async (): Promise<"signaling" | "idle"> => {
                try {
                    const res = await fetchFn(shutdownUrl, {
                        method: "POST",
                        headers: { Authorization: `Bearer ${token}` },
                        signal: probeController.signal,
                    });
                    if (!res.ok && res.status !== 202) return "idle";
                    const body = (await res.json().catch(() => null)) as {
                        signaling?: unknown;
                    } | null;
                    return body?.signaling === true ? "signaling" : "idle";
                } catch {
                    return "idle";
                }
            })();
            const probeResult = await Promise.race([
                exited.then(() => "exited" as const),
                probePromise,
                new Promise<"timeout">((resolve) => {
                    probeTimer = setTimeout(() => {
                        probeController.abort();
                        resolve("timeout");
                    }, probeTimeoutMs);
                }),
            ]).finally(() => {
                clearTimeout(probeTimer);
            });

            if (probeResult === "exited") {
                exitedCleanly = true;
                break;
            }
            if (probeResult !== "signaling") {
                break;
            }

            const sleepMs = Math.min(signalingPollMs, Math.max(0, extensionDeadline - Date.now()));
            if (sleepMs <= 0) break;
            let sleepTimer: ReturnType<typeof setTimeout> | undefined;
            const woke = await Promise.race([
                exited.then(() => "exited" as const),
                new Promise<"poll">((resolve) => {
                    sleepTimer = setTimeout(() => resolve("poll"), sleepMs);
                }),
            ]).finally(() => {
                clearTimeout(sleepTimer);
            });
            if (woke === "exited") {
                exitedCleanly = true;
                break;
            }
        }
    }

    if (!exitedCleanly && !hasExited()) {
        // On POSIX, proc.kill() defaults to SIGTERM, which a stalled shutdown handler ignores.
        // Force-terminate once the grace period expires; on Windows proc.kill() uses TerminateProcess.
        if (process.platform === "win32") {
            proc.kill();
        } else {
            proc.kill("SIGKILL");
        }
        let killTimer: ReturnType<typeof setTimeout> | undefined;
        exitedCleanly = await Promise.race([
            exited,
            new Promise<boolean>((resolve) => {
                killTimer = setTimeout(() => resolve(false), exitAfterKillMs);
            }),
        ]);
        clearTimeout(killTimer);
    }
    if (onExit) proc.off("exit", onExit);
    return exitedCleanly || hasExited();
}

/**
 * Coordinates Electron's `before-quit` event so repeated quit requests while
 * window state is saving or the backend is shutting down remain blocked until
 * cleanup finishes, then allows the final `app.quit()` through. `allowQuit`
 * may refuse a quit; one that came in meanwhile is then asked again.
 */
export function createBeforeQuitCoordinator(opts: {
    confirmQuit?: () => boolean;
    allowQuit?: () => Promise<boolean>;
    cleanup: () => Promise<void>;
    quit: () => void;
}): (event: { preventDefault: () => void }) => void {
    let state: "idle" | "asking" | "shutting_down" | "ready" = "idle";
    let quitWhileAsking = false;

    async function run(): Promise<void> {
        if (opts.allowQuit) {
            state = "asking";
            const allowed = await opts.allowQuit().catch(() => true);
            if (!allowed) {
                state = "idle";
                const askAgain = quitWhileAsking;
                quitWhileAsking = false;
                if (askAgain) opts.quit();
                return;
            }
        }
        state = "shutting_down";
        await opts.cleanup().catch(() => undefined);
        state = "ready";
        opts.quit();
    }

    return (event) => {
        if (state === "ready") return;
        event.preventDefault();
        if (state === "asking") quitWhileAsking = true;
        if (state !== "idle") return;
        if (opts.confirmQuit && !opts.confirmQuit()) return;
        void run();
    };
}
