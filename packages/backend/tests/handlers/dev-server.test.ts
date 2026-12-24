import { afterEach, beforeEach, expect, it } from "bun:test";
import {
    MSG,
    type DevServerListResponse,
    type DevServerStopResult,
    type WsEvent,
} from "@taskflow/shared";
import { TestRouter } from "../test-router";
import { expectRejects } from "../expect-rejects";
import {
    createDevServerService,
    type DevServerService,
} from "../../src/services/dev-server-service";
import type { StopProcess } from "../../src/services/process-stopper";
import { registerDevServerHandlers } from "../../src/handlers/dev-server";

const STARTED_SEC = 1_798_000_000;

let running: number[];
let router: TestRouter;
let service: DevServerService;
let events: WsEvent[];
let outcome: Awaited<ReturnType<StopProcess>>;
let stopCalls: Array<{ pid: number; startedAt: string }>;

beforeEach(() => {
    running = [];
    events = [];
    stopCalls = [];
    outcome = { status: "stopped" };
    service = createDevServerService({
        scanner: {
            scan: async () => ({
                servers: running.map((pid) => ({
                    pid,
                    startedSec: STARTED_SEC,
                    argv: ["vite"],
                    mark: { sessionId: `s${pid}` },
                    ports: [5173],
                    stop: { pid, startedSec: STARTED_SEC },
                })),
                serverCommands: new Map(),
                settlesInMs: null,
            }),
        },
        resolveOwner: async () => ({ projectId: "p1", roots: [] }),
        isNeeded: () => false,
        broadcast: (event) => {
            events.push(event);
        },
        stopProcess: async (pid, startedAt) => {
            stopCalls.push({ pid, startedAt });
            return outcome;
        },
    });
    router = new TestRouter();
    registerDevServerHandlers({ router, devServerService: service });
});

afterEach(() => service.dispose());

const list = async () =>
    ((await router.handle(MSG.DEV_SERVER_LIST, {})) as DevServerListResponse).devServers;

it("lists every server on the backend, whatever its owner", async () => {
    running = [3001, 3002];
    expect((await list()).map((server) => server.pid)).toEqual([3001, 3002]);
});

it("stops a server and drops it from the list", async () => {
    running = [3003];
    const [server] = await list();
    events.length = 0;

    const result = (await router.handle(MSG.DEV_SERVER_STOP, {
        id: server.id,
    })) as DevServerStopResult;

    expect(result).toEqual({ ok: true });
    expect(stopCalls).toEqual([{ pid: 3003, startedAt: server.startedAt }]);
    expect(events).toEqual([{ type: MSG.DEV_SERVER_LIST, payload: { devServers: [] } }]);
});

it("keeps the server and returns the error when the stop fails", async () => {
    running = [3004];
    const servers = await list();
    outcome = { status: "failed", error: "Could not stop pid 3004: operation not permitted" };

    const result = (await router.handle(MSG.DEV_SERVER_STOP, {
        id: servers[0].id,
    })) as DevServerStopResult;

    expect(result).toEqual({
        ok: false,
        error: "Could not stop pid 3004: operation not permitted",
    });
    expect(await list()).toEqual(servers);
});

it("rejects a stop without a string id", async () => {
    await expectRejects(router.handle(MSG.DEV_SERVER_STOP, {}), /Field 'id' is required/);
    await expectRejects(router.handle(MSG.DEV_SERVER_STOP, { id: 7 }), /Field 'id' is required/);
    await expectRejects(router.handle(MSG.DEV_SERVER_STOP, null), /Field 'id' is required/);
    expect(stopCalls).toEqual([]);
});
