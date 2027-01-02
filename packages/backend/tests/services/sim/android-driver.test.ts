import { describe, expect, test } from "bun:test";
import { AndroidPortPool } from "../../../src/services/sim/android-devices";
import {
    createAndroidDriver,
    parseAndroidDiscoveryIni,
    type SpawnedAndroidEmulator,
} from "../../../src/services/sim/android-driver";
import type {
    AndroidGrpcClient,
    AndroidScreenshotFrame,
} from "../../../src/services/sim/android-grpc";

async function expectReject(promise: Promise<unknown>): Promise<unknown> {
    try {
        await promise;
    } catch (error) {
        return error;
    }
    throw new Error("Expected promise to reject");
}

describe("AndroidPortPool & discovery ini parser", () => {
    test("reserves distinct console/adb/grpc ports across concurrent opens and releases them", async () => {
        let nextGrpc = 8554;
        const pool = new AndroidPortPool(
            async () => true,
            async () => nextGrpc++,
        );

        const r1 = await pool.allocate(new Set(["emulator-5554"]));
        expect(r1.consolePort).toBe(5556);
        expect(r1.adbPort).toBe(5557);
        expect(r1.grpcPort).toBe(8554);

        const r2 = await pool.allocate(new Set(["emulator-5554"]));
        expect(r2.consolePort).toBe(5558);
        expect(r2.grpcPort).toBe(8555);

        r1.release();
        const r3 = await pool.allocate(new Set(["emulator-5554"]));
        expect(r3.consolePort).toBe(5556);

        r2.release();
        r3.release();
    });

    test("parses grpc.port and grpc.token from discovery ini", () => {
        expect(
            parseAndroidDiscoveryIni("port.serial=5554\ngrpc.port=8554\ngrpc.token=abc123\n"),
        ).toEqual({ grpcPort: 8554, grpcToken: "abc123" });
        expect(parseAndroidDiscoveryIni("grpc.port=8554\ngrpc.token=\n")).toEqual({
            grpcPort: 8554,
            grpcToken: null,
        });
    });
});

describe("createAndroidDriver lifecycle & stream recovery", () => {
    function createFakeEmulator(): {
        proc: SpawnedAndroidEmulator;
        pushOut: (text: string) => void;
        exitWith: (code: number) => void;
    } {
        let pushOut!: (text: string) => void;
        let exitWith!: (code: number) => void;
        const proc: SpawnedAndroidEmulator = {
            pid: 7777,
            stdout: new ReadableStream<Uint8Array>({
                start(controller) {
                    pushOut = (text) => controller.enqueue(new TextEncoder().encode(text));
                },
            }),
            stderr: new ReadableStream<Uint8Array>({ start() {} }),
            kill() {
                exitWith(0);
            },
            exited: new Promise<number>((resolve) => {
                exitWith = resolve;
            }),
        };
        return { proc, pushOut, exitWith };
    }

    test("discovers token fail-closed, boots, reconnects dropped screenshot stream, maps rotated touch, and emits closed on unexpected exit", async () => {
        const portPool = new AndroidPortPool(
            async () => true,
            async () => 9554,
        );
        const { proc, pushOut, exitWith } = createFakeEmulator();

        let streamOpens = 0;
        let currentStreamOnFrame!: (frame: AndroidScreenshotFrame) => void;
        let currentStreamOnEnd!: (err?: Error) => void;
        const sentMouseEvents: { x: number; y: number; buttons: number }[] = [];
        const sentKeys: { eventType?: number; key?: string; text?: string }[] = [];
        let receivedToken = "";

        const fakeGrpc: AndroidGrpcClient = {
            async getStatus() {
                return { version: "36.5", booted: true, lcdWidth: 1080, lcdHeight: 2400 };
            },
            async getScreenshot() {
                return { width: 432, height: 960, rotation: 0, png: new Uint8Array([1, 2, 3]) };
            },
            streamScreenshot(_w, _h, onFrame, onEnd) {
                streamOpens++;
                currentStreamOnFrame = onFrame;
                currentStreamOnEnd = onEnd;
                return () => {};
            },
            async sendMouse(input) {
                sentMouseEvents.push({ x: input.x, y: input.y, buttons: input.buttons });
            },
            async sendKey(input) {
                sentKeys.push(input);
            },
            async setRotation() {},
            async shutdownVm() {
                exitWith(0);
            },
            close() {},
        };

        const driver = createAndroidDriver({
            avdName: "PixelTest",
            portPool,
            resolveBinary: (name) => `/fake/${name}`,
            discoveryDirs: ["/fake/running"],
            pollIntervalMs: 10,
            run: async (cmd) => {
                if (cmd.includes("-list-avds"))
                    return { exitCode: 0, stdout: "PixelTest\n", stderr: "" };
                if (cmd.includes("devices"))
                    return { exitCode: 0, stdout: "List of devices attached\n", stderr: "" };
                if (cmd.includes("get-state"))
                    return { exitCode: 0, stdout: "device\n", stderr: "" };
                return { exitCode: 0, stdout: "", stderr: "" };
            },
            spawnEmulator: () => {
                setTimeout(() => pushOut("Advertising in: /fake/running/pid_7777_info.ini\n"), 5);
                return proc;
            },
            readTextFile: async (path) => {
                if (path === "/fake/running/pid_7777_info.ini") {
                    return "grpc.port=9554\ngrpc.token=tok-xyz\n";
                }
                throw new Error("ENOENT");
            },
            createGrpcClient: (_port, token) => {
                receivedToken = token;
                return fakeGrpc;
            },
        });

        const states: string[] = [];
        const frames: { epoch: number; rot: number }[] = [];
        driver.onStateChange((s) => states.push(s));
        driver.onFrame((f) => frames.push({ epoch: f.geometryEpoch, rot: f.rotation }));

        const info = await driver.start();
        expect(info.deviceId).toBe("emulator-5554");
        expect(receivedToken).toBe("tok-xyz");
        expect(streamOpens).toBe(1);

        // Simulate screenshot stream drop while emulator process is still alive -> auto-reconnects
        currentStreamOnEnd(new Error("transient reset"));
        await Bun.sleep(400);
        expect(streamOpens).toBe(2);

        // Emit rotated landscape frame (rotation=1) and send touch bound to that epoch
        currentStreamOnFrame({ width: 960, height: 432, rotation: 1, png: new Uint8Array([9, 8]) });
        const latestEpoch = frames.at(-1)!.epoch;
        await driver.sendInput({
            type: "touch",
            action: "down",
            x: 0.2,
            y: 0.3,
            geometryEpoch: latestEpoch,
        });
        await driver.sendInput({ type: "button", button: "home" });

        expect(sentMouseEvents[0]).toEqual({
            x: Math.round(0.7 * 1079),
            y: Math.round(0.2 * 2399),
            buttons: 1,
        });
        expect(sentKeys[0]).toEqual({ eventType: 2, key: "GoHome" });

        // Unexpected emulator exit releases ports and notifies "closed"
        exitWith(1);
        await Bun.sleep(20);
        expect(states).toContain("closed");
        expect(portPool.isReserved(5554)).toBe(false);
        expect(portPool.isReserved(9554)).toBe(false);
    });

    test("fails closed when discovery token is missing", async () => {
        const portPool = new AndroidPortPool(
            async () => true,
            async () => 9555,
        );
        const { proc } = createFakeEmulator();

        const driver = createAndroidDriver({
            avdName: "PixelTest",
            portPool,
            resolveBinary: (name) => `/fake/${name}`,
            discoveryDirs: ["/fake/running"],
            startupTimeoutMs: 150,
            pollIntervalMs: 10,
            run: async (cmd) => {
                if (cmd.includes("-list-avds"))
                    return { exitCode: 0, stdout: "PixelTest\n", stderr: "" };
                return { exitCode: 0, stdout: "", stderr: "" };
            },
            spawnEmulator: () => proc,
            readTextFile: async () => "grpc.port=9555\ngrpc.token=\n",
        });

        const missingErr = await expectReject(driver.start());
        expect(missingErr).toBeInstanceOf(Error);
        expect((missingErr as Error).message).toContain(
            "Timed out waiting for Android emulator gRPC token discovery",
        );
        expect(portPool.isReserved(5554)).toBe(false);
        expect(portPool.isReserved(9555)).toBe(false);
    });

    test("concurrent AndroidPortPool.allocate calls claim distinct console port pairs atomically", async () => {
        let nextGrpc = 8600;
        const pool = new AndroidPortPool(
            async () => {
                await Bun.sleep(10);
                return true;
            },
            async () => nextGrpc++,
        );
        const [a, b] = await Promise.all([pool.allocate(), pool.allocate()]);
        expect(a.consolePort).not.toBe(b.consolePort);
        expect(a.grpcPort).not.toBe(b.grpcPort);
        a.release();
        b.release();
    });

    test("cancel during port allocation never spawns emulator, and child exit during initial capture rejects start", async () => {
        let releaseProbe!: () => void;
        const probeGate = new Promise<void>((resolve) => {
            releaseProbe = resolve;
        });
        const slowPool = new AndroidPortPool(
            async () => {
                await probeGate;
                return true;
            },
            async () => 9600,
        );
        let spawnedCount = 0;
        const driver1 = createAndroidDriver({
            avdName: "PixelTest",
            portPool: slowPool,
            resolveBinary: (name) => `/fake/${name}`,
            run: async (cmd) =>
                cmd.includes("-list-avds")
                    ? { exitCode: 0, stdout: "PixelTest\n", stderr: "" }
                    : { exitCode: 0, stdout: "", stderr: "" },
            spawnEmulator: () => {
                spawnedCount++;
                return createFakeEmulator().proc;
            },
        });

        const start1 = driver1.start();
        await Bun.sleep(15);
        const shut1 = driver1.shutdown();
        releaseProbe();
        const cancelErr = await expectReject(start1);
        expect(cancelErr).toBeInstanceOf(Error);
        expect((cancelErr as Error).message).toContain("cancelled");
        await shut1;
        expect(spawnedCount).toBe(0);
        expect(slowPool.isReserved(5554)).toBe(false);

        // Child exits during initial getScreenshot() -> start() rejects
        const fastPool = new AndroidPortPool(
            async () => true,
            async () => 9601,
        );
        const fake = createFakeEmulator();
        const driver2 = createAndroidDriver({
            avdName: "PixelTest",
            portPool: fastPool,
            resolveBinary: (name) => `/fake/${name}`,
            discoveryDirs: ["/fake/running"],
            pollIntervalMs: 10,
            run: async (cmd) => {
                if (cmd.includes("-list-avds"))
                    return { exitCode: 0, stdout: "PixelTest\n", stderr: "" };
                if (cmd.includes("get-state"))
                    return { exitCode: 0, stdout: "device\n", stderr: "" };
                return { exitCode: 0, stdout: "", stderr: "" };
            },
            spawnEmulator: () => {
                setTimeout(() => fake.pushOut("Advertising in: /fake/running/pid_7777.ini\n"), 5);
                return fake.proc;
            },
            readTextFile: async () => "grpc.port=9601\ngrpc.token=tok\n",
            createGrpcClient: () => ({
                async getStatus() {
                    return { version: "36.5", booted: true, lcdWidth: 1080, lcdHeight: 2400 };
                },
                async getScreenshot() {
                    fake.exitWith(1);
                    await Bun.sleep(10);
                    throw new Error("stream aborted");
                },
                streamScreenshot: () => () => {},
                async sendMouse() {},
                async sendKey() {},
                async setRotation() {},
                async shutdownVm() {},
                close() {},
            }),
        });

        const exitErr = await expectReject(driver2.start());
        expect(exitErr).toBeInstanceOf(Error);
        expect((exitErr as Error).message).toContain("exited during initial capture");
        expect(fastPool.isReserved(5554)).toBe(false);
    });

    test("discovers advertised ini path when split across stdout chunks", async () => {
        const portPool = new AndroidPortPool(
            async () => true,
            async () => 9602,
        );
        const { proc, pushOut, exitWith } = createFakeEmulator();
        let receivedToken = "";

        const driver = createAndroidDriver({
            avdName: "PixelTest",
            portPool,
            resolveBinary: (name) => `/fake/${name}`,
            discoveryDirs: [],
            pollIntervalMs: 10,
            run: async (cmd) => {
                if (cmd.includes("-list-avds"))
                    return { exitCode: 0, stdout: "PixelTest\n", stderr: "" };
                if (cmd.includes("get-state"))
                    return { exitCode: 0, stdout: "device\n", stderr: "" };
                return { exitCode: 0, stdout: "", stderr: "" };
            },
            spawnEmulator: () => {
                setTimeout(() => pushOut("Advertising in: /fake/split/"), 5);
                setTimeout(() => pushOut("pid_7777_info.ini\n"), 15);
                return proc;
            },
            readTextFile: async (path) => {
                if (path === "/fake/split/pid_7777_info.ini") {
                    return "grpc.port=9602\ngrpc.token=split-tok\n";
                }
                throw new Error("ENOENT");
            },
            createGrpcClient: (_port, token) => {
                receivedToken = token;
                return {
                    async getStatus() {
                        return { version: "36.5", booted: true, lcdWidth: 1080, lcdHeight: 2400 };
                    },
                    async getScreenshot() {
                        return { width: 432, height: 960, rotation: 0, png: new Uint8Array([1]) };
                    },
                    streamScreenshot: () => () => {},
                    async sendMouse() {},
                    async sendKey() {},
                    async setRotation() {},
                    async shutdownVm() {
                        exitWith(0);
                    },
                    close() {},
                };
            },
        });

        await driver.start();
        expect(receivedToken).toBe("split-tok");
        await driver.shutdown();
    });
});
