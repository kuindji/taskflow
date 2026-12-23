import { afterEach, describe, expect, test } from "bun:test";
import {
    MSG,
    type AgentAvailability,
    type AgentType,
    type ProviderUpdatesResponse,
    type WsEvent,
} from "@taskflow/shared";
import { DataDirGate } from "../../data-dir-gate";
import { createProviderChecker } from "../provider-checker";
import { createProviderUpdateService } from "../provider-update-service";
import type { UpdateLock, UpdateLockRecord } from "../update-lock";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

type RunCommand = Parameters<typeof createProviderUpdateService>[0]["runCommand"];

const services: { dispose(): void }[] = [];

afterEach(() => {
    for (const service of services.splice(0)) service.dispose();
});

/** Lets everything that waits on nothing but promises finish. */
async function settle(): Promise<void> {
    for (let turn = 0; turn < 5; turn++) await Bun.sleep(0);
}

/** A machine with its CLIs, its one lock, and an installer that does what `install` says. */
function setup(installed: Partial<Record<AgentType, string>>) {
    const machine = {
        installed: new Map(Object.entries(installed)) as Map<AgentType, string>,
        latest: new Map<AgentType, string>([
            ["kimi", "2.10.2"],
            ["claude", "2.1.355"],
            ["codex", "0.180.0"],
        ]),
        blocked: new Set<AgentType>(),
        sessions: {} as Partial<Record<AgentType, number>>,
        holder: null as UpdateLockRecord | null,
        clock: 1_000_000,
        beforeAcquire: (): Promise<unknown> => Promise.resolve(),
        beforeHolder: (): Promise<unknown> => Promise.resolve(),
        beforeDetect: (_type: AgentType): Promise<unknown> => Promise.resolve(),
        onSetInstaller: () => {},
        install: (
            type: AgentType,
        ): { exitCode: number | null; output: string } | Promise<never> => {
            machine.installed.set(type, machine.latest.get(type) ?? "");
            return { exitCode: 0, output: "" };
        },
    };
    const calls = {
        detected: [] as AgentType[],
        ran: [] as string[][],
        logFiles: [] as string[],
        released: 0,
        installers: [] as number[],
    };
    const broadcasts: WsEvent[] = [];
    const gate = new DataDirGate();
    let tick = () => {};
    let ticking = false;
    let ids = 0;

    const lock: UpdateLock = {
        async holder() {
            await machine.beforeHolder();
            return machine.holder;
        },
        async acquire(type) {
            await machine.beforeAcquire();
            if (machine.holder) return null;
            const id = `own-${ids++}`;
            machine.holder = foreign(id, type);
            return {
                setInstaller(pid) {
                    calls.installers.push(pid);
                    machine.onSetInstaller();
                    return Promise.resolve();
                },
                release() {
                    calls.released++;
                    if (machine.holder?.id === id) machine.holder = null;
                    return Promise.resolve();
                },
            };
        },
    };
    const runCommand: RunCommand = async (command, { logFile, beforeRun }) => {
        if (!(await beforeRun(77))) return null;
        calls.ran.push(command.argv);
        calls.logFiles.push(logFile);
        return machine.install(command.argv[0] as AgentType);
    };
    const agents: AgentAvailability[] = (["claude", "codex", "kimi"] as const).map((type) => ({
        type,
        available: machine.installed.has(type),
        path: machine.installed.has(type) ? `/bin/${type}` : "",
        version: machine.installed.get(type) ?? "",
    }));
    const service = createProviderUpdateService({
        agents,
        createChecker: (hooks) =>
            createProviderChecker({
                agents,
                async detectAgent(type) {
                    calls.detected.push(type);
                    const version = machine.installed.get(type);
                    await machine.beforeDetect(type);
                    return version === undefined
                        ? { type, available: false, path: "", version: "" }
                        : { type, available: true, path: `/bin/${type}`, version };
                },
                resolvePlan: ({ type }) =>
                    Promise.resolve({
                        command: machine.blocked.has(type)
                            ? "Update it in a terminal"
                            : { argv: [type, "update"] },
                        latestSource: type,
                        nodePath: null,
                        lookupLatest: () =>
                            Promise.resolve({ version: machine.latest.get(type) ?? "1.0.0" }),
                    }),
                nodeVersion: () => Promise.resolve(null),
                now: () => machine.clock,
                ...hooks,
            }),
        lock,
        runCommand,
        logsDir: "/logs",
        countLiveSessions: () => ({ ...machine.sessions }),
        tryRun: (work, label) => gate.tryRun(work, label),
        broadcast: (event) => broadcasts.push(event),
        now: () => machine.clock,
        every(run) {
            tick = run;
            ticking = true;
            return () => {
                ticking = false;
            };
        },
    });
    services.push(service);

    return {
        service,
        machine,
        calls,
        gate,
        broadcasts,
        isTicking: () => ticking,
        /** One tick, `ms` later. */
        async tick(ms = 2000) {
            machine.clock += ms;
            tick();
            await settle();
        },
        /** Started, with its first check done. */
        async startChecked() {
            service.start();
            await settle();
            machine.clock += 10_000;
            tick();
            await settle();
        },
        async row(type: AgentType) {
            const { providers } = await service.list();
            return providers.find((provider) => provider.type === type);
        },
        lists: () =>
            broadcasts
                .filter(({ type }) => type === MSG.PROVIDER_UPDATES_LIST)
                .map(({ payload }) => (payload as ProviderUpdatesResponse).providers),
    };
}

function foreign(id: string, type: AgentType): UpdateLockRecord {
    return { id, type, backend: { pid: 99, startedSec: null }, installer: null };
}

const update = (type: AgentType, confirmedSessions = 0) => ({ type, confirmedSessions });

describe("checking", () => {
    test("starts after 10 seconds, then runs every 6 hours", async () => {
        const { service, calls, tick } = setup({ kimi: "0.29.2" });
        service.start();
        await tick(9_000);
        expect(calls.detected).toEqual([]);
        await tick(1_000);
        expect(calls.detected).toHaveLength(3);
        await tick(5 * HOUR);
        expect(calls.detected).toHaveLength(3);
        await tick(HOUR);
        expect(calls.detected).toHaveLength(6);
    });

    test("broadcasts the list when it changed, and only then", async () => {
        const { startChecked, tick, lists } = setup({ kimi: "0.29.2" });
        await startChecked();
        expect(lists().at(-1)).toEqual([
            {
                type: "kimi",
                installed: "0.29.2",
                latest: "2.10.2",
                availability: "available",
                liveSessions: 0,
            },
        ]);
        const sent = lists().length;
        await tick();
        expect(lists()).toHaveLength(sent);
    });

    test("is repeated for an opened list only when over 10 minutes old", async () => {
        const { service, machine, calls, startChecked, lists } = setup({ kimi: "0.29.2" });
        await startChecked();
        machine.clock += 10 * MINUTE;
        await service.list({ recheck: true });
        await settle();
        expect(calls.detected).toHaveLength(3);
        machine.clock += 1;
        await service.list();
        await settle();
        expect(calls.detected).toHaveLength(3);
        machine.installed.set("kimi", "2.10.2");
        const { providers } = await service.list({ recheck: true });
        expect(providers[0]).toMatchObject({ installed: "0.29.2" });
        await settle();
        expect(lists().at(-1)).toMatchObject([{ installed: "2.10.2", availability: "current" }]);
    });

    test("tells every client when the installed agents changed", async () => {
        const { machine, broadcasts, startChecked } = setup({ kimi: "0.29.2" });
        machine.installed.set("kimi", "1.0.0");
        await startChecked();
        const event = broadcasts.find(({ type }) => type === MSG.AGENTS_LIST);
        expect(event?.payload).toMatchObject({
            agents: [{ type: "claude" }, { type: "codex" }, { type: "kimi", version: "1.0.0" }],
        });
    });

    test("tells its listeners the versions it read", async () => {
        const { service, startChecked } = setup({ kimi: "0.29.2" });
        const heard: unknown[] = [];
        const stop = service.onChecked((versions) => heard.push(versions));
        await startChecked();
        expect(heard).toEqual([{ kimi: "0.29.2" }]);
        stop();
        await service.update(update("kimi"));
        await settle();
        expect(heard).toHaveLength(1);
    });

    test("stops with the service", async () => {
        const { service, startChecked, isTicking } = setup({});
        await startChecked();
        expect(isTicking()).toBe(true);
        service.dispose();
        expect(isTicking()).toBe(false);
    });
});

describe("an update", () => {
    test("that raises the version succeeds", async () => {
        const { service, calls, startChecked, row, lists } = setup({ kimi: "0.29.2" });
        await startChecked();
        expect(await service.update(update("kimi"))).toEqual({ ok: true });
        await settle();
        expect(await row("kimi")).toMatchObject({
            installed: "2.10.2",
            availability: "current",
            run: { state: "updated", version: "2.10.2" },
        });
        expect(calls.ran).toEqual([["kimi", "update"]]);
        expect(calls.logFiles).toEqual(["/logs/kimi.log"]);
        expect(calls.installers).toEqual([77]);
        expect(calls.released).toBe(1);
        const states = lists().map((providers) => providers[0]?.run?.state);
        expect(states.filter((state, index) => index === 0 || state !== states[index - 1])).toEqual(
            [undefined, "waiting", "updating", "updated"],
        );
    });

    test.each([
        [0, "", "Still on 0.29.2."],
        [0, "Run it by hand", "Still on 0.29.2. Run it by hand"],
        [1, "No space left", "No space left"],
        [1, "", "The update command failed with no output."],
        [null, "spawn failed", "spawn failed"],
    ])("that changes nothing, code %p and output %p, fails", async (exitCode, output, message) => {
        const { service, machine, calls, startChecked, row } = setup({ kimi: "0.29.2" });
        machine.install = () => ({ exitCode, output });
        await startChecked();
        await service.update(update("kimi"));
        await settle();
        expect(await row("kimi")).toMatchObject({
            availability: "available",
            run: { state: "failed", message },
        });
        expect(calls.released).toBe(1);
    });

    test("that raises the version succeeds whatever its exit code", async () => {
        const { service, machine, startChecked, row } = setup({ kimi: "0.29.2" });
        machine.install = () => {
            machine.installed.set("kimi", "1.0.0");
            return { exitCode: 1, output: "warning" };
        };
        await startChecked();
        await service.update(update("kimi"));
        await settle();
        expect((await row("kimi"))?.run).toEqual({ state: "updated", version: "1.0.0" });
    });

    test("that leaves no CLI behind keeps its failed row", async () => {
        const { service, machine, startChecked, row, tick } = setup({ kimi: "0.29.2" });
        machine.install = () => {
            machine.installed.delete("kimi");
            return { exitCode: 0, output: "Removed" };
        };
        await startChecked();
        await service.update(update("kimi"));
        await settle();
        expect(await row("kimi")).toEqual({
            type: "kimi",
            installed: "0.29.2",
            latest: "2.10.2",
            availability: "unknown",
            liveSessions: 0,
            run: {
                state: "failed",
                message: "Could not read the version after updating. Removed",
            },
        });
        expect(await service.update(update("kimi"))).toEqual({
            ok: false,
            reason: "not-available",
        });
        await tick(10 * MINUTE);
        expect(await row("kimi")).toBeUndefined();
    });

    test("does not start when the version can't be read any more", async () => {
        const { service, machine, calls, startChecked, row } = setup({ kimi: "0.29.2" });
        await startChecked();
        machine.installed.set("kimi", "");
        await service.update(update("kimi"));
        await settle();
        expect((await row("kimi"))?.run).toEqual({
            state: "failed",
            message: "Could not read the installed version.",
        });
        expect(calls.ran).toEqual([]);
        expect(calls.released).toBe(1);
    });

    test("whose runner throws releases the lock", async () => {
        const { service, machine, calls, startChecked, row } = setup({ kimi: "0.29.2" });
        machine.install = () => Promise.reject(new Error("no log file"));
        await startChecked();
        await service.update(update("kimi"));
        await settle();
        expect((await row("kimi"))?.run).toEqual({ state: "failed", message: "no log file" });
        expect(calls.released).toBe(1);
        expect(machine.holder).toBeNull();
    });

    test("is refused unless one is available and none is under way", async () => {
        const { service, machine, startChecked } = setup({ kimi: "0.29.2", codex: "0.180.0" });
        machine.blocked.add("kimi");
        const refused = { ok: false, reason: "not-available" } as const;
        await startChecked();
        for (const type of ["kimi", "codex", "claude"] as const) {
            expect(await service.update(update(type))).toEqual(refused);
        }
    });

    test("is refused once the backend is shutting down", async () => {
        const { service, calls, startChecked } = setup({ kimi: "0.29.2" });
        await startChecked();
        service.dispose();
        expect(await service.update(update("kimi"))).toEqual({
            ok: false,
            reason: "not-available",
        });
        await settle();
        expect(calls.ran).toEqual([]);
    });

    test("does not start once the backend is shutting down", async () => {
        const { service, machine, calls, startChecked } = setup({ kimi: "0.29.2" });
        await startChecked();
        // After the probe and the last session count, right before the installer may go.
        machine.onSetInstaller = () => service.dispose();
        await service.update(update("kimi"));
        await settle();
        expect(calls.installers).toEqual([77]);
        expect(calls.ran).toEqual([]);
    });

    test("is refused while the same one is waiting or updating", async () => {
        const { service, machine, calls, startChecked } = setup({ kimi: "0.29.2" });
        const installing = Promise.withResolvers<never>();
        machine.install = () => installing.promise;
        await startChecked();
        const refused = { ok: false, reason: "not-available" } as const;
        await service.update(update("kimi"));
        expect(await service.update(update("kimi"))).toEqual(refused);
        await settle();
        expect(await service.update(update("kimi"))).toEqual(refused);
        expect(calls.ran).toHaveLength(1);
        installing.reject(new Error("over"));
        await settle();
        machine.install = () => ({ exitCode: 1, output: "" });
        expect(await service.update(update("kimi"))).toEqual({ ok: true });
    });

    test("waits for the one before it", async () => {
        const { service, machine, calls, startChecked, row } = setup({
            kimi: "0.29.2",
            claude: "2.1.350",
        });
        const installing = Promise.withResolvers<never>();
        const install = machine.install;
        machine.install = () => installing.promise;
        await startChecked();
        await service.update(update("kimi"));
        await service.update(update("claude"));
        await settle();
        expect(calls.ran).toEqual([["kimi", "update"]]);
        expect((await row("claude"))?.run).toEqual({ state: "waiting" });
        machine.install = install;
        installing.reject(new Error("over"));
        await settle();
        expect(calls.ran).toEqual([
            ["kimi", "update"],
            ["claude", "update"],
        ]);
        expect((await row("claude"))?.run).toMatchObject({ state: "updated" });
        expect(calls.released).toBe(2);
    });

    test("shows its result for 10 minutes", async () => {
        const { service, startChecked, row, tick } = setup({ kimi: "0.29.2" });
        await startChecked();
        await service.update(update("kimi"));
        await settle();
        await tick(10 * MINUTE - 1);
        expect((await row("kimi"))?.run).toMatchObject({ state: "updated" });
        await tick(1);
        expect((await row("kimi"))?.run).toBeUndefined();
    });

    // The check reads the lock at its own pace, so the update starts at every point of it.
    test.each([0, 1, 2, 3, 4, 5, 6, 7, 8])(
        "is not taken for another backend's by a check %p turns ahead",
        async (turns) => {
            const { service, machine, startChecked, row } = setup({ kimi: "0.29.2" });
            await startChecked();
            machine.clock += HOUR;
            void service.list({ recheck: true });
            for (let turn = 0; turn < turns; turn++) await Promise.resolve();
            await service.update(update("kimi"));
            await settle();
            expect((await row("kimi"))?.run).toMatchObject({ state: "updated" });
        },
    );

    test("is not checked while it runs", async () => {
        const { service, machine, calls, startChecked, tick } = setup({
            kimi: "0.29.2",
            codex: "0.180.0",
        });
        const installing = Promise.withResolvers<never>();
        machine.install = () => installing.promise;
        await startChecked();
        await service.update(update("kimi"));
        await settle();
        calls.detected.length = 0;
        await tick(6 * HOUR);
        expect([...calls.detected].sort()).toEqual(["claude", "codex"]);
        service.reportVersion("kimi", "9.9.9");
        await settle();
        expect(calls.detected).toHaveLength(2);
        installing.reject(new Error("over"));
        await settle();
    });
});

describe("a restart of the backend", () => {
    test("waits for an update that runs", async () => {
        const { service, machine, gate, startChecked } = setup({ claude: "2.1.0" });
        await startChecked();
        const installed = Promise.withResolvers<never>();
        machine.install = () => installed.promise;
        await service.update(update("claude"));
        await settle();
        expect(gate.oldestInFlight()?.label).toBe("Updating Claude");
        installed.reject(new Error("stopped"));
        await settle();
        expect(gate.oldestInFlight()).toBeNull();
    });

    test("lets no update begin, and a cancelled one lets it go on", async () => {
        const { service, calls, gate, startChecked, tick, row } = setup({ claude: "2.1.0" });
        await startChecked();
        await gate.close(0);
        await service.update(update("claude"));
        await tick();
        expect(calls.ran).toEqual([]);
        expect((await row("claude"))?.run).toEqual({ state: "waiting" });
        gate.open();
        await tick();
        expect(calls.ran).toEqual([["claude", "update"]]);
        expect((await row("claude"))?.run).toMatchObject({ state: "updated" });
    });
});

describe("live sessions", () => {
    test("more than were confirmed refuse the update", async () => {
        const { service, machine, calls, startChecked } = setup({ kimi: "0.29.2" });
        machine.sessions = { kimi: 2 };
        await startChecked();
        expect(await service.update(update("kimi", 1))).toEqual({
            ok: false,
            reason: "sessions-changed",
            liveSessions: 2,
        });
        await settle();
        expect(calls.ran).toEqual([]);
    });

    test("fewer than were confirmed let it run", async () => {
        const { service, machine, calls, startChecked } = setup({ kimi: "0.29.2" });
        machine.sessions = { kimi: 1 };
        await startChecked();
        expect(await service.update(update("kimi", 2))).toEqual({ ok: true });
        await settle();
        expect(calls.ran).toHaveLength(1);
    });

    test("that start while the update waits ask again", async () => {
        const { service, machine, calls, startChecked, row, tick } = setup({ kimi: "0.29.2" });
        await startChecked();
        machine.holder = foreign("other", "claude");
        await service.update(update("kimi"));
        await tick();
        expect((await row("kimi"))?.run).toEqual({ state: "waiting" });
        machine.sessions = { kimi: 1 };
        machine.holder = null;
        await tick();
        expect(await row("kimi")).toMatchObject({ liveSessions: 1, run: { state: "confirm" } });
        expect(calls.installers).toEqual([]);
        expect(calls.released).toBe(1);
        expect(await service.update(update("kimi", 1))).toEqual({ ok: true });
    });

    test("that start at the last moment ask again", async () => {
        const { service, machine, calls, startChecked, row } = setup({ kimi: "0.29.2" });
        machine.onSetInstaller = () => {
            machine.sessions = { kimi: 1 };
        };
        await startChecked();
        await service.update(update("kimi"));
        await settle();
        expect((await row("kimi"))?.run).toEqual({ state: "confirm" });
        expect(calls.ran).toEqual([]);
        expect(calls.released).toBe(1);
    });

    test("are broadcast when their number changes", async () => {
        const { machine, startChecked, tick, lists } = setup({ kimi: "0.29.2" });
        await startChecked();
        machine.sessions = { kimi: 1 };
        await tick();
        expect(lists().at(-1)).toMatchObject([{ liveSessions: 1 }]);
        machine.sessions = {};
        await tick();
        expect(lists().at(-1)).toMatchObject([{ liveSessions: 0 }]);
    });
});

describe("another backend's update", () => {
    test("shows at once after a start, also for a CLI that is not detected", async () => {
        const { service, machine, calls, row, lists } = setup({});
        machine.holder = foreign("other", "kimi");
        service.start();
        await settle();
        const expected = {
            type: "kimi",
            installed: "",
            latest: null,
            availability: "unknown",
            liveSessions: 0,
            run: { state: "updating" },
        } as const;
        expect(await row("kimi")).toEqual(expected);
        expect(lists()).toEqual([[expected]]);
        expect(calls.ran).toEqual([]);
        expect(calls.detected).toEqual([]);
    });

    test("shows on the next tick, and its result once it is over", async () => {
        const { machine, calls, startChecked, row, tick, lists } = setup({ kimi: "0.29.2" });
        await startChecked();
        machine.holder = foreign("other", "kimi");
        await tick();
        expect((await row("kimi"))?.run).toEqual({ state: "updating" });
        calls.detected.length = 0;
        machine.installed.set("kimi", "2.10.2");
        machine.holder = null;
        await tick();
        expect(calls.detected).toEqual(["kimi"]);
        const updated = await row("kimi");
        expect(updated).toMatchObject({ installed: "2.10.2", availability: "current" });
        expect(updated?.run).toBeUndefined();
        // Never idle with the old version in between.
        expect(lists().slice(-2)).toMatchObject([
            [{ run: { state: "updating" } }],
            [{ installed: "2.10.2" }],
        ]);
    });

    test("followed by one of another agent refreshes the first", async () => {
        const { machine, calls, startChecked, row, tick } = setup({
            kimi: "0.29.2",
            claude: "2.1.350",
        });
        await startChecked();
        machine.holder = foreign("one", "kimi");
        await tick();
        calls.detected.length = 0;
        machine.installed.set("kimi", "2.10.2");
        machine.holder = foreign("two", "claude");
        await tick();
        expect(calls.detected).toEqual(["kimi"]);
        expect(await row("kimi")).toMatchObject({ installed: "2.10.2" });
        expect((await row("kimi"))?.run).toBeUndefined();
        expect((await row("claude"))?.run).toEqual({ state: "updating" });
    });

    test("followed by one of the same agent keeps showing", async () => {
        const { machine, calls, startChecked, row, tick } = setup({ kimi: "0.29.2" });
        await startChecked();
        machine.holder = foreign("one", "kimi");
        await tick();
        calls.detected.length = 0;
        machine.holder = foreign("two", "kimi");
        await tick();
        expect(calls.detected).toEqual([]);
        expect((await row("kimi"))?.run).toEqual({ state: "updating" });
    });

    test("keeps showing until the last of several is detected", async () => {
        const { machine, startChecked, row, tick } = setup({ kimi: "0.29.2" });
        await startChecked();
        const detecting: ReturnType<typeof Promise.withResolvers<null>>[] = [];
        machine.beforeDetect = () => {
            const gate = Promise.withResolvers<null>();
            detecting.push(gate);
            return gate.promise;
        };
        for (const id of ["one", "two"]) {
            machine.holder = foreign(id, "kimi");
            await tick();
            machine.holder = null;
            await tick();
        }
        detecting[0]?.resolve(null);
        await settle();
        expect((await row("kimi"))?.run).toEqual({ state: "updating" });
        detecting[1]?.resolve(null);
        await settle();
        expect((await row("kimi"))?.run).toBeUndefined();
    });

    test("of the same agent makes a waiting one unnecessary", async () => {
        const { service, machine, calls, startChecked, row, tick } = setup({ kimi: "0.29.2" });
        await startChecked();
        machine.holder = foreign("other", "kimi");
        expect(await service.update(update("kimi"))).toEqual({ ok: true });
        await tick();
        machine.installed.set("kimi", "2.10.2");
        machine.holder = null;
        await tick();
        expect(calls.ran).toEqual([]);
        expect(calls.released).toBe(1);
        const updated = await row("kimi");
        expect(updated).toMatchObject({ installed: "2.10.2" });
        expect(updated?.run).toBeUndefined();
    });

    test("that is seen refuses one of the same agent, and drops an older result", async () => {
        const { service, machine, startChecked, row, tick } = setup({ kimi: "0.29.2" });
        machine.install = () => ({ exitCode: 1, output: "failed" });
        await startChecked();
        await service.update(update("kimi"));
        await settle();
        machine.holder = foreign("other", "kimi");
        await tick();
        expect(await service.update(update("kimi"))).toEqual({
            ok: false,
            reason: "not-available",
        });
        machine.holder = null;
        await tick();
        expect((await row("kimi"))?.run).toBeUndefined();
    });

    test("that ended before a tick saw it gone does not outlive our own", async () => {
        const { service, machine, startChecked, row, tick } = setup({
            kimi: "0.29.2",
            claude: "2.1.350",
        });
        await startChecked();
        machine.holder = foreign("other", "kimi");
        await tick();
        machine.holder = null;
        const installing = Promise.withResolvers<never>();
        machine.install = () => installing.promise;
        await service.update(update("claude"));
        await settle();
        expect((await row("claude"))?.run).toEqual({ state: "updating" });
        expect((await row("kimi"))?.run).toBeUndefined();
        await tick();
        expect((await row("kimi"))?.run).toBeUndefined();
        installing.reject(new Error("over"));
        await settle();
    });
});

describe("a check while another backend updates", () => {
    test("waits for the tick to see that update", async () => {
        const { machine, calls, startChecked, row, tick, broadcasts } = setup({ kimi: "0.29.2" });
        await startChecked();
        broadcasts.length = calls.detected.length = 0;
        const reading = Promise.withResolvers<null>();
        machine.beforeHolder = () => reading.promise;
        machine.holder = foreign("other", "kimi");
        machine.installed.delete("kimi");
        await tick(6 * HOUR);
        expect(calls.detected).toEqual([]);
        reading.resolve(null);
        await settle();
        expect([...calls.detected].sort()).toEqual(["claude", "codex"]);
        expect(await row("kimi")).toMatchObject({
            installed: "0.29.2",
            run: { state: "updating" },
        });
        expect(broadcasts.some(({ type }) => type === MSG.AGENTS_LIST)).toBe(false);
    });

    test("drops what it found when that update began meanwhile", async () => {
        const { machine, startChecked, row, tick, broadcasts } = setup({ kimi: "0.29.2" });
        await startChecked();
        broadcasts.length = 0;
        const detecting = Promise.withResolvers<null>();
        machine.beforeDetect = () => detecting.promise;
        machine.installed.delete("kimi");
        await tick(6 * HOUR);
        machine.holder = foreign("other", "kimi");
        detecting.resolve(null);
        await settle();
        expect(await row("kimi")).toMatchObject({ installed: "0.29.2" });
        expect(broadcasts.some(({ type }) => type === MSG.AGENTS_LIST)).toBe(false);
    });

    test("after an earlier one drops what it found too", async () => {
        const { machine, startChecked, row, tick, broadcasts } = setup({ kimi: "0.29.2" });
        await startChecked();
        machine.holder = foreign("one", "kimi");
        await tick();
        broadcasts.length = 0;
        const detecting = Promise.withResolvers<null>();
        machine.beforeDetect = () => detecting.promise;
        machine.installed.delete("kimi");
        machine.holder = null;
        await tick();
        machine.holder = foreign("two", "kimi");
        detecting.resolve(null);
        await settle();
        expect(await row("kimi")).toMatchObject({
            installed: "0.29.2",
            run: { state: "updating" },
        });
        expect(broadcasts.some(({ type }) => type === MSG.AGENTS_LIST)).toBe(false);
        machine.installed.set("kimi", "2.10.2");
        machine.holder = null;
        await tick();
        expect(await row("kimi")).toMatchObject({ installed: "2.10.2" });
    });

    test("waits while this backend tries to take the lock", async () => {
        const { service, machine, calls, startChecked, row, broadcasts } = setup({
            kimi: "0.29.2",
            claude: "2.1.350",
        });
        await startChecked();
        broadcasts.length = calls.detected.length = 0;
        const acquiring = Promise.withResolvers<null>();
        machine.beforeAcquire = () => acquiring.promise;
        machine.holder = foreign("other", "kimi");
        machine.installed.delete("kimi");
        await service.update(update("claude"));
        machine.clock += HOUR;
        await service.list({ recheck: true });
        await settle();
        acquiring.resolve(null);
        await settle();
        expect(calls.detected).not.toContain("kimi");
        expect(await row("kimi")).toMatchObject({
            installed: "0.29.2",
            run: { state: "updating" },
        });
        expect((await row("claude"))?.run).toEqual({ state: "waiting" });
        expect(broadcasts.some(({ type }) => type === MSG.AGENTS_LIST)).toBe(false);
    });

    test("waits for it for an opened list too, whose answer does not", async () => {
        const { service, machine, calls, startChecked } = setup({ kimi: "0.29.2" });
        await startChecked();
        calls.detected.length = 0;
        const reading = Promise.withResolvers<null>();
        machine.beforeHolder = () => reading.promise;
        machine.holder = foreign("other", "kimi");
        machine.clock += HOUR;
        expect((await service.list({ recheck: true })).providers).toHaveLength(1);
        await settle();
        expect(calls.detected).toEqual([]);
        reading.resolve(null);
        await settle();
        expect([...calls.detected].sort()).toEqual(["claude", "codex"]);
    });
});

describe("a version a session reports", () => {
    test("is checked when it is a new one", async () => {
        const { service, machine, calls, startChecked, row } = setup({ kimi: "0.29.2" });
        await startChecked();
        calls.detected.length = 0;
        service.reportVersion("kimi", "0.29.2");
        await settle();
        expect(calls.detected).toEqual([]);
        machine.installed.set("kimi", "1.0.0");
        service.reportVersion("kimi", "1.0.0");
        service.reportVersion("kimi", "1.0.0");
        await settle();
        expect(calls.detected).toEqual(["kimi"]);
        expect(await row("kimi")).toMatchObject({ installed: "1.0.0" });
    });
});
