import { describe, expect, test } from "bun:test";
import { EventEmitter } from "events";
import {
    createBeforeQuitCoordinator,
    stopBackendProcessGracefully,
    type ShutdownTargetProcess,
} from "./backend-shutdown";

function createFakeProcess(): EventEmitter &
    ShutdownTargetProcess & {
        killed: boolean;
        killSignals: Array<NodeJS.Signals | number | undefined>;
    } {
    const emitter = new EventEmitter() as EventEmitter &
        ShutdownTargetProcess & {
            killed: boolean;
            killSignals: Array<NodeJS.Signals | number | undefined>;
        };
    emitter.exitCode = null;
    emitter.signalCode = null;
    emitter.killed = false;
    emitter.killSignals = [];
    emitter.kill = (signal?: NodeJS.Signals | number) => {
        emitter.killed = true;
        emitter.killSignals.push(signal);
        return true;
    };
    return emitter;
}

describe("stopBackendProcessGracefully", () => {
    test("calls POST /api/system/shutdown with Bearer token and waits for clean exit without kill()", async () => {
        const proc = createFakeProcess();
        const requests: Array<{ url: string; method?: string; auth?: string }> = [];

        await stopBackendProcessGracefully({
            proc,
            port: 4321,
            token: "secret-token",
            timeoutMs: 500,
            fetchFn: async (url, init) => {
                const headers = new Headers(init?.headers);
                requests.push({
                    url,
                    method: init?.method,
                    auth: headers.get("Authorization") ?? undefined,
                });
                setTimeout(() => {
                    proc.exitCode = 0;
                    proc.emit("exit", 0);
                }, 15);
                return new Response(JSON.stringify({ status: "shutting_down" }), { status: 202 });
            },
        });

        expect(requests).toEqual([
            {
                url: "http://127.0.0.1:4321/api/system/shutdown",
                method: "POST",
                auth: "Bearer secret-token",
            },
        ]);
        expect(proc.killed).toBe(false);
        expect(proc.exitCode).toBe(0);
    });

    test("falls back to proc.kill() if backend does not exit before timeoutMs", async () => {
        const proc = createFakeProcess();

        await stopBackendProcessGracefully({
            proc,
            port: 4321,
            token: "secret-token",
            timeoutMs: 25,
            exitAfterKillMs: 5,
            fetchFn: async () => new Response(null, { status: 202 }),
        });

        expect(proc.killed).toBe(true);
        expect(proc.killSignals).toEqual([process.platform === "win32" ? undefined : "SIGKILL"]);
    });

    test("applies timeoutMs even when the shutdown HTTP request stalls indefinitely", async () => {
        const proc = createFakeProcess();
        let aborted = false;
        const startedAt = Date.now();

        await stopBackendProcessGracefully({
            proc,
            port: 4321,
            token: "secret-token",
            timeoutMs: 30,
            exitAfterKillMs: 5,
            fetchFn: (_url, init) =>
                new Promise<Response>(() => {
                    init?.signal?.addEventListener("abort", () => {
                        aborted = true;
                    });
                }),
        });

        expect(Date.now() - startedAt).toBeLessThan(500);
        expect(aborted).toBe(true);
        expect(proc.killed).toBe(true);
        expect(proc.killSignals).toEqual([process.platform === "win32" ? undefined : "SIGKILL"]);
    });

    test("waits for the exit after a kill and says that it came", async () => {
        const proc = createFakeProcess();
        let exited = false;
        proc.kill = () => {
            setTimeout(() => {
                exited = true;
                proc.signalCode = "SIGKILL";
                proc.emit("exit");
            }, 20);
            return true;
        };

        const stopped = await stopBackendProcessGracefully({
            proc,
            port: null,
            token: null,
            timeoutMs: 5,
            exitAfterKillMs: 1_000,
        });

        expect(exited).toBe(true);
        expect(stopped).toBe(true);
    });

    test("says when the process is still there after a kill", async () => {
        const proc = createFakeProcess();

        const stopped = await stopBackendProcessGracefully({
            proc,
            port: null,
            token: null,
            timeoutMs: 5,
            exitAfterKillMs: 20,
        });

        expect(proc.killed).toBe(true);
        expect(stopped).toBe(false);
        expect(proc.listenerCount("exit")).toBe(0);
    });

    test("is a no-op if process has already exited", async () => {
        const proc = createFakeProcess();
        proc.exitCode = 0;
        let fetchCalled = false;

        await stopBackendProcessGracefully({
            proc,
            port: 4321,
            token: "secret-token",
            timeoutMs: 25,
            fetchFn: async () => {
                fetchCalled = true;
                return new Response(null, { status: 202 });
            },
        });

        expect(fetchCalled).toBe(false);
        expect(proc.killed).toBe(false);
    });

    test("is a no-op if the process was already killed by a signal", async () => {
        const proc = createFakeProcess();
        proc.signalCode = "SIGKILL";
        let fetchCalled = false;
        const started = Date.now();

        await stopBackendProcessGracefully({
            proc,
            port: 4321,
            token: "secret-token",
            timeoutMs: 500,
            fetchFn: async () => {
                fetchCalled = true;
                return new Response(null, { status: 202 });
            },
        });

        expect(fetchCalled).toBe(false);
        expect(proc.killed).toBe(false);
        expect(Date.now() - started).toBeLessThan(100);
    });

    test("createBeforeQuitCoordinator blocks repeated quit events until cleanup finishes", async () => {
        let releaseCleanup!: () => void;
        let cleanupCalls = 0;
        let quitCalls = 0;

        const handler = createBeforeQuitCoordinator({
            cleanup: () => {
                cleanupCalls += 1;
                return new Promise<void>((r) => (releaseCleanup = r));
            },
            quit: () => {
                quitCalls += 1;
                const finalEvent = {
                    prevented: false,
                    preventDefault() {
                        this.prevented = true;
                    },
                };
                handler(finalEvent);
                expect(finalEvent.prevented).toBe(false);
            },
        });

        const first = {
            prevented: false,
            preventDefault() {
                this.prevented = true;
            },
        };
        handler(first);
        expect(first.prevented).toBe(true);
        expect(cleanupCalls).toBe(1);
        expect(quitCalls).toBe(0);

        // Second quit while cleanup is still running must also be prevented.
        const second = {
            prevented: false,
            preventDefault() {
                this.prevented = true;
            },
        };
        handler(second);
        expect(second.prevented).toBe(true);
        expect(cleanupCalls).toBe(1);
        expect(quitCalls).toBe(0);

        releaseCleanup();
        await Bun.sleep(10);
        expect(quitCalls).toBe(1);
    });

    test("a refused quit cleans up nothing, and a later one is asked again", async () => {
        const answers = [false, true];
        let cleanups = 0;
        let quits = 0;
        const quitEvent = () => ({ preventDefault: () => {} });
        const handler = createBeforeQuitCoordinator({
            allowQuit: async () => answers.shift() ?? true,
            cleanup: async () => {
                cleanups += 1;
            },
            quit: () => {
                quits += 1;
            },
        });

        handler(quitEvent());
        await Bun.sleep(5);
        expect([cleanups, quits]).toEqual([0, 0]);

        handler(quitEvent());
        await Bun.sleep(5);
        expect([cleanups, quits]).toEqual([1, 1]);
    });

    test("a quit that comes while an earlier one is refused is not lost", async () => {
        let refuse!: (allowed: boolean) => void;
        const answers = [
            new Promise<boolean>((resolve) => (refuse = resolve)),
            Promise.resolve(true),
        ];
        let cleanups = 0;
        const handler = createBeforeQuitCoordinator({
            allowQuit: () => answers.shift() ?? Promise.resolve(true),
            cleanup: async () => {
                cleanups += 1;
            },
            quit: () => handler({ preventDefault: () => {} }),
        });

        handler({ preventDefault: () => {} });
        handler({ preventDefault: () => {} });
        await Bun.sleep(5);
        expect(cleanups).toBe(0);
        refuse(false);
        await Bun.sleep(5);
        expect(cleanups).toBe(1);
    });

    test("extends wait past timeoutMs while backend reports active descendant signaling and skips proc.kill()", async () => {
        const proc = createFakeProcess();
        let probeCount = 0;

        await stopBackendProcessGracefully({
            proc,
            port: 12345,
            token: "test-token",
            timeoutMs: 30,
            maxSignalingExtensionMs: 300,
            signalingPollMs: 15,
            fetchFn: async () => {
                probeCount += 1;
                if (probeCount === 2) {
                    setTimeout(() => {
                        proc.exitCode = 0;
                        proc.emit("exit");
                    }, 25);
                }
                return new Response(JSON.stringify({ status: "shutting_down", signaling: true }), {
                    status: 202,
                    headers: { "Content-Type": "application/json" },
                });
            },
        });

        expect(probeCount).toBeGreaterThanOrEqual(2);
        expect(proc.killed).toBe(false);
    });
});
