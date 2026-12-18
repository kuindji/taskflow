import { describe, expect, test } from "bun:test";
import {
    matchIosDevice,
    parseSimctlDevicesJson,
} from "../../../src/services/sim/ios-devices";
import {
    createIosDriver,
    TfsmStreamParser,
    type SpawnedIosHelper,
} from "../../../src/services/sim/ios-driver";
import { SimTabConflictError, SimTabInputError } from "../../../src/services/sim/types";

function makeTfsmPacket(kind: number, width: number, height: number, payload: Uint8Array): Uint8Array {
    const out = new Uint8Array(17 + payload.byteLength);
    out.set([0x54, 0x46, 0x53, 0x4d], 0);
    out[4] = kind;
    const dv = new DataView(out.buffer);
    dv.setUint32(5, width, false);
    dv.setUint32(9, height, false);
    dv.setUint32(13, payload.byteLength, false);
    out.set(payload, 17);
    return out;
}

describe("TfsmStreamParser", () => {
    test("reassembles split and merged TFSM packets", () => {
        const p1 = makeTfsmPacket(1, 0, 0, new TextEncoder().encode('{"type":"ready","width":440,"height":960}'));
        const p2 = makeTfsmPacket(0, 440, 960, new Uint8Array([0xff, 0xd8, 0xff, 0xd9]));
        const combined = new Uint8Array(p1.byteLength + p2.byteLength);
        combined.set(p1, 0);
        combined.set(p2, p1.byteLength);

        const parser = new TfsmStreamParser();
        expect(parser.push(combined.subarray(0, 7))).toEqual([]);
        const out = parser.push(combined.subarray(7));
        expect(out).toHaveLength(2);
        expect(out[0].kind).toBe(1);
        expect(out[1].kind).toBe(0);
        expect(out[1].width).toBe(440);
        expect(out[1].height).toBe(960);
        expect(Array.from(out[1].payload)).toEqual([0xff, 0xd8, 0xff, 0xd9]);
    });

    test("rejects bad magic and oversized payloads", () => {
        const parser = new TfsmStreamParser();
        expect(() => parser.push(new Uint8Array(20))).toThrow("Invalid TFSM stream magic");

        const oversized = new Uint8Array(17);
        oversized.set([0x54, 0x46, 0x53, 0x4d], 0);
        new DataView(oversized.buffer).setUint32(13, 20 * 1024 * 1024, false);
        const parser2 = new TfsmStreamParser();
        expect(() => parser2.push(oversized)).toThrow("exceeds limit");
    });
});

describe("iOS device parsing & resolution", () => {
    const sample = JSON.stringify({
        devices: {
            "com.apple.CoreSimulator.SimRuntime.iOS-18-2": [
                { udid: "U-1", name: "iPhone 16", state: "Shutdown", isAvailable: true },
                { udid: "U-2", name: "Unavailable", state: "Shutdown", isAvailable: false },
            ],
            "com.apple.CoreSimulator.SimRuntime.iOS-27-0": [
                { udid: "U-3", name: "iPhone 16", state: "Booted", isAvailable: true },
                { udid: "U-4", name: "iPad Pro", state: "Shutdown", isAvailable: true },
            ],
        },
    });

    test("filters unavailable devices, resolves by UDID or unique name, rejects ambiguous names", () => {
        const devices = parseSimctlDevicesJson(sample);
        expect(devices).toHaveLength(3);
        expect(matchIosDevice(devices, "u-3").id).toBe("U-3");
        expect(matchIosDevice(devices, "ipad pro").id).toBe("U-4");
        expect(() => matchIosDevice(devices, "iPhone 16")).toThrow(SimTabInputError);
    });
});

describe("createIosDriver ownership & lifecycle", () => {
    function makeSimList(state: "Booted" | "Shutdown") {
        return JSON.stringify({
            devices: {
                "com.apple.CoreSimulator.SimRuntime.iOS-27-0": [
                    { udid: "UDID-A", name: "Test iPhone", state, isAvailable: true },
                ],
            },
        });
    }

    async function expectReject(promise: Promise<unknown>): Promise<unknown> {
        try {
            await promise;
        } catch (error) {
            return error;
        }
        throw new Error("Expected promise to reject");
    }

    test("rejects already-booted simulator without shutting it down", async () => {
        const calls: string[][] = [];
        let released = false;
        const driver = createIosDriver({
            udid: "UDID-A",
            instanceId: "main",
            tabId: "t1",
            platform: "darwin",
            resolveHelper: () => "/fake/taskflow-sim-ios",
            acquireLock: async () => ({
                release: async () => {
                    released = true;
                },
            }),
            run: async (cmd) => {
                calls.push(cmd);
                return { exitCode: 0, stdout: makeSimList("Booted"), stderr: "" };
            },
        });

        expect(await expectReject(driver.start())).toBeInstanceOf(SimTabConflictError);
        expect(released).toBe(true);
        expect(calls.some((c) => c.includes("shutdown"))).toBe(false);
    });

    test("does not shut down simulator when boot races with an external boot", async () => {
        const calls: string[][] = [];
        const driver = createIosDriver({
            udid: "UDID-A",
            instanceId: "main",
            tabId: "t2",
            platform: "darwin",
            resolveHelper: () => "/fake/taskflow-sim-ios",
            acquireLock: async () => ({ release: async () => {} }),
            run: async (cmd) => {
                calls.push(cmd);
                if (cmd.includes("list")) {
                    return { exitCode: 0, stdout: makeSimList("Shutdown"), stderr: "" };
                }
                if (cmd.includes("boot")) {
                    return {
                        exitCode: 149,
                        stdout: "",
                        stderr: "Unable to boot device in current state: Booted",
                    };
                }
                return { exitCode: 0, stdout: "", stderr: "" };
            },
        });

        expect(await expectReject(driver.start())).toBeInstanceOf(SimTabConflictError);
        expect(calls.some((c) => c.includes("shutdown"))).toBe(false);
    });

    test("streams frames, forwards input, notifies closed on helper exit, and shuts down owned boot once", async () => {
        const calls: string[][] = [];
        const writtenLines: string[] = [];
        let lockReleased = false;
        let pushStdout!: (chunk: Uint8Array) => void;
        let finishExit!: (code: number) => void;

        const fakeHelper: SpawnedIosHelper = {
            pid: 5555,
            stdout: new ReadableStream<Uint8Array>({
                start(controller) {
                    pushStdout = (chunk) => controller.enqueue(chunk);
                },
            }),
            stderr: new ReadableStream<Uint8Array>({ start() {} }),
            writeStdin(line) {
                writtenLines.push(line);
            },
            closeStdin() {
                finishExit(0);
            },
            kill() {
                finishExit(0);
            },
            exited: new Promise<number>((resolve) => {
                finishExit = resolve;
            }),
        };

        const driver = createIosDriver({
            udid: "UDID-A",
            instanceId: "main",
            tabId: "t3",
            platform: "darwin",
            resolveHelper: () => "/fake/taskflow-sim-ios",
            acquireLock: async () => ({
                release: async () => {
                    lockReleased = true;
                },
            }),
            run: async (cmd) => {
                calls.push(cmd);
                if (cmd.includes("list")) {
                    return { exitCode: 0, stdout: makeSimList("Shutdown"), stderr: "" };
                }
                return { exitCode: 0, stdout: "", stderr: "" };
            },
            spawnHelper: () => fakeHelper,
        });

        const frames: number[] = [];
        driver.onFrame((f) => frames.push(f.data.byteLength));

        const startPromise = driver.start();
        await Bun.sleep(10);
        pushStdout(
            makeTfsmPacket(1, 0, 0, new TextEncoder().encode('{"type":"ready","width":440,"height":960}')),
        );
        pushStdout(makeTfsmPacket(0, 440, 960, new Uint8Array([1, 2, 3])));

        const info = await startPromise;
        expect(info).toEqual({ deviceId: "UDID-A", width: 440, height: 960, rotation: 0 });
        expect(frames).toEqual([3]);

        await driver.sendInput({ type: "key", action: "down", code: "KeyA", key: "a" });
        await driver.sendInput({ type: "button", button: "home" });
        expect(writtenLines.map((l) => JSON.parse(l) as Record<string, unknown>)).toEqual([
            { type: "key", action: "down", usage: 0x04 },
            { type: "button", button: "home" },
        ]);

        await Promise.all([driver.shutdown(), driver.shutdown()]);
        expect(calls.filter((c) => c.includes("shutdown"))).toHaveLength(1);
        expect(lockReleased).toBe(true);
    });

    test("closing while simctl boot is in flight waits for boot, shuts down owned boot, and releases lock only after shutdown", async () => {
        const events: string[] = [];
        let releaseBoot!: () => void;
        const bootGate = new Promise<void>((resolve) => {
            releaseBoot = resolve;
        });

        const driver = createIosDriver({
            udid: "UDID-A",
            instanceId: "main",
            tabId: "t-mid-boot",
            platform: "darwin",
            resolveHelper: () => "/fake/taskflow-sim-ios",
            acquireLock: async () => ({
                release: async () => {
                    events.push("lock-released");
                },
            }),
            run: async (cmd) => {
                if (cmd.includes("list")) {
                    return { exitCode: 0, stdout: makeSimList("Shutdown"), stderr: "" };
                }
                if (cmd.includes("boot")) {
                    events.push("boot-started");
                    await bootGate;
                    events.push("boot-finished");
                    return { exitCode: 0, stdout: "", stderr: "" };
                }
                if (cmd.includes("shutdown")) {
                    events.push("simctl-shutdown");
                    return { exitCode: 0, stdout: "", stderr: "" };
                }
                return { exitCode: 0, stdout: "", stderr: "" };
            },
        });

        const startPromise = driver.start();
        await Bun.sleep(10);
        expect(events).toEqual(["boot-started"]);

        // Request shutdown while simctl boot is still pending
        const shutdownPromise = driver.shutdown();
        await Bun.sleep(10);
        // Lock MUST still be held while boot is pending
        expect(events).toEqual(["boot-started"]);

        releaseBoot();
        const cancelErr = await expectReject(startPromise);
        expect(cancelErr).toBeInstanceOf(Error);
        expect((cancelErr as Error).message).toContain("cancelled");
        await shutdownPromise;

        expect(events).toEqual([
            "boot-started",
            "boot-finished",
            "simctl-shutdown",
            "lock-released",
        ]);
    });
});
