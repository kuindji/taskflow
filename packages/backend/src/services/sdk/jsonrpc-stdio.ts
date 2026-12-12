import { createProcessStopper, type StopCallOptions, type StopProcess } from "../process-stopper";

export const DEFAULT_JSONRPC_MAX_LINE_BYTES = 64 * 1024 * 1024;
export const DEFAULT_JSONRPC_MAX_STDERR_BYTES = 8 * 1024;
const DEFAULT_STDIN_CLOSE_GRACE_MS = 250;
const DEFAULT_EXIT_DRAIN_MS = 200;
const DEFAULT_STOP_TIMEOUT_MS = 3_500;
const DEFAULT_STOP_TERM_GRACE_MS = 700;
const DEFAULT_STOP_KILL_GRACE_MS = 400;
const DEFAULT_DISCOVERY_WAIT_TIMEOUT_MS = 1_500;
const DEFAULT_DESCENDANT_CAPTURE_INTERVAL_MS = 500;
const DEFAULT_INFLIGHT_CAPTURE_WAIT_MS = 250;

export type JsonRpcId = string | number;

export interface JsonRpcErrorObject {
    code: number;
    message: string;
    data?: unknown;
}

export class JsonRpcError extends Error {
    readonly code: number;
    readonly data?: unknown;

    constructor(code: number, message: string, data?: unknown) {
        super(message);
        this.name = "JsonRpcError";
        this.code = code;
        this.data = data;
    }
}

export interface JsonRpcServerRequest {
    id: JsonRpcId;
    method: string;
    params?: unknown;
}

export interface JsonRpcServerRequestResponder {
    readonly settled: boolean;
    respond(result: unknown): Promise<void>;
    reject(code: number, message: string, data?: unknown): Promise<void>;
}

export interface JsonRpcExitInfo {
    exitCode: number;
    stderrTail: string;
    error?: string;
}

export interface JsonRpcRequestOptions {
    timeoutMs?: number;
    signal?: AbortSignal;
}

export interface JsonRpcChildProcess {
    readonly pid: number;
    readonly stdout: ReadableStream<Uint8Array>;
    readonly stderr: ReadableStream<Uint8Array>;
    readonly exited: Promise<number>;
    writeStdin(data: Uint8Array | string): void | Promise<void>;
    endStdin(): void | Promise<void>;
    kill?(signal?: number | NodeJS.Signals): void;
}

export type JsonRpcSpawnFn = (
    argv: string[],
    options: {
        cwd?: string;
        env?: Record<string, string | undefined>;
    },
) => JsonRpcChildProcess;

export interface JsonRpcStdioClientOptions {
    argv: string[];
    cwd?: string;
    env?: Record<string, string | undefined>;
    /** Include `"jsonrpc": "2.0"` on outgoing frames (true for ACP, false for Codex app-server). */
    includeJsonRpcHeader: boolean;
    maxLineBytes?: number;
    maxStderrBytes?: number;
    stdinCloseGraceMs?: number;
    stopTimeoutMs?: number;
    discoveryWaitTimeoutMs?: number;
    /** Minimum interval between automatic live descendant snapshots (0 disables automatic snapshots). */
    descendantCaptureIntervalMs?: number;
    spawn?: JsonRpcSpawnFn;
    stopProcessTree?: StopProcess;
    onNotification?: (method: string, params: unknown) => void;
    onServerRequest?: (
        request: JsonRpcServerRequest,
        responder: JsonRpcServerRequestResponder,
    ) => void | Promise<void>;
    onProtocolError?: (error: Error, rawLine?: string) => void;
    onProcessExit?: (exitCode: number) => void;
    onExit?: (info: JsonRpcExitInfo) => void;
}

type BunPipeSpawnOptions = {
    cwd?: string;
    env?: Record<string, string | undefined>;
    stdin: "pipe";
    stdout: "pipe";
    stderr: "pipe";
    detached?: boolean;
    windowsHide?: boolean;
};

function defaultSpawnChild(
    argv: string[],
    options: { cwd?: string; env?: Record<string, string | undefined> },
): JsonRpcChildProcess {
    const spawnOpts: BunPipeSpawnOptions = {
        cwd: options.cwd,
        env: options.env,
        stdin: "pipe",
        stdout: "pipe",
        stderr: "pipe",
        windowsHide: true,
        ...(process.platform !== "win32" ? { detached: true } : {}),
    };
    const proc = Bun.spawn(argv, spawnOpts);
    const stdin = proc.stdin;
    return {
        pid: proc.pid,
        stdout: proc.stdout,
        stderr: proc.stderr,
        exited: proc.exited,
        async writeStdin(data) {
            await stdin.write(data);
            await stdin.flush();
        },
        async endStdin() {
            await stdin.end();
        },
        kill(signal) {
            proc.kill(signal);
        },
    };
}

class StderrRingBuffer {
    private readonly maxBytes: number;
    private chunks: Uint8Array[] = [];
    private totalBytes = 0;

    constructor(maxBytes: number) {
        this.maxBytes = Math.max(0, maxBytes);
    }

    push(chunk: Uint8Array): void {
        if (this.maxBytes === 0 || chunk.byteLength === 0) return;
        if (chunk.byteLength >= this.maxBytes) {
            const slice = chunk.slice(chunk.byteLength - this.maxBytes);
            this.chunks = [slice];
            this.totalBytes = slice.byteLength;
            return;
        }
        this.chunks.push(chunk.slice());
        this.totalBytes += chunk.byteLength;
        while (this.totalBytes > this.maxBytes && this.chunks.length > 0) {
            const overflow = this.totalBytes - this.maxBytes;
            const head = this.chunks[0];
            if (head.byteLength <= overflow) {
                this.chunks.shift();
                this.totalBytes -= head.byteLength;
            } else {
                this.chunks[0] = head.slice(overflow);
                this.totalBytes -= overflow;
            }
        }
    }

    toString(): string {
        if (this.totalBytes === 0) return "";
        const merged = concatBytes(this.chunks, this.totalBytes);
        // Skip any leading UTF-8 continuation bytes if the ring cut mid-codepoint.
        let offset = 0;
        while (offset < merged.byteLength && (merged[offset] & 0xc0) === 0x80) {
            offset += 1;
        }
        return new TextDecoder("utf-8", { fatal: false }).decode(merged.subarray(offset));
    }
}

function concatBytes(chunks: Uint8Array[], totalLength: number): Uint8Array {
    if (chunks.length === 1 && chunks[0].byteLength === totalLength) {
        return chunks[0];
    }
    const merged = new Uint8Array(totalLength);
    let offset = 0;
    for (const chunk of chunks) {
        merged.set(chunk, offset);
        offset += chunk.byteLength;
    }
    return merged;
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isJsonRpcId(value: unknown): value is JsonRpcId {
    return typeof value === "string" || (typeof value === "number" && Number.isFinite(value));
}

function formatExitDiagnostic(exitCode: number, stderrTail: string, reason?: string): string {
    const base = reason ?? `JSON-RPC child process exited with code ${exitCode}`;
    const trimmed = stderrTail.trim();
    if (!trimmed) return base;
    if (base.includes(trimmed)) return base;
    return `${base}\n${trimmed}`;
}

interface PendingRequestEntry {
    resolve: (value: unknown) => void;
    reject: (error: Error) => void;
    cleanup: () => void;
}

type TreeStopResult = { ok: true } | { ok: false; error: string };

export class JsonRpcStdioClient {
    readonly pid: number;
    readonly startedAt: string;

    private readonly child: JsonRpcChildProcess;
    private readonly includeJsonRpcHeader: boolean;
    private readonly maxLineBytes: number;
    private readonly stdinCloseGraceMs: number;
    private readonly stopTimeoutMs: number;
    private readonly discoveryWaitTimeoutMs: number;
    private readonly descendantCaptureIntervalMs: number;
    private readonly stopProcessTree: StopProcess;
    private readonly onNotificationCb?: (method: string, params: unknown) => void;
    private readonly onServerRequestCb?: (
        request: JsonRpcServerRequest,
        responder: JsonRpcServerRequestResponder,
    ) => void | Promise<void>;
    private readonly onProtocolErrorCb?: (error: Error, rawLine?: string) => void;
    private readonly onProcessExitCb?: (exitCode: number) => void;
    private readonly exitListeners = new Set<(info: JsonRpcExitInfo) => void>();

    private readonly stderrRing: StderrRingBuffer;
    private readonly pendingRequests = new Map<JsonRpcId, PendingRequestEntry>();
    private nextRequestId = 1;
    private writeQueue: Promise<void> = Promise.resolve();
    private stdinEnded = false;

    private stdoutReader: ReadableStreamDefaultReader<Uint8Array> | null = null;
    private stderrReader: ReadableStreamDefaultReader<Uint8Array> | null = null;
    private readonly stdoutDone: Promise<void>;
    private readonly stderrDone: Promise<void>;

    private closing = false;
    private closed = false;
    private closePromise: Promise<void> | null = null;
    private gracefulCloseAbort: AbortController | null = null;
    private childExited = false;
    private childExitCode: number | null = null;
    private processExitNotified = false;
    private exitNotified = false;
    private fatalError: Error | null = null;
    private deferredExit: JsonRpcExitInfo | null = null;

    private inFlightTreeStop: Promise<TreeStopResult> | null = null;
    private inFlightCapture: Promise<void> | null = null;
    private lastDescendantCaptureAt = 0;
    private descendantCaptureTimer: ReturnType<typeof setTimeout> | null = null;
    private readonly pendingStopOps = new Set<Promise<TreeStopResult>>();
    private readonly activeSkipTermControllers = new Set<AbortController>();
    private readonly activeEscalateControllers = new Set<AbortController>();
    private readonly pendingDiscoveryBarriers = new Set<Promise<void>>();
    private readonly pendingForceEscalationBarriers = new Set<Promise<void>>();
    private readonly pendingSignalBarriers = new Set<Promise<void>>();
    private treeCaptured = false;
    private treeStopConfirmed = false;
    private treeStopFailedError: string | null = null;
    private skipTermRequested = false;
    private forceEscalateRequested = false;

    constructor(options: JsonRpcStdioClientOptions) {
        this.includeJsonRpcHeader = options.includeJsonRpcHeader;
        this.maxLineBytes = options.maxLineBytes ?? DEFAULT_JSONRPC_MAX_LINE_BYTES;
        this.stdinCloseGraceMs = options.stdinCloseGraceMs ?? DEFAULT_STDIN_CLOSE_GRACE_MS;
        this.stopTimeoutMs = options.stopTimeoutMs ?? DEFAULT_STOP_TIMEOUT_MS;
        this.discoveryWaitTimeoutMs =
            options.discoveryWaitTimeoutMs ?? DEFAULT_DISCOVERY_WAIT_TIMEOUT_MS;
        this.descendantCaptureIntervalMs =
            options.descendantCaptureIntervalMs ?? DEFAULT_DESCENDANT_CAPTURE_INTERVAL_MS;
        this.stopProcessTree =
            options.stopProcessTree ??
            createProcessStopper({
                termGraceMs: DEFAULT_STOP_TERM_GRACE_MS,
                killGraceMs: DEFAULT_STOP_KILL_GRACE_MS,
            });
        this.onNotificationCb = options.onNotification;
        this.onServerRequestCb = options.onServerRequest;
        this.onProtocolErrorCb = options.onProtocolError;
        this.onProcessExitCb = options.onProcessExit;
        if (options.onExit) {
            this.exitListeners.add(options.onExit);
        }

        this.stderrRing = new StderrRingBuffer(
            options.maxStderrBytes ?? DEFAULT_JSONRPC_MAX_STDERR_BYTES,
        );

        const spawnFn = options.spawn ?? defaultSpawnChild;
        this.child = spawnFn(options.argv, {
            cwd: options.cwd,
            env: options.env,
        });
        // Record timestamp AFTER spawn so the child's OS start time never lands in a
        // later whole second than `startedAt` (which `process-stopper.ts` would treat as PID reuse).
        this.startedAt = new Date().toISOString();
        this.pid = this.child.pid;

        this.stdoutDone = this.readStdoutLoop();
        this.stderrDone = this.readStderrLoop();
        void this.watchChildExit();
        this.scheduleAutoDescendantCapture(false);
    }

    get stderrTail(): string {
        return this.stderrRing.toString();
    }

    /**
     * Snapshot live descendant PIDs (including tools running in separate process groups)
     * into `process-stopper` while the child is alive, so an unexpected crash can still
     * discover and terminate reparented descendants.
     */
    captureDescendants(opts?: { minIntervalMs?: number }): Promise<void> {
        if (
            this.pid <= 0 ||
            this.closing ||
            this.closed ||
            this.childExited ||
            this.inFlightTreeStop !== null ||
            !this.stopProcessTree.supportsCaptureOnly
        ) {
            return Promise.resolve();
        }
        if (this.inFlightCapture) {
            return this.inFlightCapture;
        }
        const now = Date.now();
        if (
            opts?.minIntervalMs !== undefined &&
            opts.minIntervalMs > 0 &&
            this.lastDescendantCaptureAt !== 0 &&
            now - this.lastDescendantCaptureAt < opts.minIntervalMs
        ) {
            return Promise.resolve();
        }
        this.lastDescendantCaptureAt = now;
        const run = (async () => {
            try {
                await this.stopProcessTree(this.pid, this.startedAt, {
                    captureOnly: true,
                    isolatedProcessGroup: process.platform !== "win32",
                });
            } catch {
                // Best-effort snapshot while alive; teardown handles retries on stop/exit.
            }
        })();
        this.inFlightCapture = run;
        void run.finally(() => {
            if (this.inFlightCapture === run) {
                this.inFlightCapture = null;
            }
        });
        return run;
    }

    private clearDescendantCaptureTimer(): void {
        if (this.descendantCaptureTimer !== null) {
            clearTimeout(this.descendantCaptureTimer);
            this.descendantCaptureTimer = null;
        }
    }

    private scheduleAutoDescendantCapture(scheduleFollowup: boolean): void {
        if (
            this.descendantCaptureIntervalMs <= 0 ||
            this.pid <= 0 ||
            this.closing ||
            this.closed ||
            this.childExited ||
            this.inFlightTreeStop !== null ||
            !this.stopProcessTree.supportsCaptureOnly
        ) {
            return;
        }
        const now = Date.now();
        const elapsed = now - this.lastDescendantCaptureAt;
        if (this.lastDescendantCaptureAt === 0 || elapsed >= this.descendantCaptureIntervalMs) {
            void this.captureDescendants();
            return;
        }
        if (scheduleFollowup && this.descendantCaptureTimer === null) {
            const delayMs = Math.max(1, this.descendantCaptureIntervalMs - elapsed);
            this.descendantCaptureTimer = setTimeout(() => {
                this.descendantCaptureTimer = null;
                if (
                    !this.closing &&
                    !this.closed &&
                    !this.childExited &&
                    this.inFlightTreeStop === null
                ) {
                    void this.captureDescendants({
                        minIntervalMs: this.descendantCaptureIntervalMs,
                    });
                }
            }, delayMs);
            if (typeof this.descendantCaptureTimer.unref === "function") {
                this.descendantCaptureTimer.unref();
            }
        }
    }

    onExit(cb: (info: JsonRpcExitInfo) => void): () => void {
        this.exitListeners.add(cb);
        return () => {
            this.exitListeners.delete(cb);
        };
    }

    hasPendingSignals(): boolean {
        return (
            this.pendingDiscoveryBarriers.size > 0 ||
            this.pendingForceEscalationBarriers.size > 0 ||
            this.pendingSignalBarriers.size > 0
        );
    }

    private async waitForActiveSignalsOnly(): Promise<void> {
        while (this.pendingSignalBarriers.size > 0) {
            await Promise.allSettled([...this.pendingSignalBarriers]);
        }
    }

    private async waitForBarrierSet(
        barriers: Set<Promise<void>>,
        timeoutMs: number,
    ): Promise<void> {
        const deadline = Date.now() + timeoutMs;
        while (barriers.size > 0) {
            const remainingMs = deadline - Date.now();
            if (remainingMs <= 0) break;
            let timer: ReturnType<typeof setTimeout> | undefined;
            let timedOut = false;
            await Promise.race([
                Promise.allSettled([...barriers]),
                new Promise<void>((resolve) => {
                    timer = setTimeout(() => {
                        timedOut = true;
                        resolve();
                    }, remainingMs);
                }),
            ]).finally(() => {
                clearTimeout(timer);
            });
            if (timedOut) break;
        }
    }

    async waitForPendingSignals(): Promise<void> {
        this.forceEscalateRequested = true;
        for (const controller of this.activeEscalateControllers) {
            controller.abort();
        }
        await this.waitForBarrierSet(this.pendingDiscoveryBarriers, this.discoveryWaitTimeoutMs);
        await this.waitForBarrierSet(
            this.pendingForceEscalationBarriers,
            this.discoveryWaitTimeoutMs,
        );
        await this.waitForActiveSignalsOnly();
    }

    request<T = unknown>(
        method: string,
        params?: unknown,
        opts?: JsonRpcRequestOptions,
    ): Promise<T> {
        if (this.closed || this.closing || this.fatalError) {
            return Promise.reject(
                new Error(
                    this.fatalError?.message ??
                        (this.childExited
                            ? formatExitDiagnostic(this.childExitCode ?? 1, this.stderrTail)
                            : "JSON-RPC client is closed"),
                ),
            );
        }
        if (opts?.signal?.aborted) {
            return Promise.reject(new Error(`JSON-RPC request "${method}" was aborted`));
        }

        const id = this.nextRequestId;
        this.nextRequestId += 1;

        return new Promise<T>((resolve, reject) => {
            let settled = false;
            let timer: ReturnType<typeof setTimeout> | undefined;

            const onAbort = () => {
                if (settled) return;
                settled = true;
                cleanup();
                this.pendingRequests.delete(id);
                reject(new Error(`JSON-RPC request "${method}" was aborted`));
            };

            const cleanup = () => {
                if (timer !== undefined) {
                    clearTimeout(timer);
                    timer = undefined;
                }
                opts?.signal?.removeEventListener("abort", onAbort);
            };

            if (opts?.timeoutMs !== undefined && opts.timeoutMs > 0) {
                timer = setTimeout(() => {
                    if (settled) return;
                    settled = true;
                    cleanup();
                    this.pendingRequests.delete(id);
                    reject(
                        new Error(
                            `JSON-RPC request "${method}" timed out after ${opts.timeoutMs}ms`,
                        ),
                    );
                }, opts.timeoutMs);
            }

            if (opts?.signal) {
                opts.signal.addEventListener("abort", onAbort, { once: true });
            }

            this.pendingRequests.set(id, {
                resolve: (value) => {
                    if (settled) return;
                    settled = true;
                    cleanup();
                    resolve(value as T);
                },
                reject: (err) => {
                    if (settled) return;
                    settled = true;
                    cleanup();
                    reject(err);
                },
                cleanup,
            });

            const payload: Record<string, unknown> = {
                ...(this.includeJsonRpcHeader ? { jsonrpc: "2.0" } : {}),
                id,
                method,
                ...(params !== undefined ? { params } : {}),
            };
            this.scheduleAutoDescendantCapture(true);

            void this.writeFrame(payload, () => !settled).catch((err: unknown) => {
                const pending = this.pendingRequests.get(id);
                if (!pending) return;
                this.pendingRequests.delete(id);
                pending.reject(err instanceof Error ? err : new Error(String(err)));
            });
        });
    }

    async notify(method: string, params?: unknown): Promise<void> {
        if (this.closed || this.closing || this.fatalError) {
            throw new Error(
                this.fatalError?.message ??
                    (this.childExited
                        ? formatExitDiagnostic(this.childExitCode ?? 1, this.stderrTail)
                        : "JSON-RPC client is closed"),
            );
        }
        const payload: Record<string, unknown> = {
            ...(this.includeJsonRpcHeader ? { jsonrpc: "2.0" } : {}),
            method,
            ...(params !== undefined ? { params } : {}),
        };
        this.scheduleAutoDescendantCapture(true);
        await this.writeFrame(payload);
    }

    close(opts?: { force?: boolean }): Promise<void> {
        if (opts?.force) {
            this.skipTermRequested = true;
            if (this.gracefulCloseAbort && !this.gracefulCloseAbort.signal.aborted) {
                this.gracefulCloseAbort.abort();
            }
            for (const controller of this.activeSkipTermControllers) {
                controller.abort();
            }
        }
        if (this.closePromise) return this.closePromise;
        const run = (async () => {
            this.closing = true;
            this.closed = true;
            this.clearDescendantCaptureTimer();
            this.rejectAllPending(new Error("JSON-RPC client closed"));

            const gracefulStdinClose = async (): Promise<void> => {
                if (this.childExited) return;
                const abortController = new AbortController();
                this.gracefulCloseAbort = abortController;
                try {
                    await this.endStdinSafe(this.stdinCloseGraceMs, abortController.signal);
                    if (!abortController.signal.aborted) {
                        await this.waitForChildExit(this.stdinCloseGraceMs, abortController.signal);
                    }
                } finally {
                    if (this.gracefulCloseAbort === abortController) {
                        this.gracefulCloseAbort = null;
                    }
                }
            };

            if (!opts?.force && this.pid <= 0) {
                await gracefulStdinClose();
            }

            // Capture the full process tree BEFORE closing stdin on graceful close so
            // descendants running in separate process groups are recorded even if the
            // child exits immediately on stdin EOF.
            const stopResult = await this.stopRecordedProcessTree(
                !opts?.force && !this.childExited
                    ? { beforeSignal: gracefulStdinClose }
                    : undefined,
            );
            if (!stopResult.ok) {
                this.closePromise = null;
                throw new Error(stopResult.error);
            }

            await this.endStdinSafe(50);
            await Promise.allSettled([
                this.cancelReader(this.stdoutReader),
                this.cancelReader(this.stderrReader),
            ]);
            await this.waitForPipesDrain(DEFAULT_EXIT_DRAIN_MS);
            this.publishDeferredExitIfConfirmed();
        })();
        this.closePromise = run;
        return run;
    }

    private writeFrame(frame: Record<string, unknown>, shouldWrite?: () => boolean): Promise<void> {
        const encoded = `${JSON.stringify(frame)}\n`;
        const next = this.writeQueue.then(async () => {
            if (shouldWrite && !shouldWrite()) {
                return;
            }
            if (this.stdinEnded || this.closing || this.closed || this.fatalError) {
                throw new Error(this.fatalError?.message ?? "JSON-RPC client is closed");
            }
            try {
                await this.child.writeStdin(encoded);
            } catch (error) {
                const writeErr = error instanceof Error ? error : new Error(String(error));
                if (!this.closing && !this.closed && !this.fatalError) {
                    this.handleFatalFramingError(writeErr);
                }
                throw writeErr;
            }
        });
        this.writeQueue = next.catch(() => undefined);
        return next;
    }

    private async endStdinSafe(
        timeoutMs = this.stdinCloseGraceMs,
        signal?: AbortSignal,
    ): Promise<void> {
        if (this.stdinEnded) return;
        this.stdinEnded = true;
        if (signal?.aborted) return;

        const drainAndEnd = (async () => {
            try {
                await this.writeQueue;
                await this.child.endStdin();
            } catch {
                // Ignore broken pipe when child already exited.
            }
        })();

        if (timeoutMs <= 0) {
            void drainAndEnd.catch(() => undefined);
            return;
        }

        let timer: ReturnType<typeof setTimeout> | undefined;
        const onAbort = () => {
            clearTimeout(timer);
        };
        try {
            await Promise.race([
                drainAndEnd,
                new Promise<void>((resolve) => {
                    const done = () => {
                        signal?.removeEventListener("abort", done);
                        clearTimeout(timer);
                        resolve();
                    };
                    if (signal?.aborted) {
                        done();
                        return;
                    }
                    signal?.addEventListener("abort", done, { once: true });
                    timer = setTimeout(done, timeoutMs);
                }),
            ]);
        } finally {
            signal?.removeEventListener("abort", onAbort);
            clearTimeout(timer);
            void drainAndEnd.catch(() => undefined);
        }
    }

    private async cancelReader(
        reader: ReadableStreamDefaultReader<Uint8Array> | null,
    ): Promise<void> {
        if (!reader) return;
        try {
            await reader.cancel();
        } catch {
            // Ignore stream cancellation error on already-closed pipe.
        }
    }

    private async waitForChildExit(ms: number, signal?: AbortSignal): Promise<boolean> {
        if (this.childExited) return true;
        if (ms <= 0 || signal?.aborted) return false;
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
            const res = await Promise.race([
                this.child.exited.then(() => true),
                new Promise<boolean>((resolve) => {
                    const done = () => {
                        signal?.removeEventListener("abort", done);
                        clearTimeout(timer);
                        resolve(false);
                    };
                    if (signal?.aborted) {
                        done();
                        return;
                    }
                    signal?.addEventListener("abort", done, { once: true });
                    timer = setTimeout(done, ms);
                }),
            ]);
            return res;
        } finally {
            clearTimeout(timer);
        }
    }

    private async readStdoutLoop(): Promise<void> {
        const reader = this.child.stdout.getReader();
        this.stdoutReader = reader;
        const decoder = new TextDecoder("utf-8", { fatal: false });
        let pendingChunks: Uint8Array[] = [];
        let pendingBytes = 0;

        try {
            for (;;) {
                const { value, done } = await reader.read();
                if (done) break;
                if (!value || value.byteLength === 0) continue;
                if (this.fatalError) break;

                let offset = 0;
                while (offset < value.byteLength) {
                    const nlIndex = value.indexOf(0x0a, offset);
                    if (nlIndex === -1) {
                        const tail = value.subarray(offset);
                        if (pendingBytes + tail.byteLength > this.maxLineBytes) {
                            this.handleFatalFramingError(
                                new Error(
                                    `JSON-RPC line exceeded maximum length of ${this.maxLineBytes} bytes`,
                                ),
                            );
                            return;
                        }
                        pendingChunks.push(tail.slice());
                        pendingBytes += tail.byteLength;
                        break;
                    }

                    const segment = value.subarray(offset, nlIndex);
                    const lineLength = pendingBytes + segment.byteLength;
                    if (lineLength > this.maxLineBytes) {
                        this.handleFatalFramingError(
                            new Error(
                                `JSON-RPC line exceeded maximum length of ${this.maxLineBytes} bytes`,
                            ),
                        );
                        return;
                    }

                    let lineBytes: Uint8Array;
                    if (pendingChunks.length === 0) {
                        lineBytes = segment;
                    } else {
                        pendingChunks.push(segment);
                        lineBytes = concatBytes(pendingChunks, lineLength);
                        pendingChunks = [];
                        pendingBytes = 0;
                    }

                    if (lineBytes.byteLength > 0 && lineBytes[lineBytes.byteLength - 1] === 0x0d) {
                        lineBytes = lineBytes.subarray(0, lineBytes.byteLength - 1);
                    }

                    if (lineBytes.byteLength > 0) {
                        const lineText = decoder.decode(lineBytes);
                        this.dispatchLine(lineText);
                    }

                    offset = nlIndex + 1;
                }
            }

            if (!this.fatalError && pendingBytes > 0) {
                let lineBytes = concatBytes(pendingChunks, pendingBytes);
                pendingChunks = [];
                pendingBytes = 0;
                if (lineBytes.byteLength > 0 && lineBytes[lineBytes.byteLength - 1] === 0x0d) {
                    lineBytes = lineBytes.subarray(0, lineBytes.byteLength - 1);
                }
                if (lineBytes.byteLength > 0) {
                    const lineText = decoder.decode(lineBytes);
                    this.dispatchLine(lineText);
                }
            }

            // If stdout reached EOF while the child stays alive (not closing and not exiting),
            // treat the closed response stream as a fatal transport failure so pending RPCs
            // never hang indefinitely waiting for replies that can never arrive.
            if (!this.closing && !this.closed && !this.fatalError && !this.childExited) {
                const exitedSoon = await this.waitForChildExit(50);
                if (!exitedSoon && !this.closing && !this.closed && !this.fatalError) {
                    this.handleFatalFramingError(
                        new Error(
                            "JSON-RPC stdout stream closed unexpectedly while child process is still running",
                        ),
                    );
                }
            }
        } catch (error) {
            if (!this.closing && !this.closed && !this.fatalError) {
                const exitedSoon = this.childExited || (await this.waitForChildExit(50));
                if (!exitedSoon && !this.closing && !this.closed && !this.fatalError) {
                    this.handleFatalFramingError(
                        error instanceof Error ? error : new Error(String(error)),
                    );
                }
            }
        } finally {
            try {
                reader.releaseLock();
            } catch {
                // Ignore release errors.
            }
            if (this.stdoutReader === reader) {
                this.stdoutReader = null;
            }
        }
    }

    private async readStderrLoop(): Promise<void> {
        const reader = this.child.stderr.getReader();
        this.stderrReader = reader;
        try {
            for (;;) {
                const { value, done } = await reader.read();
                if (done) break;
                if (value && value.byteLength > 0) {
                    this.stderrRing.push(value);
                }
            }
        } catch {
            // Ignore stderr stream close errors during teardown.
        } finally {
            try {
                reader.releaseLock();
            } catch {
                // Ignore release errors.
            }
            if (this.stderrReader === reader) {
                this.stderrReader = null;
            }
        }
    }

    private dispatchLine(line: string): void {
        if (this.closing || this.fatalError) return;
        let parsed: unknown;
        try {
            parsed = JSON.parse(line);
        } catch (error) {
            this.onProtocolErrorCb?.(
                error instanceof Error ? error : new Error(String(error)),
                line,
            );
            return;
        }
        if (!isRecord(parsed)) {
            this.onProtocolErrorCb?.(new Error("JSON-RPC frame must be a JSON object"), line);
            return;
        }
        if (parsed.jsonrpc !== undefined && parsed.jsonrpc !== "2.0") {
            this.onProtocolErrorCb?.(
                new Error(`Unsupported JSON-RPC version: ${JSON.stringify(parsed.jsonrpc)}`),
                line,
            );
            return;
        }

        const hasMethod = typeof parsed.method === "string";
        const hasId = isJsonRpcId(parsed.id);
        this.scheduleAutoDescendantCapture(true);

        if (hasId && !hasMethod) {
            const pending = this.pendingRequests.get(parsed.id as JsonRpcId);
            if (!pending) return;
            this.pendingRequests.delete(parsed.id as JsonRpcId);
            if (isRecord(parsed.error)) {
                const code = typeof parsed.error.code === "number" ? parsed.error.code : -32603;
                const message =
                    typeof parsed.error.message === "string"
                        ? parsed.error.message
                        : "JSON-RPC error";
                pending.reject(new JsonRpcError(code, message, parsed.error.data));
            } else {
                pending.resolve(parsed.result);
            }
            return;
        }

        if (hasId && hasMethod) {
            const reqId = parsed.id as JsonRpcId;
            const method = parsed.method as string;
            const responder = this.createServerResponder(reqId);
            const sendSafeReject = (code: number, message: string, data?: unknown) => {
                void responder.reject(code, message, data).catch(() => undefined);
            };
            if (!this.onServerRequestCb) {
                sendSafeReject(-32601, `Method not found: ${method}`);
                return;
            }
            try {
                const maybePromise = this.onServerRequestCb(
                    { id: reqId, method, params: parsed.params },
                    responder,
                );
                if (maybePromise && typeof maybePromise.then === "function") {
                    void maybePromise.catch((err: unknown) => {
                        if (responder.settled || this.closed || this.closing) return;
                        if (err instanceof JsonRpcError) {
                            sendSafeReject(err.code, err.message, err.data);
                        } else {
                            const message = err instanceof Error ? err.message : String(err);
                            sendSafeReject(-32603, message);
                        }
                    });
                }
            } catch (err) {
                if (!responder.settled && !this.closed && !this.closing) {
                    if (err instanceof JsonRpcError) {
                        sendSafeReject(err.code, err.message, err.data);
                    } else {
                        const message = err instanceof Error ? err.message : String(err);
                        sendSafeReject(-32603, message);
                    }
                }
            }
            return;
        }

        if (hasMethod && parsed.id === undefined) {
            this.onNotificationCb?.(parsed.method as string, parsed.params);
            return;
        }

        this.onProtocolErrorCb?.(new Error("Unrecognized JSON-RPC frame"), line);
    }

    private createServerResponder(id: JsonRpcId): JsonRpcServerRequestResponder {
        let isSettled = false;
        return {
            get settled() {
                return isSettled;
            },
            respond: async (result: unknown): Promise<void> => {
                if (isSettled) return;
                if (this.closed || this.closing || this.fatalError) {
                    throw new Error(this.fatalError?.message ?? "JSON-RPC client is closed");
                }
                isSettled = true;
                const payload: Record<string, unknown> = {
                    ...(this.includeJsonRpcHeader ? { jsonrpc: "2.0" } : {}),
                    id,
                    result,
                };
                await this.writeFrame(payload);
            },
            reject: async (code: number, message: string, data?: unknown): Promise<void> => {
                if (isSettled) return;
                if (this.closed || this.closing || this.fatalError) {
                    throw new Error(this.fatalError?.message ?? "JSON-RPC client is closed");
                }
                isSettled = true;
                const payload: Record<string, unknown> = {
                    ...(this.includeJsonRpcHeader ? { jsonrpc: "2.0" } : {}),
                    id,
                    error: {
                        code,
                        message,
                        ...(data !== undefined ? { data } : {}),
                    },
                };
                await this.writeFrame(payload);
            },
        };
    }

    private handleFatalFramingError(error: Error): void {
        if (this.fatalError) return;
        this.fatalError = error;
        this.clearDescendantCaptureTimer();
        this.onProtocolErrorCb?.(error);
        this.rejectAllPending(error);
        // Revoke scoped credentials immediately on transport failure without waiting
        // for process-tree teardown, while keeping final `onExit` deferred until confirmed.
        this.notifyProcessExit(this.childExitCode ?? 1);
        if (!this.closing) {
            void (async () => {
                // Capture and stop the full process tree BEFORE closing stdin or canceling
                // stdout/stderr so descendants in separate process groups are recorded even
                // if closing either pipe causes the child to exit immediately.
                const stopRes = await this.stopRecordedProcessTree();
                await this.endStdinSafe(50);
                await Promise.allSettled([
                    this.cancelReader(this.stdoutReader),
                    this.cancelReader(this.stderrReader),
                ]);
                if (!stopRes.ok) {
                    try {
                        this.child.kill?.("SIGKILL");
                    } catch {
                        // Ignore kill errors.
                    }
                }
                if (stopRes.ok) {
                    this.emitExit({
                        exitCode: this.childExitCode ?? 1,
                        stderrTail: this.stderrTail,
                        error: error.message,
                    });
                } else {
                    this.deferredExit = {
                        exitCode: this.childExitCode ?? 1,
                        stderrTail: this.stderrTail,
                        error: error.message,
                    };
                    this.publishDeferredExitIfConfirmed();
                }
            })();
        }
    }

    private async watchChildExit(): Promise<void> {
        let exitCode = 1;
        try {
            exitCode = await this.child.exited;
        } catch {
            exitCode = 1;
        }
        this.childExited = true;
        this.childExitCode = exitCode;
        this.clearDescendantCaptureTimer();
        this.notifyProcessExit(exitCode);

        if (this.closing) {
            return;
        }

        // Wait briefly for stdout/stderr to finish flushing any trailing frames.
        await this.waitForPipesDrain(DEFAULT_EXIT_DRAIN_MS);

        const treeConfirmed = await this.waitForConfirmedTreeTeardown();
        // Give stderr/stdout one final short drain after any descendant cleanup.
        await this.waitForPipesDrain(DEFAULT_EXIT_DRAIN_MS);

        const stderrTail = this.stderrTail;
        const errorMessage =
            this.fatalError?.message ??
            (exitCode !== 0 ? formatExitDiagnostic(exitCode, stderrTail) : undefined);

        this.closed = true;
        this.rejectAllPending(
            new Error(this.fatalError?.message ?? formatExitDiagnostic(exitCode, stderrTail)),
        );

        const info: JsonRpcExitInfo = {
            exitCode,
            stderrTail,
            ...(errorMessage ? { error: errorMessage } : {}),
        };
        if (!treeConfirmed) {
            this.deferredExit = info;
            this.publishDeferredExitIfConfirmed();
            return;
        }
        this.emitExit(info);
    }

    private async waitForPipesDrain(ms: number): Promise<void> {
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
            await Promise.race([
                Promise.allSettled([this.stdoutDone, this.stderrDone]),
                new Promise<void>((resolve) => {
                    timer = setTimeout(resolve, ms);
                }),
            ]);
        } finally {
            clearTimeout(timer);
        }
    }

    private notifyProcessExit(exitCode: number): void {
        if (this.processExitNotified) return;
        this.processExitNotified = true;
        this.onProcessExitCb?.(exitCode);
    }

    private emitExit(info: JsonRpcExitInfo): void {
        if (this.exitNotified || this.closing) return;
        this.exitNotified = true;
        this.deferredExit = null;
        for (const cb of this.exitListeners) {
            cb(info);
        }
    }

    private publishDeferredExitIfConfirmed(): void {
        if (!this.treeStopConfirmed || this.deferredExit === null || this.closing) return;
        const info = this.deferredExit;
        this.deferredExit = null;
        this.emitExit(info);
    }

    private rejectAllPending(error: Error): void {
        for (const [, pending] of this.pendingRequests) {
            pending.reject(error);
        }
        this.pendingRequests.clear();
    }

    private launchUnderlyingStopOp(
        targetPid: number,
        startedAt: string,
        beforeSignal?: () => Promise<void>,
    ): Promise<TreeStopResult> {
        const skipTermController = new AbortController();
        if (this.skipTermRequested) {
            skipTermController.abort();
        }
        this.activeSkipTermControllers.add(skipTermController);

        const escalateController = new AbortController();
        if (this.forceEscalateRequested) {
            escalateController.abort();
        }
        this.activeEscalateControllers.add(escalateController);

        let discoveryBarrierResolve: (() => void) | null = null;
        const discoveryBarrierPromise = new Promise<void>((resolve) => {
            discoveryBarrierResolve = resolve;
        });
        this.pendingDiscoveryBarriers.add(discoveryBarrierPromise);
        const releaseDiscoveryBarrier = () => {
            if (discoveryBarrierResolve) {
                const resolve = discoveryBarrierResolve;
                discoveryBarrierResolve = null;
                this.pendingDiscoveryBarriers.delete(discoveryBarrierPromise);
                resolve();
            }
        };

        let forceEscalationResolve: (() => void) | null = null;
        let forceEscalationPromise: Promise<void> | null = null;
        const ensureForceEscalationBarrier = () => {
            if (!forceEscalationResolve) {
                forceEscalationPromise = new Promise<void>((resolve) => {
                    forceEscalationResolve = resolve;
                });
                this.pendingForceEscalationBarriers.add(forceEscalationPromise);
            }
        };
        const releaseForceEscalationBarrier = () => {
            if (forceEscalationResolve) {
                const resolve = forceEscalationResolve;
                forceEscalationResolve = null;
                if (forceEscalationPromise) {
                    this.pendingForceEscalationBarriers.delete(forceEscalationPromise);
                    forceEscalationPromise = null;
                }
                resolve();
            }
        };

        let activeBarrierResolve: (() => void) | null = null;
        let activeBarrierPromise: Promise<void> | null = null;
        const releaseActiveBarrier = () => {
            if (activeBarrierResolve) {
                const resolve = activeBarrierResolve;
                activeBarrierResolve = null;
                if (activeBarrierPromise) {
                    this.pendingSignalBarriers.delete(activeBarrierPromise);
                    activeBarrierPromise = null;
                }
                resolve();
            }
        };

        const stopOptions: StopCallOptions = {
            skipTermSignal: skipTermController.signal,
            escalateSignal: escalateController.signal,
            isolatedProcessGroup: process.platform !== "win32",
            scanOrphansOnExit: true,
            ...(beforeSignal ? { beforeSignal } : {}),
            onTreeCaptured: () => {
                this.treeCaptured = true;
            },
            onSignalStart: (force) => {
                this.treeCaptured = true;
                releaseActiveBarrier();
                activeBarrierPromise = new Promise<void>((resolve) => {
                    activeBarrierResolve = resolve;
                });
                this.pendingSignalBarriers.add(activeBarrierPromise);
                if (force) {
                    releaseForceEscalationBarrier();
                } else {
                    ensureForceEscalationBarrier();
                }
                releaseDiscoveryBarrier();
            },
            onSignaled: () => {
                releaseActiveBarrier();
            },
        };

        const op: Promise<TreeStopResult> = (async (): Promise<TreeStopResult> => {
            try {
                const outcome = await this.stopProcessTree(targetPid, startedAt, stopOptions);
                if (this.treeStopConfirmed) {
                    return { ok: true };
                }
                if (outcome.status === "failed") {
                    this.treeCaptured = true;
                    this.treeStopFailedError = outcome.error;
                    return { ok: false, error: outcome.error };
                }
                if (outcome.status !== "stopped" && this.treeStopFailedError !== null) {
                    if (this.treeCaptured) {
                        return { ok: false, error: this.treeStopFailedError };
                    }
                }
                this.treeStopFailedError = null;
                this.treeStopConfirmed = true;
                this.publishDeferredExitIfConfirmed();
                return { ok: true };
            } catch (error) {
                if (this.treeStopConfirmed) {
                    return { ok: true };
                }
                const message = error instanceof Error ? error.message : String(error);
                this.treeStopFailedError = message;
                return { ok: false, error: message };
            } finally {
                this.activeSkipTermControllers.delete(skipTermController);
                this.activeEscalateControllers.delete(escalateController);
                releaseDiscoveryBarrier();
                releaseForceEscalationBarrier();
                releaseActiveBarrier();
            }
        })();

        this.pendingStopOps.add(op);
        void op.finally(() => {
            this.pendingStopOps.delete(op);
        });
        return op;
    }

    private stopRecordedProcessTree(opts?: {
        beforeSignal?: () => Promise<void>;
    }): Promise<TreeStopResult> {
        if (this.inFlightTreeStop) {
            return this.inFlightTreeStop;
        }
        if (this.treeStopConfirmed || this.pid <= 0) {
            this.treeStopConfirmed = true;
            return Promise.resolve({ ok: true });
        }
        // Register a discovery barrier synchronously BEFORE any async wait (such as
        // waiting on an in-flight live descendant capture) so `hasPendingSignals()` is
        // immediately true and `waitForPendingSignals()` cannot return before teardown starts.
        let preCaptureBarrierResolve: (() => void) | null = null;
        const preCaptureBarrierPromise = new Promise<void>((resolve) => {
            preCaptureBarrierResolve = resolve;
        });
        this.pendingDiscoveryBarriers.add(preCaptureBarrierPromise);
        const preCaptureAbort = new AbortController();
        if (this.forceEscalateRequested || (this.skipTermRequested && !this.childExited)) {
            preCaptureAbort.abort();
        }
        this.activeEscalateControllers.add(preCaptureAbort);
        if (!this.childExited) {
            this.activeSkipTermControllers.add(preCaptureAbort);
        }
        const releasePreCaptureBarrier = () => {
            this.activeSkipTermControllers.delete(preCaptureAbort);
            this.activeEscalateControllers.delete(preCaptureAbort);
            if (preCaptureBarrierResolve) {
                const resolve = preCaptureBarrierResolve;
                preCaptureBarrierResolve = null;
                this.pendingDiscoveryBarriers.delete(preCaptureBarrierPromise);
                resolve();
            }
        };

        const run = (async (): Promise<TreeStopResult> => {
            let candidates: Array<Promise<TreeStopResult>>;
            try {
                if (this.inFlightCapture && !preCaptureAbort.signal.aborted) {
                    const waitMs = Math.min(this.stopTimeoutMs, DEFAULT_INFLIGHT_CAPTURE_WAIT_MS);
                    let captureWaitTimer: ReturnType<typeof setTimeout> | undefined;
                    let onAbort: (() => void) | undefined;
                    try {
                        await Promise.race([
                            this.inFlightCapture,
                            new Promise<void>((resolve) => {
                                if (preCaptureAbort.signal.aborted) {
                                    resolve();
                                    return;
                                }
                                onAbort = () => resolve();
                                preCaptureAbort.signal.addEventListener("abort", onAbort, {
                                    once: true,
                                });
                                captureWaitTimer = setTimeout(resolve, waitMs);
                            }),
                        ]);
                    } finally {
                        clearTimeout(captureWaitTimer);
                        if (onAbort) {
                            preCaptureAbort.signal.removeEventListener("abort", onAbort);
                        }
                    }
                }
                candidates = [...this.pendingStopOps];
                if (!this.childExited || this.pendingStopOps.size === 0 || !this.treeCaptured) {
                    candidates.push(
                        this.launchUnderlyingStopOp(this.pid, this.startedAt, opts?.beforeSignal),
                    );
                }
            } finally {
                // Release only after `launchUnderlyingStopOp` has registered its own
                // discovery barrier (or thrown) so there is never an unprotected gap.
                releasePreCaptureBarrier();
            }
            let timer: ReturnType<typeof setTimeout> | undefined;
            const timeoutPromise = new Promise<"timeout">((resolve) => {
                timer = setTimeout(() => resolve("timeout"), this.stopTimeoutMs);
            });
            try {
                const raced = await Promise.race([...candidates, timeoutPromise]);
                if (raced === "timeout") {
                    await this.waitForActiveSignalsOnly();
                    if (this.treeStopConfirmed) {
                        return { ok: true };
                    }
                    const timeoutError = `Process-tree stop timed out after ${this.stopTimeoutMs}ms`;
                    this.treeStopFailedError = timeoutError;
                    return { ok: false, error: timeoutError };
                }
                return raced;
            } finally {
                clearTimeout(timer);
                this.inFlightTreeStop = null;
            }
        })();
        this.inFlightTreeStop = run;
        return run;
    }

    private async waitForConfirmedTreeTeardown(): Promise<boolean> {
        if (this.inFlightTreeStop) {
            const res = await this.inFlightTreeStop;
            if (res.ok) return true;
        }
        if (this.treeStopConfirmed || this.pid <= 0) {
            this.treeStopConfirmed = true;
            return true;
        }
        // Retry once after the child exits even if an earlier pre-exit stop attempt failed
        // transiently, so a dead session is not left with `onExit` deferred indefinitely.
        const res = await this.stopRecordedProcessTree();
        return res.ok;
    }
}
