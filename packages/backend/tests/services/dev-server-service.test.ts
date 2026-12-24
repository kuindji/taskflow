import { afterEach, beforeEach, describe, expect, it, jest } from "bun:test";
import { homedir } from "os";
import { join } from "path";
import { MSG } from "@taskflow/shared";
import type {
    DevServer,
    DevServerListResponse,
    Project,
    SessionOwnerRef,
    Task,
    WsEvent,
} from "@taskflow/shared";
import {
    createDevServerService,
    createServerOwnerLookup,
    type DevServerService,
} from "../../src/services/dev-server-service";
import type { StopOutcome } from "../../src/services/process-stopper";
import type { ServerScan } from "../../src/services/server-scanner";
import { expectRejects } from "../expect-rejects";

type ScannedServer = ServerScan["servers"][number];
type ServerOwner = Awaited<ReturnType<ReturnType<typeof createServerOwnerLookup>>>;

const STARTED_SEC = 1_798_000_000;
const STARTED_AT = new Date(STARTED_SEC * 1000).toISOString();

function scanned(pid: number, changes: Partial<ScannedServer> = {}): ScannedServer {
    return {
        pid,
        startedSec: STARTED_SEC,
        argv: ["node", "/work/app/node_modules/.bin/vite", "--port", "8086"],
        mark: { sessionId: "s1" },
        ports: [8086],
        stop: { pid: pid - 1, startedSec: STARTED_SEC - 5 },
        cwd: "/work/app/packages/ui",
        ...changes,
    };
}

function found(
    servers: ScannedServer[],
    serverCommands: Record<string, number[]> = {},
    settlesInMs: number | null = null,
): ServerScan {
    return { servers, serverCommands: new Map(Object.entries(serverCommands)), settlesInMs };
}

/** Lets everything that waits only for promises go on. */
async function flush(): Promise<void> {
    for (let i = 0; i < 50; i += 1) await Promise.resolve();
}

describe("DevServerService", () => {
    let scan: () => Promise<ServerScan>;
    let scans: number;
    let resolveOwner: () => Promise<ServerOwner>;
    let needed: boolean;
    let events: WsEvent[];
    let changes: number;
    let outcome: StopOutcome;
    let stopCalls: Array<{ pid: number; startedAt: string }>;
    let beforeStopEnds: () => Promise<void>;
    let dead: Set<number>;
    let service: DevServerService;
    const warn = console.warn;

    beforeEach(() => {
        jest.useFakeTimers();
        console.warn = () => {};
        scan = async () => found([]);
        scans = 0;
        resolveOwner = async () => ({ projectId: "p1", taskId: "t1", roots: ["/work/app"] });
        needed = true;
        events = [];
        changes = 0;
        outcome = { status: "stopped" };
        stopCalls = [];
        beforeStopEnds = async () => {};
        dead = new Set();
        service = createDevServerService({
            scanner: {
                scan: () => {
                    scans += 1;
                    return scan();
                },
            },
            resolveOwner: () => resolveOwner(),
            isNeeded: () => needed,
            broadcast: (event) => events.push(event),
            onChange: () => {
                changes += 1;
            },
            stopProcess: async (pid, startedAt) => {
                stopCalls.push({ pid, startedAt });
                await beforeStopEnds();
                return outcome;
            },
            pidExists: (pid) => !dead.has(pid),
        });
    });

    afterEach(() => {
        service.dispose();
        jest.useRealTimers();
        console.warn = warn;
    });

    const pids = (servers: DevServer[]) => servers.map(({ pid }) => pid);

    /** The pids in each broadcast list, in broadcast order. */
    function broadcastPids(): number[][] {
        return events.map((event) => {
            expect(event.type).toBe(MSG.DEV_SERVER_LIST);
            return pids((event.payload as DevServerListResponse).devServers);
        });
    }

    async function advance(ms: number): Promise<void> {
        jest.advanceTimersByTime(ms);
        await flush();
    }

    describe("the list", () => {
        it("describes a found server", async () => {
            scan = async () => found([scanned(51, { ports: [8086, 9000] })]);
            expect(await service.list()).toEqual([
                {
                    id: `51-${STARTED_SEC}`,
                    pid: 51,
                    ports: [8086, 9000],
                    command: "vite",
                    folder: "packages/ui",
                    startedAt: STARTED_AT,
                    sessionId: "s1",
                    projectId: "p1",
                    taskId: "t1",
                },
            ]);
        });

        it("gives a server of the master workspace no project, and a folder below home", async () => {
            resolveOwner = async () => ({ roots: [] });
            scan = async () => found([scanned(51, { cwd: join(homedir(), "site") })]);
            const [server] = await service.list();
            expect(server.folder).toBe("~/site");
            expect(server).not.toHaveProperty("projectId");
            expect(server).not.toHaveProperty("taskId");
        });

        it("has no folder when the scan has none", async () => {
            scan = async () => found([scanned(51, { cwd: undefined })]);
            expect((await service.list())[0]).not.toHaveProperty("folder");
        });

        it("leaves out a server without an owner", async () => {
            resolveOwner = async () => null;
            scan = async () => found([scanned(51)]);
            expect(await service.list()).toEqual([]);
            expect(events).toEqual([]);
        });

        it("goes out only when it changed", async () => {
            scan = async () => found([scanned(51), scanned(61)]);
            await service.list();
            scan = async () => found([scanned(61), scanned(51)]);
            await service.list();
            expect(broadcastPids()).toEqual([[51, 61]]);
            scan = async () => found([scanned(61)]);
            await service.list();
            expect(broadcastPids()).toEqual([[51, 61], [61]]);
            expect(changes).toBe(0);
        });

        it("stays when a scan fails", async () => {
            scan = async () => found([scanned(51)], { s1: [51] });
            await service.list();
            scan = async () => {
                throw new Error("Could not read listening ports");
            };
            expect(pids(await service.list())).toEqual([51]);
            expect(service.countServerCommands("s1")).toBe(1);
            expect(broadcastPids()).toEqual([[51]]);
            expect(changes).toBe(1);
            await advance(10_000);
            expect(scans).toBe(3);
        });

        it("stays when an owner can't be looked up, while the commands are taken over", async () => {
            scan = async () => found([scanned(51)]);
            await service.list();
            scan = async () => found([scanned(61)], { s1: [61] });
            resolveOwner = async () => {
                throw new Error("torn file");
            };
            expect(pids(await service.list())).toEqual([51]);
            expect(service.countServerCommands("s1")).toBe(1);
        });

        it("takes one scan for two questions at once", async () => {
            const result = Promise.withResolvers<ServerScan>();
            scan = () => result.promise;
            const lists = Promise.all([service.list(), service.list()]);
            result.resolve(found([scanned(51)]));
            expect((await lists).map(pids)).toEqual([[51], [51]]);
            expect(scans).toBe(1);
        });
    });

    describe("the timer", () => {
        it("scans every 10 seconds", async () => {
            await advance(9_999);
            expect(scans).toBe(0);
            await advance(1);
            expect(scans).toBe(1);
            await advance(10_000);
            expect(scans).toBe(2);
        });

        it("scans sooner when something is about to settle", async () => {
            scan = async () => found([], {}, scans === 1 ? 4_000.5 : null);
            await service.list();
            await advance(4_000);
            expect(scans).toBe(1);
            await advance(1);
            expect(scans).toBe(2);
            await advance(9_999);
            expect(scans).toBe(2);
            await advance(1);
            expect(scans).toBe(3);
        });

        it("doesn't put a scan off for something that settles later", async () => {
            scan = async () => found([], {}, 15_000);
            await service.list();
            await advance(10_000);
            expect(scans).toBe(2);
        });

        it("rests while nobody needs it, and goes on afterwards", async () => {
            needed = false;
            await advance(10_000);
            await advance(10_000);
            expect(scans).toBe(0);
            needed = true;
            await advance(10_000);
            expect(scans).toBe(1);
        });

        it("ends with the service, also during a scan", async () => {
            const result = Promise.withResolvers<ServerScan>();
            scan = () => result.promise;
            await advance(10_000);
            expect(scans).toBe(1);
            service.dispose();
            result.resolve(found([scanned(51)], { s1: [51] }));
            await flush();
            await advance(60_000);
            expect(scans).toBe(1);
            expect(events).toEqual([]);
            expect(changes).toBe(0);
        });
    });

    describe("server commands", () => {
        it("tells of a change of the commands only", async () => {
            scan = async () => found([scanned(51)], { s1: [51] });
            await service.list();
            expect(changes).toBe(1);
            scan = async () => found([scanned(51), scanned(61)], { s1: [51] });
            await service.list();
            expect(changes).toBe(1);
            scan = async () => found([scanned(51), scanned(61)]);
            await service.list();
            expect(changes).toBe(2);
            expect(service.countServerCommands("s1")).toBe(0);
        });

        it("counts those whose server still runs", async () => {
            scan = async () => found([], { s1: [51, 61], s2: [71] });
            await service.list();
            expect(service.countServerCommands("s1")).toBe(2);
            expect(service.countServerCommands("s3")).toBe(0);
            dead.add(51);
            expect(service.countServerCommands("s1")).toBe(1);
            expect(await service.listServerCommandPids(new Set(["s1"]))).toEqual(
                new Map([["s1", [61]]]),
            );
            dead.add(61);
            expect(await service.listServerCommandPids(new Set(["s1"]))).toEqual(new Map());
        });

        it("come from a scan that begins after the question, shared by those who ask meanwhile", async () => {
            const first = Promise.withResolvers<ServerScan>();
            scan = () => first.promise;
            const list = service.list();
            const answers = [
                service.listServerCommandPids(new Set(["s1"])),
                service.listServerCommandPids(new Set(["s1", "s2"])),
            ];
            await flush();
            expect(scans).toBe(1);
            scan = async () => found([], { s1: [61], s2: [71] });
            first.resolve(found([], { s1: [51] }));
            await list;
            expect(await Promise.all(answers)).toEqual([
                new Map([["s1", [61]]]),
                new Map([
                    ["s1", [61]],
                    ["s2", [71]],
                ]),
            ]);
            expect(scans).toBe(2);
        });

        it("don't wait for the owners", async () => {
            const stuck = Promise.withResolvers<ServerOwner>();
            resolveOwner = () => stuck.promise;
            scan = async () => found([scanned(51)], { s1: [51] });
            expect(await service.listServerCommandPids(new Set(["s1"]))).toEqual(
                new Map([["s1", [51]]]),
            );
            stuck.resolve(null);
        });

        it("are none when the scan fails", async () => {
            scan = async () => found([], { s1: [51] });
            await service.list();
            scan = async () => {
                throw new Error("Could not read listening ports");
            };
            expect(await service.listServerCommandPids(new Set(["s1"]))).toEqual(new Map());
            expect(service.countServerCommands("s1")).toBe(1);
        });

        it("are none after half a second, the wait for a running scan included", async () => {
            scan = async () => found([], { s1: [51] });
            await service.list();
            scan = () => new Promise(() => {});
            void service.list();
            let answer: Map<string, number[]> | undefined;
            void service.listServerCommandPids(new Set(["s1"])).then((map) => {
                answer = map;
            });
            await advance(499);
            expect(answer).toBeUndefined();
            await advance(1);
            expect(answer).toEqual(new Map());
            expect(service.countServerCommands("s1")).toBe(1);
        });
    });

    describe("stop", () => {
        const id = `51-${STARTED_SEC}`;

        beforeEach(async () => {
            scan = async () => found([scanned(51), scanned(61)]);
            await service.list();
            events.length = 0;
        });

        it("ends the launcher and takes the server off the list", async () => {
            expect(await service.stop(id)).toEqual({ ok: true });
            expect(stopCalls).toEqual([
                { pid: 50, startedAt: new Date((STARTED_SEC - 5) * 1000).toISOString() },
            ]);
            expect(broadcastPids()).toEqual([[61]]);
        });

        it.each([{ status: "gone" }, { status: "reused" }] as const)(
            "takes a server off that is $status",
            async (result) => {
                outcome = result;
                expect(await service.stop(id)).toEqual({ ok: true });
                expect(broadcastPids()).toEqual([[61]]);
            },
        );

        it("keeps the server and gives the error when it fails", async () => {
            outcome = { status: "failed", error: "Could not stop pid 50" };
            expect(await service.stop(id)).toEqual({ ok: false, error: "Could not stop pid 50" });
            expect(events).toEqual([]);
            expect(pids(await service.list())).toEqual([51, 61]);
        });

        it("has nothing to do for an unknown server", async () => {
            expect(await service.stop("99-1")).toEqual({ ok: true });
            expect(stopCalls).toEqual([]);
            expect(events).toEqual([]);
        });

        it("isn't undone by a scan that began before", async () => {
            const result = Promise.withResolvers<ServerScan>();
            scan = () => result.promise;
            const list = service.list();
            await service.stop(id);
            result.resolve(found([scanned(51), scanned(61)]));
            expect(pids(await list)).toEqual([61]);
            expect(broadcastPids()).toEqual([[61]]);
            scan = async () => found([scanned(51), scanned(61)]);
            expect(pids(await service.list())).toEqual([51, 61]);
        });

        it("isn't undone by a scan that began while it ran", async () => {
            const result = Promise.withResolvers<ServerScan>();
            let list: Promise<DevServer[]> | undefined;
            beforeStopEnds = async () => {
                scan = () => result.promise;
                list = service.list();
                await flush();
            };
            await service.stop(id);
            result.resolve(found([scanned(51), scanned(61)]));
            expect(pids((await list) ?? [])).toEqual([61]);
        });
    });
});

describe("createServerOwnerLookup", () => {
    let live: Map<string, SessionOwnerRef>;
    let closed: Map<string, SessionOwnerRef>;
    let tasks: Record<string, { projectId: string; worktree?: string; parentId?: string }>;
    let lookUp: ReturnType<typeof createServerOwnerLookup>;

    beforeEach(() => {
        live = new Map();
        closed = new Map();
        tasks = {
            t1: { projectId: "p1" },
            t2: { projectId: "p1", worktree: "/work/tree" },
        };
        lookUp = createServerOwnerLookup({
            getSessionOwner: async (sessionId) => live.get(sessionId) ?? null,
            getClosedChatOwner: (sessionId) => closed.get(sessionId) ?? null,
            getTask: async (id) => {
                const task = tasks[id];
                if (!task) return null;
                const worktree = { enabled: Boolean(task.worktree), path: task.worktree ?? null };
                return { id, projectId: task.projectId, worktree } as Task;
            },
            getProject: async (id) => (id === "p1" ? ({ id, path: "/work/app" } as Project) : null),
        });
    });

    const inTask = { projectId: "p1", taskId: "t1", roots: ["/work/app"] };
    const inProject = { projectId: "p1", roots: ["/work/app"] };

    it("goes by the current owner of a live session", async () => {
        live.set("s1", { taskId: "t2", projectId: "p1" });
        expect(await lookUp({ sessionId: "s1", taskId: "t1", projectId: "p1" })).toEqual({
            projectId: "p1",
            taskId: "t2",
            roots: ["/work/tree", "/work/app"],
        });
        live.set("s1", { projectId: "p1" });
        expect(await lookUp({ sessionId: "s1", taskId: "t1" })).toEqual(inProject);
        live.set("s1", { master: true });
        expect(await lookUp({ sessionId: "s1", taskId: "t1" })).toEqual({ roots: [] });
    });

    it("goes by the process's own marks once the session has ended", async () => {
        expect(await lookUp({ sessionId: "s1", taskId: "t1", projectId: "p1" })).toEqual(inTask);
        expect(await lookUp({ sessionId: "s1", projectId: "p1" })).toEqual(inProject);
        expect(await lookUp({ sessionId: "s1", taskId: "gone", projectId: "p1" })).toEqual(
            inProject,
        );
    });

    it("doesn't know the tasks and projects of another Taskflow", async () => {
        expect(await lookUp({ sessionId: "s1", taskId: "x", projectId: "y" })).toBeNull();
        expect(await lookUp({ sessionId: "s1" })).toBeNull();
    });

    it("finds a closed chat of the master workspace", async () => {
        closed.set("s1", { master: true });
        expect(await lookUp({ sessionId: "s1" })).toEqual({ roots: [] });
    });

    it("remembers a closed terminal of the master workspace", async () => {
        live.set("s1", { master: true });
        await lookUp({ sessionId: "s1" });
        live.clear();
        expect(await lookUp({ sessionId: "s1" })).toEqual({ roots: [] });
    });

    it("remembers where a master session was moved to", async () => {
        live.set("s1", { taskId: "t1", projectId: "p1" });
        await lookUp({ sessionId: "s1" });
        live.clear();
        expect(await lookUp({ sessionId: "s1" })).toEqual(inTask);
    });

    it("goes by the process's marks when a live session's task can't be read", async () => {
        live.set("s1", { taskId: "torn" });
        expect(await lookUp({ sessionId: "s1", taskId: "torn", projectId: "p1" })).toEqual(
            inProject,
        );
    });

    it("doesn't remember an owner that couldn't be read", async () => {
        live.set("s1", { taskId: "t1", projectId: "p1" });
        await lookUp({ sessionId: "s1" });
        live.set("s1", { taskId: "torn" });
        expect(await lookUp({ sessionId: "s1" })).toEqual(inTask);
        live.clear();
        expect(await lookUp({ sessionId: "s1" })).toEqual(inTask);
    });

    it("doesn't hide a failure", async () => {
        const failing = createServerOwnerLookup({
            getSessionOwner: async () => null,
            getClosedChatOwner: () => null,
            getTask: async () => {
                throw new Error("torn file");
            },
            getProject: async () => null,
        });
        await expectRejects(failing({ sessionId: "s1", taskId: "t1" }), "torn file");
    });
});
