import {
    SIM_FRAME_FORMAT_PNG,
    type SimHardwareButton,
    type SimRotation,
    type SimTabState,
} from "@taskflow/shared";
import { readFile } from "fs/promises";
import { join } from "path";
import { createProcessStopper, type StopProcess } from "../process-stopper";
import {
    AndroidPortPool,
    defaultAndroidDiscoveryDirs,
    listAndroidDevices,
    listRunningAndroidAvds,
    resolveAndroidBinary,
    type PortReservation,
} from "./android-devices";
import { mapAndroidDisplayToPhysical } from "./android-geometry";
import { createAndroidGrpcClient, type AndroidGrpcClient } from "./android-grpc";
import { createInputQueue } from "./input-queue";
import { defaultRunSubprocess, type RunSubprocess } from "./ios-devices";
import {
    SimTabConflictError,
    SimUnavailableError,
    type SimDriverHandle,
    type SimFrame,
    type SimShutdownOptions,
    type SimStartResult,
    type SimStateUpdate,
} from "./types";

const BUTTON_TO_ANDROID_KEY: Record<SimHardwareButton, string> = {
    home: "GoHome",
    back: "GoBack",
    "app-switch": "AppSwitch",
    lock: "Power",
    "volume-up": "AudioVolumeUp",
    "volume-down": "AudioVolumeDown",
};

const MAX_STREAM_DIM = 960;
const MAX_STREAM_RECONNECTS = 5;

export interface ParsedDiscoveryIni {
    grpcPort: number | null;
    grpcToken: string | null;
}

export function parseAndroidDiscoveryIni(raw: string): ParsedDiscoveryIni {
    let grpcPort: number | null = null;
    let grpcToken: string | null = null;
    for (const line of raw.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith("#")) continue;
        const eq = trimmed.indexOf("=");
        if (eq === -1) continue;
        const key = trimmed.slice(0, eq).trim();
        const val = trimmed.slice(eq + 1).trim();
        if (key === "grpc.port") {
            const parsed = Number.parseInt(val, 10);
            if (!Number.isNaN(parsed)) grpcPort = parsed;
        } else if (key === "grpc.token" && val.length > 0) {
            grpcToken = val;
        }
    }
    return { grpcPort, grpcToken };
}

export interface SpawnedAndroidEmulator {
    pid: number;
    stdout: ReadableStream<Uint8Array>;
    stderr: ReadableStream<Uint8Array>;
    kill(signal?: "SIGTERM" | "SIGKILL"): void;
    exited: Promise<number>;
}

export type SpawnAndroidEmulator = (
    emulatorBin: string,
    args: string[],
    env: Record<string, string | undefined>,
) => SpawnedAndroidEmulator;

function defaultSpawnAndroidEmulator(
    emulatorBin: string,
    args: string[],
    env: Record<string, string | undefined>,
): SpawnedAndroidEmulator {
    const proc = Bun.spawn([emulatorBin, ...args], {
        stdout: "pipe",
        stderr: "pipe",
        env,
    });
    return {
        pid: proc.pid,
        stdout: proc.stdout,
        stderr: proc.stderr,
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

export interface AndroidDriverDeps {
    avdName: string;
    portPool: AndroidPortPool;
    run?: RunSubprocess;
    spawnEmulator?: SpawnAndroidEmulator;
    createGrpcClient?: (port: number, token: string) => AndroidGrpcClient;
    resolveBinary?: (name: "emulator" | "adb") => string | null;
    discoveryDirs?: string[];
    readTextFile?: (path: string) => Promise<string>;
    stopProcess?: StopProcess;
    startupTimeoutMs?: number;
    pollIntervalMs?: number;
}

export function createAndroidDriver(deps: AndroidDriverDeps): SimDriverHandle {
    const run = deps.run ?? defaultRunSubprocess;
    const spawnEmulator = deps.spawnEmulator ?? defaultSpawnAndroidEmulator;
    const grpcFactory = deps.createGrpcClient ?? createAndroidGrpcClient;
    const resolveBin = deps.resolveBinary ?? ((name) => resolveAndroidBinary(name));
    const discoveryDirs = deps.discoveryDirs ?? defaultAndroidDiscoveryDirs();
    const readTextFile = deps.readTextFile ?? ((p) => readFile(p, "utf-8"));
    const startupTimeoutMs = deps.startupTimeoutMs ?? 90_000;
    const pollIntervalMs = deps.pollIntervalMs ?? 500;

    const frameListeners = new Set<(frame: SimFrame) => void>();
    const stateListeners = new Set<(state: SimTabState, info?: SimStateUpdate) => void>();

    let child: SpawnedAndroidEmulator | null = null;
    let childExited = false;
    let childStartedAt = "";
    let portReservation: PortReservation | null = null;
    let grpcClient: AndroidGrpcClient | null = null;
    let activeGrpcPort = 0;
    let activeGrpcToken = "";
    let stopScreenshotStream: (() => void) | null = null;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let shuttingDown = false;
    let shutdownPromise: Promise<void> | null = null;
    let currentDeadlineMs: number | undefined;
    const wakeShutdownWaiters = new Set<() => void>();
    let closedNotified = false;
    let started = false;

    let physW = 1080;
    let physH = 2400;
    let currentRotation: SimRotation = 0;
    let currentWidth = 0;
    let currentHeight = 0;
    let geometryEpoch = 0;
    const epochGeometry = new Map<
        number,
        { rotation: SimRotation; width: number; height: number }
    >();
    let rotationDegrees = 0;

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

    function recordGeometry(width: number, height: number, rotation: SimRotation): number {
        if (
            geometryEpoch === 0 ||
            width !== currentWidth ||
            height !== currentHeight ||
            rotation !== currentRotation
        ) {
            currentWidth = width;
            currentHeight = height;
            currentRotation = rotation;
            geometryEpoch++;
            epochGeometry.set(geometryEpoch, { rotation, width, height });
            if (epochGeometry.size > 6) {
                const oldest = epochGeometry.keys().next().value;
                if (oldest !== undefined) epochGeometry.delete(oldest);
            }
        }
        return geometryEpoch;
    }

    function rotationForEpoch(epoch: number): SimRotation {
        return epochGeometry.get(epoch)?.rotation ?? currentRotation;
    }

    const inputQueue = createInputQueue(async (msg) => {
        if (!grpcClient || shuttingDown) return;
        const client = grpcClient;
        switch (msg.type) {
            case "touch": {
                if (
                    msg.action === "move" &&
                    msg.geometryEpoch !== geometryEpoch &&
                    !epochGeometry.has(msg.geometryEpoch)
                ) {
                    return;
                }
                const rot = rotationForEpoch(msg.geometryEpoch);
                const pt = mapAndroidDisplayToPhysical(msg.x, msg.y, rot, physW, physH);
                await client.sendMouse({
                    x: pt.x,
                    y: pt.y,
                    buttons: msg.action === "up" ? 0 : 1,
                });
                break;
            }
            case "scroll": {
                const rot = rotationForEpoch(msg.geometryEpoch);
                const scale = 0.0012;
                const dx = Math.min(Math.max(-msg.deltaX * scale, -0.35), 0.35);
                const dy = Math.min(Math.max(-msg.deltaY * scale, -0.35), 0.35);
                if (Math.abs(dx) < 0.002 && Math.abs(dy) < 0.002) return;
                const steps = 4;
                const startPt = mapAndroidDisplayToPhysical(msg.x, msg.y, rot, physW, physH);
                await client.sendMouse({ x: startPt.x, y: startPt.y, buttons: 1 });
                for (let step = 1; step <= steps; step++) {
                    if (shuttingDown) break;
                    const t = step / steps;
                    const pt = mapAndroidDisplayToPhysical(
                        msg.x + dx * t,
                        msg.y + dy * t,
                        rot,
                        physW,
                        physH,
                    );
                    await Bun.sleep(15);
                    await client.sendMouse({ x: pt.x, y: pt.y, buttons: 1 });
                }
                const endPt = mapAndroidDisplayToPhysical(
                    msg.x + dx,
                    msg.y + dy,
                    rot,
                    physW,
                    physH,
                );
                await client.sendMouse({ x: endPt.x, y: endPt.y, buttons: 0 });
                break;
            }
            case "button": {
                const androidKey = BUTTON_TO_ANDROID_KEY[msg.button];
                await client.sendKey({ eventType: 2, key: androidKey });
                break;
            }
            case "key": {
                await client.sendKey({
                    eventType: msg.action === "down" ? 0 : 1,
                    key: msg.key,
                });
                break;
            }
            case "text": {
                const chunkSize = 256;
                for (let i = 0; i < msg.text.length; i += chunkSize) {
                    if (shuttingDown) break;
                    await client.sendKey({ text: msg.text.slice(i, i + chunkSize) });
                }
                break;
            }
            case "rotate": {
                const delta = msg.direction === "right" ? 90 : -90;
                rotationDegrees = (rotationDegrees + delta + 360) % 360;
                await client.setRotation(rotationDegrees);
                break;
            }
        }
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
                wakeShutdownWaiters.delete(reschedule);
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
            wakeShutdownWaiters.add(reschedule);
            reschedule();
            void promise.then(
                () => finish(true),
                () => finish(true),
            );
        });
    }

    function stopStreamLoops(): void {
        if (reconnectTimer) {
            clearTimeout(reconnectTimer);
            reconnectTimer = null;
        }
        if (stopScreenshotStream) {
            stopScreenshotStream();
            stopScreenshotStream = null;
        }
    }

    async function doShutdown(): Promise<void> {
        inputQueue.cancel();
        stopStreamLoops();

        const client = grpcClient;
        const proc = child;

        if (client && proc && !childExited) {
            const rpcTimeout = Math.min(1500, Math.max(300, Math.floor(remainingMs(4500) / 3)));
            try {
                await client.shutdownVm(rpcTimeout);
            } catch {
                // Best effort; fall back to process stopper
            }
        }

        if (client) {
            grpcClient = null;
            client.close();
        }

        if (proc && !childExited) {
            // Reserve at least 1500ms for escalation (SIGTERM -> SIGKILL) if under a tight quit deadline
            const gracefulWait =
                currentDeadlineMs !== undefined
                    ? Math.max(200, Math.min(4000, remainingMs(4000) - 1500))
                    : 4000;
            const exitedGracefully = await waitWithDeadline(proc.exited, gracefulWait);
            if (!exitedGracefully && !childExited) {
                const rem = remainingMs(2000);
                const termGrace = Math.min(1000, Math.max(200, Math.floor(rem * 0.5)));
                const killGrace = Math.min(800, Math.max(200, Math.floor(rem * 0.4)));
                const stopper =
                    deps.stopProcess ??
                    createProcessStopper({ termGraceMs: termGrace, killGraceMs: killGrace });
                try {
                    await stopper(proc.pid, childStartedAt || new Date().toISOString());
                } catch {
                    proc.kill("SIGKILL");
                }
                if (!childExited) {
                    await waitWithDeadline(proc.exited, 500);
                }
            }
        }

        if (portReservation) {
            const res = portReservation;
            portReservation = null;
            res.release();
        }
    }

    async function shutdown(opts?: SimShutdownOptions): Promise<void> {
        shuttingDown = true;
        if (opts?.deadlineMs !== undefined) {
            if (currentDeadlineMs === undefined || opts.deadlineMs < currentDeadlineMs) {
                currentDeadlineMs = opts.deadlineMs;
                for (const wake of [...wakeShutdownWaiters]) wake();
            }
        }
        if (!shutdownPromise) {
            shutdownPromise = doShutdown();
        }
        await shutdownPromise;
    }

    function openScreenshotStream(client: AndroidGrpcClient, attempt = 0): void {
        if (shuttingDown || childExited || grpcClient !== client) return;
        stopScreenshotStream?.();
        let nextAttempt = attempt;
        stopScreenshotStream = client.streamScreenshot(
            MAX_STREAM_DIM,
            MAX_STREAM_DIM,
            (frame) => {
                if (shuttingDown) return;
                // Frames resumed cleanly -> reset retry budget for any future transient drop.
                nextAttempt = 0;
                const w = frame.width || physW;
                const h = frame.height || physH;
                const epoch = recordGeometry(w, h, frame.rotation);
                emitFrame({
                    format: SIM_FRAME_FORMAT_PNG,
                    rotation: frame.rotation,
                    geometryEpoch: epoch,
                    width: w,
                    height: h,
                    data: frame.png,
                });
            },
            (err) => {
                if (shuttingDown || childExited || grpcClient !== client) return;
                if (nextAttempt < MAX_STREAM_RECONNECTS) {
                    const retryIndex = nextAttempt + 1;
                    const delay = Math.min(2000, 300 * retryIndex);
                    reconnectTimer = setTimeout(() => {
                        reconnectTimer = null;
                        if (shuttingDown || childExited || grpcClient !== client) return;
                        // Recreate the HTTP/2 client in case the underlying transport session died.
                        client.close();
                        const fresh = grpcFactory(activeGrpcPort, activeGrpcToken);
                        grpcClient = fresh;
                        openScreenshotStream(fresh, retryIndex);
                    }, delay);
                    reconnectTimer.unref?.();
                } else {
                    emitState("error", {
                        error: err?.message || "Android screenshot stream disconnected",
                    });
                }
            },
        );
    }

    async function discoverGrpcToken(
        pid: number,
        expectedGrpcPort: number,
        advertisedPathRef: { path: string | null },
        deadlineAt: number,
    ): Promise<string> {
        while (!shuttingDown && !childExited && Date.now() < deadlineAt) {
            const candidates: string[] = [];
            if (advertisedPathRef.path) candidates.push(advertisedPathRef.path);
            for (const dir of discoveryDirs) {
                candidates.push(join(dir, `pid_${pid}.ini`), join(dir, `pid_${pid}_info.ini`));
            }

            for (const candidate of candidates) {
                try {
                    const raw = await readTextFile(candidate);
                    const parsed = parseAndroidDiscoveryIni(raw);
                    if (
                        parsed.grpcPort === expectedGrpcPort &&
                        parsed.grpcToken &&
                        parsed.grpcToken.length > 0
                    ) {
                        return parsed.grpcToken;
                    }
                } catch {
                    // File not created yet
                }
            }
            await Bun.sleep(Math.min(250, pollIntervalMs));
        }
        if (shuttingDown) throw new Error("Android simulator startup cancelled");
        if (childExited) throw new Error("Android emulator exited before gRPC discovery completed");
        throw new Error(
            `Timed out waiting for Android emulator gRPC token discovery (pid ${pid}, port ${expectedGrpcPort})`,
        );
    }

    async function start(): Promise<SimStartResult> {
        if (shuttingDown) throw new Error("Android simulator startup cancelled");

        const emulatorBin = resolveBin("emulator");
        if (!emulatorBin) {
            throw new SimUnavailableError(
                "Android Emulator binary not found on PATH or ANDROID_HOME",
            );
        }
        const adbBin = resolveBin("adb");
        if (!adbBin) {
            throw new SimUnavailableError("Android adb binary not found on PATH or ANDROID_HOME");
        }

        const existingDevices = await listAndroidDevices(run, {
            emulator: emulatorBin,
            adb: adbBin,
        });
        const target = existingDevices.find((d) => d.id === deps.avdName);
        if (!target) {
            throw new Error(`Android AVD "${deps.avdName}" not found`);
        }
        if (target.state === "booted") {
            throw new SimTabConflictError(
                `Android AVD "${deps.avdName}" is already running outside Taskflow`,
            );
        }

        const startupDeadline = Date.now() + startupTimeoutMs;
        let lastLaunchError: Error | null = null;

        for (let attempt = 0; attempt < 2; attempt++) {
            if (shuttingDown) throw new Error("Android simulator startup cancelled");

            const { serials } = await listRunningAndroidAvds(run, adbBin);
            if (shuttingDown) throw new Error("Android simulator startup cancelled");
            const reservation = await deps.portPool.allocate(serials);
            if (shuttingDown) {
                reservation.release();
                throw new Error("Android simulator startup cancelled");
            }
            portReservation = reservation;
            const serial = `emulator-${reservation.consolePort}`;
            const advertisedPathRef: { path: string | null } = { path: null };
            let outputTail = "";
            let portBindFailed = false;

            const args = [
                "-avd",
                deps.avdName,
                "-port",
                String(reservation.consolePort),
                "-grpc",
                String(reservation.grpcPort),
                "-grpc-use-token",
                "-no-window",
                "-no-audio",
                "-no-boot-anim",
                "-no-snapshot-save",
            ];

            childExited = false;
            const spawned = spawnEmulator(emulatorBin, args, {
                ...process.env,
                ANDROID_EMULATOR_WAIT_TIME_BEFORE_KILL: "3",
            });
            child = spawned;
            childStartedAt = new Date().toISOString();

            const handleLine = (line: string) => {
                const m = /Advertising in:\s*(.+)/.exec(line);
                if (m && m[1]) {
                    advertisedPathRef.path = m[1].trim();
                }
                if (/address already in use|port.*not available|bind.*failed/i.test(line)) {
                    portBindFailed = true;
                }
            };
            const consumeStream = (stream: ReadableStream<Uint8Array>) => {
                void (async () => {
                    const reader = stream.getReader();
                    const decoder = new TextDecoder();
                    let pending = "";
                    try {
                        for (;;) {
                            const { done, value } = await reader.read();
                            if (done) break;
                            const chunk = decoder.decode(value, { stream: true });
                            outputTail = (outputTail + chunk).slice(-3000);
                            pending += chunk;
                            const lines = pending.split(/\r?\n/);
                            pending = lines.pop() ?? "";
                            for (const line of lines) {
                                handleLine(line);
                            }
                        }
                        const decodedFinal = decoder.decode();
                        if (decodedFinal.length > 0) {
                            outputTail = (outputTail + decodedFinal).slice(-3000);
                            pending += decodedFinal;
                        }
                        if (pending.length > 0) {
                            for (const line of pending.split(/\r?\n/)) {
                                if (line.length > 0) handleLine(line);
                            }
                        }
                    } catch {
                        // Stream closed
                    } finally {
                        reader.releaseLock();
                    }
                })();
            };
            consumeStream(spawned.stdout);
            consumeStream(spawned.stderr);

            void spawned.exited.then((code) => {
                if (child !== spawned) return;
                childExited = true;
                stopStreamLoops();
                if (grpcClient) {
                    grpcClient.close();
                    grpcClient = null;
                }
                if (portReservation === reservation) {
                    portReservation = null;
                    reservation.release();
                }
                if (started && !shuttingDown) {
                    emitState("closed", {
                        error:
                            code === 0
                                ? undefined
                                : `Android emulator exited unexpectedly (code ${code})`,
                    });
                }
            });

            try {
                const token = await discoverGrpcToken(
                    spawned.pid,
                    reservation.grpcPort,
                    advertisedPathRef,
                    Math.min(startupDeadline, Date.now() + 30_000),
                );
                if (shuttingDown) throw new Error("Android simulator startup cancelled");

                const client = grpcFactory(reservation.grpcPort, token);
                activeGrpcPort = reservation.grpcPort;
                activeGrpcToken = token;
                grpcClient = client;

                // Wait for both guest booted === true AND adb get-state === "device"
                let booted = false;
                let adbOnline = false;
                while (!shuttingDown && !childExited && Date.now() < startupDeadline) {
                    if (!booted) {
                        try {
                            const status = await client.getStatus(3000);
                            if (status.lcdWidth > 0 && status.lcdHeight > 0) {
                                physW = status.lcdWidth;
                                physH = status.lcdHeight;
                            }
                            if (status.booted) booted = true;
                        } catch {
                            // Still booting gRPC
                        }
                    }
                    if (booted && !adbOnline) {
                        try {
                            const adbRes = await run([adbBin, "-s", serial, "get-state"], {
                                timeoutMs: 3000,
                            });
                            if (adbRes.exitCode === 0 && adbRes.stdout.trim() === "device") {
                                adbOnline = true;
                            }
                        } catch {
                            // ADB still attaching
                        }
                    }
                    if (booted && adbOnline) break;
                    await Bun.sleep(pollIntervalMs);
                }

                if (shuttingDown) throw new Error("Android simulator startup cancelled");
                if (childExited) {
                    throw new Error(
                        `Android emulator exited during boot${outputTail ? `: ${outputTail.trim().slice(-300)}` : ""}`,
                    );
                }
                if (!booted || !adbOnline) {
                    throw new Error(
                        `Timed out waiting for Android AVD "${deps.avdName}" to finish booting (booted=${booted}, adb=${adbOnline})`,
                    );
                }

                // Capture initial frame dimensions and open continuous screenshot stream
                let initialW = physW;
                let initialH = physH;
                let initialRot: SimRotation = 0;
                try {
                    const shot = await client.getScreenshot(MAX_STREAM_DIM, MAX_STREAM_DIM, 5000);
                    if (shot.width > 0 && shot.height > 0) {
                        initialW = shot.width;
                        initialH = shot.height;
                        initialRot = shot.rotation;
                    }
                    if (shot.png.byteLength > 0) {
                        const epoch = recordGeometry(initialW, initialH, initialRot);
                        emitFrame({
                            format: SIM_FRAME_FORMAT_PNG,
                            rotation: initialRot,
                            geometryEpoch: epoch,
                            width: initialW,
                            height: initialH,
                            data: shot.png,
                        });
                    }
                } catch {
                    // Continuous stream will deliver the first frame
                }

                if (shuttingDown) throw new Error("Android simulator startup cancelled");
                if (childExited) {
                    throw new Error(
                        `Android emulator exited during initial capture${outputTail ? `: ${outputTail.trim().slice(-300)}` : ""}`,
                    );
                }

                started = true;
                openScreenshotStream(client, 0);

                return {
                    deviceId: serial,
                    width: initialW,
                    height: initialH,
                    rotation: initialRot,
                };
            } catch (err) {
                lastLaunchError = err instanceof Error ? err : new Error(String(err));
                if (shuttingDown) {
                    // Delegate teardown to graceful shutdown so we don't race SIGKILL
                    // against an in-flight shutdownVm RPC.
                    await shutdown();
                    throw lastLaunchError;
                }
                stopStreamLoops();
                if (grpcClient) {
                    grpcClient.close();
                    grpcClient = null;
                }
                if (!childExited) {
                    try {
                        spawned.kill("SIGKILL");
                    } catch {
                        // Ignore
                    }
                    await waitWithDeadline(spawned.exited, 1500);
                }
                if (portReservation === reservation) {
                    portReservation = null;
                    reservation.release();
                }
                if (!portBindFailed) {
                    throw lastLaunchError;
                }
                // Port collision right at startup — loop and retry with fresh ports
            }
        }

        throw lastLaunchError ?? new Error(`Failed to launch Android AVD "${deps.avdName}"`);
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
