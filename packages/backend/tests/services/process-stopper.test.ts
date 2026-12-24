import { afterEach, describe, expect, it } from "bun:test";
import {
    createDarwinProcessOps,
    createPosixProcessOps,
    createProcessStopper,
    createRegisteredProcessCheck,
    createWindowsProcessOps,
} from "../../src/services/process-stopper";
import { darwinProcessTable } from "../../src/services/darwin-process-table";
import type {
    CommandResult,
    CommandRunner,
    Kill,
    ProcessOps,
    ProcessRow,
} from "../../src/services/process-stopper";
import { expectRejects } from "../expect-rejects";

const nowSec = () => Math.floor(Date.now() / 1000);

interface FakeOptions {
    start?: number | null;
    rows?: ProcessRow[];
    deny?: boolean;
    survivesTerm?: number[];
    survivesKill?: number[];
}

interface FakeOps extends ProcessOps {
    signals: Array<{ pids: number[]; force: boolean }>;
}

function fakeOps(options: FakeOptions = {}): FakeOps {
    let phase: "before" | "term" | "kill" = "before";
    const signals: Array<{ pids: number[]; force: boolean }> = [];
    const rows = options.rows ?? [{ pid: 42, ppid: 1 }];
    return {
        signals,
        startTime: () =>
            Promise.resolve(options.start === undefined ? nowSec() - 60 : options.start),
        processes: () => {
            if (phase === "before") return Promise.resolve(rows);
            const survivors =
                phase === "term" ? (options.survivesTerm ?? []) : (options.survivesKill ?? []);
            return Promise.resolve(rows.filter((row) => survivors.includes(row.pid)));
        },
        signal: (pids, force) => {
            signals.push({ pids, force });
            phase = force ? "kill" : "term";
            return Promise.resolve(options.deny ? "denied" : "sent");
        },
    };
}

function stopperWith(ops: ProcessOps) {
    return createProcessStopper({ ops, termGraceMs: 0, killGraceMs: 0, pollMs: 1 });
}

describe("createProcessStopper", () => {
    const registeredAt = () => new Date().toISOString();
    const tree: ProcessRow[] = [
        { pid: 1, ppid: 0 },
        { pid: 42, ppid: 1 },
        { pid: 43, ppid: 42 },
        { pid: 44, ppid: 43 },
        { pid: 50, ppid: 1 },
    ];

    it("reports a pid that is not running as gone and signals nothing", async () => {
        const ops = fakeOps({ start: null });
        expect(await stopperWith(ops)(42, registeredAt())).toEqual({ status: "gone" });
        expect(ops.signals).toEqual([]);
    });

    it("treats a process that started after registration as reused and signals nothing", async () => {
        const ops = fakeOps({ start: nowSec() });
        const earlier = new Date(Date.now() - 10_000).toISOString();
        expect(await stopperWith(ops)(42, earlier)).toEqual({ status: "reused" });
        expect(ops.signals).toEqual([]);
    });

    it("compares whole seconds with no slack", async () => {
        const at = "2026-10-11T12:00:00.500Z";
        const registeredSec = Math.floor(Date.parse(at) / 1000);

        const sameSecond = fakeOps({ start: registeredSec });
        expect(await stopperWith(sameSecond)(42, at)).toEqual({ status: "stopped" });

        const nextSecond = fakeOps({ start: registeredSec + 1 });
        expect(await stopperWith(nextSecond)(42, at)).toEqual({ status: "reused" });
        expect(nextSecond.signals).toEqual([]);
    });

    it("sends SIGTERM to the registered pid first, then its descendants", async () => {
        const ops = fakeOps({ rows: tree });
        expect(await stopperWith(ops)(42, registeredAt())).toEqual({ status: "stopped" });
        expect(ops.signals).toEqual([{ pids: [42, 43, 44], force: false }]);
    });

    it("waits for descendants that outlive the registered pid and kills them", async () => {
        // The wrapper exits on SIGTERM; its child keeps the port.
        const ops = fakeOps({ rows: tree, survivesTerm: [43] });
        expect(await stopperWith(ops)(42, registeredAt())).toEqual({ status: "stopped" });
        expect(ops.signals).toEqual([
            { pids: [42, 43, 44], force: false },
            { pids: [43], force: true },
        ]);
    });

    it("fails when a process survives SIGKILL", async () => {
        const ops = fakeOps({ rows: tree, survivesTerm: [43], survivesKill: [43] });
        expect(await stopperWith(ops)(42, registeredAt())).toEqual({
            status: "failed",
            error: "Could not stop pid 42: process is still running",
        });
    });

    it("fails when the OS refuses the signal", async () => {
        const ops = fakeOps({ rows: tree, deny: true });
        expect(await stopperWith(ops)(42, registeredAt())).toEqual({
            status: "failed",
            error: "Could not stop pid 42: operation not permitted",
        });
        expect(ops.signals).toHaveLength(1);
        expect(ops.signals[0].pids[0]).toBe(42);
    });

    it("never signals a non-positive pid or the backend itself", async () => {
        const ops = fakeOps({
            rows: [
                { pid: 42, ppid: 1 },
                { pid: 0, ppid: 42 },
                { pid: process.pid, ppid: 42 },
            ],
        });
        await stopperWith(ops)(42, registeredAt());
        expect(ops.signals[0].pids).toEqual([42]);
    });

    it("refuses the backend's own pid without signalling its descendants", async () => {
        const ops = fakeOps({
            rows: [
                { pid: process.pid, ppid: 1 },
                { pid: 900, ppid: process.pid },
            ],
        });
        expect(await stopperWith(ops)(process.pid, registeredAt())).toEqual({
            status: "failed",
            error: `Could not stop pid ${process.pid}: operation not permitted`,
        });
        expect(ops.signals).toEqual([]);
    });

    it("leaves the backend's subtree out when the backend is a descendant", async () => {
        const ops = fakeOps({
            rows: [
                { pid: 42, ppid: 1 },
                { pid: process.pid, ppid: 42 },
                { pid: 900, ppid: process.pid },
                { pid: 43, ppid: 42 },
            ],
        });
        await stopperWith(ops)(42, registeredAt());
        expect(ops.signals[0].pids).toEqual([42, 43]);
    });

    it("skips a child that predates its parent (a stale ppid naming a reused pid)", async () => {
        const ops = fakeOps({
            rows: [
                { pid: 42, ppid: 1, startedMs: 2000 },
                { pid: 43, ppid: 42, startedMs: 1000 },
                { pid: 44, ppid: 42, startedMs: 3000 },
            ],
        });
        await stopperWith(ops)(42, registeredAt());
        expect(ops.signals[0].pids).toEqual([42, 44]);
    });

    it("lets an op failure propagate instead of reporting a result", async () => {
        const ops: ProcessOps = {
            ...fakeOps(),
            processes: () => Promise.reject(new Error("Could not list processes")),
        };
        await expectRejects(stopperWith(ops)(42, registeredAt()), "Could not list processes");
    });

    it("retains captured descendants and verifies them on retry after parent exits", async () => {
        let parentAlive = true;
        let descendantAlive = true;
        let failProcessesCheck = false;
        let processCalls = 0;
        const signals: Array<{ pids: number[]; force: boolean }> = [];
        const ops: ProcessOps = {
            startTime: (pid) => Promise.resolve(pid === 42 && parentAlive ? 1000 : null),
            processes: () => {
                processCalls += 1;
                if (failProcessesCheck) {
                    return Promise.reject(new Error("Could not list processes"));
                }
                const rows = [{ pid: 1, ppid: 0, startedMs: 100 }];
                if (parentAlive) rows.push({ pid: 42, ppid: 1, startedMs: 1000 });
                if (descendantAlive) rows.push({ pid: 43, ppid: 42, startedMs: 1500 });
                return Promise.resolve(rows);
            },
            signal: (pids, force) => {
                signals.push({ pids, force });
                if (pids.includes(42)) {
                    // Parent exits on signal, then process discovery fails before verifying descendant 43
                    parentAlive = false;
                    failProcessesCheck = true;
                } else if (pids.includes(43)) {
                    descendantAlive = false;
                }
                return Promise.resolve("sent");
            },
        };

        const stopper = stopperWith(ops);
        const reg = registeredAt();
        // 1st attempt captures [42, 43], kills parent 42, then fails during verification
        await expectRejects(stopper(42, reg), "Could not list processes");
        expect(parentAlive).toBe(false);
        expect(descendantAlive).toBe(true);

        // Process discovery recovers while parent 42 is already gone -> retry verifies and kills 43!
        failProcessesCheck = false;
        const retryOutcome = await stopper(42, reg);
        expect(retryOutcome).toEqual({ status: "stopped" });
        expect(descendantAlive).toBe(false);
        expect(processCalls).toBeGreaterThanOrEqual(3);
        expect(signals.some((s) => s.pids.includes(43) && !s.pids.includes(42))).toBe(true);
    });

    it("verifies POSIX descendant start times on retry and never signals a reused PID", async () => {
        let parentAlive = true;
        let failProcessesCheck = false;
        // Descendant 43 starts at epoch 1500; later PID 43 is reused by an unrelated process at epoch 2000
        let pid43StartSec = 1500;
        const signals: Array<{ pids: number[]; force: boolean }> = [];
        const ops: ProcessOps = {
            startTime: (pid) => {
                if (pid === 42) return Promise.resolve(parentAlive ? 1000 : null);
                if (pid === 43) return Promise.resolve(pid43StartSec);
                return Promise.resolve(null);
            },
            processes: () => {
                if (failProcessesCheck) {
                    return Promise.reject(new Error("Could not list processes"));
                }
                // POSIX rows have NO startedMs
                const rows: ProcessRow[] = [{ pid: 1, ppid: 0 }];
                if (parentAlive) rows.push({ pid: 42, ppid: 1 });
                rows.push({ pid: 43, ppid: parentAlive ? 42 : 1 });
                return Promise.resolve(rows);
            },
            signal: (pids, force) => {
                signals.push({ pids, force });
                if (pids.includes(42)) {
                    parentAlive = false;
                    failProcessesCheck = true;
                }
                return Promise.resolve("sent");
            },
        };

        const stopper = stopperWith(ops);
        const reg = registeredAt();
        await expectRejects(stopper(42, reg), "Could not list processes");
        expect(signals).toHaveLength(1);

        // Descendant 43 exited and an unrelated process reused PID 43 with a new start time
        pid43StartSec = 2000;
        failProcessesCheck = false;
        const retryOutcome = await stopper(42, reg);
        expect(retryOutcome).toEqual({ status: "stopped" });
        // Retry MUST NOT signal the unrelated process that reused PID 43!
        expect(signals).toHaveLength(1);
    });

    it("preserves previously captured reparented grandchildren when retrying while parent is still alive", async () => {
        let parentAlive = true;
        let shellAlive = true;
        let grandchildAlive = true;
        let failProcessesCheck = false;
        const signals: Array<{ pids: number[]; force: boolean }> = [];
        const ops: ProcessOps = {
            startTime: (pid) => {
                if (pid === 42) return Promise.resolve(parentAlive ? 1000 : null);
                if (pid === 43) return Promise.resolve(shellAlive ? 1200 : null);
                if (pid === 44) return Promise.resolve(grandchildAlive ? 1500 : null);
                return Promise.resolve(null);
            },
            processes: () => {
                if (failProcessesCheck) {
                    return Promise.reject(new Error("Could not list processes"));
                }
                const rows: ProcessRow[] = [{ pid: 1, ppid: 0 }];
                if (parentAlive) rows.push({ pid: 42, ppid: 1 });
                if (shellAlive) rows.push({ pid: 43, ppid: 42 });
                // Once shell 43 exits, grandchild 44 is reparented to PID 1!
                if (grandchildAlive) rows.push({ pid: 44, ppid: shellAlive ? 43 : 1 });
                return Promise.resolve(rows);
            },
            signal: (pids, force) => {
                signals.push({ pids, force });
                if (signals.length === 1) {
                    // First attempt kills intermediate shell 43 only, reparenting 44 to PID 1,
                    // while parent 42 and grandchild 44 survive and verification fails.
                    shellAlive = false;
                    failProcessesCheck = true;
                    return Promise.resolve("sent");
                }
                if (pids.includes(42)) parentAlive = false;
                if (pids.includes(44)) grandchildAlive = false;
                return Promise.resolve("sent");
            },
        };

        const stopper = stopperWith(ops);
        const reg = registeredAt();
        await expectRejects(stopper(42, reg), "Could not list processes");
        expect(parentAlive).toBe(true);
        expect(shellAlive).toBe(false);
        expect(grandchildAlive).toBe(true);

        // Retry while parent 42 is still alive MUST retain and stop reparented grandchild 44!
        failProcessesCheck = false;
        const retryOutcome = await stopper(42, reg);
        expect(retryOutcome).toEqual({ status: "stopped" });
        expect(parentAlive).toBe(false);
        expect(grandchildAlive).toBe(false);
        expect(signals[1]?.pids).toEqual([42, 44]);
    });

    it("captures and stops descendants spawned during POSIX process discovery before reporting stopped", async () => {
        let parentAlive = true;
        let childAlive = true;
        let spawnedWorkerAlive = false;
        const signals: Array<{ pids: number[]; force: boolean }> = [];
        const ops: ProcessOps = {
            startTime: (pid) => {
                if (pid === 42) return Promise.resolve(parentAlive ? 1000 : null);
                if (pid === 43) {
                    // Simulate a build spawning a new worker 45 while reading start time of 43
                    spawnedWorkerAlive = true;
                    return Promise.resolve(childAlive ? 1200 : null);
                }
                if (pid === 45) return Promise.resolve(spawnedWorkerAlive ? 1201 : null);
                return Promise.resolve(null);
            },
            processes: () => {
                const rows: ProcessRow[] = [{ pid: 1, ppid: 0 }];
                if (parentAlive) rows.push({ pid: 42, ppid: 1 });
                if (childAlive) rows.push({ pid: 43, ppid: 42 });
                if (spawnedWorkerAlive) rows.push({ pid: 45, ppid: 43 });
                return Promise.resolve(rows);
            },
            signal: (pids, force) => {
                signals.push({ pids, force });
                if (pids.includes(42)) parentAlive = false;
                if (pids.includes(43)) childAlive = false;
                if (pids.includes(45)) spawnedWorkerAlive = false;
                return Promise.resolve("sent");
            },
        };

        const outcome = await stopperWith(ops)(42, registeredAt());
        expect(outcome).toEqual({ status: "stopped" });
        expect(parentAlive).toBe(false);
        expect(childAlive).toBe(false);
        expect(spawnedWorkerAlive).toBe(false);
        expect(signals.some((s) => s.pids.includes(45))).toBe(true);
    });

    it("never expands into children of a reused PID on retry", async () => {
        let parentAlive = true;
        let failProcessesCheck = false;
        let pid43StartSec = 1500;
        let unrelatedChildAlive = false;
        const signals: Array<{ pids: number[]; force: boolean }> = [];
        const ops: ProcessOps = {
            startTime: (pid) => {
                if (pid === 42) return Promise.resolve(parentAlive ? 1000 : null);
                if (pid === 43) return Promise.resolve(pid43StartSec);
                if (pid === 99) return Promise.resolve(unrelatedChildAlive ? 2001 : null);
                return Promise.resolve(null);
            },
            processes: () => {
                if (failProcessesCheck) {
                    return Promise.reject(new Error("Could not list processes"));
                }
                const rows: ProcessRow[] = [{ pid: 1, ppid: 0 }];
                if (parentAlive) rows.push({ pid: 42, ppid: 1, startedSec: 1000 });
                rows.push({ pid: 43, ppid: parentAlive ? 42 : 1, startedSec: pid43StartSec });
                if (unrelatedChildAlive) rows.push({ pid: 99, ppid: 43, startedSec: 2001 });
                return Promise.resolve(rows);
            },
            signal: (pids, force) => {
                signals.push({ pids, force });
                if (pids.includes(42)) {
                    parentAlive = false;
                    failProcessesCheck = true;
                }
                if (pids.includes(99)) {
                    unrelatedChildAlive = false;
                }
                return Promise.resolve("sent");
            },
        };

        const stopper = stopperWith(ops);
        const reg = registeredAt();
        await expectRejects(stopper(42, reg), "Could not list processes");

        // PID 43 was reused at epoch 2000 and spawned an unrelated child PID 99!
        pid43StartSec = 2000;
        unrelatedChildAlive = true;
        failProcessesCheck = false;
        const retryOutcome = await stopper(42, reg);
        expect(retryOutcome).toEqual({ status: "stopped" });
        expect(unrelatedChildAlive).toBe(true);
        expect(signals.some((s) => s.pids.includes(99))).toBe(false);
    });

    it("keeps newly discovered descendants tracked across multiple grace-period polls", async () => {
        let parentAlive = true;
        let childAlive = true;
        let lateWorkerAlive = false;
        let processPolls = 0;
        const signals: Array<{ pids: number[]; force: boolean }> = [];
        const ops: ProcessOps = {
            startTime: (pid) => {
                if (pid === 42) return Promise.resolve(parentAlive ? 1000 : null);
                if (pid === 43) return Promise.resolve(childAlive ? 1200 : null);
                if (pid === 45) return Promise.resolve(lateWorkerAlive ? 1201 : null);
                return Promise.resolve(null);
            },
            processes: () => {
                processPolls += 1;
                const rows: ProcessRow[] = [{ pid: 1, ppid: 0, startedSec: 100 }];
                if (parentAlive) rows.push({ pid: 42, ppid: 1, startedSec: 1000 });
                if (childAlive) rows.push({ pid: 43, ppid: 42, startedSec: 1200 });
                if (lateWorkerAlive) rows.push({ pid: 45, ppid: 43, startedSec: 1201 });
                return Promise.resolve(rows);
            },
            signal: (pids, force) => {
                signals.push({ pids, force });
                if (!force) {
                    // SIGTERM kills 42 & 43, while worker 45 spawned right before 43 died!
                    parentAlive = false;
                    childAlive = false;
                    lateWorkerAlive = true;
                } else if (pids.includes(45)) {
                    lateWorkerAlive = false;
                }
                return Promise.resolve("sent");
            },
        };

        // Use termGraceMs > pollMs so waitForCapturedExit runs multiple polls!
        const stopper = createProcessStopper({ ops, termGraceMs: 25, killGraceMs: 25, pollMs: 5 });
        const outcome = await stopper(42, registeredAt());
        expect(outcome).toEqual({ status: "stopped" });
        expect(processPolls).toBeGreaterThanOrEqual(3);
        expect(lateWorkerAlive).toBe(false);
        expect(signals.some((s) => s.force && s.pids.includes(45))).toBe(true);
    });

    it("preserves Windows parent startedMs after parent exits so pre-parent stale ppids are never signaled", async () => {
        let parentAlive = true;
        let staleOlderProcessAlive = true;
        const signals: Array<{ pids: number[]; force: boolean }> = [];
        const ops: ProcessOps = {
            startTime: (pid) => Promise.resolve(pid === 42 && parentAlive ? 2 : null),
            processes: () => {
                const rows: ProcessRow[] = [{ pid: 1, ppid: 0, startedMs: 100 }];
                if (parentAlive) rows.push({ pid: 42, ppid: 1, startedMs: 2000 });
                // Process 43 predates parent 42 (startedMs 1000 < 2000), stale Windows ppid=42!
                if (staleOlderProcessAlive) rows.push({ pid: 43, ppid: 42, startedMs: 1000 });
                return Promise.resolve(rows);
            },
            signal: (pids, force) => {
                signals.push({ pids, force });
                if (pids.includes(42)) parentAlive = false;
                if (pids.includes(43)) staleOlderProcessAlive = false;
                return Promise.resolve("sent");
            },
        };

        const outcome = await stopperWith(ops)(42, registeredAt());
        expect(outcome).toEqual({ status: "stopped" });
        expect(parentAlive).toBe(false);
        expect(staleOlderProcessAlive).toBe(true);
        expect(signals.some((s) => s.pids.includes(43))).toBe(false);
    });

    it("persists newly discovered descendants into capturedTrees before the next poll fails", async () => {
        let parentAlive = true;
        let childAlive = true;
        let lateWorkerAlive = false;
        let pollIndex = 0;
        let failNextPoll = false;
        const signals: Array<{ pids: number[]; force: boolean }> = [];
        const ops: ProcessOps = {
            startTime: (pid) => {
                if (pid === 42) return Promise.resolve(parentAlive ? 1000 : null);
                if (pid === 43) return Promise.resolve(childAlive ? 1200 : null);
                if (pid === 45) return Promise.resolve(lateWorkerAlive ? 1201 : null);
                return Promise.resolve(null);
            },
            processes: () => {
                pollIndex += 1;
                if (failNextPoll) {
                    return Promise.reject(new Error("Could not list processes"));
                }
                const rows: ProcessRow[] = [{ pid: 1, ppid: 0, startedSec: 100 }];
                if (parentAlive) rows.push({ pid: 42, ppid: 1, startedSec: 1000 });
                if (childAlive) rows.push({ pid: 43, ppid: 42, startedSec: 1200 });
                // Poll 2 (first poll inside waitForCapturedExit) discovers late worker 45,
                // then Poll 3 fails before waitForCapturedExit returns!
                if (lateWorkerAlive) rows.push({ pid: 45, ppid: 43, startedSec: 1201 });
                if (pollIndex === 2) {
                    failNextPoll = true;
                }
                return Promise.resolve(rows);
            },
            signal: (pids, force) => {
                signals.push({ pids, force });
                if (signals.length === 1) {
                    parentAlive = false;
                    childAlive = false;
                    lateWorkerAlive = true;
                } else if (pids.includes(45)) {
                    lateWorkerAlive = false;
                }
                return Promise.resolve("sent");
            },
        };

        const stopper = createProcessStopper({ ops, termGraceMs: 25, killGraceMs: 25, pollMs: 5 });
        const reg = registeredAt();
        await expectRejects(stopper(42, reg), "Could not list processes");
        expect(lateWorkerAlive).toBe(true);

        // Retry after parent 42 exited MUST still know about late worker 45 and stop it!
        failNextPoll = false;
        const retryOutcome = await stopper(42, reg);
        expect(retryOutcome).toEqual({ status: "stopped" });
        expect(lateWorkerAlive).toBe(false);
        expect(signals.some((s) => s.pids.includes(45))).toBe(true);
    });

    it("verifies POSIX descendant startedSec on the first stop pass and never signals a reused PID or its child", async () => {
        let parentAlive = true;
        let pid43StartSec = 1500;
        let unrelatedChildAlive = false;
        const signals: Array<{ pids: number[]; force: boolean }> = [];
        const ops: ProcessOps = {
            startTime: (pid) => {
                if (pid === 42) return Promise.resolve(parentAlive ? 1000 : null);
                if (pid === 43) return Promise.resolve(pid43StartSec);
                if (pid === 99) return Promise.resolve(unrelatedChildAlive ? 2001 : null);
                return Promise.resolve(null);
            },
            processes: () => {
                const rows: ProcessRow[] = [{ pid: 1, ppid: 0, startedSec: 100 }];
                if (parentAlive) rows.push({ pid: 42, ppid: 1, startedSec: 1000 });
                rows.push({ pid: 43, ppid: parentAlive ? 42 : 1, startedSec: pid43StartSec });
                if (unrelatedChildAlive) rows.push({ pid: 99, ppid: 43, startedSec: 2001 });
                return Promise.resolve(rows);
            },
            signal: (pids, force) => {
                signals.push({ pids, force });
                if (!force) {
                    // SIGTERM kills parent 42 and original descendant 43; before the very next poll,
                    // PID 43 is reused at epoch 2000 and spawns unrelated child PID 99!
                    parentAlive = false;
                    pid43StartSec = 2000;
                    unrelatedChildAlive = true;
                } else if (pids.includes(99)) {
                    unrelatedChildAlive = false;
                }
                return Promise.resolve("sent");
            },
        };

        const outcome = await stopperWith(ops)(42, registeredAt());
        expect(outcome).toEqual({ status: "stopped" });
        // Neither replacement PID 43 nor its unrelated child PID 99 may receive SIGKILL!
        expect(signals.filter((s) => s.force)).toEqual([]);
        expect(unrelatedChildAlive).toBe(true);
    });

    it("sends SIGKILL to descendants first discovered during SIGKILL exit verification", async () => {
        let parentAlive = true;
        let lateChildAlive = false;
        const signals: Array<{ pids: number[]; force: boolean }> = [];
        const stopper = createProcessStopper({
            termGraceMs: 5,
            killGraceMs: 40,
            pollMs: 5,
            ops: {
                startTime: async (pid) => {
                    if (pid === 42 && parentAlive) return 1_700_000_000;
                    if (pid === 44 && lateChildAlive) return 1_700_000_002;
                    return null;
                },
                processes: async () => [
                    ...(parentAlive ? [{ pid: 42, ppid: 1, startedSec: 1_700_000_000 }] : []),
                    ...(lateChildAlive ? [{ pid: 44, ppid: 42, startedSec: 1_700_000_002 }] : []),
                ],
                signal: async (pids, force) => {
                    signals.push({ pids: [...pids], force });
                    // Parent 42 forks child 44 right before SIGKILL kills parent 42!
                    if (force && pids.includes(42)) {
                        parentAlive = false;
                        lateChildAlive = true;
                    }
                    if (force && pids.includes(44)) {
                        lateChildAlive = false;
                    }
                    return "sent";
                },
            },
        });

        const outcome = await stopper(42, new Date(1_700_000_000 * 1000).toISOString());
        expect(outcome).toEqual({ status: "stopped" });
        expect(signals).toContainEqual({ pids: [44], force: true });
    });

    it("discovers and kills POSIX reparented descendants via isolated process group after parent shell exits", async () => {
        let parentAlive = true;
        let shellAlive = true;
        let reparentedChildAlive = false;
        const signals: Array<{ pids: number[]; force: boolean }> = [];
        const stopper = createProcessStopper({
            termGraceMs: 20,
            killGraceMs: 40,
            pollMs: 5,
            ops: {
                startTime: async (pid) => {
                    if (pid === 42 && parentAlive) return 1_700_000_000;
                    if (pid === 43 && shellAlive) return 1_700_000_001;
                    if (pid === 44 && reparentedChildAlive) return 1_700_000_002;
                    return null;
                },
                processes: async () => [
                    ...(parentAlive
                        ? [{ pid: 42, ppid: 1, pgid: 42, startedSec: 1_700_000_000 }]
                        : []),
                    ...(shellAlive
                        ? [{ pid: 43, ppid: 42, pgid: 42, startedSec: 1_700_000_001 }]
                        : []),
                    // Reparented to ppid 1 after shell 43 exited on SIGTERM, still in pgid 42!
                    ...(reparentedChildAlive
                        ? [{ pid: 44, ppid: 1, pgid: 42, startedSec: 1_700_000_002 }]
                        : []),
                ],
                signal: async (pids, force) => {
                    signals.push({ pids: [...pids], force });
                    if (!force && pids.includes(42)) {
                        parentAlive = false;
                        shellAlive = false;
                        reparentedChildAlive = true;
                    }
                    if (force && pids.includes(44)) {
                        reparentedChildAlive = false;
                    }
                    return "sent";
                },
            },
        });

        const outcome = await stopper(42, new Date(1_700_000_000 * 1000).toISOString(), {
            isolatedProcessGroup: true,
        });
        expect(outcome).toEqual({ status: "stopped" });
        expect(reparentedChildAlive).toBe(false);
        expect(signals).toContainEqual({ pids: [44], force: true });
    });

    it("never signals a replacement POSIX process group when the original PID was reused", async () => {
        const signals: Array<{ pids: number[]; force: boolean }> = [];
        const stopper = createProcessStopper({
            termGraceMs: 20,
            killGraceMs: 20,
            pollMs: 5,
            ops: {
                // PID 42 was reused at epoch 1_700_000_050 (> registeredAt 1_700_000_000)
                startTime: async (pid) => (pid === 42 ? 1_700_000_050 : 1_700_000_051),
                processes: async () => [
                    { pid: 42, ppid: 1, pgid: 42, startedSec: 1_700_000_050 },
                    { pid: 99, ppid: 42, pgid: 42, startedSec: 1_700_000_051 },
                ],
                signal: async (pids, force) => {
                    signals.push({ pids: [...pids], force });
                    return "sent";
                },
            },
        });

        const outcome = await stopper(42, new Date(1_700_000_000 * 1000).toISOString(), {
            isolatedProcessGroup: true,
        });
        expect(outcome).toEqual({ status: "reused" });
        expect(signals).toEqual([]);
    });

    it("still discovers and kills isolated group orphans when leader exits between startTime() and processes()", async () => {
        let orphanAlive = true;
        const signals: Array<{ pids: number[]; force: boolean }> = [];
        const stopper = createProcessStopper({
            termGraceMs: 20,
            killGraceMs: 20,
            pollMs: 5,
            ops: {
                // Initial startTime(42) sees original leader before it exits
                startTime: async (pid) => {
                    if (pid === 42) return 1_700_000_000;
                    if (pid === 44 && orphanAlive) return 1_700_000_002;
                    return null;
                },
                // By the time processes() runs, leader 42 already exited; reparented orphan 44 remains in pgid 42!
                processes: async () => [
                    ...(orphanAlive
                        ? [{ pid: 44, ppid: 1, pgid: 42, startedSec: 1_700_000_002 }]
                        : []),
                ],
                signal: async (pids, force) => {
                    signals.push({ pids: [...pids], force });
                    if (pids.includes(44)) {
                        orphanAlive = false;
                    }
                    return "sent";
                },
            },
        });

        const outcome = await stopper(42, new Date(1_700_000_000 * 1000).toISOString(), {
            isolatedProcessGroup: true,
        });
        expect(outcome).toEqual({ status: "stopped" });
        expect(orphanAlive).toBe(false);
        expect(signals.some((s) => s.pids.includes(44))).toBe(true);
    });

    it("stops surviving Windows descendants when parent exits between startTime() and processes() while skipping stale pre-parent links", async () => {
        let childAlive = true;
        let staleAlive = true;
        const signals: Array<{ pids: number[]; force: boolean }> = [];
        const stopper = createProcessStopper({
            termGraceMs: 20,
            killGraceMs: 20,
            pollMs: 5,
            ops: {
                singlePhaseForce: true,
                startTime: async (pid) => (pid === 42 ? 1_700_000_000 : null),
                processes: async () => [
                    // Stale pre-parent process (started BEFORE parent 42) must NOT be signaled
                    ...(staleAlive ? [{ pid: 40, ppid: 42, startedMs: 1_699_999_990_000 }] : []),
                    // Real child started AFTER parent 42 (whose row is now missing) MUST be killed!
                    ...(childAlive ? [{ pid: 43, ppid: 42, startedMs: 1_700_000_001_000 }] : []),
                ],
                signal: async (pids, force) => {
                    signals.push({ pids: [...pids], force });
                    if (pids.includes(43)) childAlive = false;
                    if (pids.includes(40)) staleAlive = false;
                    return "sent";
                },
            },
        });

        const outcome = await stopper(42, new Date(1_700_000_000 * 1000).toISOString());
        expect(outcome).toEqual({ status: "stopped" });
        expect(childAlive).toBe(false);
        expect(staleAlive).toBe(true);
        expect(signals).toEqual([{ pids: [43], force: false }]);
    });

    it("invalidates a tracked POSIX PGID when its captured leader PID is reused on retry", async () => {
        let attempt = 0;
        let parentAlive = true;
        let origSubLeaderAlive = true;
        let origWorkerAlive = true;
        let reusedLeaderAlive = false;
        let unrelatedMemberAlive = false;
        const signals: Array<{ pids: number[]; force: boolean }> = [];

        const stopper = createProcessStopper({
            termGraceMs: 0,
            killGraceMs: 0,
            pollMs: 1,
            ops: {
                startTime: async (pid) => {
                    if (pid === 42 && parentAlive) return 1_700_000_000;
                    if (pid === 43 && origSubLeaderAlive) return 1_700_000_001;
                    if (pid === 43 && reusedLeaderAlive) return 1_700_000_090;
                    if (pid === 44 && origWorkerAlive) return 1_700_000_002;
                    if (pid === 99 && unrelatedMemberAlive) return 1_700_000_091;
                    return null;
                },
                processes: async () => [
                    ...(parentAlive
                        ? [{ pid: 42, ppid: 1, pgid: 42, startedSec: 1_700_000_000 }]
                        : []),
                    ...(origSubLeaderAlive
                        ? [{ pid: 43, ppid: 42, pgid: 43, startedSec: 1_700_000_001 }]
                        : []),
                    ...(origWorkerAlive
                        ? [{ pid: 44, ppid: 43, pgid: 43, startedSec: 1_700_000_002 }]
                        : []),
                    // On retry, PID 43 was reused as a new unrelated PGID leader with member 99!
                    ...(reusedLeaderAlive
                        ? [{ pid: 43, ppid: 1, pgid: 43, startedSec: 1_700_000_090 }]
                        : []),
                    ...(unrelatedMemberAlive
                        ? [{ pid: 99, ppid: 43, pgid: 43, startedSec: 1_700_000_091 }]
                        : []),
                ],
                signal: async (pids, force) => {
                    signals.push({ pids: [...pids], force });
                    if (attempt === 1) {
                        // First stop attempt kills parent 42 and sub-leader 43, leaving worker 44 alive
                        parentAlive = false;
                        origSubLeaderAlive = false;
                        return "sent";
                    }
                    if (pids.includes(44)) origWorkerAlive = false;
                    if (pids.includes(43)) reusedLeaderAlive = false;
                    if (pids.includes(99)) unrelatedMemberAlive = false;
                    return "sent";
                },
            },
        });

        const regAt = new Date(1_700_000_000 * 1000).toISOString();
        attempt = 1;
        const first = await stopper(42, regAt, { isolatedProcessGroup: true });
        expect(first.status).toBe("failed");

        // Before retry, PID 43 is reused by an unrelated group leader with member 99
        reusedLeaderAlive = true;
        unrelatedMemberAlive = true;
        signals.length = 0;
        attempt = 2;
        const second = await stopper(42, regAt, { isolatedProcessGroup: true });
        expect(second).toEqual({ status: "stopped" });
        expect(origWorkerAlive).toBe(false);
        expect(reusedLeaderAlive).toBe(true);
        expect(unrelatedMemberAlive).toBe(true);
        // MUST signal ONLY verified original worker 44, NEVER reused leader 43 or its member 99!
        expect(signals).toEqual([{ pids: [44], force: false }]);
    });

    it("stops surviving Windows orphan descendants when parent already exited before first startTime() lookup", async () => {
        let childAlive = true;
        let staleAlive = true;
        const signals: Array<{ pids: number[]; force: boolean }> = [];
        const stopper = createProcessStopper({
            termGraceMs: 20,
            killGraceMs: 20,
            pollMs: 5,
            ops: {
                singlePhaseForce: true,
                // Parent 42 already exited BEFORE first startTime() lookup
                startTime: async () => null,
                processes: async () => [
                    ...(staleAlive ? [{ pid: 40, ppid: 42, startedMs: 1_699_999_990_000 }] : []),
                    ...(childAlive ? [{ pid: 43, ppid: 42, startedMs: 1_700_000_001_000 }] : []),
                ],
                signal: async (pids, force) => {
                    signals.push({ pids: [...pids], force });
                    if (pids.includes(43)) childAlive = false;
                    if (pids.includes(40)) staleAlive = false;
                    return "sent";
                },
            },
        });

        const outcome = await stopper(42, new Date(1_700_000_000 * 1000).toISOString(), {
            scanOrphansOnExit: true,
        });
        expect(outcome).toEqual({ status: "stopped" });
        expect(childAlive).toBe(false);
        expect(staleAlive).toBe(true);
        expect(signals).toEqual([{ pids: [43], force: false }]);
    });

    it("validates cached POSIX PGID leader identities before expanding them on retry while root is still alive", async () => {
        let attempt = 0;
        const parentAlive = true;
        let origSubLeaderAlive = true;
        let reusedSubLeaderAlive = false;
        let unrelatedChildAlive = false;
        const signals: Array<{ pids: number[]; force: boolean }> = [];

        const stopper = createProcessStopper({
            termGraceMs: 0,
            killGraceMs: 0,
            pollMs: 1,
            ops: {
                startTime: async (pid) => {
                    if (pid === 42 && parentAlive) return 1_700_000_000;
                    if (pid === 43 && origSubLeaderAlive) return 1_700_000_001;
                    if (pid === 43 && reusedSubLeaderAlive) return 1_700_000_090;
                    if (pid === 99 && unrelatedChildAlive) return 1_700_000_091;
                    return null;
                },
                processes: async () => [
                    ...(parentAlive
                        ? [{ pid: 42, ppid: 1, pgid: 42, startedSec: 1_700_000_000 }]
                        : []),
                    ...(origSubLeaderAlive
                        ? [{ pid: 43, ppid: 42, pgid: 43, startedSec: 1_700_000_001 }]
                        : []),
                    ...(reusedSubLeaderAlive
                        ? [{ pid: 43, ppid: 1, pgid: 43, startedSec: 1_700_000_090 }]
                        : []),
                    ...(unrelatedChildAlive
                        ? [{ pid: 99, ppid: 43, pgid: 43, startedSec: 1_700_000_091 }]
                        : []),
                ],
                signal: async (pids, force) => {
                    signals.push({ pids: [...pids], force });
                    if (attempt === 1) {
                        // First stop kills sub-leader 43, while root 42 survives so retry enters root-alive path
                        origSubLeaderAlive = false;
                        return "sent";
                    }
                    if (pids.includes(43)) reusedSubLeaderAlive = false;
                    if (pids.includes(99)) unrelatedChildAlive = false;
                    return "sent";
                },
            },
        });

        const regAt = new Date(1_700_000_000 * 1000).toISOString();
        attempt = 1;
        const first = await stopper(42, regAt, { isolatedProcessGroup: true });
        expect(first.status).toBe("failed");

        // Before retry (root 42 is STILL alive!), PID 43 is reused by an unrelated PGID leader + child 99
        reusedSubLeaderAlive = true;
        unrelatedChildAlive = true;
        signals.length = 0;
        attempt = 2;
        await stopper(42, regAt, { isolatedProcessGroup: true });

        // Neither reused leader 43 nor its unrelated child 99 may ever be signaled!
        expect(reusedSubLeaderAlive).toBe(true);
        expect(unrelatedChildAlive).toBe(true);
        expect(signals.every((s) => !s.pids.includes(43) && !s.pids.includes(99))).toBe(true);
    });

    it("merges uncaptured Windows orphan children on retry after post-kill scan failure", async () => {
        let processCalls = 0;
        let parentAlive = true;
        let lateChildAlive = false;
        const signals: Array<{ pids: number[]; force: boolean }> = [];

        const stopper = createProcessStopper({
            termGraceMs: 20,
            killGraceMs: 20,
            pollMs: 5,
            ops: {
                singlePhaseForce: true,
                startTime: async (pid) => (pid === 42 && parentAlive ? 1_700_000_000 : null),
                processes: async () => {
                    processCalls += 1;
                    // Call 1: initial capture sees only parent 42
                    // Call 2: post-kill scan throws after parent 42 forked lateChild 43 and exited!
                    if (processCalls === 2) {
                        throw new Error("transient CIM scan failure");
                    }
                    return [
                        ...(parentAlive
                            ? [{ pid: 42, ppid: 1, startedMs: 1_700_000_000_000 }]
                            : []),
                        ...(lateChildAlive
                            ? [{ pid: 43, ppid: 42, startedMs: 1_700_000_002_000 }]
                            : []),
                    ];
                },
                signal: async (pids, force) => {
                    signals.push({ pids: [...pids], force });
                    if (pids.includes(42)) {
                        parentAlive = false;
                        lateChildAlive = true;
                    }
                    if (pids.includes(43)) {
                        lateChildAlive = false;
                    }
                    return "sent";
                },
            },
        });

        const regAt = new Date(1_700_000_000 * 1000).toISOString();
        await expectRejects(stopper(42, regAt, { scanOrphansOnExit: true }), /transient CIM scan/);

        // Retry takes the retained-tree branch (parent 42 is now gone) and MUST still discover & kill 43!
        const retryOutcome = await stopper(42, regAt, { scanOrphansOnExit: true });
        expect(retryOutcome).toEqual({ status: "stopped" });
        expect(lateChildAlive).toBe(false);
        expect(signals.some((s) => s.pids.includes(43))).toBe(true);
    });

    it("discovers and kills a late Windows grandchild spawned by a child right before taskkill kills that child on retry", async () => {
        let attempt = 0;
        let parentAlive = true;
        let childAlive = true;
        let lateGrandchildAlive = false;
        let staleLinkAlive = true;
        const signals: Array<{ pids: number[]; force: boolean }> = [];

        const stopper = createProcessStopper({
            termGraceMs: 10,
            killGraceMs: 20,
            pollMs: 5,
            ops: {
                singlePhaseForce: true,
                startTime: async (pid) => (pid === 42 && parentAlive ? 1_700_000_000 : null),
                processes: async () => [
                    ...(parentAlive ? [{ pid: 42, ppid: 1, startedMs: 1_700_000_000_000 }] : []),
                    ...(childAlive ? [{ pid: 43, ppid: 42, startedMs: 1_700_000_001_000 }] : []),
                    // Stale pre-child process pointing at ppid 43 (must NOT be killed)
                    ...(staleLinkAlive
                        ? [{ pid: 41, ppid: 43, startedMs: 1_699_999_995_000 }]
                        : []),
                    // Late grandchild spawned by child 43 right before child 43 exited on retry!
                    ...(lateGrandchildAlive
                        ? [{ pid: 44, ppid: 43, startedMs: 1_700_000_005_000 }]
                        : []),
                ],
                signal: async (pids, force) => {
                    signals.push({ pids: [...pids], force });
                    if (attempt === 1) {
                        // First stop kills parent 42, but child 43 survives (e.g. taskkill timeout)
                        parentAlive = false;
                        return "sent";
                    }
                    if (pids.includes(43)) {
                        // On retry, child 43 spawns grandchild 44 right before exiting!
                        childAlive = false;
                        lateGrandchildAlive = true;
                    }
                    if (pids.includes(44)) {
                        lateGrandchildAlive = false;
                    }
                    if (pids.includes(41)) {
                        staleLinkAlive = false;
                    }
                    return "sent";
                },
            },
        });

        const regAt = new Date(1_700_000_000 * 1000).toISOString();
        attempt = 1;
        const first = await stopper(42, regAt, { scanOrphansOnExit: true });
        expect(first.status).toBe("failed");

        // Retry kills child 43; post-kill scan MUST follow child 43's captured startedMs to kill 44!
        attempt = 2;
        signals.length = 0;
        const second = await stopper(42, regAt, { scanOrphansOnExit: true });
        expect(second).toEqual({ status: "stopped" });
        expect(childAlive).toBe(false);
        expect(lateGrandchildAlive).toBe(false);
        expect(staleLinkAlive).toBe(true);
        expect(signals.some((s) => s.pids.includes(44))).toBe(true);
        expect(signals.every((s) => !s.pids.includes(41))).toBe(true);
    });

    it("remembers reused Windows PIDs across retries so replacement children are never signaled after replacement exits", async () => {
        let attempt = 0;
        let parentAlive = true;
        let origChild43Alive = true;
        let origChild44Alive = true;
        let replacement43Alive = false;
        let replacementChild99Alive = false;
        const signals: Array<{ pids: number[]; force: boolean }> = [];

        const stopper = createProcessStopper({
            termGraceMs: 0,
            killGraceMs: 0,
            pollMs: 1,
            ops: {
                singlePhaseForce: true,
                startTime: async (pid) => (pid === 42 && parentAlive ? 1_700_000_000 : null),
                processes: async () => [
                    ...(parentAlive ? [{ pid: 42, ppid: 1, startedMs: 1_700_000_000_000 }] : []),
                    ...(origChild43Alive
                        ? [{ pid: 43, ppid: 42, startedMs: 1_700_000_001_000 }]
                        : []),
                    ...(origChild44Alive
                        ? [{ pid: 44, ppid: 42, startedMs: 1_700_000_002_000 }]
                        : []),
                    ...(replacement43Alive
                        ? [{ pid: 43, ppid: 1, startedMs: 1_700_000_050_000 }]
                        : []),
                    ...(replacementChild99Alive
                        ? [{ pid: 99, ppid: 43, startedMs: 1_700_000_051_000 }]
                        : []),
                ],
                signal: async (pids, force) => {
                    signals.push({ pids: [...pids], force });
                    if (attempt === 1) {
                        // First stop kills parent 42 and child 43, leaving child 44 alive
                        parentAlive = false;
                        origChild43Alive = false;
                        return "sent";
                    }
                    if (attempt === 2) {
                        // Retry 1 still fails to kill child 44; detects PID 43 was reused!
                        return "sent";
                    }
                    if (pids.includes(44)) origChild44Alive = false;
                    if (pids.includes(99)) replacementChild99Alive = false;
                    return "sent";
                },
            },
        });

        const regAt = new Date(1_700_000_000 * 1000).toISOString();
        attempt = 1;
        expect((await stopper(42, regAt, { scanOrphansOnExit: true })).status).toBe("failed");

        // Retry 1: PID 43 is reused by replacement43 (which spawns unrelated child 99); child 44 still survives
        replacement43Alive = true;
        replacementChild99Alive = true;
        attempt = 2;
        expect((await stopper(42, regAt, { scanOrphansOnExit: true })).status).toBe("failed");

        // Before Retry 2: replacement43 exits, leaving unrelated replacementChild99 with ppid: 43!
        replacement43Alive = false;
        signals.length = 0;
        attempt = 3;
        expect(await stopper(42, regAt, { scanOrphansOnExit: true })).toEqual({
            status: "stopped",
        });
        expect(origChild44Alive).toBe(false);
        expect(replacementChild99Alive).toBe(true);
        // MUST signal ONLY original child 44, NEVER replacementChild99!
        expect(signals).toEqual([{ pids: [44], force: false }]);
    });

    it("remembers reused Windows root PID across retries so replacement children are never scanned as orphans", async () => {
        let origParentAlive = true;
        let origChild44Alive = true;
        let replacementRoot42Alive = false;
        let replacementChild99Alive = false;
        let attempt = 0;
        const signals: Array<{ pids: number[]; force: boolean }> = [];

        const stopper = createProcessStopper({
            termGraceMs: 0,
            killGraceMs: 0,
            pollMs: 1,
            ops: {
                singlePhaseForce: true,
                startTime: async (pid) => {
                    if (pid !== 42) return null;
                    if (origParentAlive) return 1_700_000_000;
                    if (replacementRoot42Alive) return 1_700_000_050;
                    return null;
                },
                processes: async () => [
                    ...(origParentAlive
                        ? [{ pid: 42, ppid: 1, startedMs: 1_700_000_000_000 }]
                        : []),
                    ...(origChild44Alive
                        ? [{ pid: 44, ppid: 42, startedMs: 1_700_000_002_000 }]
                        : []),
                    ...(replacementRoot42Alive
                        ? [{ pid: 42, ppid: 1, startedMs: 1_700_000_050_000 }]
                        : []),
                    ...(replacementChild99Alive
                        ? [{ pid: 99, ppid: 42, startedMs: 1_700_000_051_000 }]
                        : []),
                ],
                signal: async (pids, force) => {
                    signals.push({ pids: [...pids], force });
                    if (attempt === 1) {
                        origParentAlive = false;
                        return "sent";
                    }
                    if (attempt === 2) {
                        return "sent";
                    }
                    if (pids.includes(44)) origChild44Alive = false;
                    if (pids.includes(99)) replacementChild99Alive = false;
                    return "sent";
                },
            },
        });

        const regAt = new Date(1_700_000_000 * 1000).toISOString();
        attempt = 1;
        expect((await stopper(42, regAt, { scanOrphansOnExit: true })).status).toBe("failed");

        // Retry 1: root PID 42 is reused by replacement42 (which spawns unrelated child 99)
        replacementRoot42Alive = true;
        replacementChild99Alive = true;
        attempt = 2;
        expect((await stopper(42, regAt, { scanOrphansOnExit: true })).status).toBe("failed");

        // Before Retry 2: replacement42 exits, leaving unrelated replacementChild99 with ppid: 42!
        replacementRoot42Alive = false;
        signals.length = 0;
        attempt = 3;
        expect(await stopper(42, regAt, { scanOrphansOnExit: true })).toEqual({
            status: "stopped",
        });
        expect(origChild44Alive).toBe(false);
        expect(replacementChild99Alive).toBe(true);
        expect(signals).toEqual([{ pids: [44], force: false }]);
    });

    it("captures descendants without signaling on captureOnly so a later stop after parent crash kills separate-pgid tools", async () => {
        const startSec = 1_700_000_000;
        let parentAlive = true;
        let toolAlive = true;
        const signals: Array<{ pids: number[]; force: boolean }> = [];

        const stopper = createProcessStopper({
            termGraceMs: 20,
            killGraceMs: 20,
            pollMs: 5,
            ops: {
                startTime: async (pid) => {
                    if (pid === 42 && parentAlive) return startSec;
                    if (pid === 99 && toolAlive) return startSec;
                    return null;
                },
                processes: async () => [
                    { pid: process.pid, ppid: 1, pgid: process.pid },
                    ...(parentAlive
                        ? [{ pid: 42, ppid: process.pid, pgid: 42, startedSec: startSec }]
                        : []),
                    ...(toolAlive
                        ? [
                              {
                                  pid: 99,
                                  ppid: parentAlive ? 42 : 1,
                                  pgid: 99,
                                  startedSec: startSec,
                              },
                          ]
                        : []),
                ],
                signal: async (pids, force) => {
                    signals.push({ pids: [...pids], force });
                    if (pids.includes(99)) toolAlive = false;
                    if (pids.includes(42)) parentAlive = false;
                    return "sent";
                },
            },
        });

        expect(stopper.supportsCaptureOnly).toBe(true);
        const regAt = new Date(startSec * 1000).toISOString();

        // Snapshot while parent and separate-pgid tool are alive -> must NOT signal anything.
        expect(await stopper(42, regAt, { captureOnly: true, isolatedProcessGroup: true })).toEqual(
            { status: "stopped" },
        );
        expect(signals).toEqual([]);
        expect(parentAlive).toBe(true);
        expect(toolAlive).toBe(true);

        // Parent crashes unexpectedly; tool reparents to PID 1 in its own pgid (99 !== 42).
        parentAlive = false;
        expect(await stopper(42, regAt, { isolatedProcessGroup: true })).toEqual({
            status: "stopped",
        });
        expect(toolAlive).toBe(false);
        expect(signals).toEqual([{ pids: [99], force: false }]);
    });
});

function fakeRunner(respond: (command: string[]) => CommandResult): {
    run: CommandRunner;
    commands: string[][];
} {
    const commands: string[][] = [];
    return {
        commands,
        run: (command) => {
            commands.push(command);
            return Promise.resolve(respond(command));
        },
    };
}

function osError(code: string): Error {
    return Object.assign(new Error(code), { code });
}

/** A kill that records its calls and throws the given code for the given pids. */
function fakeKill(errors: Record<number, string> = {}): { kill: Kill; calls: unknown[][] } {
    const calls: unknown[][] = [];
    return {
        calls,
        kill: (pid, signal) => {
            calls.push([pid, signal]);
            const code = errors[pid];
            if (code) throw osError(code);
        },
    };
}

describe("createPosixProcessOps", () => {
    it("reads the start time from lstart in UTC", async () => {
        const { run, commands } = fakeRunner(() => ({
            exitCode: 0,
            stdout: "Sun Oct 11 17:58:30 2026\n",
        }));
        const ops = createPosixProcessOps(run, fakeKill().kill);
        expect(await ops.startTime(42)).toBe(Date.UTC(2026, 9, 11, 17, 58, 30) / 1000);
        expect(commands).toEqual([["ps", "-o", "lstart=", "-p", "42"]]);
    });

    it("parses a single-digit day", async () => {
        const { run } = fakeRunner(() => ({ exitCode: 0, stdout: "Thu Oct  1 09:05:03 2026\n" }));
        expect(await createPosixProcessOps(run, fakeKill().kill).startTime(42)).toBe(
            Date.UTC(2026, 9, 1, 9, 5, 3) / 1000,
        );
    });

    it("returns null when ps fails and the pid does not exist", async () => {
        const { run } = fakeRunner(() => ({ exitCode: 1, stdout: "" }));
        const { kill, calls } = fakeKill({ 42: "ESRCH" });
        expect(await createPosixProcessOps(run, kill).startTime(42)).toBeNull();
        expect(calls).toEqual([[42, 0]]);
    });

    it("throws when ps fails or prints garbage for a pid that exists", async () => {
        const failing = fakeRunner(() => ({ exitCode: 1, stdout: "" }));
        await expectRejects(
            createPosixProcessOps(failing.run, fakeKill().kill).startTime(42),
            "Could not read the start time of pid 42",
        );
        const garbage = fakeRunner(() => ({ exitCode: 0, stdout: "dim. 11 oct. 2026\n" }));
        await expectRejects(
            createPosixProcessOps(garbage.run, fakeKill({ 42: "EPERM" }).kill).startTime(42),
            "Could not read the start time of pid 42",
        );
    });

    it("reads one process table snapshot and leaves zombies out", async () => {
        const { run, commands } = fakeRunner(() => ({
            exitCode: 0,
            stdout: "    1     0     1 Ss   Sun Oct 11 17:58:30 2026\n   42     1    42 S    Sun Oct 11 17:58:31 2026\n   43    42    42 Z+   Sun Oct 11 17:58:32 2026\n",
        }));
        const expectedStart = Date.UTC(2026, 9, 11, 17, 58, 30) / 1000;
        expect(await createPosixProcessOps(run, fakeKill().kill).processes()).toEqual([
            { pid: 1, ppid: 0, pgid: 1, startedSec: expectedStart },
            { pid: 42, ppid: 1, pgid: 42, startedSec: expectedStart + 1 },
        ]);
        expect(commands).toEqual([["ps", "-A", "-o", "pid=,ppid=,pgid=,stat=,lstart="]]);
    });

    it("throws instead of reporting an empty table when ps fails", async () => {
        for (const result of [
            { exitCode: 1, stdout: "" },
            { exitCode: 0, stdout: "" },
        ]) {
            const { run } = fakeRunner(() => result);
            await expectRejects(
                createPosixProcessOps(run, fakeKill().kill).processes(),
                "Could not list processes",
            );
        }
    });

    it("signals in order, skips exited pids, and stops at the first refusal", async () => {
        const { run } = fakeRunner(() => ({ exitCode: 0, stdout: "" }));

        const skipping = fakeKill({ 42: "ESRCH" });
        const posixOps = createPosixProcessOps(run, skipping.kill);
        expect(posixOps.singlePhaseForce).toBeUndefined();
        expect(await posixOps.signal([42, 43], false)).toBe("sent");
        expect(skipping.calls).toEqual([
            [42, "SIGTERM"],
            [43, "SIGTERM"],
        ]);

        const refusing = fakeKill({ 42: "EPERM" });
        expect(await createPosixProcessOps(run, refusing.kill).signal([42, 43], true)).toBe(
            "denied",
        );
        expect(refusing.calls).toEqual([[42, "SIGKILL"]]);
    });
});

describe("createDarwinProcessOps", () => {
    const psFails = {
        run: () => Promise.reject(new Error("ps was started")),
        kill: fakeKill().kill,
    };

    it("answers from the process table without starting ps", async () => {
        const rows = [{ pid: 42, ppid: 1, pgid: 42, startedSec: 100 }];
        const ops = createDarwinProcessOps(
            { startTime: (pid) => (pid === 42 ? 100 : null), processes: () => rows },
            createPosixProcessOps(psFails.run, psFails.kill),
        );
        expect(await ops.startTime(42)).toBe(100);
        expect(await ops.startTime(43)).toBeNull();
        expect(await ops.processes()).toEqual(rows);
    });

    it("asks ps when the process table can't be read", async () => {
        const broken = () => {
            throw new Error("sysctl failed");
        };
        const { run } = fakeRunner((command) => ({
            exitCode: 0,
            stdout: `${command.includes("-A") ? "42 1 42 S " : ""}Sun Oct 11 17:58:30 2026\n`,
        }));
        const ops = createDarwinProcessOps(
            { startTime: broken, processes: broken },
            createPosixProcessOps(run, fakeKill().kill),
        );
        const startedSec = Date.UTC(2026, 9, 11, 17, 58, 30) / 1000;
        expect(await ops.startTime(42)).toBe(startedSec);
        expect(await ops.processes()).toEqual([{ pid: 42, ppid: 1, pgid: 42, startedSec }]);
    });
});

describe.skipIf(process.platform !== "darwin")("darwinProcessTable", () => {
    it("agrees with ps about a live process, its parent, group and start", async () => {
        const child = Bun.spawn(["sleep", "30"]);
        try {
            const fromPs = (await createPosixProcessOps().processes()).find(
                (row) => row.pid === child.pid,
            );
            expect(fromPs).toBeDefined();
            const row = darwinProcessTable.processes().find((each) => each.pid === child.pid);
            expect(row).toEqual(fromPs);
            expect(darwinProcessTable.startTime(child.pid)).toBe(fromPs?.startedSec ?? -1);
        } finally {
            child.kill("SIGKILL");
            await child.exited;
        }
        expect(darwinProcessTable.startTime(child.pid)).toBeNull();
        expect(darwinProcessTable.processes().some((each) => each.pid === child.pid)).toBe(false);
    });
});

describe("createWindowsProcessOps", () => {
    it("reads the start time through PowerShell", async () => {
        const { run, commands } = fakeRunner(() => ({ exitCode: 0, stdout: "1791720005\r\n" }));
        expect(await createWindowsProcessOps(run).startTime(42)).toBe(1791720005);
        expect(commands[0].slice(0, 4)).toEqual([
            "powershell",
            "-NoProfile",
            "-NonInteractive",
            "-Command",
        ]);
        expect(commands[0][4]).toContain("Get-Process -Id 42");
    });

    it("returns null for a missing process and throws when it can't tell", async () => {
        const missing = fakeRunner(() => ({ exitCode: 0, stdout: "missing\r\n" }));
        expect(await createWindowsProcessOps(missing.run).startTime(42)).toBeNull();

        const broken = fakeRunner(() => ({ exitCode: 1, stdout: "" }));
        await expectRejects(
            createWindowsProcessOps(broken.run).startTime(42),
            "Could not read the start time of pid 42",
        );
    });

    it("reads the process table with creation times", async () => {
        const { run, commands } = fakeRunner(() => ({
            exitCode: 0,
            stdout: "4 0 0\r\n42 1 1791720000000\r\n43 42 1791720001000\r\n",
        }));
        expect(await createWindowsProcessOps(run).processes()).toEqual([
            { pid: 4, ppid: 0, startedMs: 0 },
            { pid: 42, ppid: 1, startedMs: 1791720000000 },
            { pid: 43, ppid: 42, startedMs: 1791720001000 },
        ]);
        expect(commands[0][4]).toContain("Win32_Process");
    });

    it("throws when the process table can't be read", async () => {
        const { run } = fakeRunner(() => ({ exitCode: 1, stdout: "" }));
        await expectRejects(createWindowsProcessOps(run).processes(), "Could not list processes");
    });

    it("forces each pid separately, without /T", async () => {
        const { run, commands } = fakeRunner(() => ({ exitCode: 0, stdout: "" }));
        const windowsOps = createWindowsProcessOps(run);
        expect(windowsOps.singlePhaseForce).toBe(true);
        expect(await windowsOps.signal([42, 43], false)).toBe("sent");
        expect(commands).toEqual([
            ["taskkill", "/PID", "42", "/F"],
            ["taskkill", "/PID", "43", "/F"],
        ]);
    });

    it("counts a failed taskkill as refused only while the pid is still listed", async () => {
        const { run, commands } = fakeRunner((command) => {
            if (command[0] === "taskkill")
                return { exitCode: command[2] === "42" ? 128 : 1, stdout: "" };
            // 42 already exited; 43 is still there.
            return { exitCode: 0, stdout: "1 0 0\r\n43 1 1791720001000\r\n" };
        });
        expect(await createWindowsProcessOps(run).signal([42, 43, 44], true)).toBe("denied");
        expect(commands.filter((c) => c[0] === "taskkill").map((c) => c[2])).toEqual(["42", "43"]);
    });
});

describe.skipIf(process.platform === "win32")("process stopper on real processes", () => {
    const ops = createPosixProcessOps();
    const stopper = createProcessStopper({ termGraceMs: 2000, killGraceMs: 1000, pollMs: 20 });
    const spawned: Array<{ kill(signal?: number): void }> = [];
    const strays: number[] = [];

    afterEach(() => {
        for (const proc of spawned.splice(0)) proc.kill(9);
        for (const pid of strays.splice(0)) {
            try {
                process.kill(pid, "SIGKILL");
            } catch {
                // Already gone.
            }
        }
    });

    function spawnSh(script: string) {
        const proc = Bun.spawn(["sh", "-c", script], { stdout: "pipe", stderr: "ignore" });
        spawned.push(proc);
        return proc;
    }

    async function running(pids: number[]): Promise<number[]> {
        const live = new Set((await ops.processes()).map((row) => row.pid));
        return pids.filter((pid) => live.has(pid));
    }

    async function waitForChild(parent: number): Promise<number> {
        for (let attempt = 0; attempt < 100; attempt++) {
            const child = (await ops.processes()).find((row) => row.ppid === parent);
            if (child) return child.pid;
            await Bun.sleep(20);
        }
        throw new Error(`Process ${parent} never got a child`);
    }

    it("stops the registered process and its children", async () => {
        const parent = spawnSh("sleep 30 & wait");
        const tree = [parent.pid, await waitForChild(parent.pid)];
        strays.push(...tree);

        expect(await stopper(parent.pid, new Date().toISOString())).toEqual({ status: "stopped" });
        expect(await running(tree)).toEqual([]);
    });

    it("kills a tree that ignores SIGTERM", async () => {
        // An ignored signal stays ignored across fork and exec, so the sleep ignores TERM too.
        const parent = spawnSh('trap "" TERM; sleep 30 & wait');
        const tree = [parent.pid, await waitForChild(parent.pid)];
        strays.push(...tree);
        const quick = createProcessStopper({ termGraceMs: 200, killGraceMs: 1000, pollMs: 20 });

        expect(await quick(parent.pid, new Date().toISOString())).toEqual({ status: "stopped" });
        expect(await running(tree)).toEqual([]);
    });

    it("reports a pid that is not running as gone", async () => {
        const done = Bun.spawn(["true"]);
        await done.exited;
        expect(await stopper(done.pid, new Date().toISOString())).toEqual({ status: "gone" });
    });

    it("leaves a process alone when it started after the record was registered", async () => {
        const registeredAt = new Date(Date.now() - 10_000).toISOString();
        const proc = Bun.spawn(["sleep", "30"]);
        spawned.push(proc);

        expect(await stopper(proc.pid, registeredAt)).toEqual({ status: "reused" });
        expect(await running([proc.pid])).toEqual([proc.pid]);
    });

    it("reads the same start second as the clock for a process just started", async () => {
        const before = Math.floor(Date.now() / 1000);
        const proc = Bun.spawn(["sleep", "30"]);
        spawned.push(proc);
        const started = await ops.startTime(proc.pid);
        const after = Math.floor(Date.now() / 1000);

        expect(started).not.toBeNull();
        expect(started).toBeGreaterThanOrEqual(before);
        expect(started).toBeLessThanOrEqual(after);
    });

    it("does not signal the registered process's parent", async () => {
        // The wrapper stands in for the agent's shell: it must survive the stop.
        const wrapper = spawnSh("sleep 30 & echo $!; wait; sleep 30");
        const reader = wrapper.stdout.getReader();
        const { value } = await reader.read();
        reader.releaseLock();
        const child = Number(new TextDecoder().decode(value).trim());
        expect(child).toBeGreaterThan(0);
        strays.push(child);

        expect(await stopper(child, new Date().toISOString())).toEqual({ status: "stopped" });
        expect(await running([child])).toEqual([]);
        expect(await running([wrapper.pid])).toEqual([wrapper.pid]);
    });

    it("stops a reparented grandchild in an isolated detached POSIX process group", async () => {
        const { spawn } = await import("child_process");
        const parent = spawn("sh", ["-c", "(sleep 30 & echo $!) && sleep 30"], {
            stdio: ["ignore", "pipe", "ignore"],
            detached: true,
        });
        const parentPid = parent.pid ?? 0;
        expect(parentPid).toBeGreaterThan(0);
        strays.push(parentPid);

        const grandchildPid = await new Promise<number>((resolve, reject) => {
            let buf = "";
            parent.stdout?.on("data", (chunk: Buffer) => {
                buf += chunk.toString("utf8");
                const line = buf.trim();
                if (/^\d+$/.test(line)) resolve(Number(line));
            });
            parent.once("error", reject);
        });
        strays.push(grandchildPid);

        // Wait until the intermediate subshell exits so grandchildPid is reparented to PID 1
        for (let i = 0; i < 50; i++) {
            const row = (await ops.processes()).find((r) => r.pid === grandchildPid);
            if (row && row.ppid === 1 && row.pgid === parentPid) break;
            await Bun.sleep(20);
        }

        expect(
            await stopper(parentPid, new Date().toISOString(), { isolatedProcessGroup: true }),
        ).toEqual({ status: "stopped" });
        expect(await running([parentPid, grandchildPid])).toEqual([]);
    });
});

describe("createRegisteredProcessCheck", () => {
    const registeredAt = "2026-10-30T10:00:00.500Z";
    const registeredSec = Date.parse("2026-10-30T10:00:00.000Z") / 1000;
    const gone = Object.assign(new Error("gone"), { code: "ESRCH" });

    it("tells the registered process from a missing one and from a later one with its pid", async () => {
        const starts = new Map<number, number | null>([
            [7, registeredSec],
            [8, registeredSec + 1],
            [9, null],
        ]);
        const isRunning = createRegisteredProcessCheck(
            { startTime: async (pid) => starts.get(pid) ?? null },
            (pid) => {
                if (pid === 10) throw gone;
            },
        );
        expect(await isRunning(7, registeredAt)).toBe(true);
        expect(await isRunning(8, registeredAt)).toBe(false);
        expect(await isRunning(9, registeredAt)).toBe(false);
        expect(await isRunning(10, registeredAt)).toBe(false);
    });

    it("reads the start time once, and takes a process it can't read for running", async () => {
        let reads = 0;
        let alive = true;
        const kill: Kill = () => {
            if (!alive) throw gone;
        };
        const isRunning = createRegisteredProcessCheck(
            {
                startTime: async () => {
                    reads += 1;
                    if (reads === 1) throw new Error("ps failed");
                    return registeredSec;
                },
            },
            kill,
        );
        for (let i = 0; i < 4; i++) expect(await isRunning(7, registeredAt)).toBe(true);
        expect(reads).toBe(2);
        alive = false;
        expect(await isRunning(7, registeredAt)).toBe(false);
    });

    it("doesn't wait for a slow look-up, and asks for it only once at a time", async () => {
        const { promise, resolve } = Promise.withResolvers<number>();
        let reads = 0;
        const isRunning = createRegisteredProcessCheck(
            {
                startTime: () => {
                    reads += 1;
                    return promise;
                },
            },
            () => {},
        );
        const begun = Date.now();
        expect(await Promise.all([isRunning(7, registeredAt), isRunning(7, registeredAt)])).toEqual(
            [true, true],
        );
        expect(await isRunning(7, registeredAt)).toBe(true);
        expect(Date.now() - begun).toBeLessThan(1_900);
        expect(reads).toBe(1);
        resolve(registeredSec + 60);
        expect(await isRunning(7, registeredAt)).toBe(false);
    });

    it("notices after a while that the pid went to another process", async () => {
        let started = registeredSec;
        let now = 1_000;
        const isRunning = createRegisteredProcessCheck(
            { startTime: async () => started },
            () => {},
            () => now,
        );
        expect(await isRunning(7, registeredAt)).toBe(true);
        started = registeredSec + 60;
        now += 10_000;
        expect(await isRunning(7, registeredAt)).toBe(false);
    });
});
