import { spawn } from "child_process";
import type { CodexAccountStatus } from "@taskflow/shared";
import { isWindows } from "./platform";

// `--version` probes run during startup and must stay fast: a hanging agent
// shim (e.g. a launcher whose backing app is not installed) never closes its
// output streams and would otherwise block backend startup indefinitely.
const VERSION_TIMEOUT_MS = 5_000;
// Model-list queries are user-triggered and may hit the network, so they get a
// far more generous cap that still guards against an indefinite hang.
const MODEL_LIST_TIMEOUT_MS = 60_000;

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** How long a stopped process group gets to leave, before and again after SIGKILL. */
const STOP_GRACE_MS = 500;
const STOP_POLL_MS = 20;

/** Windows: `taskkill` ends the process and everything it started. Settles when it is done. */
function killWindowsTree(pid: number, onError: () => void): Promise<void> {
    const killer = spawn("taskkill", ["/PID", String(pid), "/T", "/F"], {
        windowsHide: true,
        stdio: "ignore",
    });
    return new Promise((resolve) => {
        killer.once("exit", () => resolve());
        killer.once("error", () => {
            onError();
            resolve();
        });
    });
}

/** False once nothing signalable is left in the group (macOS reports leftover zombies as EPERM). */
function signalGroup(pid: number, signal: NodeJS.Signals | 0): boolean {
    try {
        process.kill(-pid, signal);
        return true;
    } catch {
        return false;
    }
}

async function groupLeaves(pid: number): Promise<boolean> {
    const deadline = Date.now() + STOP_GRACE_MS;
    while (signalGroup(pid, 0)) {
        if (Date.now() >= deadline) return false;
        await Bun.sleep(STOP_POLL_MS);
    }
    return true;
}

/**
 * Stops a child and everything it started. Never rejects; takes at most 1 s.
 *
 * On POSIX the child must have been spawned `detached`, so that it leads its own group.
 * The group is watched rather than the child: a launcher can exit before the binary it
 * started does.
 */
async function stopProbeTree(child: {
    pid?: number;
    exited: Promise<unknown>;
    kill(): void;
}): Promise<void> {
    const { pid } = child;
    const deadline = Date.now() + 2 * STOP_GRACE_MS;
    const kill = () => {
        try {
            child.kill();
        } catch {
            /* already exited */
        }
    };
    let treeKilled: Promise<void> | undefined;
    if (pid === undefined) kill();
    else if (isWindows()) treeKilled = killWindowsTree(pid, kill);
    else if (signalGroup(pid, "SIGTERM") && !(await groupLeaves(pid))) {
        if (signalGroup(pid, "SIGKILL")) await groupLeaves(pid);
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
        Promise.all([child.exited.catch(() => {}), treeKilled]),
        new Promise<void>((resolve) => {
            timer = setTimeout(resolve, Math.max(deadline - Date.now(), 0));
        }),
    ]);
    clearTimeout(timer);
}

interface CaptureCliOptions {
    env?: Record<string, string | undefined>;
    cwd?: string;
    /** Text the command gets on stdin, which then ends. */
    stdin?: string;
    /** Stop the process and return null if it runs longer than this. */
    timeoutMs?: number;
    /** Aborting stops the process and returns null. */
    signal?: AbortSignal;
    /**
     * Settle only after the command and everything it started are gone. It then leads its own
     * process group, which Ctrl-C doesn't reach: a caller must abort it when the backend stops.
     */
    waitForExit?: boolean;
}

function readCliStream(stream: ReadableStream<Uint8Array>): {
    text: Promise<string>;
    cancel: () => Promise<void>;
} {
    const reader = stream.getReader();
    const decoder = new TextDecoder();
    const text = (async () => {
        const chunks: string[] = [];
        try {
            for (;;) {
                const { done, value } = await reader.read();
                if (done) break;
                if (value) chunks.push(decoder.decode(value, { stream: true }));
            }
            chunks.push(decoder.decode());
            return chunks.join("");
        } finally {
            reader.releaseLock();
        }
    })();
    return {
        text,
        cancel: () => reader.cancel().catch(() => undefined),
    };
}

/**
 * Spawn a CLI command and capture stdout/stderr, stopping the process and
 * returning null if it does not finish within `timeoutMs`. Callers pick a
 * timeout that matches how long the command is expected to run.
 */
async function captureCliOutput(
    cmd: string[],
    {
        env = process.env,
        cwd,
        stdin,
        timeoutMs = VERSION_TIMEOUT_MS,
        signal,
        waitForExit = false,
    }: CaptureCliOptions = {},
): Promise<{ stdout: string; stderr: string; exitCode: number } | null> {
    if (signal?.aborted) return null;
    const proc = Bun.spawn(cmd, {
        stdin: stdin === undefined ? "ignore" : new Blob([stdin]),
        stdout: "pipe",
        stderr: "pipe",
        env,
        cwd,
        detached: waitForExit && !isWindows(),
    });
    const stdoutReader = readCliStream(proc.stdout);
    const stderrReader = readCliStream(proc.stderr);
    // A process can close its output and keep running, so the exit is under the deadline too.
    const run = Promise.all([stdoutReader.text, stderrReader.text, proc.exited]).then(
        ([stdout, stderr, exitCode]) => ({ stdout, stderr, exitCode }),
    );
    let giveUp = () => {};
    const stopped = new Promise<null>((resolve) => {
        giveUp = () => resolve(null);
    });
    const timer = setTimeout(giveUp, timeoutMs);
    signal?.addEventListener("abort", giveUp, { once: true });
    try {
        const result = await Promise.race([run, stopped]);
        if (!result) {
            run.catch(() => undefined);
            void stdoutReader.cancel();
            void stderrReader.cancel();
        }
        if (waitForExit) {
            await stopProbeTree(proc);
        } else if (!result) {
            try {
                proc.kill("SIGTERM");
            } catch {
                // Already exited.
            }
            const killTimer = setTimeout(() => {
                try {
                    proc.kill("SIGKILL");
                } catch {
                    // Already exited.
                }
            }, 500);
            killTimer.unref?.();
            void proc.exited.finally(() => clearTimeout(killTimer));
        }
        return result;
    } finally {
        clearTimeout(timer);
        signal?.removeEventListener("abort", giveUp);
    }
}

interface ProbeProcess {
    /** Absent in test fakes. */
    pid?: number;
    stdout: ReadableStream<Uint8Array>;
    stderr: ReadableStream<Uint8Array>;
    write(line: string): Promise<void>;
    end(): Promise<void>;
    exited: Promise<number>;
    kill(): void;
}

interface ProbeDeps {
    now?: () => number;
    resolveCli?: (name: string, path: string) => string | null;
    spawn?: (
        argv: string[],
        options: {
            env: Record<string, string | undefined>;
            cwd?: string;
            detached?: boolean;
        },
    ) => ProbeProcess;
    schedule?: (callback: () => void, delayMs: number) => () => void;
}

function spawnProbe(
    argv: string[],
    options: { env: Record<string, string | undefined>; cwd?: string; detached?: boolean },
): ProbeProcess {
    const child = Bun.spawn(argv, { ...options, stdin: "pipe", stdout: "pipe", stderr: "pipe" });
    return {
        pid: child.pid,
        stdout: child.stdout,
        stderr: child.stderr,
        async write(line) {
            await child.stdin.write(line);
            await child.stdin.flush();
        },
        async end() {
            await child.stdin.end();
        },
        exited: child.exited,
        kill() {
            child.kill();
        },
    };
}

function scheduleProbeDeadline(callback: () => void, delayMs: number): () => void {
    const timer = setTimeout(callback, delayMs);
    return () => clearTimeout(timer);
}

interface ProbeOptions {
    timeoutMs?: number;
    signal?: AbortSignal;
    /**
     * Settle only after the process and everything it started are gone (at most 1 s more).
     * Off by default: other callers must return at the deadline even if a broken
     * launcher never exits.
     */
    waitForExit?: boolean;
}

/** One byte transport and deadline for the entire short-lived CLI exchange. */
async function withProbeProcess<T>(
    argv: string[],
    options: { env: Record<string, string | undefined>; cwd?: string },
    deps: ProbeDeps,
    exchange: (transport: {
        send(message: unknown): Promise<void>;
        output(): Promise<{ stdout: string; stderr: string }>;
        receive(
            matches: (message: Record<string, unknown>) => boolean,
        ): Promise<Record<string, unknown>>;
    }) => Promise<T>,
    {
        timeoutMs = MODEL_LIST_TIMEOUT_MS,
        signal,
        captureOutput = false,
        waitForExit = false,
    }: ProbeOptions & { captureOutput?: boolean } = {},
): Promise<T> {
    signal?.throwIfAborted();
    const child = (deps.spawn ?? spawnProbe)(
        argv,
        waitForExit ? { ...options, detached: !isWindows() } : options,
    );
    const reader = child.stdout.getReader();
    const stderr = child.stderr.getReader();
    const decoder = new TextDecoder();
    let buffered = "";
    let stopped = false;
    let cancelDeadline: (() => void) | undefined;
    let stderrOutput = "";
    // Retain stderr only for the legacy table fallback, never for RPC diagnostics.
    const drainStderr = (async () => {
        const decoder = new TextDecoder();
        while (true) {
            const chunk = await stderr.read();
            if (chunk.done) break;
            if (captureOutput) stderrOutput += decoder.decode(chunk.value, { stream: true });
        }
        if (captureOutput) stderrOutput += decoder.decode();
    })();
    void drainStderr.catch(() => {});
    const transport = {
        async output() {
            let stdout = "";
            while (!stopped) {
                const chunk = await reader.read();
                if (chunk.done) break;
                stdout += decoder.decode(chunk.value, { stream: true });
            }
            stdout += decoder.decode();
            await drainStderr;
            if ((await child.exited) !== 0) throw new Error("Probe failed");
            return { stdout, stderr: stderrOutput };
        },
        async send(message: unknown) {
            if (stopped) throw new Error("Probe closed");
            await child.write(`${JSON.stringify(message)}\n`);
        },
        async receive(matches: (message: Record<string, unknown>) => boolean) {
            while (!stopped) {
                const newline = buffered.indexOf("\n");
                if (newline >= 0) {
                    const line = buffered.slice(0, newline);
                    buffered = buffered.slice(newline + 1);
                    let message: unknown;
                    try {
                        message = JSON.parse(line);
                    } catch {
                        continue;
                    }
                    if (isRecord(message) && matches(message)) return message;
                    continue;
                }
                const chunk = await reader.read();
                if (chunk.done) throw new Error("Probe output closed");
                buffered += decoder.decode(chunk.value, { stream: true });
            }
            throw new Error("Probe closed");
        },
    };
    let onAbort: (() => void) | undefined;
    try {
        const deadline = new Promise<never>((_, reject) => {
            onAbort = () => reject(new Error("Probe cancelled"));
            signal?.addEventListener("abort", onAbort, { once: true });
            cancelDeadline = (deps.schedule ?? scheduleProbeDeadline)(
                () => reject(new Error("Probe timed out")),
                timeoutMs,
            );
            if (signal?.aborted) onAbort();
        });
        return await Promise.race([exchange(transport), deadline]);
    } finally {
        stopped = true;
        if (onAbort) signal?.removeEventListener("abort", onAbort);
        cancelDeadline?.();
        // Without waitForExit, none of these operations may delay returning after the
        // deadline. In particular a broken launcher may never resolve stdin.end or exited.
        try {
            void child.end().catch(() => {});
        } catch {
            /* already closed */
        }
        if (!waitForExit) {
            try {
                child.kill();
            } catch {
                /* already exited */
            }
        }
        void reader
            .cancel()
            .catch(() => {})
            .finally(() => reader.releaseLock());
        void stderr
            .cancel()
            .catch(() => {})
            .finally(() => stderr.releaseLock());
        void child.exited.catch(() => {});
        if (waitForExit) await stopProbeTree(child);
    }
}

/** Starts `codex app-server`, does initialize/initialized, then runs `exchange`. */
function withCodexAppServer<T>(
    codexPath: string,
    env: Record<string, string | undefined>,
    deps: ProbeDeps,
    exchange: (
        request: (method: string, params: Record<string, unknown> | null) => Promise<unknown>,
    ) => Promise<T>,
    options?: ProbeOptions,
): Promise<T> {
    return withProbeProcess(
        [codexPath, "app-server", "--listen", "stdio://"],
        { env },
        deps,
        async ({ send, receive }) => {
            let nextId = 1;
            const request = async (method: string, params: Record<string, unknown> | null) => {
                const id = nextId++;
                await send({ method, id, params });
                const response = await receive((message) => message.id === id);
                if ("error" in response || !("result" in response))
                    throw new Error("Codex request failed");
                return response.result;
            };
            await request("initialize", {
                clientInfo: { name: "taskflow", title: "Taskflow", version: "1" },
            });
            await send({ method: "initialized", params: {} });
            return exchange(request);
        },
        options,
    );
}

function codexAccountStatus(result: unknown): CodexAccountStatus {
    if (!isRecord(result)) return { state: "unknown" };
    if (result.account === null) return { state: "signed-out" };
    if (!isRecord(result.account)) return { state: "unknown" };
    switch (result.account.type) {
        case "chatgpt":
            return {
                state: "signed-in",
                label:
                    typeof result.account.email === "string" && result.account.email.trim()
                        ? result.account.email.trim()
                        : "ChatGPT",
            };
        case "apiKey":
            return { state: "signed-in", label: "API key" };
        case "amazonBedrock":
            return { state: "signed-in", label: "Amazon Bedrock" };
        default:
            return { state: "unknown" };
    }
}

export type { ProbeDeps };
export {
    MODEL_LIST_TIMEOUT_MS,
    captureCliOutput,
    codexAccountStatus,
    isRecord,
    killWindowsTree,
    scheduleProbeDeadline,
    stopProbeTree,
    withCodexAppServer,
    withProbeProcess,
};
