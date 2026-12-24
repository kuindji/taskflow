import { beforeEach, describe, expect, it } from "bun:test";
import type { ProcessLaunch } from "../../src/services/darwin-process-table";
import type { ProcessRow } from "../../src/services/process-stopper";
import { createServerScanner } from "../../src/services/server-scanner";
import { expectRejects } from "../expect-rejects";

const BACKEND = 10;
const AGENT = 20;
const SHELL = 30;
const SERVER = 31;

interface FakeProcess {
    ppid: number;
    pgid: number;
    command: string[];
    startedSec?: number;
}

let now: number;
let processes: Map<number, FakeProcess>;
let listening: Map<number, number[]>;
let folders: Map<number, string>;
let tableReads: number;
let portReads: number;
let folderReads: number[][];
let portsError: Error | null;
let foldersError: Error | null;

/** A chat's background command: a shell that starts a server. */
function startServer(shell = SHELL, server = SERVER, port = 8086) {
    processes.set(shell, { ppid: AGENT, pgid: shell, command: ["/bin/zsh", "-c", "vite"] });
    processes.set(server, { ppid: shell, pgid: shell, command: ["vite"] });
    listening.set(server, [port]);
}

function scanner(platform = "darwin") {
    return createServerScanner({
        table: () => {
            tableReads += 1;
            return [...processes].map(
                ([pid, { ppid, pgid, startedSec = 1000 + pid }]): ProcessRow => ({
                    pid,
                    ppid,
                    pgid,
                    startedSec,
                }),
            );
        },
        launch: (pid): ProcessLaunch | null => {
            const found = processes.get(pid);
            return found
                ? {
                      argv: found.command,
                      env: pid === BACKEND ? ["A=b"] : ["TASKFLOW_SESSION_ID=s1"],
                  }
                : null;
        },
        ports: async (pids) => {
            portReads += 1;
            if (portsError) throw portsError;
            return new Map([...listening].filter(([pid]) => pids.includes(pid)));
        },
        workingDirs: async (pids) => {
            folderReads.push(pids);
            if (foldersError) throw foldersError;
            return new Map([...folders].filter(([pid]) => pids.includes(pid)));
        },
        now: () => now,
        platform,
        backendPid: BACKEND,
    });
}

beforeEach(() => {
    now = 0;
    processes = new Map([
        [BACKEND, { ppid: 1, pgid: BACKEND, command: ["taskflow-backend"] }],
        [AGENT, { ppid: BACKEND, pgid: AGENT, command: ["claude"] }],
    ]);
    listening = new Map();
    folders = new Map([[SERVER, "/work/app"]]);
    tableReads = 0;
    portReads = 0;
    folderReads = [];
    portsError = null;
    foldersError = null;
});

describe("createServerScanner", () => {
    it("lists a port and counts its command once both have stayed for 15 seconds", async () => {
        startServer();
        const { scan } = scanner();
        expect(await scan()).toEqual({
            servers: [],
            serverCommands: new Map(),
            settlesInMs: 15_000,
        });
        now = 14_999;
        expect(await scan()).toEqual({ servers: [], serverCommands: new Map(), settlesInMs: 1 });
        now = 15_000;
        const found = await scan();
        expect(found.servers).toMatchObject([
            { pid: SERVER, startedSec: 1000 + SERVER, ports: [8086], cwd: "/work/app" },
        ]);
        expect(found.serverCommands).toEqual(new Map([["s1", [SERVER]]]));
        expect(found.settlesInMs).toBeNull();
    });

    it("starts again when the port was gone for one scan", async () => {
        startServer();
        const { scan } = scanner();
        await scan();
        now = 10_000;
        listening.clear();
        expect((await scan()).settlesInMs).toBeNull();
        now = 15_000;
        listening.set(SERVER, [8086]);
        expect(await scan()).toMatchObject({ servers: [], settlesInMs: 15_000 });
    });

    it("starts again when the pid belongs to another process", async () => {
        startServer();
        const { scan } = scanner();
        await scan();
        now = 15_000;
        expect((await scan()).servers).toHaveLength(1);
        processes.set(SERVER, { ppid: SHELL, pgid: SHELL, command: ["vite"], startedSec: 5000 });
        now = 16_000;
        expect(await scan()).toMatchObject({ servers: [], settlesInMs: 15_000 });
    });

    it("adds a second port after its own 15 seconds", async () => {
        startServer();
        const { scan } = scanner();
        await scan();
        now = 15_000;
        listening.set(SERVER, [8086, 9000]);
        expect(await scan()).toMatchObject({ servers: [{ ports: [8086] }], settlesInMs: 15_000 });
        now = 29_999;
        expect((await scan()).servers[0].ports).toEqual([8086]);
        now = 30_000;
        expect((await scan()).servers[0].ports).toEqual([8086, 9000]);
    });

    it("keeps a port listed when the process above starts and stops listening", async () => {
        startServer();
        processes.set(32, { ppid: SERVER, pgid: SHELL, command: ["next-server"] });
        listening = new Map([[32, [3000]]]);
        const { scan } = scanner();
        await scan();
        now = 15_000;
        expect((await scan()).servers).toMatchObject([{ pid: 32, ports: [3000] }]);
        now = 20_000;
        listening.set(SERVER, [9229]);
        expect(await scan()).toMatchObject({
            servers: [{ pid: 32, ports: [3000] }],
            settlesInMs: 15_000,
        });
        now = 35_000;
        expect((await scan()).servers).toMatchObject([{ pid: SERVER, ports: [3000, 9229] }]);
        now = 36_000;
        listening.delete(SERVER);
        expect((await scan()).servers).toMatchObject([{ pid: 32, ports: [3000] }]);
    });

    it("counts a command only after 15 seconds without other work in it", async () => {
        startServer();
        const { scan } = scanner();
        await scan();
        now = 10_000;
        processes.set(32, { ppid: SHELL, pgid: SHELL, command: ["playwright", "test"] });
        expect((await scan()).serverCommands).toEqual(new Map());
        processes.delete(32);
        now = 15_000;
        // The port has settled; the command begins again.
        const settled = await scan();
        expect(settled.servers).toHaveLength(1);
        expect(settled.serverCommands).toEqual(new Map());
        expect(settled.settlesInMs).toBe(15_000);
        now = 30_000;
        expect((await scan()).serverCommands).toEqual(new Map([["s1", [SERVER]]]));
        now = 30_001;
        processes.set(32, { ppid: SHELL, pgid: SHELL, command: ["playwright", "test"] });
        const working = await scan();
        expect(working.serverCommands).toEqual(new Map());
        expect(working.servers).toHaveLength(1);
    });

    it("gives one pid for each of a chat's server commands", async () => {
        startServer();
        startServer(40, 41, 9000);
        const { scan } = scanner();
        await scan();
        now = 15_000;
        expect((await scan()).serverCommands).toEqual(new Map([["s1", [SERVER, 41]]]));
    });

    it("doesn't ask for ports when nothing could hold one", async () => {
        expect(await scanner().scan()).toEqual({
            servers: [],
            serverCommands: new Map(),
            settlesInMs: null,
        });
        expect(portReads).toBe(0);
    });

    it("finds nothing outside macOS and doesn't look", async () => {
        startServer();
        expect(await scanner("linux").scan()).toEqual({
            servers: [],
            serverCommands: new Map(),
            settlesInMs: null,
        });
        expect(tableReads).toBe(0);
    });

    it("asks for a server's folder once", async () => {
        startServer();
        const { scan } = scanner();
        for (const time of [0, 15_000, 25_000, 35_000]) {
            now = time;
            await scan();
        }
        expect(folderReads).toEqual([[SERVER]]);
    });

    it("lists a server without a folder when it can't be read, and asks again", async () => {
        startServer();
        const { scan } = scanner();
        await scan();
        now = 15_000;
        foldersError = new Error("lsof failed");
        const [server] = (await scan()).servers;
        expect(server.pid).toBe(SERVER);
        expect(server.cwd).toBeUndefined();
        foldersError = null;
        expect((await scan()).servers[0].cwd).toBe("/work/app");
    });

    it("fails when the ports can't be read, and keeps the times", async () => {
        startServer();
        const { scan } = scanner();
        await scan();
        now = 10_000;
        portsError = new Error("Could not read listening ports");
        await expectRejects(scan(), "Could not read listening ports");
        portsError = null;
        now = 15_000;
        const found = await scan();
        expect(found.servers).toHaveLength(1);
        expect(found.serverCommands).toEqual(new Map([["s1", [SERVER]]]));
    });
});
