import { describe, expect, test } from "bun:test";
import {
    MSG,
    RequestRefusedError,
    WS_CLOSE_SERVICE_RESTART,
    WS_CLOSE_UNAUTHORIZED,
} from "@taskflow/shared";
import type { LifecycleSignal, LifecycleSource } from "./lifecycle";
import {
    HANDSHAKE_TIMEOUT_MS,
    MobileClient,
    type MobileClientOptions,
    type MobileWebSocketLike,
} from "./mobile-client";
import type { FetchInitLike, FetchLike } from "./types";

class FakeWebSocket implements MobileWebSocketLike {
    readyState = 0;
    readonly sent: string[] = [];
    closedWith: { code?: number; reason?: string } | null = null;
    onopen: ((event: unknown) => void) | null = null;
    onmessage: ((event: { data: unknown }) => void) | null = null;
    onclose: ((event: { code: number; reason?: string }) => void) | null = null;
    onerror: ((event: unknown) => void) | null = null;

    constructor(
        readonly url: string,
        readonly protocols: string[],
    ) {}

    send(data: string): void {
        this.sent.push(data);
    }

    close(code?: number, reason?: string): void {
        this.closedWith = { code, reason };
        this.readyState = 3;
        this.onclose?.({ code: code ?? 1000, reason });
    }

    emitOpen(): void {
        this.readyState = 1;
        this.onopen?.({});
    }

    emitMessage(payload: unknown): void {
        this.onmessage?.({ data: JSON.stringify(payload) });
    }

    emitClose(code: number, reason = ""): void {
        this.readyState = 3;
        this.onclose?.({ code, reason });
    }

    /** Answers the most recent request sent on this socket. */
    answerLast(payload: unknown = { ok: true }): void {
        const last = this.sent[this.sent.length - 1];
        if (!last) throw new Error("nothing sent");
        const { correlationId, type } = JSON.parse(last) as { correlationId: string; type: string };
        this.emitMessage({ correlationId, type, payload });
    }
}

const STABLE_CONNECTION_MS = 60_000;

class FakeScheduler {
    private nextId = 1;
    private readonly timers = new Map<number, { run: () => void; delayMs: number }>();

    readonly schedule = (run: () => void, delayMs: number): (() => void) => {
        const id = this.nextId++;
        this.timers.set(id, { run, delayMs });
        return () => {
            this.timers.delete(id);
        };
    };

    get pendingDelays(): number[] {
        return [...this.timers.values()].map((t) => t.delayMs);
    }

    /** Pending delays without the reconnect policy's 60 s stable-connection timer. */
    get clientDelays(): number[] {
        return this.pendingDelays.filter((delay) => delay !== STABLE_CONNECTION_MS);
    }

    runNext(): number | null {
        const first = this.timers.entries().next();
        if (first.done) return null;
        const [id, entry] = first.value;
        this.timers.delete(id);
        entry.run();
        return entry.delayMs;
    }

    runByDelay(targetDelayMs: number): boolean {
        for (const [id, entry] of this.timers.entries()) {
            if (entry.delayMs === targetDelayMs) {
                this.timers.delete(id);
                entry.run();
                return true;
            }
        }
        return false;
    }
}

class FakeLifecycle implements LifecycleSource {
    private readonly listeners = new Set<(signal: LifecycleSignal) => void>();
    subscribe(listener: (signal: LifecycleSignal) => void): () => void {
        this.listeners.add(listener);
        return () => {
            this.listeners.delete(listener);
        };
    }
    emit(signal: LifecycleSignal): void {
        for (const listener of this.listeners) listener(signal);
    }
    get size(): number {
        return this.listeners.size;
    }
}

async function rejectionMessage(promise: Promise<unknown>): Promise<string | null> {
    try {
        await promise;
        return null;
    } catch (err) {
        return err instanceof Error ? err.message : String(err);
    }
}

function flushMicrotasks(): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, 0));
}

const okFetch: FetchLike = async () =>
    new Response(JSON.stringify({ authenticated: true }), { status: 200 });

interface Harness {
    client: MobileClient;
    sockets: FakeWebSocket[];
    scheduler: FakeScheduler;
    lifecycle: FakeLifecycle;
    unauthorizedCalls: () => number;
}

function setup(overrides: Partial<MobileClientOptions> = {}): Harness {
    const sockets: FakeWebSocket[] = [];
    const scheduler = new FakeScheduler();
    const lifecycle = new FakeLifecycle();
    let unauthorized = 0;
    const client = new MobileClient({
        target: { origin: "https://studio.ts.net", token: "tok-123.secret" },
        fetch: okFetch,
        createWebSocket: (url, protocols) => {
            const ws = new FakeWebSocket(url, protocols);
            sockets.push(ws);
            return ws;
        },
        lifecycle,
        onUnauthorized: () => {
            unauthorized += 1;
        },
        schedule: scheduler.schedule,
        random: () => 0.5,
        ...overrides,
    });
    return { client, sockets, scheduler, lifecycle, unauthorizedCalls: () => unauthorized };
}

function sentTypes(ws: FakeWebSocket): string[] {
    return ws.sent.map((raw) => (JSON.parse(raw) as { type: string }).type);
}

describe("MobileClient", () => {
    test("dials wss://<host>/ with the taskflow.mobile.<token> subprotocol and round-trips a request", async () => {
        const { client, sockets } = setup();
        client.connect();
        expect(sockets).toHaveLength(1);
        expect(sockets[0].url).toBe("wss://studio.ts.net/");
        expect(sockets[0].protocols).toEqual(["taskflow", "taskflow.mobile.tok-123.secret"]);

        sockets[0].emitOpen();
        expect(client.getStatus()).toBe("connected");

        const reqPromise = client.sendRequest<{ ok: boolean }>(MSG.SYSTEM_INFO, {});
        expect(sentTypes(sockets[0])).toEqual([MSG.SYSTEM_INFO]);
        sockets[0].answerLast({ ok: true });
        expect(await reqPromise).toEqual({ ok: true });
    });

    test("probe and logout use absolute URLs on the target origin with the Bearer token", async () => {
        const calls: Array<{ url: string; init: FetchInitLike }> = [];
        const fetchImpl: FetchLike = async (url, init) => {
            calls.push({ url, init });
            return new Response(JSON.stringify({ ok: true }), { status: 200 });
        };
        const { client, sockets, unauthorizedCalls } = setup({
            target: { origin: "https://studio.tail4c21.ts.net:8443", token: "tok" },
            fetch: fetchImpl,
        });
        client.connect();
        expect(sockets[0].url).toBe("wss://studio.tail4c21.ts.net:8443/");
        sockets[0].emitClose(1006);
        await flushMicrotasks();
        expect(calls[0].url).toBe("https://studio.tail4c21.ts.net:8443/api/mobile/auth/status");
        expect(calls[0].init.headers?.Authorization).toBe("Bearer tok");

        expect(await client.logout()).toBe(true);
        expect(calls[1].url).toBe("https://studio.tail4c21.ts.net:8443/api/mobile/auth/logout");
        expect(calls[1].init.method).toBe("POST");
        expect(calls[1].init.headers?.Authorization).toBe("Bearer tok");
        expect(client.getStatus()).toBe("unauthorized");
        expect(unauthorizedCalls()).toBe(1);
    });

    test("4401 close calls onUnauthorized exactly once and does not retry", async () => {
        let fetchCount = 0;
        const { client, sockets, scheduler, unauthorizedCalls } = setup({
            fetch: async () => {
                fetchCount += 1;
                return new Response("{}", { status: 200 });
            },
        });

        client.connect();
        sockets[0].emitOpen();
        sockets[0].emitClose(WS_CLOSE_UNAUTHORIZED, "revoked");
        await flushMicrotasks();

        expect(client.getStatus()).toBe("unauthorized");
        expect(unauthorizedCalls()).toBe(1);
        expect(fetchCount).toBe(0);
        expect(scheduler.pendingDelays).toEqual([]);
        client.retry();
        client.connect();
        expect(sockets).toHaveLength(1);
        expect(unauthorizedCalls()).toBe(1);
    });

    test("a failed handshake probes auth status and goes unauthorized on 401 or authenticated:false", async () => {
        for (const mode of ["401", "authenticated-false"] as const) {
            const { client, sockets, scheduler, unauthorizedCalls } = setup({
                fetch: async () =>
                    mode === "401"
                        ? new Response(JSON.stringify({ error: "Unauthorized" }), { status: 401 })
                        : new Response(JSON.stringify({ authenticated: false }), { status: 200 }),
            });

            client.connect();
            // iOS can hide 4401 behind an abnormal 1006 close during the handshake.
            sockets[0].emitClose(1006);
            await flushMicrotasks();

            expect(client.getStatus()).toBe("unauthorized");
            expect(unauthorizedCalls()).toBe(1);
            expect(scheduler.pendingDelays).toEqual([]);
        }
    });

    test("a service-restart close or a 403 probe keeps retrying", async () => {
        const { client, sockets, scheduler, unauthorizedCalls } = setup({
            // Tailscale not yet active after a backend restart: Host is rejected.
            fetch: async () =>
                new Response(JSON.stringify({ error: "Forbidden" }), { status: 403 }),
        });

        client.connect();
        sockets[0].emitOpen();
        sockets[0].emitClose(WS_CLOSE_SERVICE_RESTART, "unavailable");
        await flushMicrotasks();

        expect(client.getStatus()).toBe("reconnecting");
        expect(unauthorizedCalls()).toBe(0);
        expect(scheduler.pendingDelays).toEqual([1000]);
    });

    test("backs off on network errors and foreground-long skips the wait", async () => {
        const { client, sockets, scheduler, lifecycle } = setup({
            fetch: async () => {
                throw new Error("Network offline");
            },
        });
        let reconnectCount = 0;
        client.onReconnect(() => {
            reconnectCount += 1;
        });

        client.connect();
        sockets[0].emitOpen();
        sockets[0].emitClose(1006);
        await flushMicrotasks();

        expect(client.getStatus()).toBe("reconnecting");
        expect(scheduler.pendingDelays).toEqual([1000]);

        scheduler.runNext();
        expect(sockets).toHaveLength(2);
        sockets[1].emitClose(1006);
        await flushMicrotasks();
        // Backoff doubled; the new attempt's handshake timer is gone with its socket.
        expect(scheduler.pendingDelays).toEqual([2000]);

        lifecycle.emit("background");
        lifecycle.emit("foreground-long");
        expect(sockets).toHaveLength(3);
        expect(scheduler.pendingDelays).toEqual([HANDSHAKE_TIMEOUT_MS]);

        sockets[2].emitOpen();
        expect(client.getStatus()).toBe("connected");
        expect(reconnectCount).toBe(1);
    });

    test("heartbeat sends SYSTEM_INFO and retires the socket at the 10 s timeout", async () => {
        const { client, sockets, scheduler } = setup({
            heartbeatIntervalMs: 15_000,
            heartbeatTimeoutMs: 10_000,
            requestTimeoutMs: 30_000,
        });

        client.connect();
        sockets[0].emitOpen();
        expect(scheduler.pendingDelays).toContain(15_000);

        expect(scheduler.runByDelay(15_000)).toBe(true);
        expect(sentTypes(sockets[0])).toEqual([MSG.SYSTEM_INFO]);

        expect(scheduler.runByDelay(10_000)).toBe(true);
        await flushMicrotasks();

        expect(sockets[0].closedWith?.code).toBe(4000);
        expect(client.getStatus()).toBe("reconnecting");
        expect(scheduler.pendingDelays).toContain(1000);
    });

    test("a heartbeat behind a large download keeps the socket until the download ends", async () => {
        const { client, sockets, scheduler } = setup({
            heartbeatIntervalMs: 15_000,
            heartbeatTimeoutMs: 10_000,
            requestTimeoutMs: 30_000,
        });
        client.connect();
        sockets[0].emitOpen();
        const chat = client.sendRequest("chat", {});
        const { correlationId } = JSON.parse(sockets[0].sent[0]) as { correlationId: string };

        expect(scheduler.runByDelay(15_000)).toBe(true);
        expect(scheduler.runByDelay(10_000)).toBe(true);
        await flushMicrotasks();
        expect(client.getStatus()).toBe("connected");

        sockets[0].emitMessage({ correlationId, type: "chat", payload: "loaded" });
        expect(await chat).toBe("loaded");
        // It arrived since the last check, so the heartbeat's reply may be right behind it.
        expect(scheduler.runByDelay(10_000)).toBe(true);
        await flushMicrotasks();
        expect(client.getStatus()).toBe("connected");

        sockets[0].answerLast();
        await flushMicrotasks();
        expect(client.getStatus()).toBe("connected");
        expect(scheduler.pendingDelays).toContain(15_000);
        expect(scheduler.pendingDelays).not.toContain(10_000);
    });

    test("a dead link is dropped at the heartbeat's own time limit, however slow the earlier request may be", async () => {
        const { client, sockets, scheduler } = setup({
            heartbeatIntervalMs: 15_000,
            heartbeatTimeoutMs: 10_000,
            requestTimeoutMs: 30_000,
        });
        client.connect();
        sockets[0].emitOpen();
        const slow = client.sendRequest("slow", {}, 120_000).catch(String);
        expect(scheduler.runByDelay(15_000)).toBe(true);
        expect(scheduler.runByDelay(10_000)).toBe(true);
        expect(client.getStatus()).toBe("connected");

        expect(scheduler.runByDelay(30_000)).toBe(true);
        await flushMicrotasks();
        expect(client.getStatus()).toBe("reconnecting");
        expect(sockets[0].closedWith?.code).toBe(4000);
        expect(await slow).toContain("connection lost");
        expect(scheduler.pendingDelays).not.toContain(10_000);
    });

    test("a refused request is told apart from one that lost its answer", async () => {
        const { client, sockets } = setup();
        client.connect();
        sockets[0].emitOpen();
        const outcome = client.sendRequest("prompt", {}).catch((error: unknown) => error);
        const { correlationId } = JSON.parse(sockets[0].sent.at(-1) ?? "") as {
            correlationId: string;
        };
        sockets[0].emitMessage({ correlationId, type: "prompt", error: "busy" });
        const error = await outcome;
        expect(error).toBeInstanceOf(RequestRefusedError);
        expect(String(error)).toContain("busy");
    });

    test("a request can bring its own time limit", async () => {
        const { client, sockets, scheduler } = setup({ requestTimeoutMs: 30_000 });
        client.connect();
        sockets[0].emitOpen();
        const outcomes: string[] = [];
        const note = (request: Promise<unknown>) =>
            void request.catch((error: unknown) => outcomes.push(String(error)));
        note(client.sendRequest("slow", {}, 120_000));
        note(client.sendRequest("usual", {}));

        expect(scheduler.runByDelay(30_000)).toBe(true);
        await flushMicrotasks();
        expect(outcomes).toEqual(["Error: Request timed out: usual"]);
        expect(scheduler.runByDelay(120_000)).toBe(true);
        await flushMicrotasks();
        expect(outcomes).toEqual([
            "Error: Request timed out: usual",
            "Error: Request timed out: slow",
        ]);
    });

    test("retires a stalled socket at the heartbeat deadline even when close() never fires onclose", async () => {
        const sockets: FakeWebSocket[] = [];
        const { client, scheduler } = setup({
            createWebSocket: (url, protocols) => {
                const ws = new FakeWebSocket(url, protocols);
                // A dead socket stuck in CLOSING that never fires onclose.
                ws.close = (code?: number, reason?: string) => {
                    ws.closedWith = { code, reason };
                    ws.readyState = 2;
                };
                sockets.push(ws);
                return ws;
            },
            heartbeatIntervalMs: 15_000,
            heartbeatTimeoutMs: 10_000,
        });

        client.connect();
        sockets[0].emitOpen();
        expect(scheduler.runByDelay(15_000)).toBe(true);
        expect(scheduler.runByDelay(10_000)).toBe(true);
        await flushMicrotasks();

        expect(client.getStatus()).toBe("reconnecting");
        expect(scheduler.pendingDelays).toContain(1000);
    });

    test("a hanging auth probe times out so the backoff arms, and foreground-long wakes it", async () => {
        let aborted = false;
        const { client, sockets, scheduler, lifecycle } = setup({
            fetch: (_url, init) =>
                new Promise((_resolve, reject) => {
                    init.signal?.addEventListener("abort", () => {
                        aborted = true;
                        reject(new Error("aborted"));
                    });
                }),
            authProbeTimeoutMs: 5_000,
        });

        client.connect();
        sockets[0].emitOpen();
        sockets[0].emitClose(1006);

        expect(scheduler.pendingDelays).toContain(5_000);
        expect(scheduler.runByDelay(5_000)).toBe(true);
        await flushMicrotasks();

        expect(aborted).toBe(true);
        expect(client.getStatus()).toBe("reconnecting");
        expect(scheduler.pendingDelays).toContain(1000);
        lifecycle.emit("foreground-long");
        expect(sockets).toHaveLength(2);
    });

    test("logout disconnects at once even if the POST hangs, then calls onUnauthorized", async () => {
        const { client, sockets, scheduler, lifecycle, unauthorizedCalls } = setup({
            fetch: () => new Promise(() => {}),
            authProbeTimeoutMs: 5_000,
        });

        client.connect();
        sockets[0].emitOpen();
        const logoutPromise = client.logout();

        expect(client.getStatus()).toBe("unauthorized");
        expect(lifecycle.size).toBe(0);
        expect(unauthorizedCalls()).toBe(0);

        expect(scheduler.runByDelay(5_000)).toBe(true);
        expect(await logoutPromise).toBe(false);
        expect(unauthorizedCalls()).toBe(1);
    });

    test("logout reports a 401 as confirmed (already revoked) and a failure as not", async () => {
        let status = 401;
        const { client } = setup({
            fetch: async () => new Response("{}", { status }),
        });
        expect(await client.logout()).toBe(true);
        status = 500;
        const second = setup({ fetch: async () => new Response("{}", { status }) });
        expect(await second.client.logout()).toBe(false);
        const third = setup({ fetch: () => Promise.reject(new Error("offline")) });
        expect(await third.client.logout()).toBe(false);
    });

    test("foreground-probe sends one SYSTEM_INFO while connected", () => {
        const { client, sockets, lifecycle } = setup();
        client.connect();
        sockets[0].emitOpen();

        lifecycle.emit("foreground-probe");
        lifecycle.emit("foreground-probe");
        expect(sentTypes(sockets[0])).toEqual([MSG.SYSTEM_INFO]);
        expect(client.getStatus()).toBe("connected");
    });

    test("foreground-probe skips a pending backoff wait", async () => {
        const { client, sockets, scheduler, lifecycle } = setup({
            fetch: async () => {
                throw new Error("offline");
            },
        });
        client.connect();
        sockets[0].emitOpen();
        sockets[0].emitClose(1006);
        await flushMicrotasks();
        expect(scheduler.pendingDelays).toEqual([1000]);

        lifecycle.emit("foreground-probe");
        expect(sockets).toHaveLength(2);
        expect(scheduler.pendingDelays).toEqual([HANDSHAKE_TIMEOUT_MS]);
    });

    test("background stops heartbeats until the next foreground signal", () => {
        const { client, sockets, scheduler, lifecycle } = setup({ heartbeatIntervalMs: 15_000 });
        client.connect();
        sockets[0].emitOpen();
        expect(scheduler.clientDelays).toEqual([15_000]);

        lifecycle.emit("background");
        expect(scheduler.clientDelays).toEqual([]);

        lifecycle.emit("foreground-probe");
        expect(sentTypes(sockets[0])).toEqual([MSG.SYSTEM_INFO]);
        sockets[0].answerLast();
        return flushMicrotasks().then(() => {
            expect(scheduler.clientDelays).toEqual([15_000]);
        });
    });

    test("network-changed retires an open socket and dials again, even if close never fires", async () => {
        const sockets: FakeWebSocket[] = [];
        let reconnectCount = 0;
        const { client, lifecycle } = setup({
            createWebSocket: (url, protocols) => {
                const ws = new FakeWebSocket(url, protocols);
                ws.close = (code?: number, reason?: string) => {
                    ws.closedWith = { code, reason };
                    ws.readyState = 2;
                };
                sockets.push(ws);
                return ws;
            },
        });
        client.onReconnect(() => {
            reconnectCount += 1;
        });
        client.connect();
        sockets[0].emitOpen();

        lifecycle.emit("network-changed");
        expect(sockets).toHaveLength(2);
        expect(sockets[0].closedWith).not.toBeNull();
        expect(client.getStatus()).toBe("reconnecting");

        sockets[1].emitOpen();
        expect(client.getStatus()).toBe("connected");
        expect(reconnectCount).toBe(1);
    });

    test("a pending request rejects with 'connection lost' when its socket is retired, and is not resent", async () => {
        const { client, sockets, lifecycle } = setup();
        client.connect();
        sockets[0].emitOpen();

        const pending = client.sendRequest(MSG.TASK_LIST, {});
        lifecycle.emit("network-changed");
        expect(await rejectionMessage(pending)).toBe("connection lost");

        sockets[1].emitOpen();
        expect(sentTypes(sockets[1])).toEqual([]);
    });

    test("a stalled handshake is retired at HANDSHAKE_TIMEOUT_MS and a new attempt starts", async () => {
        const { client, sockets, scheduler } = setup();
        client.connect();
        expect(scheduler.pendingDelays).toEqual([HANDSHAKE_TIMEOUT_MS]);

        expect(scheduler.runByDelay(HANDSHAKE_TIMEOUT_MS)).toBe(true);
        await flushMicrotasks();
        expect(sockets[0].closedWith?.code).toBe(4000);
        expect(client.getStatus()).toBe("reconnecting");
        expect(scheduler.pendingDelays).toEqual([1000]);

        scheduler.runByDelay(1000);
        expect(sockets).toHaveLength(2);

        // A late open from the retired socket changes nothing.
        sockets[0].emitOpen();
        expect(client.getStatus()).toBe("reconnecting");
        sockets[1].emitOpen();
        expect(client.getStatus()).toBe("connected");
    });

    test("a stalled policy attempt is also retired at the deadline", async () => {
        const { client, sockets, scheduler } = setup({
            fetch: async () => {
                throw new Error("offline");
            },
        });
        client.connect();
        sockets[0].emitOpen();
        sockets[0].emitClose(1006);
        await flushMicrotasks();
        scheduler.runByDelay(1000);
        expect(sockets).toHaveLength(2);

        expect(scheduler.runByDelay(HANDSHAKE_TIMEOUT_MS)).toBe(true);
        await flushMicrotasks();
        expect(scheduler.pendingDelays).toEqual([2000]);
        scheduler.runByDelay(2000);
        expect(sockets).toHaveLength(3);
    });

    for (const signal of ["foreground-long", "network-changed"] as const) {
        test(`${signal} during a stalled handshake retires it and dials at once`, async () => {
            const { client, sockets, scheduler, lifecycle } = setup();
            client.connect();
            expect(sockets).toHaveLength(1);

            lifecycle.emit(signal);
            expect(sockets).toHaveLength(2);
            expect(sockets[0].closedWith).not.toBeNull();
            await flushMicrotasks();
            // Only the new attempt's deadline is pending; no extra backoff dial is queued.
            expect(scheduler.pendingDelays).toEqual([HANDSHAKE_TIMEOUT_MS]);

            sockets[0].emitOpen();
            expect(client.getStatus()).toBe("reconnecting");
            sockets[1].emitOpen();
            expect(client.getStatus()).toBe("connected");
            await flushMicrotasks();
            expect(sockets).toHaveLength(2);
        });
    }

    test("retry() after a stalled reconnect dials a new socket whose open fires onReconnect once", async () => {
        const { client, sockets, scheduler } = setup({
            fetch: async () => {
                throw new Error("offline");
            },
        });
        let reconnectCount = 0;
        client.onReconnect(() => {
            reconnectCount += 1;
        });
        client.connect();
        sockets[0].emitOpen();
        sockets[0].emitClose(1006);
        await flushMicrotasks();
        scheduler.runByDelay(1000);
        expect(sockets).toHaveLength(2);

        client.retry();
        // The policy's running attempt settles first, then the woken policy dials.
        await flushMicrotasks();
        expect(sockets).toHaveLength(3);
        expect(sockets[1].closedWith).not.toBeNull();
        sockets[2].emitOpen();
        await flushMicrotasks();
        expect(client.getStatus()).toBe("connected");
        expect(reconnectCount).toBe(1);
        expect(sockets).toHaveLength(3);
    });

    test("foreground-long does not trust an open socket: reconnecting, redial after 3 s without a reply", async () => {
        const { client, sockets, scheduler, lifecycle } = setup({ heartbeatIntervalMs: 15_000 });
        client.connect();
        sockets[0].emitOpen();

        lifecycle.emit("background");
        lifecycle.emit("foreground-long");
        expect(client.getStatus()).toBe("reconnecting");
        expect(sentTypes(sockets[0])).toEqual([MSG.SYSTEM_INFO]);
        expect(sockets).toHaveLength(1);

        expect(scheduler.runByDelay(3_000)).toBe(true);
        expect(sockets).toHaveLength(2);
        expect(sockets[0].closedWith?.code).toBe(4000);

        sockets[1].emitOpen();
        expect(client.getStatus()).toBe("connected");
    });

    test("foreground-long with a live socket returns to connected on the probe reply", async () => {
        const { client, sockets, scheduler, lifecycle } = setup({ heartbeatIntervalMs: 15_000 });
        let reconnectCount = 0;
        client.onReconnect(() => {
            reconnectCount += 1;
        });
        client.connect();
        sockets[0].emitOpen();

        lifecycle.emit("foreground-long");
        expect(client.getStatus()).toBe("reconnecting");
        lifecycle.emit("foreground-long");
        expect(sentTypes(sockets[0])).toEqual([MSG.SYSTEM_INFO]);

        sockets[0].answerLast();
        await flushMicrotasks();
        expect(client.getStatus()).toBe("connected");
        expect(scheduler.clientDelays).toEqual([15_000]);
        expect(sockets).toHaveLength(1);
        expect(reconnectCount).toBe(0);
    });

    test("a heartbeat deadline armed before background does not retire a socket the wake probe proved alive", async () => {
        const { client, sockets, scheduler, lifecycle } = setup({
            heartbeatIntervalMs: 15_000,
            heartbeatTimeoutMs: 10_000,
        });
        client.connect();
        sockets[0].emitOpen();
        expect(scheduler.runByDelay(15_000)).toBe(true);
        expect(sentTypes(sockets[0])).toEqual([MSG.SYSTEM_INFO]);

        lifecycle.emit("background");
        lifecycle.emit("foreground-long");
        sockets[0].answerLast();
        await flushMicrotasks();
        expect(client.getStatus()).toBe("connected");

        // The old heartbeat's deadline, if still armed, would fire here.
        scheduler.runByDelay(10_000);
        await flushMicrotasks();
        expect(sockets[0].closedWith).toBeNull();
        expect(client.getStatus()).toBe("connected");
        expect(sockets).toHaveLength(1);
    });

    test("network-changed right after a policy attempt opens still dials again", async () => {
        const { client, sockets, scheduler, lifecycle } = setup({
            fetch: async () => {
                throw new Error("offline");
            },
        });
        client.connect();
        sockets[0].emitOpen();
        sockets[0].emitClose(1006);
        await flushMicrotasks();
        scheduler.runByDelay(1000);
        expect(sockets).toHaveLength(2);

        // The policy has not yet seen this attempt's success when the network changes.
        sockets[1].emitOpen();
        lifecycle.emit("network-changed");
        await flushMicrotasks();
        expect(sockets).toHaveLength(3);
        sockets[2].emitOpen();
        expect(client.getStatus()).toBe("connected");
    });

    for (const hops of [1, 2, 3]) {
        test(`network-changed ${hops} microtask(s) after a policy attempt opens still dials again`, async () => {
            const { client, sockets, scheduler, lifecycle } = setup({
                fetch: async () => {
                    throw new Error("offline");
                },
            });
            client.connect();
            sockets[0].emitOpen();
            sockets[0].emitClose(1006);
            await flushMicrotasks();
            scheduler.runByDelay(1000);
            expect(sockets).toHaveLength(2);

            sockets[1].emitOpen();
            let chain = Promise.resolve();
            for (let i = 1; i < hops; i += 1) chain = chain.then(() => undefined);
            void chain.then(() => lifecycle.emit("network-changed"));
            await flushMicrotasks();
            expect(sockets).toHaveLength(3);
            sockets[2].emitOpen();
            expect(client.getStatus()).toBe("connected");
        });
    }

    test("retry() replaces an open socket that may be unresponsive", async () => {
        const { client, sockets } = setup();
        let reconnectCount = 0;
        client.onReconnect(() => {
            reconnectCount += 1;
        });
        client.connect();
        sockets[0].emitOpen();

        client.retry();
        expect(sockets).toHaveLength(2);
        expect(sockets[0].closedWith).not.toBeNull();
        expect(client.getStatus()).toBe("reconnecting");
        sockets[1].emitOpen();
        await flushMicrotasks();
        expect(client.getStatus()).toBe("connected");
        expect(reconnectCount).toBe(1);
    });

    test("foreground-probe resets an accumulated backoff", async () => {
        const { client, sockets, scheduler, lifecycle } = setup({
            fetch: async () => {
                throw new Error("offline");
            },
        });
        client.connect();
        sockets[0].emitOpen();
        sockets[0].emitClose(1006);
        await flushMicrotasks();
        for (const delay of [1000, 2000, 4000, 8000]) {
            expect(scheduler.clientDelays).toEqual([delay]);
            scheduler.runByDelay(delay);
            sockets[sockets.length - 1].emitClose(1006);
            await flushMicrotasks();
        }
        expect(scheduler.clientDelays).toEqual([16_000]);

        lifecycle.emit("foreground-probe");
        await flushMicrotasks();
        const dialled = sockets.length;
        sockets[dialled - 1].emitClose(1006);
        await flushMicrotasks();
        // The immediate dial was the fresh policy's first step, so the next wait is its second
        // (2 s), not the 30 s cap the old policy had reached.
        expect(scheduler.clientDelays).toEqual([2000]);
    });

    test("requests still go out on the open socket while the long-wake probe is pending", async () => {
        const { client, sockets, lifecycle } = setup();
        client.connect();
        sockets[0].emitOpen();
        lifecycle.emit("foreground-long");
        expect(client.getStatus()).toBe("reconnecting");

        const pending = client.sendRequest<{ tasks: unknown[] }>(MSG.TASK_LIST, {});
        expect(sentTypes(sockets[0])).toEqual([MSG.SYSTEM_INFO, MSG.TASK_LIST]);
        sockets[0].answerLast({ tasks: [] });
        expect(await pending).toEqual({ tasks: [] });
    });

    test("foreground-probe during a reconnect handshake also resets the backoff", async () => {
        const { client, sockets, scheduler, lifecycle } = setup({
            fetch: async () => {
                throw new Error("offline");
            },
        });
        client.connect();
        sockets[0].emitOpen();
        sockets[0].emitClose(1006);
        await flushMicrotasks();
        for (const delay of [1000, 2000, 4000, 8000]) {
            scheduler.runByDelay(delay);
            sockets[sockets.length - 1].emitClose(1006);
            await flushMicrotasks();
        }
        scheduler.runByDelay(16_000);
        await flushMicrotasks();
        // A handshake is in flight after the 16 s wait when the user returns.
        lifecycle.emit("foreground-probe");
        await flushMicrotasks();
        sockets[sockets.length - 1].emitClose(1006);
        await flushMicrotasks();
        expect(scheduler.clientDelays).toEqual([2000]);
    });

    test("foreground-probe on an open socket resets the backoff from earlier failures", async () => {
        const { client, sockets, scheduler, lifecycle } = setup({
            fetch: async () => {
                throw new Error("offline");
            },
        });
        client.connect();
        sockets[0].emitOpen();
        sockets[0].emitClose(1006);
        await flushMicrotasks();
        for (const delay of [1000, 2000, 4000, 8000]) {
            scheduler.runByDelay(delay);
            sockets[sockets.length - 1].emitClose(1006);
            await flushMicrotasks();
        }
        scheduler.runByDelay(16_000);
        sockets[sockets.length - 1].emitOpen();
        await flushMicrotasks();
        expect(client.getStatus()).toBe("connected");

        lifecycle.emit("background");
        lifecycle.emit("foreground-probe");
        sockets[sockets.length - 1].answerLast();
        await flushMicrotasks();
        sockets[sockets.length - 1].emitClose(1006);
        await flushMicrotasks();
        expect(scheduler.clientDelays).toEqual([1000]);
    });

    test("backgrounding during the wake probe drops it; the next wake probes afresh with its own 3 s", async () => {
        const { client, sockets, scheduler, lifecycle } = setup({ heartbeatIntervalMs: 15_000 });
        client.connect();
        sockets[0].emitOpen();

        lifecycle.emit("foreground-long");
        expect(sentTypes(sockets[0])).toEqual([MSG.SYSTEM_INFO]);
        lifecycle.emit("background");
        // The first probe's 3 s deadline is gone (its request keeps the 30 s request timeout).
        expect(scheduler.clientDelays).toEqual([30_000]);

        lifecycle.emit("foreground-long");
        expect(sentTypes(sockets[0])).toEqual([MSG.SYSTEM_INFO, MSG.SYSTEM_INFO]);
        expect(scheduler.clientDelays.filter((delay) => delay === 3_000)).toHaveLength(1);
        sockets[0].answerLast();
        await flushMicrotasks();
        expect(client.getStatus()).toBe("connected");
        expect(scheduler.clientDelays).toEqual([30_000, 15_000]);
        expect(sockets[0].closedWith).toBeNull();
    });

    test("requests still go out on the open socket after a background dropped the wake probe", async () => {
        const { client, sockets, lifecycle } = setup();
        client.connect();
        sockets[0].emitOpen();
        lifecycle.emit("foreground-long");
        lifecycle.emit("background");

        const pending = client.sendRequest<{ ok: boolean }>(MSG.SESSION_CREATE, {});
        expect(sentTypes(sockets[0])).toEqual([MSG.SYSTEM_INFO, MSG.SESSION_CREATE]);
        sockets[0].answerLast({ ok: true });
        expect(await pending).toEqual({ ok: true });
    });

    test("a short wake that re-probes a socket also resets the backoff", async () => {
        const { client, sockets, scheduler, lifecycle } = setup({
            fetch: async () => {
                throw new Error("offline");
            },
        });
        client.connect();
        sockets[0].emitOpen();
        sockets[0].emitClose(1006);
        await flushMicrotasks();
        for (const delay of [1000, 2000, 4000, 8000]) {
            scheduler.runByDelay(delay);
            sockets[sockets.length - 1].emitClose(1006);
            await flushMicrotasks();
        }
        scheduler.runByDelay(16_000);
        const ws = sockets[sockets.length - 1];
        ws.emitOpen();
        await flushMicrotasks();

        lifecycle.emit("foreground-long");
        lifecycle.emit("background");
        lifecycle.emit("foreground-probe");
        ws.answerLast();
        await flushMicrotasks();
        expect(client.getStatus()).toBe("connected");
        ws.emitClose(1006);
        await flushMicrotasks();
        expect(scheduler.clientDelays).toEqual([1000]);
    });

    test("a short wake during a stalled first handshake dials again at once", () => {
        const { client, sockets, scheduler, lifecycle } = setup();
        client.connect();
        expect(client.getStatus()).toBe("connecting");

        lifecycle.emit("background");
        lifecycle.emit("foreground-probe");
        expect(sockets).toHaveLength(2);
        expect(sockets[0].closedWith).not.toBeNull();
        expect(scheduler.clientDelays).toEqual([HANDSHAKE_TIMEOUT_MS]);
        sockets[1].emitOpen();
        expect(client.getStatus()).toBe("connected");
    });

    test("close() stops dialling and detaches the lifecycle", async () => {
        const { client, sockets, scheduler, lifecycle } = setup();
        client.connect();
        sockets[0].emitOpen();
        client.close();
        expect(lifecycle.size).toBe(0);
        expect(scheduler.pendingDelays).toEqual([]);
        expect(sockets).toHaveLength(1);
        expect(await rejectionMessage(client.sendRequest(MSG.TASK_LIST, {}))).toBe(
            "Not connected to Taskflow",
        );
    });
});
