import { describe, expect, test } from "bun:test";
import type {
    MobileConnectionStatus,
    MobileTarget,
    PairExchangeResult,
} from "@taskflow/mobile-core";
import { createAttachmentDrafts } from "@taskflow/session-ui/core";
import {
    MSG,
    type AttachmentUploadCreateResponse,
    type SystemInfo,
    type WsEvent,
} from "@taskflow/shared";
import { createAttachmentDraftsRegistry } from "../session/attachment-drafts-registry";
import {
    UNREACHABLE_AFTER_MS,
    createConnectionController,
    type ConnectionClient,
    type ConnectionControllerDeps,
    type ConnectionScope,
} from "./connection-controller";
import type { MachineList, SavedMachine } from "./machines";
import { createPushConnection } from "./push-connection";
import { createPushSync } from "./push-sync";
import { createRelayStore, type RelayEntry } from "./relay-access";

interface Deferred<T> {
    promise: Promise<T>;
    resolve: (value: T) => void;
    reject: (err: Error) => void;
}

function deferred<T>(): Deferred<T> {
    let resolve!: (value: T) => void;
    let reject!: (err: Error) => void;
    const promise = new Promise<T>((res, rej) => {
        resolve = res;
        reject = rej;
    });
    return { promise, resolve, reject };
}

async function rejection(promise: Promise<unknown>): Promise<string> {
    try {
        await promise;
    } catch (err) {
        return err instanceof Error ? err.message : String(err);
    }
    return "resolved";
}

async function flush(): Promise<void> {
    for (let i = 0; i < 10; i += 1) await Promise.resolve();
}

class FakeClient implements ConnectionClient {
    status: MobileConnectionStatus = "connecting";
    closed = false;
    connected = 0;
    retried = 0;
    loggedOut = 0;
    logoutConfirms = true;
    sent: string[] = [];
    /** Every request with its payload, and whether `close()` had already run. */
    requests: Array<{
        type: string;
        payload: unknown;
        afterClose: boolean;
        timeoutMs?: number;
    }> = [];
    /** Replies by request type; others get `{}`. */
    replies = new Map<string, (payload: unknown) => unknown>();
    private statusHandlers = new Set<(s: MobileConnectionStatus) => void>();
    private eventHandlers = new Set<(e: WsEvent) => void>();
    private reconnectHandlers = new Set<() => void>();

    constructor(
        readonly target: MobileTarget,
        readonly onUnauthorized: () => void,
        private readonly log: string[],
    ) {}

    connect(): void {
        this.connected += 1;
        this.log.push(`connect:${this.target.origin}`);
    }
    close(): void {
        this.closed = true;
        this.log.push(`close:${this.target.origin}`);
    }
    retry(): void {
        this.retried += 1;
    }
    getStatus(): MobileConnectionStatus {
        return this.status;
    }
    onStatusChange(listener: (s: MobileConnectionStatus) => void): () => void {
        this.statusHandlers.add(listener);
        return () => this.statusHandlers.delete(listener);
    }
    sendRequest<TRes>(type: string, payload?: unknown, timeoutMs?: number): Promise<TRes> {
        this.sent.push(type);
        this.requests.push({ type, payload, afterClose: this.closed, timeoutMs });
        const reply = this.replies.get(type);
        return Promise.resolve((reply ? reply(payload) : {}) as TRes);
    }
    subscribeEvents(handler: (e: WsEvent) => void): () => void {
        this.eventHandlers.add(handler);
        return () => this.eventHandlers.delete(handler);
    }
    onReconnect(handler: () => void): () => void {
        this.reconnectHandlers.add(handler);
        return () => this.reconnectHandlers.delete(handler);
    }
    async logout(): Promise<boolean> {
        this.loggedOut += 1;
        this.log.push(`logout:${this.target.origin}`);
        return this.logoutConfirms;
    }

    setStatus(next: MobileConnectionStatus): void {
        this.status = next;
        for (const h of this.statusHandlers) h(next);
    }
    /** First open: status → connected. */
    open(): void {
        this.setStatus("connected");
    }
    /** A later open: status → connected, then the reconnect handlers. */
    reopen(): void {
        this.setStatus("connected");
        for (const h of this.reconnectHandlers) h();
    }
    emit(event: WsEvent): void {
        for (const h of this.eventHandlers) h(event);
    }
}

const A = "https://alpha.tail1234.ts.net";
const B = "https://beta.tail1234.ts.net";

function machine(id: string, origin: string, token: string | null = `tok-${id}`): SavedMachine {
    return { id, label: id, origin, token, pairedAt: "2026-12-17T00:00:00.000Z" };
}

function info(range: { current: number; minSupported: number } | null, hostname = "host") {
    const base = { editors: [], homedir: "/", schedulerEnabled: false, hostname };
    return (range ? { ...base, mobileProtocol: range } : base) as SystemInfo;
}

const OK = info({ current: 1, minSupported: 1 });

interface Harness {
    deps: ConnectionControllerDeps;
    log: string[];
    clients: FakeClient[];
    stored: MachineList[];
    scopes: ConnectionScope[];
    handshakes: Array<Deferred<SystemInfo>>;
    loads: Array<Deferred<undefined>>;
    applied: WsEvent[];
    /** What `keepPairings` and `forgetPairing` were called with. */
    kept: string[][];
    forgotten: string[];
    advance: (ms: number) => void;
    autoHandshake: SystemInfo | null;
    autoLoad: boolean;
}

function harness(initial: MachineList, opts: { autoHandshake?: SystemInfo | null } = {}): Harness {
    const log: string[] = [];
    const clients: FakeClient[] = [];
    const stored: MachineList[] = [];
    const scopes: ConnectionScope[] = [];
    const handshakes: Array<Deferred<SystemInfo>> = [];
    const loads: Array<Deferred<undefined>> = [];
    const applied: WsEvent[] = [];
    const kept: string[][] = [];
    const forgotten: string[] = [];
    let clock = 0;
    const timers: Array<{ at: number; run: () => void; cancelled: boolean }> = [];
    const h: Harness = {
        log,
        clients,
        stored,
        scopes,
        handshakes,
        loads,
        applied,
        kept,
        forgotten,
        autoHandshake: opts.autoHandshake === undefined ? OK : opts.autoHandshake,
        autoLoad: true,
        advance(ms) {
            clock += ms;
            for (const t of timers) {
                if (!t.cancelled && t.at <= clock) {
                    t.cancelled = true;
                    t.run();
                }
            }
        },
        deps: {
            load: async () => initial,
            save: async (list) => {
                stored.push(list);
            },
            createClient: (target, onUnauthorized) => {
                log.push(`create:${target.origin}`);
                const c = new FakeClient(target, onUnauthorized, log);
                clients.push(c);
                return c;
            },
            exchange: async () => ({ ok: false, error: "x", status: 500 }),
            attach: (scope) => {
                log.push(`attach:${scope.machine.origin}`);
                scopes.push(scope);
                const off = scope.client.subscribeEvents((e) => {
                    if (!scope.isCurrent()) return;
                    applied.push(e);
                });
                return () => {
                    log.push(`detach:${scope.machine.origin}`);
                    off();
                };
            },
            handshake: (scope) => {
                log.push(`handshake:${scope.machine.origin}`);
                if (h.autoHandshake) return Promise.resolve(h.autoHandshake);
                const d = deferred<SystemInfo>();
                handshakes.push(d);
                return d.promise;
            },
            loadData: (scope) => {
                log.push(`load:${scope.machine.origin}`);
                if (h.autoLoad) return Promise.resolve();
                const d = deferred<undefined>();
                loads.push(d);
                return d.promise;
            },
            resetStores: () => {
                log.push("reset");
            },
            forgetMachine: (id) => {
                log.push(`forget:${id}`);
            },
            keepPairings: (devices) => {
                kept.push(devices);
            },
            forgetPairing: (device) => {
                forgotten.push(device);
            },
            now: () => clock,
            schedule: (run, delayMs) => {
                const t = { at: clock + delayMs, run, cancelled: false };
                timers.push(t);
                return () => {
                    t.cancelled = true;
                };
            },
        },
    };
    return h;
}

const two: MachineList = { machines: [machine("a", A), machine("b", B)], lastUsedId: "a" };

describe("connection controller: start", () => {
    test("init() with no machines → no-machines", async () => {
        const h = harness({ machines: [], lastUsedId: null });
        const c = createConnectionController(h.deps);
        await c.init();
        expect(c.getState().kind).toBe("no-machines");
        expect(h.clients).toHaveLength(0);
    });

    test("init() connects to lastUsedId: connecting → connected after handshake and load", async () => {
        const h = harness(two);
        h.autoLoad = false;
        const c = createConnectionController(h.deps);
        await c.init();
        expect(c.getState().kind).toBe("connecting");
        h.clients[0]?.open();
        await flush();
        expect(c.getState().kind).toBe("connecting");
        h.loads[0]?.resolve(undefined);
        await flush();
        const s = c.getState();
        expect(s.kind).toBe("connected");
        if (s.kind === "connected") {
            expect(s.machine.id).toBe("a");
            expect(s.updateSuggested).toBe(false);
        }
    });

    test("attach runs before connect; handshake before loadData", async () => {
        const h = harness(two);
        const c = createConnectionController(h.deps);
        await c.init();
        h.clients[0]?.open();
        await flush();
        expect(h.log).toEqual([
            `create:${A}`,
            `attach:${A}`,
            `connect:${A}`,
            `handshake:${A}`,
            `load:${A}`,
        ]);
    });

    test("a lastUsedId that names no machine → the first machine", async () => {
        const h = harness({ machines: [machine("b", B)], lastUsedId: "gone" });
        const c = createConnectionController(h.deps);
        await c.init();
        expect(c.getState()).toMatchObject({ kind: "connecting", machine: { id: "b" } });
        expect(h.stored.at(-1)?.lastUsedId).toBe("b");
    });

    test("init() with a revoked lastUsedId → revoked, no client", async () => {
        const h = harness({ machines: [machine("a", A, null)], lastUsedId: "a" });
        const c = createConnectionController(h.deps);
        await c.init();
        expect(c.getState().kind).toBe("revoked");
        expect(h.clients).toHaveLength(0);
    });
    test("dispose() then init() reconnects to the same machine with a fresh client", async () => {
        const h = harness(two);
        const c = createConnectionController(h.deps);
        await c.init();
        c.dispose();
        expect(h.clients[0]?.closed).toBe(true);
        await c.init();
        expect(h.clients).toHaveLength(2);
        expect(c.getState()).toMatchObject({ kind: "connecting", machine: { id: "a" } });
        expect(h.log.includes("reset")).toBe(false);
    });

    test("dispose() while init() is awaiting load() does not start an orphaned client", async () => {
        const h = harness(two);
        const gate = deferred<MachineList>();
        h.deps.load = () => gate.promise;
        const c = createConnectionController(h.deps);
        const initializing = c.init();
        c.dispose();
        gate.resolve(two);
        await initializing;
        expect(h.clients).toHaveLength(0);
        expect(c.getState().kind).toBe("starting");
    });

    test("dispose() runs detach() while scope.isCurrent() is still true", async () => {
        const h = harness(two);
        const currentDuringDetach: boolean[] = [];
        const origAttach = h.deps.attach;
        h.deps.attach = (scope) => {
            const detach = origAttach(scope);
            return () => {
                currentDuringDetach.push(scope.isCurrent());
                detach();
            };
        };
        const c = createConnectionController(h.deps);
        await c.init();
        c.dispose();
        expect(currentDuringDetach).toEqual([true]);
        expect(h.scopes[0]?.isCurrent()).toBe(false);
    });
});

describe("connection controller: protocol", () => {
    test("a handshake that fails on a socket that stays open ends in unreachable, and Try again recovers", async () => {
        const h = harness(two, { autoHandshake: null });
        const c = createConnectionController(h.deps);
        await c.init();
        h.clients[0]?.open();
        h.handshakes[0]?.reject(new Error("Request timed out"));
        await flush();
        h.advance(UNREACHABLE_AFTER_MS);
        expect(c.getState().kind).toBe("unreachable");
        c.retry();
        h.clients[0]?.reopen();
        h.handshakes[1]?.resolve(OK);
        await flush();
        expect(c.getState().kind).toBe("connected");
    });

    test("before the list loads the state is starting, not no-machines", async () => {
        const h = harness(two);
        const gate = deferred<MachineList>();
        h.deps.load = () => gate.promise;
        const c = createConnectionController(h.deps);
        expect(c.getState().kind).toBe("starting");
        const init = c.init();
        expect(c.getState().kind).toBe("starting");
        gate.resolve(two);
        await init;
        expect(c.getState().kind).toBe("connecting");
    });

    test("a wake probe that answers after the notice showed clears it without a new handshake", async () => {
        const h = harness(two);
        const c = createConnectionController(h.deps);
        await c.init();
        h.clients[0]?.open();
        await flush();
        h.log.length = 0;
        h.clients[0]?.setStatus("reconnecting"); // long-wake probe, cancelled by a background
        h.advance(UNREACHABLE_AFTER_MS);
        expect(c.getState().kind).toBe("unreachable");
        h.clients[0]?.setStatus("connected"); // the next probe answered on the same socket
        await flush();
        expect(c.getState().kind).toBe("connected");
        expect(h.log).toEqual([]);
    });

    test("a first load that ends during a foreground probe finishes when the probe succeeds", async () => {
        const h = harness(two);
        h.autoLoad = false;
        const c = createConnectionController(h.deps);
        await c.init();
        h.clients[0]?.open();
        await flush();
        h.clients[0]?.setStatus("reconnecting"); // long-wake probe on the same socket
        h.loads[0]?.resolve(undefined);
        await flush();
        expect(c.getState().kind).toBe("connecting");
        h.clients[0]?.setStatus("connected"); // probe answered, no reopen
        await flush();
        expect(c.getState().kind).toBe("connected");
    });

    test("a socket that drops during the first load doesn't publish connected", async () => {
        const h = harness(two);
        h.autoLoad = false;
        const c = createConnectionController(h.deps);
        await c.init();
        h.clients[0]?.open();
        await flush();
        h.clients[0]?.setStatus("reconnecting");
        h.loads[0]?.resolve(undefined);
        await flush();
        expect(c.getState().kind).toBe("connecting");
        h.clients[0]?.reopen();
        await flush();
        h.loads[1]?.resolve(undefined);
        await flush();
        expect(c.getState().kind).toBe("connected");
    });

    test("a reopened socket stays unreachable until its handshake passes", async () => {
        const h = harness(two, { autoHandshake: null });
        const c = createConnectionController(h.deps);
        await c.init();
        h.clients[0]?.open();
        h.handshakes[0]?.resolve(OK);
        await flush();
        h.clients[0]?.setStatus("reconnecting");
        h.advance(UNREACHABLE_AFTER_MS);
        c.retry();
        h.clients[0]?.reopen();
        await flush();
        expect(c.getState()).toMatchObject({ kind: "unreachable", retrying: true });
        h.handshakes[1]?.resolve(OK);
        await flush();
        expect(c.getState().kind).toBe("connected");
    });

    test("{2,2} → incompatible / app-outdated; client closed, loadData never called, nothing sent", async () => {
        const h = harness(two, { autoHandshake: info({ current: 2, minSupported: 2 }) });
        const c = createConnectionController(h.deps);
        await c.init();
        h.clients[0]?.open();
        await flush();
        expect(c.getState()).toMatchObject({ kind: "incompatible", verdict: "app-outdated" });
        expect(h.clients[0]?.closed).toBe(true);
        expect(h.log.some((l) => l.startsWith("load:"))).toBe(false);
        expect(h.clients[0]?.sent).toEqual([]);
    });

    test("{2,1} → connected with updateSuggested", async () => {
        const h = harness(two, { autoHandshake: info({ current: 2, minSupported: 1 }) });
        const c = createConnectionController(h.deps);
        await c.init();
        h.clients[0]?.open();
        await flush();
        expect(c.getState()).toMatchObject({ kind: "connected", updateSuggested: true });
    });

    test("cold start on an incompatible A (no mobileProtocol), then switchTo(b) → connected to B", async () => {
        const h = harness(two, { autoHandshake: info(null) });
        const c = createConnectionController(h.deps);
        await c.init();
        h.clients[0]?.open();
        await flush();
        expect(c.getState()).toMatchObject({ kind: "incompatible", verdict: "backend-outdated" });
        h.autoHandshake = OK;
        await c.switchTo("b");
        h.clients[1]?.open();
        await flush();
        expect(c.getState()).toMatchObject({ kind: "connected", machine: { id: "b" } });
    });

    test("gated transport: rejects until the handshake passes; an incompatible reconnect keeps it shut", async () => {
        const h = harness(two, { autoHandshake: null });
        const c = createConnectionController(h.deps);
        await c.init();
        const scope = h.scopes[0];
        if (!scope) throw new Error("no scope");
        let resyncs = 0;
        scope.transport.onReconnect?.(() => {
            resyncs += 1;
        });
        expect(await rejection(scope.transport.sendRequest("x", {}))).toBe("not ready");

        h.clients[0]?.open();
        h.handshakes[0]?.resolve(OK);
        await flush();
        await scope.transport.sendRequest("x", {}, 120_000);
        expect(h.clients[0]?.sent).toEqual(["x"]);
        expect(h.clients[0]?.requests[0]?.timeoutMs).toBe(120_000);

        h.clients[0]?.setStatus("reconnecting");
        h.clients[0]?.reopen();
        expect(await rejection(scope.transport.sendRequest("y", {}))).toBe("not ready");
        expect(resyncs).toBe(0);
        h.handshakes[1]?.resolve(info({ current: 3, minSupported: 3 }));
        await flush();
        expect(c.getState()).toMatchObject({ kind: "incompatible", verdict: "app-outdated" });
        expect(resyncs).toBe(0);
        expect(await rejection(scope.transport.sendRequest("z", {}))).toBe("not ready");
        expect(h.clients[0]?.sent).toEqual(["x"]);
    });

    test("a compatible reconnect runs the handlers once, after the handshake, and loads again", async () => {
        const h = harness(two, { autoHandshake: null });
        const c = createConnectionController(h.deps);
        await c.init();
        const scope = h.scopes[0];
        if (!scope) throw new Error("no scope");
        const order: string[] = [];
        scope.transport.onReconnect?.(() => order.push("resync"));
        h.clients[0]?.open();
        h.handshakes[0]?.resolve(OK);
        await flush();
        h.log.length = 0;

        h.clients[0]?.setStatus("reconnecting");
        h.clients[0]?.reopen();
        await flush();
        expect(order).toEqual([]);
        h.handshakes[1]?.resolve(OK);
        await flush();
        expect(order).toEqual(["resync"]);
        expect(h.log).toEqual([`handshake:${A}`, `load:${A}`]);
    });
});

describe("connection controller: ready epoch", () => {
    test("0 during the handshake, 1 once the gate opens, then 0 and 2 across a reconnect", async () => {
        const h = harness(two, { autoHandshake: null });
        const c = createConnectionController(h.deps);
        await c.init();
        expect(c.getReadyEpoch()).toBe(0);
        h.clients[0]?.open();
        await flush();
        expect(c.getReadyEpoch()).toBe(0);
        h.handshakes[0]?.resolve(OK);
        await flush();
        expect(c.getReadyEpoch()).toBe(1);

        h.clients[0]?.setStatus("reconnecting");
        h.clients[0]?.reopen();
        await flush();
        expect(c.getReadyEpoch()).toBe(0);
        h.handshakes[1]?.resolve(OK);
        await flush();
        expect(c.getReadyEpoch()).toBe(2);
    });
});

describe("connection controller: reopen during the first load", () => {
    test("a socket that drops during the first load runs the reconnect handlers on reopen", async () => {
        const h = harness(two);
        h.autoLoad = false;
        const c = createConnectionController(h.deps);
        await c.init();
        const scope = h.scopes[0];
        if (!scope) throw new Error("no scope");
        let resyncs = 0;
        scope.transport.onReconnect?.(() => {
            resyncs += 1;
        });
        h.clients[0]?.open();
        await flush();
        expect(h.loads).toHaveLength(1);

        h.clients[0]?.setStatus("reconnecting");
        h.clients[0]?.reopen();
        await flush();
        expect(resyncs).toBe(1);
        h.loads[1]?.resolve(undefined);
        await flush();
        expect(c.getState()).toMatchObject({ kind: "connected", machine: { id: "a" } });
    });

    test("the first open doesn't run the reconnect handlers", async () => {
        const h = harness(two);
        const c = createConnectionController(h.deps);
        await c.init();
        const scope = h.scopes[0];
        if (!scope) throw new Error("no scope");
        let resyncs = 0;
        scope.transport.onReconnect?.(() => {
            resyncs += 1;
        });
        h.clients[0]?.open();
        await flush();
        expect(resyncs).toBe(0);
    });
});

describe("connection controller: unreachable and retry", () => {
    test("a first connect that hangs → unreachable; opening → connected", async () => {
        const h = harness(two);
        const c = createConnectionController(h.deps);
        await c.init();
        h.advance(UNREACHABLE_AFTER_MS - 1);
        expect(c.getState().kind).toBe("connecting");
        h.advance(1);
        expect(c.getState().kind).toBe("unreachable");
        h.clients[0]?.open();
        await flush();
        expect(c.getState().kind).toBe("connected");
    });

    test("reconnecting for 8 s → unreachable; reconnecting → connected", async () => {
        const h = harness(two);
        const c = createConnectionController(h.deps);
        await c.init();
        h.clients[0]?.open();
        await flush();
        h.clients[0]?.setStatus("reconnecting");
        h.advance(UNREACHABLE_AFTER_MS);
        expect(c.getState().kind).toBe("unreachable");
        h.clients[0]?.reopen();
        await flush();
        expect(c.getState().kind).toBe("connected");
    });

    test("retry() keeps the scope: no reset, detach or new client; same backendId", async () => {
        const h = harness(two);
        const c = createConnectionController(h.deps);
        await c.init();
        h.clients[0]?.open();
        await flush();
        const scope = h.scopes[0];
        if (!scope) throw new Error("no scope");
        let resyncs = 0;
        scope.transport.onReconnect?.(() => {
            resyncs += 1;
        });
        h.clients[0]?.setStatus("reconnecting");
        h.advance(UNREACHABLE_AFTER_MS);
        expect(c.getState()).toMatchObject({ kind: "unreachable", retrying: false });
        h.log.length = 0;

        c.retry();
        expect(h.clients[0]?.retried).toBe(1);
        // Still unreachable, marked as retrying, until the new socket passes the handshake.
        expect(c.getState()).toMatchObject({ kind: "unreachable", retrying: true });
        h.clients[0]?.reopen();
        await flush();
        expect(resyncs).toBe(1);
        expect(c.getState().kind).toBe("connected");
        expect(h.log.includes("reset")).toBe(false);
        expect(h.log.some((l) => l.startsWith("detach:") || l.startsWith("create:"))).toBe(false);
        expect(h.scopes).toHaveLength(1);
    });
});

describe("connection controller: revoke", () => {
    test("onUnauthorized → revoked; markRevoked saved; stores reset", async () => {
        const h = harness(two);
        const c = createConnectionController(h.deps);
        await c.init();
        h.clients[0]?.open();
        await flush();
        h.clients[0]?.onUnauthorized();
        await flush();
        expect(c.getState()).toMatchObject({ kind: "revoked", machine: { id: "a", token: null } });
        expect(h.stored.at(-1)?.machines.find((m) => m.id === "a")?.token).toBeNull();
        expect(h.stored.at(-1)?.lastUsedId).toBe("a");
        expect(h.log).toContain("reset");
    });

    test("switchTo a revoked machine → revoked, no client", async () => {
        const h = harness({ machines: [machine("a", A), machine("b", B, null)], lastUsedId: "a" });
        const c = createConnectionController(h.deps);
        await c.init();
        await c.switchTo("b");
        expect(c.getState()).toMatchObject({ kind: "revoked", machine: { id: "b" } });
        expect(h.clients).toHaveLength(1);
    });
});

describe("connection controller: generations", () => {
    test("switchTo(b) while a's handshake is pending: a's late result is dropped", async () => {
        const h = harness(two, { autoHandshake: null });
        const c = createConnectionController(h.deps);
        await c.init();
        h.clients[0]?.open();
        await c.switchTo("b");
        h.handshakes[0]?.resolve(OK);
        await flush();
        expect(h.log.some((l) => l === `load:${A}`)).toBe(false);
        expect(c.getState()).toMatchObject({ kind: "connecting", machine: { id: "b" } });
    });

    test("switchTo(b) while a's loadData is pending: the state stays b's", async () => {
        const h = harness(two);
        h.autoLoad = false;
        const c = createConnectionController(h.deps);
        await c.init();
        h.clients[0]?.open();
        await flush();
        await c.switchTo("b");
        h.loads[0]?.resolve(undefined);
        await flush();
        expect(c.getState()).toMatchObject({ kind: "connecting", machine: { id: "b" } });
    });

    test("A → B → A: only the last load counts, one live client, three backend ids", async () => {
        const h = harness(two);
        h.autoLoad = false;
        const c = createConnectionController(h.deps);
        await c.init();
        h.clients[0]?.open();
        await c.switchTo("b");
        h.clients[1]?.open();
        await c.switchTo("a");
        h.clients[2]?.open();
        await flush();
        for (const d of h.loads) d.resolve(undefined);
        await flush();
        expect(c.getState()).toMatchObject({ kind: "connected", machine: { id: "a" } });
        expect(h.clients.filter((cl) => !cl.closed)).toHaveLength(1);
        const ids = h.scopes.map((s) => s.backendId);
        expect(new Set(ids).size).toBe(3);
        expect(ids[0]).toContain("a");
        expect(ids[1]).toContain("b");
    });

    test("switchTo closes the old client before resetStores, then creates the next", async () => {
        const h = harness(two);
        const c = createConnectionController(h.deps);
        await c.init();
        h.clients[0]?.open();
        await flush();
        h.log.length = 0;
        await c.switchTo("b");
        expect(h.log.slice(0, 4)).toEqual([`detach:${A}`, `close:${A}`, "reset", `create:${B}`]);
    });

    test("an event from the old client after close() doesn't reach the stores", async () => {
        const h = harness(two);
        const c = createConnectionController(h.deps);
        await c.init();
        h.clients[0]?.open();
        await flush();
        const scope = h.scopes[0];
        if (!scope) throw new Error("no scope");
        const seen: WsEvent[] = [];
        scope.transport.subscribeEvents((e) => seen.push(e));
        await c.switchTo("b");
        h.clients[0]?.emit({ type: "task:updated", payload: {} });
        expect(h.applied).toEqual([]);
        expect(seen).toEqual([]);
    });

    test("two saves resolving in reverse order leave the second list stored", async () => {
        const h = harness(two);
        const gates: Array<Deferred<undefined>> = [];
        const written: MachineList[] = [];
        h.deps.save = (list) => {
            const d = deferred<undefined>();
            gates.push(d);
            return d.promise.then(() => {
                written.push(list);
            });
        };
        const c = createConnectionController(h.deps);
        await c.init();
        await c.switchTo("b");
        void c.switchTo("a");
        await flush();
        // The queue is serial: only the first write has started.
        expect(gates).toHaveLength(1);
        gates[0]?.resolve(undefined);
        await flush();
        gates[1]?.resolve(undefined);
        await flush();
        expect(written.at(-1)?.lastUsedId).toBe("a");
    });
});

describe("connection controller: pair", () => {
    const ok = (token: string): PairExchangeResult => ({
        ok: true,
        token,
        device: {
            id: "d",
            deviceName: "iPhone",
            createdAt: "",
            lastSeenAt: "",
            expiresAt: "",
            connected: false,
        },
    });

    test("normalises the code, saves with the MagicDNS label, connects, then takes the hostname", async () => {
        const h = harness(
            { machines: [], lastUsedId: null },
            { autoHandshake: info({ current: 1, minSupported: 1 }, "Studio Mac") },
        );
        const codes: string[] = [];
        h.deps.exchange = async (_origin, code) => {
            codes.push(code);
            return ok("tok");
        };
        const c = createConnectionController(h.deps);
        await c.init();
        expect(await c.pair(A, "ab12 cd-34")).toEqual({ ok: true });
        expect(codes).toEqual(["AB12CD34"]);
        await flush();
        expect(h.stored.at(-1)?.machines[0]).toMatchObject({
            label: "alpha",
            origin: A,
            token: "tok",
        });
        expect(c.getState().kind).toBe("connecting");
        h.clients[0]?.open();
        await flush();
        expect(c.getState()).toMatchObject({ kind: "connected", machine: { label: "Studio Mac" } });
        expect(h.stored.at(-1)?.machines[0]?.label).toBe("Studio Mac");
    });

    test("a failed Keychain write reports failure and doesn't connect", async () => {
        const h = harness({ machines: [], lastUsedId: null });
        h.deps.exchange = async () => ok("tok");
        h.deps.save = () => Promise.reject(new Error("locked"));
        const c = createConnectionController(h.deps);
        await c.init();
        const result = await c.pair(A, "AB12CD34");
        expect(result.ok).toBe(false);
        expect(result.ok ? "" : result.message).toContain("couldn't save");
        await flush();
        // Nothing connects; the spent token is only signed out.
        expect(h.clients.map((cl) => [cl.connected, cl.loggedOut])).toEqual([[0, 1]]);
        expect(c.getMachines()).toEqual([]);
        expect(c.getState().kind).toBe("no-machines");
    });

    test("the old token's revocation during a re-pair's save doesn't erase the new token", async () => {
        const h = harness(two);
        h.deps.exchange = async () => ok("fresh");
        const c = createConnectionController(h.deps);
        await c.init();
        const gate = deferred<undefined>();
        h.deps.save = () => gate.promise;
        const pairing = c.pair(A, "AB12CD34");
        await flush();
        h.clients[0]?.onUnauthorized();
        gate.resolve(undefined);
        expect(await pairing).toEqual({ ok: true });
        expect(c.getMachines().find((m) => m.id === "a")?.token).toBe("fresh");
        expect(c.getState()).toMatchObject({ kind: "connecting", machine: { id: "a" } });
    });

    test("re-pairing a machine with a live token signs the old token out", async () => {
        const h = harness(two);
        h.deps.exchange = async () => ok("fresh");
        const c = createConnectionController(h.deps);
        await c.init();
        await c.pair(A, "AB12CD34");
        await flush();
        const old = h.clients.find((cl) => cl.target.token === "tok-a" && cl.loggedOut > 0);
        expect(old).toBeDefined();
        expect(c.getMachines().find((m) => m.id === "a")?.token).toBe("fresh");
    });

    test("a cancelled pairing signs its new token out instead of keeping it", async () => {
        const h = harness(two);
        const gate = deferred<PairExchangeResult>();
        h.deps.exchange = () => gate.promise;
        const c = createConnectionController(h.deps);
        await c.init();
        const pairing = c.pair("https://gamma.tail1234.ts.net", "AB12CD34");
        await flush();
        await c.switchTo("b");
        gate.resolve(ok("orphan"));
        await pairing;
        await flush();
        expect(h.clients.some((cl) => cl.target.token === "orphan" && cl.loggedOut === 1)).toBe(
            true,
        );
    });

    test("a pairing whose write failed is written out again after a later write saved its token", async () => {
        const h = harness(two);
        h.deps.exchange = async () => ok("orphan");
        const c = createConnectionController(h.deps);
        await c.init();
        const gates: Array<Deferred<undefined>> = [];
        const written: MachineList[] = [];
        h.deps.save = (list) => {
            const d = deferred<undefined>();
            gates.push(d);
            return d.promise.then(() => {
                written.push(list);
            });
        };
        const pairing = c.pair("https://gamma.tail1234.ts.net", "AB12CD34");
        await flush();
        void c.switchTo("b");
        await flush();
        gates[0]?.reject(new Error("locked"));
        await flush();
        gates[1]?.resolve(undefined);
        await flush();
        await pairing;
        for (let k = 2; k < 5; k += 1) {
            gates[k]?.resolve(undefined);
            await flush();
        }
        const last = written.at(-1);
        expect(last?.machines.some((m) => m.token === "orphan")).toBe(false);
    });

    test("the same QR twice while the exchange is pending → one exchange, both ok", async () => {
        const h = harness({ machines: [], lastUsedId: null });
        const gate = deferred<PairExchangeResult>();
        let calls = 0;
        h.deps.exchange = () => {
            calls += 1;
            return gate.promise;
        };
        const c = createConnectionController(h.deps);
        await c.init();
        const first = c.pair(A, "AB12CD34");
        const second = c.pair(A, "ab12-cd34");
        gate.resolve(ok("tok"));
        expect(await first).toEqual({ ok: true });
        expect(await second).toEqual({ ok: true });
        expect(calls).toBe(1);
        expect(h.clients).toHaveLength(1);
    });

    test("401 and 429 map to the owner-facing messages", async () => {
        const h = harness({ machines: [], lastUsedId: null });
        let status = 401;
        h.deps.exchange = async () => ({ ok: false, error: "nope", status });
        const c = createConnectionController(h.deps);
        await c.init();
        expect(await c.pair(A, "AB12CD34")).toEqual({
            ok: false,
            message: "That code didn't work. Codes last 5 minutes and work once.",
        });
        status = 429;
        expect(await c.pair(A, "AB12CD34")).toEqual({
            ok: false,
            message: "Too many tries. Wait a minute and try again.",
        });
        status = 307;
        const redirected = await c.pair(A, "AB12CD34");
        expect(redirected.ok ? "" : redirected.message).toContain("didn't work");
    });

    test("cancelPair() while the exchange runs: the reply switches nothing and is signed out", async () => {
        const h = harness(two);
        const gate = deferred<PairExchangeResult>();
        h.deps.exchange = () => gate.promise;
        const c = createConnectionController(h.deps);
        await c.init();
        const shownBefore = c.getState();
        const shownId = "machine" in shownBefore ? shownBefore.machine.id : null;
        const pairing = c.pair("https://gamma.tail1234.ts.net", "AB12CD34");
        await flush();
        c.cancelPair();
        gate.resolve(ok("orphan"));
        expect((await pairing).ok).toBe(false);
        await flush();
        expect(c.getMachines()).toHaveLength(2);
        expect(shownId).not.toBeNull();
        expect(c.getState()).toMatchObject({ machine: { id: shownId } });
        expect(h.clients.some((cl) => cl.target.token === "orphan" && cl.loggedOut === 1)).toBe(
            true,
        );
    });

    test("cancelPair() while the pairing saves undoes the save and signs the token out", async () => {
        const h = harness(two);
        h.deps.exchange = async () => ok("tok-g");
        const saveGate = deferred<undefined>();
        let gated = false;
        const save = h.deps.save;
        h.deps.save = async (list) => {
            if (!gated) {
                gated = true;
                await saveGate.promise;
            }
            await save(list);
        };
        const c = createConnectionController(h.deps);
        await c.init();
        const pairing = c.pair("https://gamma.tail1234.ts.net", "AB12CD34");
        await flush();
        c.cancelPair();
        saveGate.resolve(undefined);
        expect((await pairing).ok).toBe(false);
        await flush();
        expect(c.getMachines()).toHaveLength(2);
        expect(h.stored.at(-1)).toEqual(two);
        expect(c.getState()).toMatchObject({ machine: { id: "a" } });
        expect(h.clients.some((cl) => cl.target.token === "tok-g" && cl.loggedOut === 1)).toBe(
            true,
        );
    });

    test("cancelPair() during a first pairing's save leaves no machine to start on", async () => {
        const h = harness({ machines: [], lastUsedId: null });
        h.deps.exchange = async () => ok("tok-g");
        const saveGate = deferred<undefined>();
        const save = h.deps.save;
        h.deps.save = async (list) => {
            if (list.machines.length > 0) await saveGate.promise;
            await save(list);
        };
        const c = createConnectionController(h.deps);
        await c.init();
        const pairing = c.pair("https://gamma.tail1234.ts.net", "AB12CD34");
        await flush();
        c.cancelPair();
        saveGate.resolve(undefined);
        expect((await pairing).ok).toBe(false);
        await flush();
        expect(c.getMachines()).toHaveLength(0);
        expect(h.stored.at(-1)?.machines).toEqual([]);
        expect(c.getState().kind).toBe("no-machines");
    });

    test("cancelPair() with no pairing in flight leaves a switch alone", async () => {
        const h = harness(two);
        const c = createConnectionController(h.deps);
        await c.init();
        const switching = c.switchTo("b");
        c.cancelPair();
        await switching;
        expect(c.getState()).toMatchObject({ machine: { id: "b" } });
    });

    test("pair() for A, then switchTo(b) before it resolves: the late result changes nothing", async () => {
        const h = harness(two);
        const gate = deferred<PairExchangeResult>();
        h.deps.exchange = () => gate.promise;
        const c = createConnectionController(h.deps);
        await c.init();
        const pairing = c.pair("https://gamma.tail1234.ts.net", "AB12CD34");
        await c.switchTo("b");
        const savesBefore = h.stored.length;
        gate.resolve(ok("tok"));
        expect((await pairing).ok).toBe(false);
        await flush();
        expect(h.stored.length).toBe(savesBefore);
        expect(c.getMachines()).toHaveLength(2);
        expect(c.getState()).toMatchObject({ machine: { id: "b" } });
    });

    test("re-pairing a revoked machine restores its token on the same id and connects", async () => {
        const h = harness({ machines: [machine("a", A, null)], lastUsedId: "a" });
        h.deps.exchange = async () => ok("fresh");
        const c = createConnectionController(h.deps);
        await c.init();
        expect(c.getState().kind).toBe("revoked");
        await c.pair(A, "AB12CD34");
        expect(c.getMachines()).toHaveLength(1);
        expect(c.getMachines()[0]).toMatchObject({ id: "a", token: "fresh", label: "a" });
        expect(c.getState()).toMatchObject({ kind: "connecting", machine: { id: "a" } });
    });
});

describe("connection controller: remove", () => {
    test("removing a machine whose re-pair is still saving signs out both tokens", async () => {
        const h = harness(two);
        h.deps.exchange = async () => ({
            ok: true,
            token: "fresh",
            device: {
                id: "d",
                deviceName: "iPhone",
                createdAt: "",
                lastSeenAt: "",
                expiresAt: "",
                connected: false,
            },
        });
        const c = createConnectionController(h.deps);
        await c.init();
        const gate = deferred<undefined>();
        let saves = 0;
        h.deps.save = () => (++saves === 1 ? gate.promise : Promise.resolve());
        const pairing = c.pair(A, "AB12CD34");
        await flush();
        const removing = c.remove("a");
        gate.resolve(undefined);
        await pairing;
        await removing;
        await flush();
        const signedOut = h.clients.filter((cl) => cl.loggedOut > 0).map((cl) => cl.target.token);
        expect(signedOut).toContain("tok-a");
        expect(signedOut).toContain("fresh");
    });

    test("a failed removal of the current machine restores lastUsedId", async () => {
        const h = harness(two);
        const c = createConnectionController(h.deps);
        await c.init();
        let first = true;
        h.deps.save = (list) => {
            if (first) {
                first = false;
                return Promise.reject(new Error("locked"));
            }
            h.stored.push(list);
            return Promise.resolve();
        };
        expect(await c.remove("a")).toBe("save-failed");
        await flush();
        expect(h.stored.at(-1)?.lastUsedId).toBe("a");
    });

    test("remove reports when the machine couldn't confirm the sign-out", async () => {
        const h = harness(two);
        const c = createConnectionController(h.deps);
        await c.init();
        const first = h.clients[0];
        if (!first) throw new Error("no client");
        first.logoutConfirms = false;
        expect(await c.remove("a")).toBe("removed-not-signed-out");
        expect(await c.remove("b")).toBe("removed");
    });

    test("when only the first of two overlapping removals fails to save, memory and the next write keep that machine", async () => {
        const C = "https://gamma.tail1234.ts.net";
        const h = harness({
            machines: [machine("a", A), machine("b", B), machine("c", C)],
            lastUsedId: "c",
        });
        const c = createConnectionController(h.deps);
        await c.init();
        const gates: Array<Deferred<undefined>> = [];
        const written: MachineList[] = [];
        h.deps.save = (list) => {
            const d = deferred<undefined>();
            gates.push(d);
            return d.promise.then(() => {
                written.push(list);
            });
        };
        const first = c.remove("a");
        await flush();
        const second = c.remove("b");
        await flush();
        gates[0]?.reject(new Error("locked"));
        await flush();
        gates[1]?.resolve(undefined);
        await flush();
        expect(await first).toBe("save-failed");
        expect(await second).toBe("removed");
        await flush();
        gates[2]?.resolve(undefined);
        await flush();
        expect(
            c
                .getMachines()
                .map((m) => m.id)
                .sort(),
        ).toEqual(["a", "c"]);
        expect(
            written
                .at(-1)
                ?.machines.map((m) => m.id)
                .sort(),
        ).toEqual(["a", "c"]);
    });

    test("overlapping removals still move Home off the removed machine", async () => {
        const C = "https://gamma.tail1234.ts.net";
        const h = harness({
            machines: [machine("a", A), machine("b", B), machine("c", C)],
            lastUsedId: "a",
        });
        const c = createConnectionController(h.deps);
        await c.init();
        const gates: Array<Deferred<undefined>> = [];
        h.deps.save = () => {
            const d = deferred<undefined>();
            gates.push(d);
            return d.promise;
        };
        const first = c.remove("a");
        await flush();
        const second = c.remove("b");
        await flush();
        for (let i = 0; i < 4; i += 1) {
            for (const g of gates) g.resolve(undefined);
            await flush();
        }
        await Promise.all([first, second]);
        expect(c.getMachines().map((m) => m.id)).toEqual(["c"]);
        expect(c.getState()).toMatchObject({ kind: "connecting", machine: { id: "c" } });
    });

    test("removing the only machine with a failed save keeps it connected and listed", async () => {
        const h = harness({ machines: [machine("a", A)], lastUsedId: "a" });
        const c = createConnectionController(h.deps);
        await c.init();
        h.clients[0]?.open();
        await flush();
        h.deps.save = () => Promise.reject(new Error("locked"));
        expect(await c.remove("a")).toBe("save-failed");
        expect(c.getMachines().map((m) => m.id)).toEqual(["a"]);
        expect(c.getState()).toMatchObject({ kind: "connected", machine: { id: "a" } });
        expect(h.clients[0]?.loggedOut).toBe(0);
    });

    test("a failed list read is retried before pairing, and a pairing never overwrites unread machines", async () => {
        const h = harness(two);
        let fail = true;
        const real = h.deps.load;
        h.deps.load = () => (fail ? Promise.reject(new Error("keychain")) : real());
        let exchanged = 0;
        h.deps.exchange = async () => {
            exchanged += 1;
            return { ok: false, error: "x", status: 401 };
        };
        const c = createConnectionController(h.deps);
        await c.init();
        const first = await c.pair("https://gamma.tail1234.ts.net", "AB12CD34");
        expect(first.ok).toBe(false);
        expect(exchanged).toBe(0);
        expect(h.stored).toEqual([]);
        fail = false;
        await c.switchTo("b");
        expect(c.getMachines().map((m) => m.id)).toEqual(["a", "b"]);
    });

    test("a failed Keychain write on remove reports false and keeps the entry", async () => {
        const h = harness(two);
        const c = createConnectionController(h.deps);
        await c.init();
        h.deps.save = () => Promise.reject(new Error("locked"));
        expect(await c.remove("b")).toBe("save-failed");
        expect(c.getMachines().map((m) => m.id)).toEqual(["a", "b"]);
    });

    test("a retry that still fails returns to retrying: false after 8 s", async () => {
        const h = harness(two);
        const c = createConnectionController(h.deps);
        await c.init();
        h.advance(UNREACHABLE_AFTER_MS);
        c.retry();
        expect(c.getState()).toMatchObject({ kind: "unreachable", retrying: true });
        h.advance(UNREACHABLE_AFTER_MS);
        expect(c.getState()).toMatchObject({ kind: "unreachable", retrying: false });
    });

    test("a machine being removed can't be selected while logout is pending", async () => {
        const h = harness(two);
        const c = createConnectionController(h.deps);
        await c.init();
        const slow = deferred<undefined>();
        const first = h.clients[0];
        if (!first) throw new Error("no client");
        first.logout = () => slow.promise.then(() => true);
        const removing = c.remove("a");
        await flush();
        expect(c.getMachines().map((m) => m.id)).toEqual(["b"]);
        await c.switchTo("a");
        slow.resolve(undefined);
        await removing;
        expect(c.getState()).toMatchObject({ machine: { id: "b" } });
        expect(h.clients.filter((cl) => !cl.closed).map((cl) => cl.target.origin)).toEqual([B]);
    });

    test("switching while a slow logout is pending: the old removal doesn't reset the new machine", async () => {
        const h = harness({
            machines: [
                machine("a", A),
                machine("b", B),
                machine("c", "https://gamma.tail1234.ts.net"),
            ],
            lastUsedId: "a",
        });
        const c = createConnectionController(h.deps);
        await c.init();
        const slow = deferred<undefined>();
        const first = h.clients[0];
        if (!first) throw new Error("no client");
        first.logout = async () => {
            h.log.push("logout-start");
            await slow.promise;
            return true;
        };
        const removing = c.remove("a");
        await flush();
        await c.switchTo("c");
        h.log.length = 0;
        slow.resolve(undefined);
        await removing;
        expect(h.log.includes("reset")).toBe(false);
        expect(c.getState()).toMatchObject({ machine: { id: "c" } });
        expect(c.getMachines().map((m) => m.id)).toEqual(["b", "c"]);
    });

    test("removing the connected machine: logout, reset, then the next machine", async () => {
        const h = harness(two);
        const c = createConnectionController(h.deps);
        await c.init();
        h.clients[0]?.open();
        await flush();
        h.log.length = 0;
        await c.remove("a");
        expect(h.log.slice(0, 6)).toEqual([
            `detach:${A}`,
            `logout:${A}`,
            `close:${A}`,
            "reset",
            "forget:a",
            `create:${B}`,
        ]);
        expect(c.getState()).toMatchObject({ kind: "connecting", machine: { id: "b" } });
        expect(c.getMachines().map((m) => m.id)).toEqual(["b"]);
    });

    test("removing the only machine → no-machines", async () => {
        const h = harness({ machines: [machine("a", A)], lastUsedId: "a" });
        const c = createConnectionController(h.deps);
        await c.init();
        await c.remove("a");
        expect(c.getState().kind).toBe("no-machines");
        expect(h.stored.at(-1)).toEqual({ machines: [], lastUsedId: null });
    });

    test("removing another machine signs it out and leaves the connection alone", async () => {
        const h = harness(two);
        const c = createConnectionController(h.deps);
        await c.init();
        h.clients[0]?.open();
        await flush();
        await c.remove("b");
        expect(h.clients[1]?.loggedOut).toBe(1);
        expect(h.clients[1]?.connected).toBe(0);
        expect(h.clients[0]?.closed).toBe(false);
        expect(c.getState()).toMatchObject({ kind: "connected", machine: { id: "a" } });
        expect(c.getMachines().map((m) => m.id)).toEqual(["a"]);
    });
});

describe("connection controller: ended pairings", () => {
    const paired = (id: string, origin: string) => machine(id, origin, `pair-${id}.secret`);
    const list = (): MachineList => ({
        machines: [paired("a", A), paired("b", B)],
        lastUsedId: "a",
    });
    const fresh: PairExchangeResult = {
        ok: true,
        token: "pair-fresh.secret",
        device: {
            id: "pair-fresh",
            deviceName: "iPhone",
            createdAt: "",
            lastSeenAt: "",
            expiresAt: "",
            connected: false,
        },
    };

    test("the saved pairings are kept once, after the list loaded", async () => {
        const h = harness({
            machines: [...list().machines, machine("c", "https://gamma.example", null)],
            lastUsedId: "a",
        });
        const load = h.deps.load;
        h.deps.load = () => Promise.reject(new Error("locked"));
        const c = createConnectionController(h.deps);
        await c.init();
        expect(h.kept).toEqual([]);
        h.deps.load = load;
        await c.init();
        await c.switchTo("b");
        expect(h.kept).toEqual([["pair-a", "pair-b"]]);
        expect(h.forgotten).toEqual([]);
    });

    test("a removed machine's pairing is forgotten once its connection is over", async () => {
        const h = harness(list());
        const c = createConnectionController(h.deps);
        const epochs: number[] = [];
        h.deps.forgetPairing = (device) => {
            h.forgotten.push(device);
            epochs.push(c.getReadyEpoch());
        };
        await c.init();
        h.clients[0]?.open();
        await flush();
        expect(c.getReadyEpoch()).toBe(1);
        await c.remove("a");
        expect(h.forgotten).toEqual(["pair-a"]);
        expect(epochs).toEqual([0]);
        await c.remove("b");
        expect(h.forgotten).toEqual(["pair-a", "pair-b"]);
    });

    test("a removal that can't be saved forgets nothing", async () => {
        const h = harness(list());
        const c = createConnectionController(h.deps);
        await c.init();
        h.deps.save = () => Promise.reject(new Error("locked"));
        expect(await c.remove("a")).toBe("save-failed");
        expect(h.forgotten).toEqual([]);
    });

    test("a removal during a re-pair's save forgets both pairings", async () => {
        const h = harness(list());
        h.deps.exchange = async () => fresh;
        const c = createConnectionController(h.deps);
        await c.init();
        const gate = deferred<undefined>();
        let saves = 0;
        h.deps.save = () => (++saves === 1 ? gate.promise : Promise.resolve());
        const pairing = c.pair(A, "AB12CD34");
        await flush();
        const removing = c.remove("a");
        gate.resolve(undefined);
        await Promise.all([pairing, removing]);
        expect(new Set(h.forgotten)).toEqual(new Set(["pair-a", "pair-fresh"]));
    });

    test("removing another machine during its re-pair's save ends both pairings", async () => {
        const h = harness(list());
        h.deps.exchange = async () => fresh;
        const c = createConnectionController(h.deps);
        await c.init();
        const gate = deferred<undefined>();
        let saves = 0;
        h.deps.save = () => (++saves === 1 ? gate.promise : Promise.resolve());
        const pairing = c.pair(B, "AB12CD34");
        await flush();
        const removing = c.remove("b");
        gate.resolve(undefined);
        await Promise.all([pairing, removing]);
        await flush();
        const signedOut = h.clients.filter((cl) => cl.loggedOut > 0).map((cl) => cl.target.token);
        expect(new Set(signedOut)).toEqual(new Set(["pair-b.secret", "pair-fresh.secret"]));
        expect(new Set(h.forgotten)).toEqual(new Set(["pair-b", "pair-fresh"]));
        expect(c.getMachines().map(({ id }) => id)).toEqual(["a"]);
    });

    test("a removal during a re-pair's save that can't be saved keeps the earlier pairing", async () => {
        const h = harness(list());
        h.deps.exchange = async () => fresh;
        const c = createConnectionController(h.deps);
        await c.init();
        const gate = deferred<undefined>();
        let saves = 0;
        // The re-pair's save, then the removal's.
        h.deps.save = () => {
            saves += 1;
            if (saves === 1) return gate.promise;
            return saves === 2 ? Promise.reject(new Error("locked")) : Promise.resolve();
        };
        const pairing = c.pair(B, "AB12CD34");
        await flush();
        const removing = c.remove("b");
        await flush();
        gate.resolve(undefined);
        await pairing;
        expect(await removing).toBe("save-failed");
        expect(c.getMachines().find(({ id }) => id === "b")?.token).toBe("pair-b.secret");
        expect(h.forgotten).toEqual(["pair-fresh"]);
    });

    test("a new machine removed during its save stays away, also when the removal can't be saved", async () => {
        const h = harness({ machines: [paired("a", A)], lastUsedId: "a" });
        h.deps.exchange = async () => fresh;
        const c = createConnectionController(h.deps);
        await c.init();
        const gate = deferred<undefined>();
        let saves = 0;
        h.deps.save = (next) => {
            saves += 1;
            if (saves === 1) return gate.promise;
            if (saves === 2) return Promise.reject(new Error("locked"));
            h.stored.push(next);
            return Promise.resolve();
        };
        const pairing = c.pair(B, "AB12CD34");
        await flush();
        const removing = c.remove(c.getMachines().find(({ origin }) => origin === B)?.id ?? "");
        await flush();
        gate.resolve(undefined);
        await pairing;
        expect(await removing).toBe("removed");
        await flush();
        expect(c.getMachines().map(({ id }) => id)).toEqual(["a"]);
        expect(h.stored.at(-1)?.machines.map(({ id }) => id)).toEqual(["a"]);
        expect(h.forgotten).toEqual(["pair-fresh"]);
    });

    test("a second code used while the first one's pairing saves replaces the earlier pairing", async () => {
        const h = harness(list());
        const c = createConnectionController(h.deps);
        await c.init();
        h.deps.exchange = async (_origin, code) => ({ ...fresh, token: `pair-${code}.secret` });
        const gate = deferred<undefined>();
        let saves = 0;
        h.deps.save = (next) => {
            h.stored.push(next);
            return ++saves === 1 ? gate.promise : Promise.resolve();
        };
        const first = c.pair(B, "AB12CD34");
        await flush();
        const second = c.pair(B, "EF56GH78");
        await flush();
        gate.resolve(undefined);
        expect((await first).ok).toBe(false);
        expect(await second).toEqual({ ok: true });
        await flush();
        const tokenOfB = (machines: readonly SavedMachine[]) =>
            machines.find(({ id }) => id === "b")?.token;
        expect(tokenOfB(c.getMachines())).toBe("pair-EF56GH78.secret");
        expect(tokenOfB(h.stored.at(-1)?.machines ?? [])).toBe("pair-EF56GH78.secret");
        expect(h.forgotten).toEqual(["pair-AB12CD34", "pair-b"]);
    });

    test("a revoked pairing is forgotten", async () => {
        const h = harness(list());
        const c = createConnectionController(h.deps);
        await c.init();
        h.clients[0]?.onUnauthorized();
        expect(h.forgotten).toEqual(["pair-a"]);
    });

    test("a re-pair forgets only the pairing it replaces", async () => {
        const h = harness(list());
        h.deps.exchange = async () => fresh;
        const c = createConnectionController(h.deps);
        await c.init();
        expect(await c.pair(A, "AB12CD34")).toEqual({ ok: true });
        expect(h.forgotten).toEqual(["pair-a"]);
    });

    test("a re-pair that is cancelled or can't be saved forgets only the new pairing", async () => {
        const h = harness(list());
        h.deps.exchange = async () => fresh;
        const c = createConnectionController(h.deps);
        await c.init();
        const gate = deferred<undefined>();
        h.deps.save = () => gate.promise;
        const pairing = c.pair(A, "AB12CD34");
        await flush();
        c.cancelPair();
        gate.resolve(undefined);
        expect((await pairing).ok).toBe(false);
        expect(h.forgotten).toEqual(["pair-fresh"]);

        h.deps.save = () => Promise.reject(new Error("locked"));
        expect((await c.pair(A, "EF56GH78")).ok).toBe(false);
        expect(h.forgotten).toEqual(["pair-fresh", "pair-fresh"]);
        expect(c.getMachines().find(({ id }) => id === "a")?.token).toBe("pair-a.secret");
    });
});

describe("connection controller: a pairing that ends while the relay is asked", () => {
    const list = (): MachineList => ({
        machines: [machine("a", A, "pair-a.secret")],
        lastUsedId: "a",
    });

    /** The real store, sync and guard, up to the request for a ticket. */
    async function asking() {
        const h = harness(list());
        const disk = { raw: null as string | null };
        const store = createRelayStore({
            read: () => Promise.resolve(disk.raw),
            write: async (raw) => {
                disk.raw = raw;
            },
            now: () => 0,
        });
        const entries = () => JSON.parse(disk.raw ?? "[]") as RelayEntry[];
        h.deps.keepPairings = (devices) => void store.keepOnly(devices);
        h.deps.forgetPairing = (device) => void store.forget(device);
        const c = createConnectionController(h.deps);
        const tickets: Deferred<{ ticket: string; renewAt: number }>[] = [];
        const sync = createPushSync({
            permission: () => Promise.resolve("granted"),
            askPermission: () => Promise.resolve("granted"),
            readRegistration: () =>
                Promise.resolve({ token: "aa", bundleId: "app", environment: "development" }),
            onTokenChange: () => () => {},
            settings: {
                get: () => ({ enabled: true, requests: true, finished: true }),
                isLoaded: () => true,
            },
            anyChatOn: () => false,
            isActive: () => true,
            connection: () =>
                createPushConnection({
                    controller: c,
                    transport: h.scopes.at(-1)?.transport ?? null,
                    relay: {
                        url: "https://relay.example",
                        store,
                        requestTicket: () => {
                            const ticket = deferred<{ ticket: string; renewAt: number }>();
                            tickets.push(ticket);
                            return ticket.promise;
                        },
                        randomBytes: (count) => Promise.resolve(new Uint8Array(count).fill(255)),
                    },
                }),
            now: () => 0,
            schedule: h.deps.schedule,
        });
        await c.init();
        const client = h.clients[0];
        if (!client) throw new Error("no client");
        client.replies.set(MSG.MOBILE_PUSH_REGISTER, (payload) => ({
            key: "missing",
            route: JSON.stringify(payload).includes('"relay"') ? "relay" : "none",
            lastError: null,
        }));
        client.open();
        await flush();
        sync.sync();
        await settle();
        expect(tickets).toHaveLength(1);
        return {
            h,
            c,
            client,
            entries,
            async give() {
                tickets[0]?.resolve({ ticket: "ticket", renewAt: 1 });
                await settle();
            },
            sent: () => h.clients.flatMap(({ sent }) => sent.filter(isRegister)).length,
        };
    }
    const isRegister = (type: string) => type === MSG.MOBILE_PUSH_REGISTER;
    const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

    test("a pairing that goes on gets its ticket and key", async () => {
        const t = await asking();
        await t.give();
        expect(t.entries()).toEqual([
            {
                device: "pair-a",
                url: "https://relay.example",
                token: "aa",
                ticket: "ticket",
                renewAt: 1,
                keyId: "__________8",
                secret: `${"_".repeat(42)}8`,
            },
        ]);
        expect(t.sent()).toBe(2);
    });

    test("removed: nothing is stored or sent", async () => {
        const t = await asking();
        await t.c.remove("a");
        await t.give();
        expect(t.entries()).toEqual([]);
        expect(t.sent()).toBe(1);
    });

    test("removed right after the ticket was stored: the key goes too", async () => {
        const t = await asking();
        const removing = t.c.remove("a");
        await t.give();
        await removing;
        await settle();
        expect(t.entries()).toEqual([]);
    });

    test("revoked: nothing is stored or sent", async () => {
        const t = await asking();
        t.client.onUnauthorized();
        await t.give();
        expect(t.entries()).toEqual([]);
        expect(t.sent()).toBe(1);
    });

    test("paired again: nothing is stored or sent for the old pairing", async () => {
        const t = await asking();
        t.h.deps.exchange = async () => ({
            ok: true,
            token: "pair-fresh.secret",
            device: {
                id: "pair-fresh",
                deviceName: "iPhone",
                createdAt: "",
                lastSeenAt: "",
                expiresAt: "",
                connected: false,
            },
        });
        expect(await t.c.pair(A, "AB12CD34")).toEqual({ ok: true });
        await t.give();
        expect(t.entries()).toEqual([]);
        expect(t.sent()).toBe(1);
    });
});

describe("connection controller: a switch onto a pairing that is then undone", () => {
    const token = "pair-fresh.secret";
    const G = "https://gamma.tail1234.ts.net";

    /** The owner opens the machine while its new token is still being saved. */
    async function undone(start: MachineList, origin: string) {
        const h = harness(start);
        h.deps.exchange = async () => ({
            ok: true,
            token,
            device: {
                id: "pair-fresh",
                deviceName: "iPhone",
                createdAt: "",
                lastSeenAt: "",
                expiresAt: "",
                connected: false,
            },
        });
        const c = createConnectionController(h.deps);
        let epoch = -1;
        h.deps.forgetPairing = (device) => {
            h.forgotten.push(device);
            epoch = c.getReadyEpoch();
        };
        await c.init();
        const gate = deferred<undefined>();
        const { save } = h.deps;
        let saves = 0;
        h.deps.save = async (list) => {
            if (++saves === 1) await gate.promise;
            await save(list);
        };
        const pairing = c.pair(origin, "AB12CD34");
        await flush();
        const id = c.getMachines().find((m) => m.origin === origin)?.id ?? "";
        await c.switchTo(id);
        const provisional = h.clients.at(-1);
        expect(provisional?.target.token).toBe(token);
        provisional?.open();
        await flush();
        expect(c.getReadyEpoch()).toBe(1);
        gate.resolve(undefined);
        expect((await pairing).ok).toBe(false);
        await flush();
        expect(h.forgotten).toEqual(["pair-fresh"]);
        expect(epoch).toBe(0);
        expect(provisional?.closed).toBe(true);
        return { h, c };
    }

    test("goes back to the earlier pairing of that machine", async () => {
        const { h, c } = await undone({ ...two, lastUsedId: "b" }, A);
        expect(h.clients.filter((cl) => !cl.closed && cl.connected).map((cl) => cl.target)).toEqual(
            [{ origin: A, token: "tok-a" }],
        );
        expect(c.getState()).toMatchObject({ kind: "connecting", machine: { id: "a" } });
    });

    test("goes to another machine when it was a new one", async () => {
        const { c } = await undone(two, G);
        expect(c.getState()).toMatchObject({ kind: "connecting", machine: { id: "a" } });
    });

    test("ends without a machine when it was the only one", async () => {
        const { c } = await undone({ machines: [], lastUsedId: null }, G);
        expect(c.getState().kind).toBe("no-machines");
    });
});

describe("connection controller: machine facts", () => {
    test("come with an accepted handshake and go with the machine", async () => {
        const h = harness(two, { autoHandshake: null });
        const c = createConnectionController(h.deps);
        await c.init();
        h.clients[0]?.open();
        await flush();
        expect(c.getMachineFacts()).toEqual({ platform: "", terminalsSupported: false });
        h.handshakes[0]?.resolve({ ...OK, os: "darwin", terminals: { version: 1 } });
        await flush();
        const facts = c.getMachineFacts();
        expect(facts).toEqual({ platform: "darwin", terminalsSupported: true });

        h.clients[0]?.setStatus("reconnecting");
        h.clients[0]?.reopen();
        await flush();
        expect(c.getMachineFacts()).toBe(facts);
        await c.switchTo("b");
        expect(c.getMachineFacts()).toEqual({ platform: "", terminalsSupported: false });
        h.clients[1]?.open();
        h.handshakes[2]?.resolve(OK);
        await flush();
        expect(c.getMachineFacts().terminalsSupported).toBe(false);
    });
});

describe("connection controller: media", () => {
    const WITH_MEDIA = { ...OK, media: { version: 1, attachments: true } } as SystemInfo;

    test("media appears only after an accepted handshake, from the target's origin", async () => {
        const h = harness(two, { autoHandshake: null });
        const c = createConnectionController(h.deps);
        await c.init();
        expect(c.getMedia()).toBeNull();
        h.clients[0]?.open();
        await flush();
        expect(c.getMedia()).toBeNull();
        h.handshakes[0]?.resolve(WITH_MEDIA);
        await flush();
        expect(c.getMedia()).toEqual({
            origin: A,
            readSupported: true,
            attachmentsSupported: true,
            htmlRenderSupported: false,
        });
    });

    test("an old backend reports media off; an incompatible one leaves none", async () => {
        const h = harness(two, { autoHandshake: OK });
        const c = createConnectionController(h.deps);
        await c.init();
        h.clients[0]?.open();
        await flush();
        expect(c.getMedia()).toEqual({
            origin: A,
            readSupported: false,
            attachmentsSupported: false,
            htmlRenderSupported: false,
        });

        const h2 = harness(two, { autoHandshake: info({ current: 3, minSupported: 3 }) });
        const c2 = createConnectionController(h2.deps);
        await c2.init();
        h2.clients[0]?.open();
        await flush();
        expect(c2.getMedia()).toBeNull();
    });

    test("a stale handshake after a switch doesn't set media", async () => {
        const h = harness(two, { autoHandshake: null });
        const c = createConnectionController(h.deps);
        await c.init();
        h.clients[0]?.open();
        await c.switchTo("b");
        h.handshakes[0]?.resolve(WITH_MEDIA);
        await flush();
        expect(c.getMedia()).toBeNull();
    });

    test("an old → new backend reconnect flips readSupported; the same facts keep identity", async () => {
        const h = harness(two, { autoHandshake: null });
        const c = createConnectionController(h.deps);
        await c.init();
        h.clients[0]?.open();
        h.handshakes[0]?.resolve(OK);
        await flush();
        expect(c.getMedia()?.readSupported).toBe(false);

        h.clients[0]?.setStatus("reconnecting");
        h.clients[0]?.reopen();
        h.handshakes[1]?.resolve(WITH_MEDIA);
        await flush();
        const upgraded = c.getMedia();
        expect(upgraded?.readSupported).toBe(true);

        h.clients[0]?.setStatus("reconnecting");
        h.clients[0]?.reopen();
        h.handshakes[2]?.resolve(WITH_MEDIA);
        await flush();
        expect(c.getMedia()).toBe(upgraded);
    });

    test("a same-origin reconnect publishes a changed html-render capability", async () => {
        const h = harness(two, { autoHandshake: null });
        const c = createConnectionController(h.deps);
        await c.init();
        h.clients[0]?.open();
        h.handshakes[0]?.resolve(WITH_MEDIA);
        await flush();
        const before = c.getMedia();
        expect(before?.htmlRenderSupported).toBe(false);
        h.clients[0]?.setStatus("reconnecting");
        h.clients[0]?.reopen();
        h.handshakes[1]?.resolve({
            ...WITH_MEDIA,
            media: { version: 1, attachments: true, htmlRender: true },
        });
        await flush();
        expect(c.getMedia()?.htmlRenderSupported).toBe(true);
        expect(c.getMedia()).not.toBe(before);
    });

    test("a machine switch clears media until the new machine's handshake", async () => {
        const h = harness(two, { autoHandshake: null });
        const c = createConnectionController(h.deps);
        await c.init();
        h.clients[0]?.open();
        h.handshakes[0]?.resolve(WITH_MEDIA);
        await flush();
        expect(c.getMedia()?.origin).toBe(A);

        await c.switchTo("b");
        expect(c.getMedia()).toBeNull();
        h.clients[1]?.open();
        h.handshakes[1]?.resolve(WITH_MEDIA);
        await flush();
        expect(c.getMedia()?.origin).toBe(B);
    });

    test("removing the connected machine clears media", async () => {
        const h = harness(two);
        const c = createConnectionController(h.deps);
        await c.init();
        h.clients[0]?.open();
        await flush();
        expect(c.getMedia()).not.toBeNull();
        await c.remove("a");
        expect(c.getMedia()?.origin).not.toBe(A);
    });
});

describe("connection controller: attachment drafts on teardown", () => {
    /** The production attach's draft handling: drafts on the scope's transport, disposed on detach. */
    function withDrafts(h: Harness) {
        const registry = createAttachmentDraftsRegistry({
            create: (target) =>
                createAttachmentDrafts({
                    ...target,
                    // The first upload finishes (ready), later ones stay in flight (pending).
                    upload: (url) =>
                        url.endsWith("/r-1") ? Promise.resolve() : new Promise<void>(() => {}),
                }),
            discardFile: () => {},
        });
        const baseAttach = h.deps.attach;
        h.deps.attach = (scope) => {
            const detach = baseAttach(scope);
            return () => {
                registry.disposeAll();
                detach();
            };
        };
        return registry;
    }

    for (const how of ["switch", "remove"] as const) {
        test(`${how}: the old client sends the drafts' discards before it closes, then stays shut`, async () => {
            const h = harness(two);
            const registry = withDrafts(h);
            const c = createConnectionController(h.deps);
            await c.init();
            const client = h.clients[0];
            const scope = h.scopes[0];
            if (!client || !scope) throw new Error("no connection");
            let reservations = 0;
            client.replies.set(MSG.ATTACHMENT_UPLOAD_CREATE, () => {
                const id = `r-${++reservations}`;
                const reply: AttachmentUploadCreateResponse = {
                    attachmentId: id,
                    url: `/api/media/upload/${id}`,
                    expiresAt: "",
                };
                return reply;
            });
            client.open();
            await flush();
            expect(c.getState().kind).toBe("connected");

            const session = registry.forSession("chat", {
                transport: scope.transport,
                origin: A,
                sessionId: "s1",
            });
            const file = { name: "a.jpg", mimeType: "image/jpeg", sizeBytes: 10 };
            session.addFile({ ...file, uri: "file:///a.jpg" });
            session.addFile({ ...file, uri: "file:///b.jpg" });
            await flush();
            expect(session.drafts.list().map((d) => d.state)).toEqual(["ready", "uploading"]);

            if (how === "switch") await c.switchTo("b");
            else await c.remove("a");

            expect(client.closed).toBe(true);
            expect(client.requests.filter((r) => r.type === MSG.ATTACHMENT_DISCARD)).toEqual([
                {
                    type: MSG.ATTACHMENT_DISCARD,
                    payload: { sessionId: "s1", attachmentIds: ["r-1", "r-2"] },
                    afterClose: false,
                },
            ]);
            const sentBefore = client.requests.length;
            expect(await rejection(scope.transport.sendRequest(MSG.ATTACHMENT_DISCARD, {}))).toBe(
                "not ready",
            );
            expect(client.requests).toHaveLength(sentBefore);
        });
    }
});
