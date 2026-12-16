import { describe, expect, test } from "bun:test";
import { MSG, WS_CLOSE_SERVICE_RESTART, WS_CLOSE_UNAUTHORIZED } from "@taskflow/shared";
import {
    MOBILE_TOKEN_STORAGE_KEY,
    MobileClient,
    type FetchLike,
    type MobileWebSocketLike,
    type NetworkWindowLike,
    type StorageLike,
    type VisibilityDocumentLike,
} from "./mobile-client";

class MemoryStorage implements StorageLike {
    private readonly data = new Map<string, string>();
    getItem(key: string): string | null {
        return this.data.get(key) ?? null;
    }
    setItem(key: string, value: string): void {
        this.data.set(key, value);
    }
    removeItem(key: string): void {
        this.data.delete(key);
    }
}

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
}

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

    runAll(): void {
        const snapshot = [...this.timers.entries()];
        this.timers.clear();
        for (const [, entry] of snapshot) {
            entry.run();
        }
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

class FakeDocument implements VisibilityDocumentLike {
    visibilityState = "visible";
    private readonly listeners = new Set<() => void>();
    addEventListener(_type: "visibilitychange", listener: () => void): void {
        this.listeners.add(listener);
    }
    removeEventListener(_type: "visibilitychange", listener: () => void): void {
        this.listeners.delete(listener);
    }
    setVisible(visible: boolean): void {
        this.visibilityState = visible ? "visible" : "hidden";
        for (const listener of this.listeners) listener();
    }
}

class FakeWindow implements NetworkWindowLike {
    private readonly online = new Set<() => void>();
    private readonly offline = new Set<() => void>();
    addEventListener(type: "online" | "offline", listener: () => void): void {
        (type === "online" ? this.online : this.offline).add(listener);
    }
    removeEventListener(type: "online" | "offline", listener: () => void): void {
        (type === "online" ? this.online : this.offline).delete(listener);
    }
    emitOnline(): void {
        for (const listener of this.online) listener();
    }
}

function requestUrl(input: RequestInfo | URL): string {
    if (typeof input === "string") return input;
    if (input instanceof URL) return input.toString();
    return input.url;
}

function flushMicrotasks(): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, 0));
}

describe("MobileClient", () => {
    test("connects same-origin WSS with taskflow.mobile.<token> subprotocol and sends Bearer on logout", async () => {
        const storage = new MemoryStorage();
        storage.setItem(MOBILE_TOKEN_STORAGE_KEY, "tok-123.secret");
        const sockets: FakeWebSocket[] = [];
        const fetchCalls: Array<{ url: string; init?: RequestInit }> = [];
        const fetchImpl: FetchLike = async (input, init) => {
            fetchCalls.push({ url: requestUrl(input), init });
            return new Response(JSON.stringify({ ok: true }), { status: 200 });
        };

        const scheduler = new FakeScheduler();
        const client = new MobileClient({
            storage,
            fetch: fetchImpl,
            location: { protocol: "https:", host: "mac.tailnet.ts.net:8443" },
            createWebSocket: (url, protocols) => {
                const ws = new FakeWebSocket(url, protocols);
                sockets.push(ws);
                return ws;
            },
            schedule: scheduler.schedule,
            document: new FakeDocument(),
            window: new FakeWindow(),
            random: () => 0.5,
        });

        client.connect();
        expect(sockets).toHaveLength(1);
        expect(sockets[0].url).toBe("wss://mac.tailnet.ts.net:8443/");
        expect(sockets[0].protocols).toEqual(["taskflow", "taskflow.mobile.tok-123.secret"]);

        sockets[0].emitOpen();
        expect(client.status).toBe("connected");

        const reqPromise = client.sendRequest<{ ok: boolean }>(MSG.SYSTEM_INFO, {});
        const sent = JSON.parse(sockets[0].sent[0]) as { correlationId: string; type: string };
        expect(sent.type).toBe(MSG.SYSTEM_INFO);
        sockets[0].emitMessage({
            correlationId: sent.correlationId,
            type: MSG.SYSTEM_INFO,
            payload: { ok: true },
        });
        expect(await reqPromise).toEqual({ ok: true });

        await client.logout();
        expect(fetchCalls).toHaveLength(1);
        expect(fetchCalls[0].url).toBe("/api/mobile/auth/logout");
        const headers = fetchCalls[0].init?.headers as Record<string, string>;
        expect(headers.Authorization).toBe("Bearer tok-123.secret");
        expect(storage.getItem(MOBILE_TOKEN_STORAGE_KEY)).toBeNull();
        expect(client.status).toBe("unauthorized");
    });

    test("4401 close clears stored token immediately and transitions to unauthorized without retrying", async () => {
        const storage = new MemoryStorage();
        storage.setItem(MOBILE_TOKEN_STORAGE_KEY, "revoked-token");
        const sockets: FakeWebSocket[] = [];
        let fetchCount = 0;
        const fetchImpl: FetchLike = async () => {
            fetchCount += 1;
            return new Response("{}", { status: 200 });
        };

        const scheduler = new FakeScheduler();
        const client = new MobileClient({
            storage,
            fetch: fetchImpl,
            location: { protocol: "https:", host: "mac.tailnet.ts.net" },
            createWebSocket: (url, protocols) => {
                const ws = new FakeWebSocket(url, protocols);
                sockets.push(ws);
                return ws;
            },
            schedule: scheduler.schedule,
            document: new FakeDocument(),
            window: new FakeWindow(),
            random: () => 0.5,
        });

        client.connect();
        sockets[0].emitOpen();
        sockets[0].emitClose(WS_CLOSE_UNAUTHORIZED, "revoked");
        await flushMicrotasks();

        expect(client.status).toBe("unauthorized");
        expect(storage.getItem(MOBILE_TOKEN_STORAGE_KEY)).toBeNull();
        expect(fetchCount).toBe(0);
        expect(scheduler.pendingDelays).toEqual([]);
    });

    test("abnormal handshake failure probes /api/mobile/auth/status and marks unauthorized on 401 or authenticated:false", async () => {
        for (const mode of ["401", "authenticated-false"] as const) {
            const storage = new MemoryStorage();
            storage.setItem(MOBILE_TOKEN_STORAGE_KEY, "safari-token");
            const sockets: FakeWebSocket[] = [];
            const fetchCalls: Array<{ url: string; auth?: string }> = [];
            const fetchImpl: FetchLike = async (input, init) => {
                const headers = init?.headers as Record<string, string> | undefined;
                fetchCalls.push({ url: requestUrl(input), auth: headers?.Authorization });
                if (mode === "401") {
                    return new Response(JSON.stringify({ error: "Unauthorized" }), { status: 401 });
                }
                return new Response(JSON.stringify({ authenticated: false }), { status: 200 });
            };

            const scheduler = new FakeScheduler();
            const client = new MobileClient({
                storage,
                fetch: fetchImpl,
                location: { protocol: "https:", host: "mac.tailnet.ts.net" },
                createWebSocket: (url, protocols) => {
                    const ws = new FakeWebSocket(url, protocols);
                    sockets.push(ws);
                    return ws;
                },
                schedule: scheduler.schedule,
                document: new FakeDocument(),
                window: new FakeWindow(),
                random: () => 0.5,
            });

            client.connect();
            // Simulate Safari hiding 4401 behind abnormal close 1006 during handshake.
            sockets[0].emitClose(1006);
            await flushMicrotasks();

            expect(fetchCalls).toEqual([
                { url: "/api/mobile/auth/status", auth: "Bearer safari-token" },
            ]);
            expect(client.status).toBe("unauthorized");
            expect(storage.getItem(MOBILE_TOKEN_STORAGE_KEY)).toBeNull();
            expect(scheduler.pendingDelays).toEqual([]);
        }
    });

    test("a service-restart close or a 403 probe keeps the token and reconnects", async () => {
        const storage = new MemoryStorage();
        storage.setItem(MOBILE_TOKEN_STORAGE_KEY, "still-valid");
        const sockets: FakeWebSocket[] = [];
        const fetchImpl: FetchLike = async () =>
            // Tailscale not yet active after a backend restart: Host is rejected.
            new Response(JSON.stringify({ error: "Forbidden" }), { status: 403 });
        const scheduler = new FakeScheduler();
        const client = new MobileClient({
            storage,
            fetch: fetchImpl,
            location: { protocol: "https:", host: "mac.tailnet.ts.net" },
            createWebSocket: (url, protocols) => {
                const ws = new FakeWebSocket(url, protocols);
                sockets.push(ws);
                return ws;
            },
            schedule: scheduler.schedule,
            document: new FakeDocument(),
            window: new FakeWindow(),
            random: () => 0.5,
        });

        client.connect();
        sockets[0].emitOpen();
        sockets[0].emitClose(WS_CLOSE_SERVICE_RESTART, "unavailable");
        await flushMicrotasks();

        expect(client.status).toBe("reconnecting");
        expect(storage.getItem(MOBILE_TOKEN_STORAGE_KEY)).toBe("still-valid");
        expect(scheduler.pendingDelays.length).toBe(1);
    });

    test("abnormal handshake failure keeps reconnecting with backoff on network error and wakes immediately on visibilitychange", async () => {
        const storage = new MemoryStorage();
        storage.setItem(MOBILE_TOKEN_STORAGE_KEY, "valid-token");
        const sockets: FakeWebSocket[] = [];
        const fetchImpl: FetchLike = async () => {
            throw new Error("Network offline");
        };

        const scheduler = new FakeScheduler();
        const doc = new FakeDocument();
        const win = new FakeWindow();
        let reconnectCount = 0;

        const client = new MobileClient({
            storage,
            fetch: fetchImpl,
            location: { protocol: "https:", host: "mac.tailnet.ts.net" },
            createWebSocket: (url, protocols) => {
                const ws = new FakeWebSocket(url, protocols);
                sockets.push(ws);
                return ws;
            },
            schedule: scheduler.schedule,
            document: doc,
            window: win,
            random: () => 0.5,
        });
        client.onReconnect(() => {
            reconnectCount += 1;
        });

        client.connect();
        sockets[0].emitOpen();
        expect(client.status).toBe("connected");

        // Drop socket while backend is unreachable
        sockets[0].emitClose(1006);
        await flushMicrotasks();

        expect(client.status).toBe("reconnecting");
        expect(storage.getItem(MOBILE_TOKEN_STORAGE_KEY)).toBe("valid-token");
        // Backoff timer armed (~1000ms for attempt 0 with random=0.5)
        expect(scheduler.pendingDelays).toEqual([1000]);

        // Run first backoff retry and fail it too -> backoff doubles (~2000ms)
        scheduler.runNext();
        expect(sockets).toHaveLength(2);
        sockets[1].emitClose(1006);
        await flushMicrotasks();
        expect(scheduler.pendingDelays).toEqual([2000]);

        // App returns to foreground -> visibilitychange cancels backoff and retries immediately!
        doc.setVisible(false);
        doc.setVisible(true);
        expect(sockets).toHaveLength(3);
        expect(scheduler.pendingDelays).toEqual([]);

        sockets[2].emitOpen();
        expect(client.status).toBe("connected");
        expect(reconnectCount).toBe(1);
    });

    test("heartbeat sends SYSTEM_INFO while foregrounded and forces reconnect if timed out", async () => {
        const storage = new MemoryStorage();
        storage.setItem(MOBILE_TOKEN_STORAGE_KEY, "hb-token");
        const sockets: FakeWebSocket[] = [];
        const fetchImpl: FetchLike = async () => {
            return new Response(JSON.stringify({ authenticated: true }), { status: 200 });
        };

        const scheduler = new FakeScheduler();
        const doc = new FakeDocument();
        const client = new MobileClient({
            storage,
            fetch: fetchImpl,
            location: { protocol: "http:", host: "127.0.0.1:3001" },
            createWebSocket: (url, protocols) => {
                const ws = new FakeWebSocket(url, protocols);
                sockets.push(ws);
                return ws;
            },
            schedule: scheduler.schedule,
            document: doc,
            window: new FakeWindow(),
            heartbeatIntervalMs: 15_000,
            heartbeatTimeoutMs: 10_000,
            requestTimeoutMs: 30_000,
            random: () => 0.5,
        });

        client.connect();
        sockets[0].emitOpen();
        expect(scheduler.pendingDelays).toContain(15_000);

        // Fire heartbeat interval -> sends SYSTEM_INFO and schedules 10s timeout + 30s request timeout
        expect(scheduler.runByDelay(15_000)).toBe(true);
        expect(sockets[0].sent).toHaveLength(1);
        const sentMsg = JSON.parse(sockets[0].sent[0]) as { type: string };
        expect(sentMsg.type).toBe(MSG.SYSTEM_INFO);

        // Trigger the 10s heartbeat timeout without answering
        expect(scheduler.runByDelay(10_000)).toBe(true);
        await flushMicrotasks();

        expect(sockets[0].closedWith?.code).toBe(4000);
        expect(client.status).toBe("reconnecting");
    });

    test("times out a hanging /api/mobile/auth/status probe so reconnect backoff arms and visibilitychange wakes it", async () => {
        const storage = new MemoryStorage();
        storage.setItem(MOBILE_TOKEN_STORAGE_KEY, "hanging-probe-token");
        const sockets: FakeWebSocket[] = [];
        let aborted = false;
        const fetchImpl: FetchLike = (_input, init) =>
            new Promise((_resolve, reject) => {
                init?.signal?.addEventListener("abort", () => {
                    aborted = true;
                    reject(new Error("aborted"));
                });
            });

        const scheduler = new FakeScheduler();
        const doc = new FakeDocument();
        const client = new MobileClient({
            storage,
            fetch: fetchImpl,
            location: { protocol: "https:", host: "mac.tailnet.ts.net" },
            createWebSocket: (url, protocols) => {
                const ws = new FakeWebSocket(url, protocols);
                sockets.push(ws);
                return ws;
            },
            schedule: scheduler.schedule,
            document: doc,
            window: new FakeWindow(),
            authProbeTimeoutMs: 5_000,
            random: () => 0.5,
        });

        client.connect();
        sockets[0].emitOpen();
        sockets[0].emitClose(1006);

        // Probe timeout is scheduled (5000ms) while fetch hangs
        expect(scheduler.pendingDelays).toContain(5_000);
        expect(scheduler.runByDelay(5_000)).toBe(true);
        await flushMicrotasks();

        expect(aborted).toBe(true);
        expect(client.status).toBe("reconnecting");
        expect(storage.getItem(MOBILE_TOKEN_STORAGE_KEY)).toBe("hanging-probe-token");
        // Reconnect backoff timer is now armed and visibilitychange wakes it immediately
        expect(scheduler.pendingDelays).toContain(1000);
        doc.setVisible(false);
        doc.setVisible(true);
        expect(sockets).toHaveLength(2);
    });

    test("logout clears local token and transitions to unauthorized immediately even if fetch hangs", async () => {
        const storage = new MemoryStorage();
        storage.setItem(MOBILE_TOKEN_STORAGE_KEY, "stalled-logout-token");
        const sockets: FakeWebSocket[] = [];
        const fetchImpl: FetchLike = () => new Promise(() => {});

        const scheduler = new FakeScheduler();
        const client = new MobileClient({
            storage,
            fetch: fetchImpl,
            location: { protocol: "https:", host: "mac.tailnet.ts.net" },
            createWebSocket: (url, protocols) => {
                const ws = new FakeWebSocket(url, protocols);
                sockets.push(ws);
                return ws;
            },
            schedule: scheduler.schedule,
            document: new FakeDocument(),
            window: new FakeWindow(),
            authProbeTimeoutMs: 5_000,
            random: () => 0.5,
        });

        client.connect();
        sockets[0].emitOpen();
        const logoutPromise = client.logout();

        // Synchronously cleared without waiting for network logout response
        expect(storage.getItem(MOBILE_TOKEN_STORAGE_KEY)).toBeNull();
        expect(client.status).toBe("unauthorized");

        // Unblock bounded logout timeout so promise settles cleanly
        expect(scheduler.runByDelay(5_000)).toBe(true);
        await logoutPromise;
    });

    test("retires stalled socket and arms reconnect at the 10s heartbeat deadline even when close() never fires onclose", async () => {
        const storage = new MemoryStorage();
        storage.setItem(MOBILE_TOKEN_STORAGE_KEY, "stalled-hb-token");
        const sockets: FakeWebSocket[] = [];
        const fetchImpl: FetchLike = async () =>
            new Response(JSON.stringify({ authenticated: true }), { status: 200 });

        const scheduler = new FakeScheduler();
        const client = new MobileClient({
            storage,
            fetch: fetchImpl,
            location: { protocol: "https:", host: "mac.tailnet.ts.net" },
            createWebSocket: (url, protocols) => {
                const ws = new FakeWebSocket(url, protocols);
                // Simulate browser keeping dead socket in CLOSING without firing onclose
                ws.close = (code?: number, reason?: string) => {
                    ws.closedWith = { code, reason };
                    ws.readyState = 2;
                };
                sockets.push(ws);
                return ws;
            },
            schedule: scheduler.schedule,
            document: new FakeDocument(),
            window: new FakeWindow(),
            heartbeatIntervalMs: 15_000,
            heartbeatTimeoutMs: 10_000,
            random: () => 0.5,
        });

        client.connect();
        sockets[0].emitOpen();
        expect(scheduler.runByDelay(15_000)).toBe(true);
        expect(scheduler.runByDelay(10_000)).toBe(true);
        await flushMicrotasks();

        expect(client.status).toBe("reconnecting");
        expect(scheduler.pendingDelays).toContain(1000);
    });
});
