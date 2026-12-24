import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import { mkdtemp, readdir, rm } from "fs/promises";
import { join } from "path";
import { tmpdir } from "os";
import type { SessionOwnerRef, SessionRef } from "@taskflow/shared";
import { DataDirGate } from "../../src/services/data-dir-gate";
import { createRestartCoordinator } from "../../src/services/restart-coordinator";
import type {
    RestartCoordinator,
    RestartResumerControl,
} from "../../src/services/restart-coordinator";
import { KeyedQueue } from "../../src/services/keyed-queue";
import { RestartResumeFile } from "../../src/services/restart-resume-file";
import type {
    RestartReport,
    RestartResumeEntry,
    RestartResumeList,
} from "../../src/services/restart-resume-file";
import type { SchedulerService } from "../../src/services/scheduler-service";
import type { ChatActivity } from "../../src/services/sdk/sdk-session-manager";
import { deferred } from "../deferred";
import { expectRejects } from "../expect-rejects";

const NORMAL = { force: false, withoutList: false };
const FORCE = { force: true, withoutList: false };
const owner: SessionOwnerRef = { taskId: "t1" };

/** Lets a test act at a chosen step. Like a slow write, the hook holds up what comes after it. */
class HookedFile extends RestartResumeFile {
    beforePending: ((list: RestartResumeList) => Promise<void> | void) | null = null;
    private readonly steps = new KeyedQueue();

    override writePending(list: RestartResumeList): Promise<void> {
        return this.steps.run("file", async () => {
            await this.beforePending?.(list);
            await super.writePending(list);
        });
    }

    override discardPending(): Promise<void> {
        return this.steps.run("file", () => super.discardPending());
    }

    override removeAll(): Promise<void> {
        return this.steps.run("file", () => super.removeAll());
    }

    override read(): Promise<RestartResumeList | null> {
        return this.steps.run("file", () => super.read());
    }
}

let dir: string;
let file: HookedFile;
let gate: DataDirGate;
let chats: Map<string, ChatActivity>;
let closing: Set<string>;
let startedBy: Map<string, string>;
let refs: Map<string, SessionRef>;
let runs: ReturnType<SchedulerService["listRuns"]>;
let devServers: Map<string, number[]>;
/** By session, from the scan before. */
let lastServerCounts: Map<string, number>;
/** Dev servers that exited after they were looked up. */
let exitedPids: Set<number>;
let terminals: string[];
let carried: RestartResumeEntry[];
let openReports: RestartReport[];
let pauseResult: Promise<void>;
let sendsSettled: Promise<void>;
/** Holds up the look-ups of the save. */
let lookupAfterFence: Promise<void>;
let lookupFails: boolean;
let devServersRead: Promise<void>;
let lateTurns: string[];
/** What the coordinator did, in order. */
let log: string[];
let coordinator: RestartCoordinator;

function addChat(sessionId: string, patch: Partial<ChatActivity> = {}, saved = true): void {
    chats.set(sessionId, {
        sessionId,
        state: null,
        since: null,
        turnActive: false,
        sendUnconfirmed: false,
        hasTurns: true,
        queueHeld: false,
        queued: false,
        unread: false,
        unreadSince: null,
        newerActivity: false,
        stopped: false,
        turnFailed: false,
        background: { commands: 0, other: 0 },
        ...patch,
    });
    if (!saved) return;
    refs.set(sessionId, {
        id: sessionId,
        type: "claude",
        mode: "sdk",
        label: `Chat ${sessionId}`,
        createdAt: "2026-12-22T10:00:00.000Z",
        instance: "main",
        state: "live",
    });
}

const working = (since: string | null = null): Partial<ChatActivity> => ({
    state: "working",
    turnActive: true,
    since,
});

function entry(sessionId: string, patch: Partial<RestartResumeEntry> = {}): RestartResumeEntry {
    return {
        sessionId,
        label: `Chat ${sessionId}`,
        cutOff: false,
        queueHeld: false,
        queued: false,
        unread: false,
        unreadSince: null,
        startedBySessionId: null,
        heldChats: [],
        ...patch,
    };
}

async function savedEntry(sessionId: string): Promise<RestartResumeList["entries"][number]> {
    const found = (await file.read())?.entries.find((e) => e.sessionId === sessionId);
    if (!found) throw new Error(`Not in the list: ${sessionId}`);
    return found;
}

/** An active list from an earlier restart. */
async function saveOlderList(): Promise<RestartResumeList> {
    const older = { id: "older", entries: [{ ...entry("old"), tried: false }], reports: [] };
    await file.writePending(older);
    file.activatePending();
    return older;
}

/** Everything a commit does before it wins is undone, and the wait goes on. */
async function expectUndone(sendsHeld: boolean): Promise<void> {
    const last = (prefix: string) => log.filter((line) => line.startsWith(prefix)).at(-1);
    expect(log).not.toContain("shutdown");
    expect(log).not.toContain("beginStopping");
    expect([undefined, "fence off"]).toContain(last("fence"));
    if (log.includes("pause"))
        expect(log.lastIndexOf("unpause")).toBeGreaterThan(log.lastIndexOf("pause"));
    expect(gate.isClosed).toBe(false);
    expect(last("sends")).toBe(sendsHeld ? "sends held" : "sends free");
    // Deleted once the write that was going on has ended.
    await file.read();
    expect((await readdir(dir)).filter((name) => name.endsWith(".pending"))).toEqual([]);
}

beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "restart-coordinator-"));
    file = new HookedFile(join(dir, "restart-resume-main.json"));
    gate = new DataDirGate();
    chats = new Map();
    closing = new Set();
    startedBy = new Map();
    refs = new Map();
    runs = [];
    devServers = new Map();
    lastServerCounts = new Map();
    exitedPids = new Set();
    terminals = [];
    carried = [];
    openReports = [];
    pauseResult = Promise.resolve();
    sendsSettled = Promise.resolve();
    lookupAfterFence = Promise.resolve();
    lookupFails = false;
    devServersRead = Promise.resolve();
    lateTurns = [];
    log = [];
    const resumer: RestartResumerControl = {
        pause: () => {
            log.push("pause");
            return pauseResult;
        },
        unpause: () => log.push("unpause"),
        unfinishedEntries: () => carried,
        openReports: () => openReports,
    };
    coordinator = createRestartCoordinator({
        chats: {
            listActivity: () => [...chats.values()],
            isClosing: (id) => closing.has(id),
            getStartedBy: (id) => startedBy.get(id) ?? null,
            setSendingHeld: (held) => log.push(held ? "sends held" : "sends free"),
            settleSends: () => sendsSettled,
            beginStopping: () => log.push("beginStopping"),
            turnsStartedWhileStopping: () => lateTurns,
        },
        sessions: {
            setLaunchFence: (on) => log.push(on ? "fence on" : "fence off"),
            getLiveOrStartingOwner: (id) => (chats.has(id) ? owner : null),
            getResumableChat: async (id) => {
                if (log.at(-1) === "fence on") await lookupAfterFence;
                return refs.get(id) ?? null;
            },
        },
        scheduler: {
            setHeld: (held) => log.push(held ? "schedules held" : "schedules free"),
            listRuns: () => runs,
        },
        scheduleName: async (id) => `Schedule ${id}`,
        listDevServerPids: async (ids) => {
            await devServersRead;
            if (lookupFails) throw new Error("EACCES");
            return new Map([...devServers].filter(([id]) => ids.has(id)));
        },
        countDevServers: (id) => lastServerCounts.get(id) ?? 0,
        isProcessAlive: (pid) => !exitedPids.has(pid),
        listTerminals: () => terminals,
        gate,
        resumer,
        file,
        startShutdown: () => log.push("shutdown"),
        limits: { forcedDrainMs: 300, settleMs: 200 },
    });
});

afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
});

describe("the wait", () => {
    it("holds messages and schedules until it is cancelled", async () => {
        addChat("a");
        expect(await coordinator.status()).toEqual({
            waiting: false,
            totalChats: 1,
            blockers: [],
            terminals: 0,
            devServers: 0,
        });
        expect((await coordinator.begin("w1")).waiting).toBe(true);
        await coordinator.begin("w1");
        expect(log).toEqual(["schedules held", "sends held"]);

        expect(await coordinator.cancel("w1")).toEqual({ outcome: "cancelled" });
        // Resuming goes on only after sending is free again.
        expect(log.slice(2)).toEqual(["schedules free", "sends free", "unpause"]);
        expect((await coordinator.status()).waiting).toBe(false);
    });

    it("refuses a begin or commit that arrives after its cancel", async () => {
        expect(await coordinator.cancel("w1")).toEqual({ outcome: "cancelled" });
        expect((await coordinator.begin("w1")).waiting).toBe(false);
        expect(await coordinator.commit("w1", FORCE)).toMatchObject({ outcome: "not-ready" });
        expect(log).toEqual([]);
        expect((await coordinator.begin("w2")).waiting).toBe(true);
    });

    it("goes on when an older wait is cancelled", async () => {
        await coordinator.begin("w1");
        await coordinator.begin("w2");
        await coordinator.cancel("w1");
        expect((await coordinator.status()).waiting).toBe(true);
        expect(log).toEqual(["schedules held", "sends held"]);
    });

    it("replaces an older wait, whose late commit is refused", async () => {
        addChat("a");
        await coordinator.begin("w1");
        await coordinator.begin("w2");
        const late = coordinator.commit("w1", FORCE);
        expect(await coordinator.cancel("w2")).toEqual({ outcome: "cancelled" });
        expect(await late).toMatchObject({ outcome: "not-ready" });
        expect(await coordinator.commit("w1", FORCE)).toMatchObject({ outcome: "not-ready" });
        await expectUndone(false);
    });

    it("ends the commit of the wait it replaces", async () => {
        addChat("a");
        const write = deferred();
        file.beforePending = () => write.promise;
        await coordinator.begin("w1");
        const older = coordinator.commit("w1", FORCE);
        await Bun.sleep(20);
        expect((await coordinator.begin("w2")).waiting).toBe(true);
        write.resolve();
        expect(await older).toMatchObject({ outcome: "not-ready" });
        await expectUndone(true);
        file.beforePending = null;
        expect(await coordinator.commit("w2", NORMAL)).toEqual({ outcome: "committed" });
    });

    it("can't begin while the data folder changes", async () => {
        await gate.close(1_000);
        await expectRejects(coordinator.begin("w1"), "changing its data folder");
        expect(log).toEqual([]);
        expect(await coordinator.commit("w1", FORCE)).toMatchObject({ outcome: "not-ready" });
        expect(gate.isClosed).toBe(true);
        expect(log).not.toContain("shutdown");
    });
});

describe("what blocks", () => {
    it("lists chats that need the owner first, then the oldest first", async () => {
        addChat("late", working("2026-12-22T10:05:00.000Z"));
        addChat("bg", { background: { commands: 1, other: 0 } });
        addChat("early", working("2026-12-22T10:01:00.000Z"));
        addChat("ask", {
            state: "needs-you",
            turnActive: true,
            since: "2026-12-22T10:09:00.000Z",
        });
        addChat("new", { state: "starting", hasTurns: false }, false);
        addChat("idle");
        runs = [{ scheduleId: "s1", sessionId: "run", since: "2026-12-22T10:02:00.000Z" }];
        terminals = ["shell", "run"];
        devServers = new Map([
            ["idle", [11, 12]],
            ["gone", [13]],
        ]);

        const status = await coordinator.status();
        expect(status).toMatchObject({ totalChats: 6, terminals: 1, devServers: 2 });
        expect(
            status.blockers.map((b) =>
                b.kind === "chat" ? [b.label, b.state] : [b.kind, "name" in b ? b.name : ""],
            ),
        ).toEqual([
            ["Chat ask", "needs-you"],
            ["Chat early", "working"],
            ["schedule", "Schedule s1"],
            ["Chat late", "working"],
            ["Chat bg", "background"],
            ["New chat", "starting"],
        ]);
    });

    it("takes one background command off for each live dev server", async () => {
        const states = async (commands: number, servers: number, other = 0) => {
            addChat("a", { background: { commands, other } });
            devServers = new Map([["a", Array.from({ length: servers }, (_, i) => i + 1)]]);
            return (await coordinator.status()).blockers.length;
        };
        expect(await states(1, 1)).toBe(0);
        expect(await states(2, 1)).toBe(1);
        expect(await states(1, 0)).toBe(1);
        expect(await states(0, 1, 1)).toBe(1);
    });

    it("names a hanging request, and each commit leaves the gate open", async () => {
        const hang = deferred();
        const request = gate.run(() => hang.promise, "git:push");
        await coordinator.begin("w1");
        for (let i = 0; i < 2; i++) {
            const result = await coordinator.commit("w1", NORMAL);
            expect(result).toMatchObject({
                outcome: "not-ready",
                status: { waiting: true, blockers: [{ kind: "request", label: "git:push" }] },
            });
            expect(gate.isClosed).toBe(false);
        }
        hang.resolve();
        await request;
        expect(await coordinator.commit("w1", NORMAL)).toEqual({ outcome: "committed" });
    });
});

describe("a commit", () => {
    it("saves the chats, then stops everything in one step", async () => {
        addChat("a", { unread: true, queued: true, queueHeld: true });
        await coordinator.begin("w1");
        expect(await coordinator.commit("w1", NORMAL)).toEqual({ outcome: "committed" });

        expect(log).toEqual([
            "schedules held",
            "sends held",
            "pause",
            "fence on",
            "beginStopping",
            "shutdown",
        ]);
        expect(gate.isClosed).toBe(true);
        await expectRejects(
            gate.run(async () => {}),
            "Taskflow is restarting. Try again in a moment.",
        );
        const saved = await file.read();
        expect(saved?.id).toBeTruthy();
        expect(saved?.reports).toEqual([]);
        expect(saved?.entries).toEqual([
            { ...entry("a", { unread: true, queued: true, queueHeld: true }), tried: false },
        ]);
        expect(await coordinator.commit("w1", NORMAL)).toEqual({ outcome: "committed" });
        expect(await coordinator.cancel("w1")).toEqual({ outcome: "committed" });
        expect(log.filter((line) => line === "shutdown")).toHaveLength(1);
    });

    it("answers not-ready at once while something is unfinished", async () => {
        addChat("a", working());
        await coordinator.begin("w1");
        expect(await coordinator.commit("w1", NORMAL)).toMatchObject({
            outcome: "not-ready",
            status: { blockers: [{ sessionId: "a" }] },
        });
        expect(log).toEqual(["schedules held", "sends held"]);
    });

    it("holds sending also without a begin, and only until it fails", async () => {
        addChat("a", working());
        expect(await coordinator.commit("w1", NORMAL)).toMatchObject({
            outcome: "not-ready",
            status: { waiting: false },
        });
        expect(log).toEqual([
            "schedules held",
            "sends held",
            "schedules free",
            "sends free",
            "unpause",
        ]);
    });

    it("cuts off what still runs when forced", async () => {
        addChat("turn", working());
        addChat("bg", { background: { commands: 2, other: 0 } });
        addChat("server", { background: { commands: 1, other: 0 } });
        devServers = new Map([
            ["bg", [1]],
            ["server", [1]],
        ]);
        addChat("closing", { state: "starting" });
        closing.add("closing");
        await coordinator.begin("w1");
        expect(await coordinator.commit("w1", FORCE)).toEqual({ outcome: "committed" });
        const saved = (await file.read())?.entries.map((e) => [e.sessionId, e.cutOff]);
        expect(saved).toEqual([
            ["turn", true],
            ["bg", true],
            ["server", false],
        ]);
    });

    it("gives way to a turn that starts during the save, unless forced", async () => {
        addChat("a");
        file.beforePending = () => addChat("a", working());
        await coordinator.begin("w1");
        expect(await coordinator.commit("w1", NORMAL)).toMatchObject({ outcome: "not-ready" });
        await expectUndone(true);
        expect(await file.read()).toBeNull();

        addChat("a");
        expect(await coordinator.commit("w1", FORCE)).toEqual({ outcome: "committed" });
        expect((await savedEntry("a")).cutOff).toBe(true);
    });

    it("doesn't send a chat that only left a server on when the scan came too late", async () => {
        addChat("server", { background: { commands: 1, other: 0 } });
        addChat("work", { background: { commands: 2, other: 0 } });
        lastServerCounts = new Map([
            ["server", 1],
            ["work", 1],
        ]);
        expect((await coordinator.status()).blockers).toHaveLength(2);

        await coordinator.begin("w1");
        expect(await coordinator.commit("w1", FORCE)).toMatchObject({ outcome: "committed" });
        expect((await savedEntry("server")).cutOff).toBe(false);
        expect((await savedEntry("work")).cutOff).toBe(true);
    });

    it("sees a dev server that exits during the save", async () => {
        addChat("a", { background: { commands: 1, other: 0 } });
        devServers = new Map([["a", [7]]]);
        file.beforePending = () => void exitedPids.add(7);
        expect(await coordinator.commit("w1", NORMAL)).toMatchObject({
            outcome: "not-ready",
            status: { blockers: [{ kind: "chat", sessionId: "a", state: "background" }] },
        });
        exitedPids.clear();
        expect(await coordinator.commit("w1", FORCE)).toEqual({ outcome: "committed" });
        expect((await savedEntry("a")).cutOff).toBe(true);
    });

    it("saves the state at the last moment when a turn ends or fails during the save", async () => {
        addChat("done", working());
        addChat("failed", working());
        file.beforePending = () => {
            addChat("done");
            addChat("failed", { queueHeld: true });
        };
        await coordinator.begin("w1");
        expect(await coordinator.commit("w1", FORCE)).toEqual({ outcome: "committed" });
        expect(await savedEntry("done")).toMatchObject({ cutOff: false, queueHeld: false });
        expect(await savedEntry("failed")).toMatchObject({ cutOff: false, queueHeld: true });
    });

    it("gives up when the chats change during every save", async () => {
        let queued = false;
        addChat("a");
        file.beforePending = () => {
            queued = !queued;
            addChat("a", { queued });
        };
        await coordinator.begin("w1");
        expect(await coordinator.commit("w1", FORCE)).toEqual({
            outcome: "save-failed",
            message: "The chats kept changing while they were being saved.",
        });
        await expectUndone(true);
        expect(await file.read()).toBeNull();
    });

    it("undoes everything when the list can't be saved, and can go on without one", async () => {
        const quiet = spyOn(console, "error").mockImplementation(() => {});
        addChat("a");
        const older = await saveOlderList();
        file.beforePending = () => {
            throw new Error("disk full");
        };
        await coordinator.begin("w1");
        expect(await coordinator.commit("w1", NORMAL)).toEqual({
            outcome: "save-failed",
            message: "disk full",
        });
        quiet.mockRestore();
        await expectUndone(true);
        expect(await gate.run(async () => "served")).toBe("served");
        expect(await file.read()).toEqual(older);

        const without = { force: false, withoutList: true };
        expect(await coordinator.commit("w1", without)).toEqual({ outcome: "committed" });
        expect(await file.read()).toBeNull();
        expect(log).toContain("shutdown");
    });

    it("needs no look-ups when forced without a list", async () => {
        addChat("a", working());
        lookupFails = true;
        expect(await coordinator.commit("w1", FORCE).catch(String)).toMatchObject({
            outcome: "save-failed",
        });
        const without = { force: true, withoutList: true };
        expect(await coordinator.commit("w1", without)).toEqual({ outcome: "committed" });
    });

    it("doesn't wait longer than its limit for the resumer to pause", async () => {
        addChat("a");
        pauseResult = new Promise(() => {});
        await coordinator.begin("w1");
        const before = Date.now();
        expect(await coordinator.commit("w1", NORMAL)).toEqual({ outcome: "committed" });
        const took = Date.now() - before;
        expect(took).toBeGreaterThanOrEqual(190);
        expect(took).toBeLessThan(2_000);
    });

    it("closes the gate for good when forced past a hanging request", async () => {
        const hang = deferred();
        const request = gate.run(() => hang.promise);
        addChat("a");
        await coordinator.begin("w1");
        expect(await coordinator.commit("w1", FORCE)).toEqual({ outcome: "committed" });
        expect(gate.isClosed).toBe(true);
        hang.resolve();
        await request;
    });

    it("runs once for repeated requests and gives both the same answer", async () => {
        addChat("a");
        const gateOpen = deferred();
        file.beforePending = () => gateOpen.promise;
        await coordinator.begin("w1");
        const both = [coordinator.commit("w1", NORMAL), coordinator.commit("w1", NORMAL)];
        await Bun.sleep(20);
        addChat("a", working());
        gateOpen.resolve();
        const failed = await Promise.all(both);
        expect(failed.map((r) => r.outcome)).toEqual(["not-ready", "not-ready"]);
        expect(log.filter((line) => line === "fence on")).toHaveLength(1);

        addChat("a");
        const again = [coordinator.commit("w1", NORMAL), coordinator.commit("w1", NORMAL)];
        expect((await Promise.all(again)).map((r) => r.outcome)).toEqual([
            "committed",
            "committed",
        ]);
        expect(log.filter((line) => line === "shutdown")).toHaveLength(1);
    });

    it("runs again for a forced request that waited for one that wasn't ready", async () => {
        addChat("a");
        const gateOpen = deferred();
        file.beforePending = () => gateOpen.promise;
        await coordinator.begin("w1");
        const normal = coordinator.commit("w1", NORMAL);
        await Bun.sleep(20);
        const forced = coordinator.commit("w1", FORCE);
        addChat("a", working());
        gateOpen.resolve();
        expect((await normal).outcome).toBe("not-ready");
        expect(await forced).toEqual({ outcome: "committed" });
    });
});

describe("cancel and quit during a commit", () => {
    /** Stops a commit at a step; `resume` lets it go on. */
    const steps: Record<string, () => { resume: () => void; options: typeof NORMAL }> = {
        "while requests finish": () => {
            const hang = deferred();
            void gate.run(() => hang.promise);
            return { resume: hang.resolve, options: FORCE };
        },
        "while the resumer pauses": () => {
            const pause = deferred();
            pauseResult = pause.promise;
            return { resume: pause.resolve, options: NORMAL };
        },
        "while sends settle": () => {
            const sends = deferred();
            sendsSettled = sends.promise;
            return { resume: sends.resolve, options: NORMAL };
        },
        "while the list is written": () => {
            const write = deferred();
            file.beforePending = () => write.promise;
            return { resume: write.resolve, options: NORMAL };
        },
        "while a restart without a list is prepared": () => {
            const lookup = deferred();
            lookupAfterFence = lookup.promise;
            return { resume: lookup.resolve, options: { force: false, withoutList: true } };
        },
    };

    for (const [name, prepare] of Object.entries(steps)) {
        it(`a cancel ${name} wins and undoes everything`, async () => {
            addChat("a");
            const older = await saveOlderList();
            await coordinator.begin("w1");
            const { resume, options } = prepare();
            const commit = coordinator.commit("w1", options);
            await Bun.sleep(20);
            const cancel = coordinator.cancel("w1");
            resume();
            expect(await cancel).toEqual({ outcome: "cancelled" });
            expect(await commit).toMatchObject({
                outcome: "not-ready",
                status: { waiting: false },
            });
            await expectUndone(false);
            expect(await file.read()).toEqual(older);
        });
    }

    it("a cancel doesn't wait for a save that hangs", async () => {
        addChat("a");
        const older = await saveOlderList();
        const write = deferred();
        file.beforePending = () => write.promise;
        await coordinator.begin("w1");
        const commit = coordinator.commit("w1", FORCE);
        await Bun.sleep(20);
        expect(await coordinator.cancel("w1")).toEqual({ outcome: "cancelled" });
        expect(await commit).toMatchObject({ outcome: "not-ready" });
        expect(gate.isClosed).toBe(false);
        expect(log.at(-1)).toBe("unpause");
        write.resolve();
        await Bun.sleep(20);
        await expectUndone(false);
        expect(await file.read()).toEqual(older);
    });

    it("a cancel by a quit ends the commit but releases nothing", async () => {
        addChat("a");
        const write = deferred();
        file.beforePending = () => write.promise;
        await coordinator.begin("w1");
        const commit = coordinator.commit("w1", FORCE);
        await Bun.sleep(20);
        expect(await coordinator.cancel("w1", { quitting: true })).toEqual({
            outcome: "cancelled",
        });
        expect(await commit).toMatchObject({ outcome: "not-ready" });
        write.resolve();
        await Bun.sleep(20);
        expect(log).not.toContain("sends free");
        expect(await coordinator.commit("w1", FORCE)).toMatchObject({ outcome: "not-ready" });
        coordinator.onShutdownRequest();
        await coordinator.onSessionsStopped();
        expect(log).not.toContain("sends free");
        expect(await readdir(dir)).toEqual([]);
    });

    it("a cancel doesn't wait for a look-up that hangs", async () => {
        addChat("a");
        await coordinator.begin("w1");
        const hang = deferred();
        devServersRead = hang.promise;
        const commit = coordinator.commit("w1", FORCE);
        await Bun.sleep(20);
        expect(await coordinator.cancel("w1")).toEqual({ outcome: "cancelled" });
        await expectUndone(false);
        hang.resolve();
        expect(await commit).toMatchObject({ outcome: "not-ready" });
    });

    it("leaves the gate to a data folder change that closes it right after the cancel", async () => {
        const hang = deferred();
        const request = gate.run(() => hang.promise);
        await coordinator.begin("w1");
        const commit = coordinator.commit("w1", FORCE);
        await Bun.sleep(20);
        expect(gate.isClosed).toBe(true);
        let folderChange: Promise<boolean> | undefined;
        const open = gate.open.bind(gate);
        gate.open = () => {
            open();
            gate.open = open;
            folderChange = gate.close(60_000);
        };
        await coordinator.cancel("w1");
        expect(await commit).toMatchObject({ outcome: "not-ready" });
        expect(gate.isClosed).toBe(true);
        hang.resolve();
        await request;
        expect(await folderChange).toBe(true);
    });

    it("an ordinary quit removes an older list without waiting for the save", async () => {
        await saveOlderList();
        const write = deferred();
        file.beforePending = () => write.promise;
        const commit = coordinator.commit("w1", NORMAL);
        await Bun.sleep(20);
        coordinator.onShutdownRequest();
        expect(await readdir(dir)).toEqual([]);
        write.resolve();
        await commit;
        await coordinator.onSessionsStopped();
        expect(await readdir(dir)).toEqual([]);
    });

    it("an ordinary quit during the save wins and leaves no list", async () => {
        addChat("a");
        await saveOlderList();
        const write = deferred();
        file.beforePending = () => write.promise;
        await coordinator.begin("w1");
        const commit = coordinator.commit("w1", NORMAL);
        await Bun.sleep(20);
        coordinator.onShutdownRequest();
        expect(log.at(-1)).toBe("pause");
        const stopped = coordinator.onSessionsStopped();
        write.resolve();

        expect(await commit).toMatchObject({ outcome: "not-ready" });
        await stopped;
        expect(await readdir(dir)).toEqual([]);
        // The chats are being stopped: nothing is released, and nothing starts again.
        expect(log).not.toContain("sends free");
        expect(log).not.toContain("unpause");
        expect(await coordinator.commit("w1", FORCE)).toMatchObject({ outcome: "not-ready" });
        await coordinator.cancel("w1");
        expect(log).not.toContain("sends free");
    });

    it("a quit after the commit leaves the restart and its list alone", async () => {
        addChat("a");
        await coordinator.begin("w1");
        await coordinator.commit("w1", NORMAL);
        coordinator.onShutdownRequest();
        await coordinator.onSessionsStopped();
        expect((await savedEntry("a")).cutOff).toBe(false);
    });

    it("a quit without a commit removes a list from before", async () => {
        await saveOlderList();
        coordinator.onShutdownRequest();
        await coordinator.onSessionsStopped();
        expect(await readdir(dir)).toEqual([]);
    });
});

describe("the list", () => {
    async function commitForced(): Promise<void> {
        expect(await coordinator.commit("w1", FORCE)).toEqual({ outcome: "committed" });
    }

    it("counts a turn that started after the commit as cut off", async () => {
        addChat("a");
        addChat("b");
        await coordinator.begin("w1");
        await coordinator.commit("w1", NORMAL);
        lateTurns = ["a"];
        // Stopping the chats puts queues on hold; that doesn't count.
        addChat("b", { queueHeld: true });
        await coordinator.onSessionsStopped();
        expect((await savedEntry("a")).cutOff).toBe(true);
        expect(await savedEntry("b")).toMatchObject({ cutOff: false, queueHeld: false });
    });

    it("keeps an unconfirmed message first and asks the owner to check it", async () => {
        const sending = { state: "working", sendUnconfirmed: true } as const;
        addChat("used", sending);
        addChat("unused", { ...sending, hasTurns: false });
        await commitForced();
        expect(await savedEntry("used")).toMatchObject({
            cutOff: true,
            queueHeld: true,
            queued: true,
        });
        expect(await savedEntry("unused")).toMatchObject({
            cutOff: false,
            queueHeld: true,
            queued: true,
        });
        expect((await file.read())?.reports).toEqual([
            { sessionId: "used", label: "Chat used", owner, kind: "check-message" },
            { sessionId: "unused", label: "Chat unused", owner, kind: "check-message" },
        ]);
    });

    it("names the unused chats a chat started during the wait", async () => {
        addChat("parent");
        addChat("before", { hasTurns: false });
        startedBy.set("before", "parent");
        await coordinator.begin("w1");
        addChat("held", { hasTurns: false, queued: true });
        addChat("ran");
        startedBy.set("held", "parent").set("ran", "parent");
        await commitForced();
        expect((await savedEntry("parent")).heldChats).toEqual(["held"]);
        expect((await savedEntry("held")).startedBySessionId).toBe("parent");
    });

    it("leaves out a chat that is being created and keeps one that is being resumed", async () => {
        const starting = { state: "starting", hasTurns: false } as const;
        addChat("created", starting, false);
        addChat("resumed", starting);
        addChat("fails", starting);
        // The launch fence makes it fail while the list is being saved.
        file.beforePending = () => {
            chats.delete("fails");
        };
        await commitForced();
        const saved = (await file.read())?.entries.map((e) => [e.sessionId, e.cutOff, e.queueHeld]);
        expect(saved).toEqual([
            ["resumed", false, true],
            ["fails", false, true],
        ]);
    });

    it("saves since when a chat is unread, and keeps the right time over a second restart", async () => {
        const T1 = "2026-12-23T10:00:00.000Z";
        const T2 = "2026-12-23T11:00:00.000Z";
        const earlier = { unread: true, unreadSince: T1 };
        carried = [
            entry("again", earlier),
            entry("not-handed-over", earlier),
            entry("seen-since", earlier),
        ];
        addChat("first", { unread: true, unreadSince: T2 });
        addChat("again", { unread: true, unreadSince: T2, newerActivity: true });
        addChat("not-handed-over");
        addChat("seen-since", { newerActivity: true });
        await commitForced();

        const marks = Object.fromEntries(
            ((await file.read())?.entries ?? []).map((e) => [
                e.sessionId,
                [e.unread, e.unreadSince],
            ]),
        );
        expect(marks).toEqual({
            first: [true, T2],
            again: [true, T2],
            "not-handed-over": [true, T1],
            "seen-since": [false, null],
        });
    });

    it("carries over what the resumer hasn't finished", async () => {
        const report: RestartReport = {
            sessionId: "live",
            label: "Chat live",
            owner,
            kind: "check-message",
        };
        carried = [
            entry("waiting", { cutOff: true, heldChats: ["x"] }),
            entry("live", { unread: true, startedBySessionId: "waiting" }),
            entry("used", { queueHeld: false }),
            entry("stopped", { cutOff: true, startedBySessionId: "waiting" }),
            entry("failed", { queued: true }),
        ];
        openReports = [report, { ...report, sessionId: "gone", kind: "not-resumed" }];
        // A resumed chat's queue is on hold until its hand-off.
        addChat("live", { queueHeld: true, queued: true, sendUnconfirmed: true, hasTurns: false });
        addChat("used", { queueHeld: true, ...working() });
        addChat("stopped", { stopped: true });
        addChat("failed", { queueHeld: true, queued: true, turnFailed: true });
        await commitForced();

        expect(await savedEntry("waiting")).toEqual({ ...carried[0], tried: false });
        expect(await savedEntry("live")).toMatchObject({
            cutOff: false,
            queueHeld: true,
            queued: true,
            unread: true,
            startedBySessionId: "waiting",
        });
        expect(await savedEntry("used")).toMatchObject({ cutOff: true, queueHeld: false });
        expect(await savedEntry("failed")).toMatchObject({ queueHeld: true, queued: true });
        expect(await savedEntry("stopped")).toMatchObject({
            cutOff: false,
            queueHeld: true,
            startedBySessionId: "waiting",
        });
        expect((await file.read())?.reports).toEqual(openReports);
    });

    it("isn't touched by an older list's cleanup", async () => {
        await saveOlderList();
        addChat("a");
        await commitForced();
        await file.removeList("older");
        expect((await savedEntry("a")).sessionId).toBe("a");
    });
});
