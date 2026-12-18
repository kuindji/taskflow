import { describe, expect, test } from "bun:test";
import { MSG, SIM_FRAME_FORMAT_JPEG, type SimDeviceInfo, type SimTabState, type WsEvent } from "@taskflow/shared";
import { createSimTabService } from "../../../src/services/sim/sim-tab-service";
import {
    SimTabConflictError,
    SimTabInputError,
    SimUnavailableError,
    type SimDriverHandle,
    type SimFrame,
    type SimShutdownOptions,
    type SimStartResult,
    type SimStateUpdate,
} from "../../../src/services/sim/types";

interface ControllableDriver {
    handle: SimDriverHandle;
    resolveStart(res: SimStartResult): void;
    rejectStart(err: Error): void;
    resolveShutdown(): void;
    emitFrame(frame: SimFrame): void;
    emitState(state: SimTabState, info?: SimStateUpdate): void;
    shutdownCalls: SimShutdownOptions[];
    startCalled: boolean;
}

function makeControllableDriver(opts?: { autoStart?: SimStartResult; autoShutdown?: boolean }): ControllableDriver {
    const frameListeners = new Set<(frame: SimFrame) => void>();
    const stateListeners = new Set<(state: SimTabState, info?: SimStateUpdate) => void>();
    let resolveStart!: (res: SimStartResult) => void;
    let rejectStart!: (err: Error) => void;
    let resolveShutdown!: () => void;
    const startPromise = new Promise<SimStartResult>((res, rej) => {
        resolveStart = res;
        rejectStart = rej;
    });
    const shutdownPromise = new Promise<void>((res) => {
        resolveShutdown = res;
    });
    if (opts?.autoStart) resolveStart(opts.autoStart);
    if (opts?.autoShutdown) resolveShutdown();

    const ctrl: ControllableDriver = {
        shutdownCalls: [],
        startCalled: false,
        resolveStart,
        rejectStart,
        resolveShutdown,
        emitFrame(frame) {
            for (const cb of frameListeners) cb(frame);
        },
        emitState(state, info) {
            for (const cb of stateListeners) cb(state, info);
        },
        handle: {
            onFrame(cb) {
                frameListeners.add(cb);
                return () => frameListeners.delete(cb);
            },
            onStateChange(cb) {
                stateListeners.add(cb);
                return () => stateListeners.delete(cb);
            },
            start() {
                ctrl.startCalled = true;
                return startPromise;
            },
            async sendInput() {},
            shutdown(shutdownOpts) {
                ctrl.shutdownCalls.push(shutdownOpts ?? {});
                return shutdownPromise;
            },
        },
    };
    return ctrl;
}

const IOS_DEV: SimDeviceInfo = {
    platform: "ios",
    id: "UDID-1",
    name: "iPhone 18",
    state: "shutdown",
};

async function expectReject(promise: Promise<unknown>): Promise<unknown> {
    try {
        await promise;
    } catch (error) {
        return error;
    }
    throw new Error("Expected promise to reject");
}

describe("createSimTabService lifecycle", () => {
    test("opens, broadcasts ready, rejects duplicate while open or closing, and releases reservation only after shutdown finishes", async () => {
        const events: WsEvent[] = [];
        const drivers: ControllableDriver[] = [];
        const service = createSimTabService({
            broadcast: (ev) => events.push(ev),
            isOwnerActive: async () => true,
            listDevices: async () => [IOS_DEV],
            resolveDevice: async () => IOS_DEV,
            createDriver: () => {
                const d = makeControllableDriver({
                    autoStart: { deviceId: "UDID-1", width: 440, height: 960, rotation: 0 },
                });
                drivers.push(d);
                return d.handle;
            },
            ownerPollIntervalMs: 0,
        });

        const tab = await service.open({
            scope: { kind: "task", taskId: "task-1" },
            platform: "ios",
            device: "UDID-1",
        });
        expect(tab.state).toBe("ready");
        expect(tab.deviceId).toBe("UDID-1");
        expect(events.some((e) => e.type === MSG.SIM_TABS_LIST)).toBe(true);

        // Duplicate while open -> 409 conflict
        expect(
            await expectReject(
                service.open({
                    scope: { kind: "task", taskId: "task-1" },
                    platform: "ios",
                    device: "UDID-1",
                }),
            ),
        ).toBeInstanceOf(SimTabConflictError);

        // Begin closing (shutdown still pending)
        const closePromise = service.close(tab.id);
        expect(service.get(tab.id)).toBeNull();

        // Duplicate while teardown still in flight -> still rejected!
        expect(
            await expectReject(
                service.open({
                    scope: { kind: "task", taskId: "task-1" },
                    platform: "ios",
                    device: "UDID-1",
                }),
            ),
        ).toBeInstanceOf(SimTabConflictError);

        // Finish shutdown -> reservation released -> reopen succeeds
        drivers[0].resolveShutdown();
        await closePromise;

        const tab2 = await service.open({
            scope: { kind: "task", taskId: "task-1" },
            platform: "ios",
            device: "UDID-1",
        });
        expect(tab2.id).not.toBe(tab.id);
        drivers[1].resolveShutdown();
        await service.close(tab2.id);
    });

    test("close during boot cancels cleanly and runs driver shutdown", async () => {
        const driver = makeControllableDriver({ autoShutdown: true });
        const service = createSimTabService({
            broadcast: () => {},
            isOwnerActive: async () => true,
            listDevices: async () => [IOS_DEV],
            resolveDevice: async () => IOS_DEV,
            createDriver: () => driver.handle,
            ownerPollIntervalMs: 0,
        });

        const openPromise = service.open({
            scope: { kind: "master" },
            platform: "ios",
            device: "UDID-1",
        });
        await Bun.sleep(10);
        const bootingTabs = service.list().tabs;
        expect(bootingTabs).toHaveLength(1);
        expect(bootingTabs[0].state).toBe("booting");

        const closed = await service.close(bootingTabs[0].id);
        expect(closed).toBe(true);
        expect(driver.shutdownCalls.length).toBe(1);

        driver.resolveStart({ deviceId: "UDID-1", width: 440, height: 960, rotation: 0 });
        expect(await expectReject(openPromise)).toBeInstanceOf(SimUnavailableError);
        expect(service.list().tabs).toHaveLength(0);
    });

    test("unexpected driver closed event invokes full teardown and releases reservation", async () => {
        const driver = makeControllableDriver({
            autoStart: { deviceId: "UDID-1", width: 440, height: 960, rotation: 0 },
            autoShutdown: true,
        });
        const service = createSimTabService({
            broadcast: () => {},
            isOwnerActive: async () => true,
            listDevices: async () => [IOS_DEV],
            resolveDevice: async () => IOS_DEV,
            createDriver: () => driver.handle,
            ownerPollIntervalMs: 0,
        });

        const tab = await service.open({
            scope: { kind: "master" },
            platform: "ios",
            device: "UDID-1",
        });
        driver.emitFrame({
            format: SIM_FRAME_FORMAT_JPEG,
            rotation: 0,
            geometryEpoch: 1,
            width: 440,
            height: 960,
            data: new Uint8Array([1, 2]),
        });
        expect(service.getLatestFrame(tab.id)?.data.byteLength).toBe(2);

        driver.emitState("closed");
        await Bun.sleep(10);
        expect(service.get(tab.id)).toBeNull();
        expect(driver.shutdownCalls.length).toBe(1);
    });

    test("closeAll tightens deadline on already-closing sessions, awaits them, and rejects new opens", async () => {
        const driver = makeControllableDriver({
            autoStart: { deviceId: "UDID-1", width: 440, height: 960, rotation: 0 },
        });
        const service = createSimTabService({
            broadcast: () => {},
            isOwnerActive: async () => true,
            listDevices: async () => [IOS_DEV],
            resolveDevice: async () => IOS_DEV,
            createDriver: () => driver.handle,
            ownerPollIntervalMs: 0,
            now: () => 10_000,
        });

        const tab = await service.open({
            scope: { kind: "master" },
            platform: "ios",
            device: "UDID-1",
        });

        // Start a normal close without deadline
        const closePromise = service.close(tab.id);
        expect(driver.shutdownCalls).toEqual([{}]);

        // Backend quit arrives while that close is still in flight
        let closeAllSettled = false;
        const closeAllPromise = service.closeAll().then(() => {
            closeAllSettled = true;
        });

        await Bun.sleep(10);
        // closeAll must NOT settle before the already-closing driver finishes,
        // and must pass the tightened quit deadline (10000 + 5500 = 15500) to it!
        expect(closeAllSettled).toBe(false);
        expect(driver.shutdownCalls).toEqual([{}, { deadlineMs: 15_500 }]);

        // New opens rejected immediately once closeAll started
        expect(
            await expectReject(
                service.open({ scope: { kind: "master" }, platform: "ios", device: "UDID-1" }),
            ),
        ).toBeInstanceOf(SimUnavailableError);

        driver.resolveShutdown();
        await Promise.all([closePromise, closeAllPromise]);
        expect(closeAllSettled).toBe(true);
    });

    test("cross-instance owner polling closes tab when owner is archived externally, and rejects inactive owners on open", async () => {
        let ownerActive = true;
        const driver = makeControllableDriver({
            autoStart: { deviceId: "UDID-1", width: 440, height: 960, rotation: 0 },
            autoShutdown: true,
        });
        const service = createSimTabService({
            broadcast: () => {},
            isOwnerActive: async () => ownerActive,
            listDevices: async () => [IOS_DEV],
            resolveDevice: async () => IOS_DEV,
            createDriver: () => driver.handle,
            ownerPollIntervalMs: 25,
        });

        const tab = await service.open({
            scope: { kind: "task", taskId: "t-archived" },
            platform: "ios",
            device: "UDID-1",
        });
        expect(service.get(tab.id)).not.toBeNull();

        ownerActive = false;
        await Bun.sleep(80);
        expect(service.get(tab.id)).toBeNull();
        expect(driver.shutdownCalls.length).toBe(1);

        expect(
            await expectReject(
                service.open({
                    scope: { kind: "task", taskId: "t-archived" },
                    platform: "ios",
                    device: "UDID-1",
                }),
            ),
        ).toBeInstanceOf(SimTabInputError);
    });
});
