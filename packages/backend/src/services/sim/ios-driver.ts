import { SIM_FRAME_FORMAT_JPEG, type SimInputMessage, type SimTabState } from "@taskflow/shared";
import { createProcessStopper, type StopProcess } from "../process-stopper";
import { domCodeToUsbHidUsage } from "./hid-keymap";
import { createInputQueue } from "./input-queue";
import {
    defaultRunSubprocess,
    listIosDevices,
    resolveIosHelperPath,
    type RunSubprocess,
} from "./ios-devices";
import { acquireIosLock, type IosLockHandle } from "./ios-lock";
import {
    SimTabConflictError,
    SimUnavailableError,
    type SimDriverHandle,
    type SimFrame,
    type SimShutdownOptions,
    type SimStartResult,
    type SimStateUpdate,
} from "./types";

const TFSM_MAGIC = [0x54, 0x46, 0x53, 0x4d] as const;
const TFSM_HEADER_BYTES = 17;
const MAX_PACKET_PAYLOAD_BYTES = 16 * 1024 * 1024;

export interface TfsmPacket {
    kind: number;
    width: number;
    height: number;
    payload: Uint8Array;
}

export class TfsmStreamParser {
    private chunks: Uint8Array[] = [];
    private headOffset = 0;
    private totalBytes = 0;

    private readByte(index: number): number {
        let remaining = index + this.headOffset;
        for (const chunk of this.chunks) {
            if (remaining < chunk.byteLength) return chunk[remaining];
            remaining -= chunk.byteLength;
        }
        throw new RangeError("TFSM buffer underflow");
    }

    private copyBytes(offset: number, length: number): Uint8Array {
        const out = new Uint8Array(length);
        let skip = offset + this.headOffset;
        let written = 0;
        for (const chunk of this.chunks) {
            if (skip >= chunk.byteLength) {
                skip -= chunk.byteLength;
                continue;
            }
            const take = Math.min(chunk.byteLength - skip, length - written);
            out.set(chunk.subarray(skip, skip + take), written);
            written += take;
            skip = 0;
            if (written === length) break;
        }
        return out;
    }

    private consume(count: number): void {
        let remaining = count;
        this.totalBytes -= count;
        while (remaining > 0 && this.chunks.length > 0) {
            const first = this.chunks[0];
            const available = first.byteLength - this.headOffset;
            if (remaining < available) {
                this.headOffset += remaining;
                return;
            }
            remaining -= available;
            this.chunks.shift();
            this.headOffset = 0;
        }
    }

    push(chunk: Uint8Array): TfsmPacket[] {
        if (chunk.byteLength === 0) return [];
        this.chunks.push(chunk);
        this.totalBytes += chunk.byteLength;

        const packets: TfsmPacket[] = [];

        while (this.totalBytes >= TFSM_HEADER_BYTES) {
            if (
                this.readByte(0) !== TFSM_MAGIC[0] ||
                this.readByte(1) !== TFSM_MAGIC[1] ||
                this.readByte(2) !== TFSM_MAGIC[2] ||
                this.readByte(3) !== TFSM_MAGIC[3]
            ) {
                throw new Error("Invalid TFSM stream magic header");
            }
            const header = this.copyBytes(0, TFSM_HEADER_BYTES);
            const view = new DataView(header.buffer, header.byteOffset, TFSM_HEADER_BYTES);
            const kind = header[4];
            const width = view.getUint32(5, false);
            const height = view.getUint32(9, false);
            const payloadLen = view.getUint32(13, false);

            if (payloadLen > MAX_PACKET_PAYLOAD_BYTES) {
                throw new Error(`TFSM packet payload exceeds limit (${payloadLen} bytes)`);
            }
            if (this.totalBytes < TFSM_HEADER_BYTES + payloadLen) {
                break;
            }
            const payload = this.copyBytes(TFSM_HEADER_BYTES, payloadLen);
            packets.push({ kind, width, height, payload });
            this.consume(TFSM_HEADER_BYTES + payloadLen);
        }

        return packets;
    }
}

export interface SpawnedIosHelper {
    pid: number;
    stdout: ReadableStream<Uint8Array>;
    stderr: ReadableStream<Uint8Array>;
    writeStdin(line: string): void;
    closeStdin(): void;
    kill(signal?: "SIGTERM" | "SIGKILL"): void;
    exited: Promise<number>;
}

export type SpawnIosHelper = (helperPath: string, udid: string) => SpawnedIosHelper;

function defaultSpawnIosHelper(helperPath: string, udid: string): SpawnedIosHelper {
    const proc = Bun.spawn([helperPath, udid], {
        stdin: "pipe",
        stdout: "pipe",
        stderr: "pipe",
    });
    return {
        pid: proc.pid,
        stdout: proc.stdout,
        stderr: proc.stderr,
        writeStdin(line: string) {
            try {
                void proc.stdin.write(line);
                void proc.stdin.flush();
            } catch {
                // Stdin already closed
            }
        },
        closeStdin() {
            try {
                void proc.stdin.end();
            } catch {
                // Ignore
            }
        },
        kill(signal) {
            try {
                proc.kill(signal);
            } catch {
                // Ignore
            }
        },
        exited: proc.exited,
    };
}

export interface IosDriverDeps {
    udid: string;
    instanceId: string;
    tabId: string;
    run?: RunSubprocess;
    spawnHelper?: SpawnIosHelper;
    resolveHelper?: () => string;
    acquireLock?: (
        udid: string,
        owner: { instanceId: string; tabId: string },
    ) => Promise<IosLockHandle>;
    stopProcess?: StopProcess;
    platform?: NodeJS.Platform;
}

export function createIosDriver(deps: IosDriverDeps): SimDriverHandle {
    const run = deps.run ?? defaultRunSubprocess;
    const spawnHelper = deps.spawnHelper ?? defaultSpawnIosHelper;
    const resolveHelper = deps.resolveHelper ?? (() => resolveIosHelperPath());
    const lockFn = deps.acquireLock ?? ((u, o) => acquireIosLock(u, o));
    const platform = deps.platform ?? process.platform;

    const frameListeners = new Set<(frame: SimFrame) => void>();
    const stateListeners = new Set<(state: SimTabState, info?: SimStateUpdate) => void>();

    let lockHandle: IosLockHandle | null = null;
    let ownedBoot = false;
    let inFlightLock: Promise<void> | null = null;
    let inFlightBoot: Promise<void> | null = null;
    let helper: SpawnedIosHelper | null = null;
    let helperStartedAt = "";
    let shuttingDown = false;
    let shutdownPromise: Promise<void> | null = null;
    let currentDeadlineMs: number | undefined;
    let wakeShutdownWaiter: (() => void) | null = null;
    let geometryEpoch = 0;
    let lastWidth = 0;
    let lastHeight = 0;
    let stderrTail = "";
    let started = false;
    let closedNotified = false;

    const emitFrame = (frame: SimFrame) => {
        for (const cb of frameListeners) cb(frame);
    };

    const emitState = (state: SimTabState, info?: SimStateUpdate) => {
        if (state === "closed") {
            if (closedNotified) return;
            closedNotified = true;
        }
        for (const cb of stateListeners) cb(state, info);
    };

    const inputQueue = createInputQueue(async (msg) => {
        if (!helper || shuttingDown) return;
        const cmd = translateInputToHelperCommand(msg);
        if (!cmd) return;
        helper.writeStdin(`${JSON.stringify(cmd)}\n`);
    });

    function remainingMs(defaultMs: number): number {
        if (currentDeadlineMs === undefined) return defaultMs;
        return Math.max(100, currentDeadlineMs - Date.now());
    }

    function waitWithDeadline(promise: Promise<unknown>, defaultMs: number): Promise<boolean> {
        return new Promise<boolean>((resolve) => {
            let done = false;
            let timer: ReturnType<typeof setTimeout> | null = null;
            const finish = (completed: boolean) => {
                if (done) return;
                done = true;
                if (timer) clearTimeout(timer);
                if (wakeShutdownWaiter === reschedule) wakeShutdownWaiter = null;
                resolve(completed);
            };
            const reschedule = () => {
                if (done) return;
                if (timer) clearTimeout(timer);
                const ms = Math.min(defaultMs, remainingMs(defaultMs));
                if (ms <= 0) {
                    finish(false);
                    return;
                }
                timer = setTimeout(() => finish(false), ms);
            };
            wakeShutdownWaiter = reschedule;
            reschedule();
            void promise.then(
                () => finish(true),
                () => finish(true),
            );
        });
    }

    async function doShutdown(): Promise<void> {
        inputQueue.cancel();

        // Wait for an in-flight UDID lock acquisition so shutdown releases it
        // rather than letting a concurrent close leak the lock until restart.
        if (inFlightLock) {
            await inFlightLock;
        }

        // Wait for an in-flight `simctl boot` to settle before inspecting `ownedBoot`
        // and releasing the UDID lock, so a close during boot never leaves an orphan
        // booted simulator behind.
        if (inFlightBoot) {
            await inFlightBoot;
        }

        const proc = helper;
        helper = null;
        if (proc) {
            proc.closeStdin();
            const exitedCleanly = await waitWithDeadline(proc.exited, 1500);
            if (!exitedCleanly) {
                const termGrace = Math.min(1000, Math.floor(remainingMs(1500) / 2));
                const killGrace = Math.min(800, Math.floor(remainingMs(1000) / 2));
                const stopper =
                    deps.stopProcess ??
                    createProcessStopper({ termGraceMs: termGrace, killGraceMs: killGrace });
                try {
                    await stopper(proc.pid, helperStartedAt || new Date().toISOString());
                } catch {
                    proc.kill("SIGKILL");
                }
            }
        }

        if (ownedBoot) {
            const timeoutMs = Math.min(8000, remainingMs(8000));
            try {
                await run(["xcrun", "simctl", "shutdown", deps.udid], { timeoutMs });
            } catch {
                // Best effort; device may already be shut down
            }
            ownedBoot = false;
        }

        if (lockHandle) {
            const handle = lockHandle;
            lockHandle = null;
            await handle.release();
        }
    }

    async function shutdown(opts?: SimShutdownOptions): Promise<void> {
        shuttingDown = true;
        if (opts?.deadlineMs !== undefined) {
            if (currentDeadlineMs === undefined || opts.deadlineMs < currentDeadlineMs) {
                currentDeadlineMs = opts.deadlineMs;
                wakeShutdownWaiter?.();
            }
        }
        if (!shutdownPromise) {
            shutdownPromise = doShutdown();
        }
        await shutdownPromise;
    }

    async function start(): Promise<SimStartResult> {
        if (platform !== "darwin") {
            throw new SimUnavailableError("iOS Simulators are only available on macOS");
        }
        if (shuttingDown) {
            throw new Error("Simulator startup cancelled");
        }

        const helperPath = resolveHelper();
        const lockPromise = (async () => {
            lockHandle = await lockFn(deps.udid, {
                instanceId: deps.instanceId,
                tabId: deps.tabId,
            });
        })();
        inFlightLock = lockPromise.catch(() => {});
        try {
            await lockPromise;
        } finally {
            inFlightLock = null;
        }

        try {
            if (shuttingDown) throw new Error("Simulator startup cancelled");

            const devices = await listIosDevices(run, platform);
            if (shuttingDown) throw new Error("Simulator startup cancelled");
            const target = devices.find((d) => d.id.toLowerCase() === deps.udid.toLowerCase());
            if (!target) {
                throw new Error(`iOS simulator ${deps.udid} is no longer available`);
            }
            if (target.state === "booted") {
                throw new SimTabConflictError(
                    `iOS simulator ${deps.udid} is already booted outside Taskflow`,
                );
            }

            if (shuttingDown) throw new Error("Simulator startup cancelled");
            let bootRes!: { exitCode: number; stdout: string; stderr: string };
            const bootPromise = (async () => {
                bootRes = await run(["xcrun", "simctl", "boot", deps.udid], {
                    timeoutMs: 30_000,
                });
                if (bootRes.exitCode === 0) {
                    ownedBoot = true;
                }
            })();
            inFlightBoot = bootPromise.catch(() => {});
            try {
                await bootPromise;
            } finally {
                inFlightBoot = null;
            }
            if (bootRes.exitCode !== 0) {
                if (/current state:\s*booted/i.test(bootRes.stderr)) {
                    throw new SimTabConflictError(
                        `iOS simulator ${deps.udid} was booted concurrently outside Taskflow`,
                    );
                }
                throw new Error(
                    `Failed to boot iOS simulator ${deps.udid}: ${bootRes.stderr.trim() || `exit ${bootRes.exitCode}`}`,
                );
            }

            if (shuttingDown) throw new Error("Simulator startup cancelled");

            const spawned = spawnHelper(helperPath, deps.udid);
            helper = spawned;
            helperStartedAt = new Date().toISOString();

            // Drain stderr in background for diagnostics
            void (async () => {
                const reader = spawned.stderr.getReader();
                const decoder = new TextDecoder();
                try {
                    for (;;) {
                        const { done, value } = await reader.read();
                        if (done) break;
                        stderrTail = (stderrTail + decoder.decode(value, { stream: true })).slice(
                            -2000,
                        );
                    }
                } catch {
                    // Ignore closed stream
                }
            })();

            const readyPromise = new Promise<SimStartResult>((resolve, reject) => {
                let settled = false;
                const finishResolve = (res: SimStartResult) => {
                    if (settled) return;
                    settled = true;
                    started = true;
                    resolve(res);
                };
                const finishReject = (err: Error) => {
                    if (settled) return;
                    settled = true;
                    reject(err);
                };

                const readyTimer = setTimeout(() => {
                    finishReject(new Error("Timed out waiting for iOS simulator display"));
                }, 20_000);

                const parser = new TfsmStreamParser();
                const decoder = new TextDecoder();

                void (async () => {
                    const reader = spawned.stdout.getReader();
                    try {
                        for (;;) {
                            const { done, value } = await reader.read();
                            if (done) break;
                            const packets = parser.push(value);
                            for (const pkt of packets) {
                                if (pkt.kind === 0) {
                                    if (pkt.width !== lastWidth || pkt.height !== lastHeight) {
                                        lastWidth = pkt.width;
                                        lastHeight = pkt.height;
                                        geometryEpoch++;
                                    }
                                    emitFrame({
                                        format: SIM_FRAME_FORMAT_JPEG,
                                        rotation: 0,
                                        geometryEpoch,
                                        width: pkt.width,
                                        height: pkt.height,
                                        data: pkt.payload,
                                    });
                                } else if (pkt.kind === 1) {
                                    let ev: Record<string, unknown> = {};
                                    try {
                                        ev = JSON.parse(decoder.decode(pkt.payload)) as Record<
                                            string,
                                            unknown
                                        >;
                                    } catch {
                                        continue;
                                    }
                                    if (ev.type === "ready") {
                                        clearTimeout(readyTimer);
                                        const w = typeof ev.width === "number" ? ev.width : 0;
                                        const h = typeof ev.height === "number" ? ev.height : 0;
                                        lastWidth = w;
                                        lastHeight = h;
                                        geometryEpoch = 1;
                                        finishResolve({
                                            deviceId: deps.udid,
                                            width: w,
                                            height: h,
                                            rotation: 0,
                                        });
                                    } else if (ev.type === "closed") {
                                        clearTimeout(readyTimer);
                                        if (!settled) {
                                            finishReject(
                                                new Error("iOS simulator closed during startup"),
                                            );
                                        }
                                        if (!shuttingDown) {
                                            emitState("closed");
                                        }
                                    } else if (ev.type === "error") {
                                        clearTimeout(readyTimer);
                                        const msg =
                                            typeof ev.message === "string"
                                                ? ev.message
                                                : "iOS simulator helper error";
                                        if (!settled) {
                                            finishReject(new Error(msg));
                                        } else if (!shuttingDown) {
                                            emitState("closed", { error: msg });
                                        }
                                    }
                                }
                            }
                        }
                    } catch (err) {
                        clearTimeout(readyTimer);
                        const message = err instanceof Error ? err.message : String(err);
                        if (!settled) {
                            finishReject(new Error(message));
                        } else if (!shuttingDown) {
                            emitState("closed", { error: message });
                        }
                    }
                })();

                void spawned.exited.then((code) => {
                    clearTimeout(readyTimer);
                    if (!settled) {
                        finishReject(
                            new Error(
                                `taskflow-sim-ios exited before ready (code ${code})${stderrTail ? `: ${stderrTail.trim()}` : ""}`,
                            ),
                        );
                    } else if (!shuttingDown && started) {
                        emitState("closed", {
                            error:
                                code === 0
                                    ? undefined
                                    : `iOS simulator helper exited (code ${code})`,
                        });
                    }
                });
            });

            const result = await readyPromise;
            if (shuttingDown) {
                throw new Error("Simulator startup cancelled");
            }
            return result;
        } catch (error) {
            await shutdown();
            // If shutdown had already settled before start() acquired a resource,
            // run a clean teardown pass to release any remaining helper, boot, or lock.
            if (helper || ownedBoot || lockHandle) {
                await doShutdown();
            }
            throw error;
        }
    }

    return {
        onFrame(cb) {
            frameListeners.add(cb);
            return () => frameListeners.delete(cb);
        },
        onStateChange(cb) {
            stateListeners.add(cb);
            return () => stateListeners.delete(cb);
        },
        start,
        sendInput(msg) {
            return inputQueue.enqueue(msg);
        },
        shutdown,
    };
}

function translateInputToHelperCommand(msg: SimInputMessage): Record<string, unknown> | null {
    switch (msg.type) {
        case "touch":
            return { type: "touch", action: msg.action, x: msg.x, y: msg.y };
        case "scroll":
            return {
                type: "scroll",
                x: msg.x,
                y: msg.y,
                deltaX: msg.deltaX,
                deltaY: msg.deltaY,
            };
        case "button":
            if (
                msg.button === "home" ||
                msg.button === "lock" ||
                msg.button === "volume-up" ||
                msg.button === "volume-down"
            ) {
                return { type: "button", button: msg.button };
            }
            return null;
        case "key": {
            const usage = domCodeToUsbHidUsage(msg.code);
            if (usage === null) return null;
            return { type: "key", action: msg.action, usage };
        }
        case "text":
            return { type: "text", text: msg.text };
        case "rotate":
            return null;
    }
}
