import {
    MSG,
    RequestRefusedError,
    WS_CLOSE_UNAUTHORIZED,
    type WsEvent,
    type WsRequest,
    type WsResponse,
} from "@taskflow/shared";
import { createReconnectPolicy } from "@taskflow/shared/remote/reconnect-policy";
import type { SdkTransport } from "@taskflow/session-ui/core";
import type { LifecycleSignal, LifecycleSource } from "./lifecycle";
import type { FetchLike, MobileTarget } from "./types";

const DEFAULT_HEARTBEAT_INTERVAL_MS = 15_000;
const DEFAULT_HEARTBEAT_TIMEOUT_MS = 10_000;
const DEFAULT_REQUEST_TIMEOUT_MS = 30_000;
const DEFAULT_AUTH_PROBE_TIMEOUT_MS = 5_000;
/** A socket that neither opens nor closes in this time is retired. */
export const HANDSHAKE_TIMEOUT_MS = 10_000;
/** After a long background, an open socket must answer within this time or it is replaced. */
const FOREGROUND_PROBE_TIMEOUT_MS = 3_000;
const CONNECTION_LOST = "connection lost";

/** The request didn't get through or lost its answer: it is worth sending again once reconnected. */
export class ConnectionLostError extends Error {
    constructor(message = CONNECTION_LOST) {
        super(message);
        this.name = "ConnectionLostError";
    }
}

export type MobileConnectionStatus = "connecting" | "connected" | "reconnecting" | "unauthorized";

export interface MobileWebSocketLike {
    readonly readyState: number;
    send(data: string): void;
    close(code?: number, reason?: string): void;
    onopen: ((event: unknown) => void) | null;
    onmessage: ((event: { data: unknown }) => void) | null;
    onclose: ((event: { code: number; reason?: string }) => void) | null;
    onerror: ((event: unknown) => void) | null;
}

export interface MobileClientOptions {
    target: MobileTarget;
    createWebSocket: (url: string, protocols: string[]) => MobileWebSocketLike;
    fetch: FetchLike;
    lifecycle?: LifecycleSource;
    /** Called once when the token is revoked (401 / 4401) or after `logout()`. */
    onUnauthorized?: () => void;
    heartbeatIntervalMs?: number;
    heartbeatTimeoutMs?: number;
    requestTimeoutMs?: number;
    authProbeTimeoutMs?: number;
    schedule?: (run: () => void, delayMs: number) => () => void;
    random?: () => number;
}

interface PendingRpc {
    resolve: (value: unknown) => void;
    reject: (reason: Error) => void;
    cancelTimeout: () => void;
}

const WS_OPEN = 1;

function defaultSchedule(run: () => void, delayMs: number): () => void {
    const timer = setTimeout(run, delayMs);
    return () => clearTimeout(timer);
}

/** `https://host[:port]` → `wss://host[:port]/` (`http:` → `ws:` for loopback dev builds). */
export function buildMobileWsUrl(origin: string): string {
    const trimmed = origin.replace(/\/+$/, "");
    if (trimmed.startsWith("https://")) return `wss://${trimmed.slice("https://".length)}/`;
    if (trimmed.startsWith("http://")) return `ws://${trimmed.slice("http://".length)}/`;
    return `wss://${trimmed}/`;
}

export class MobileClient implements SdkTransport {
    private readonly target: MobileTarget;
    private readonly fetchFn: FetchLike;
    private readonly createWebSocket: (url: string, protocols: string[]) => MobileWebSocketLike;
    private readonly lifecycle: LifecycleSource | null;
    private readonly onUnauthorizedCallback: (() => void) | null;
    private readonly heartbeatIntervalMs: number;
    private readonly heartbeatTimeoutMs: number;
    private readonly requestTimeoutMs: number;
    private readonly authProbeTimeoutMs: number;
    private readonly schedule: (run: () => void, delayMs: number) => () => void;
    private readonly random: () => number;

    private status: MobileConnectionStatus = "connecting";
    private ws: MobileWebSocketLike | null = null;
    /** Settles the in-flight attempt of `ws` while it has not opened yet. */
    private settleCurrentAttempt: ((settledWithoutRetry: boolean) => void) | null = null;
    private cancelHandshakeTimer: (() => void) | null = null;
    private connectEpoch = 0;
    private manualDisconnect = false;
    private hasConnectedBefore = false;
    private unauthorizedNotified = false;
    private backgrounded = false;
    private wakeProbe: { ws: MobileWebSocketLike; cancelTimeout: () => void } | null = null;
    private nextCorrelationId = 1;
    private readonly pendingRequests = new Map<string, PendingRpc>();
    private readonly eventHandlers = new Set<(event: WsEvent) => void>();
    private readonly reconnectHandlers = new Set<() => void>();
    private readonly statusHandlers = new Set<(status: MobileConnectionStatus) => void>();

    private cancelHeartbeatTimer: (() => void) | null = null;
    private heartbeatInFlight = false;
    /** Bumped by stopHeartbeat, so an in-flight heartbeat's deadline and result are dropped. */
    private heartbeatGeneration = 0;
    /** Messages received on any socket, so a heartbeat can tell a slow link from a dead one. */
    private receivedCount = 0;
    private reconnectPolicy: ReturnType<typeof createReconnectPolicy> | null = null;
    private unsubscribeLifecycle: (() => void) | null = null;

    constructor(options: MobileClientOptions) {
        this.target = options.target;
        this.fetchFn = options.fetch;
        this.createWebSocket = options.createWebSocket;
        this.lifecycle = options.lifecycle ?? null;
        this.onUnauthorizedCallback = options.onUnauthorized ?? null;
        this.heartbeatIntervalMs = options.heartbeatIntervalMs ?? DEFAULT_HEARTBEAT_INTERVAL_MS;
        this.heartbeatTimeoutMs = options.heartbeatTimeoutMs ?? DEFAULT_HEARTBEAT_TIMEOUT_MS;
        this.requestTimeoutMs = options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
        this.authProbeTimeoutMs = options.authProbeTimeoutMs ?? DEFAULT_AUTH_PROBE_TIMEOUT_MS;
        this.schedule = options.schedule ?? defaultSchedule;
        this.random = options.random ?? Math.random;
    }

    getStatus(): MobileConnectionStatus {
        return this.status;
    }

    onStatusChange(listener: (status: MobileConnectionStatus) => void): () => void {
        this.statusHandlers.add(listener);
        return () => {
            this.statusHandlers.delete(listener);
        };
    }

    subscribeEvents(handler: (event: WsEvent) => void): () => void {
        this.eventHandlers.add(handler);
        return () => {
            this.eventHandlers.delete(handler);
        };
    }

    onReconnect(handler: () => void): () => void {
        this.reconnectHandlers.add(handler);
        return () => {
            this.reconnectHandlers.delete(handler);
        };
    }

    connect(): void {
        if (this.unauthorizedNotified) return;
        this.retireSocket("client-close", CONNECTION_LOST);
        this.reconnectPolicy?.stop();
        this.reconnectPolicy = null;

        this.manualDisconnect = false;
        this.hasConnectedBefore = false;
        const epoch = ++this.connectEpoch;
        this.attachLifecycle();
        this.setStatus("connecting");

        this.reconnectPolicy = this.createPolicy(epoch);

        void this.openSocketAttempt(epoch, false).then((settledWithoutRetry) => {
            if (settledWithoutRetry) return;
            if (this.manualDisconnect || this.connectEpoch !== epoch) return;
            if (this.status === "unauthorized") return;
            // A redial already replaced this attempt; starting again would dial a third socket.
            if (this.ws !== null) return;
            this.reconnectPolicy?.start();
        });
    }

    close(): void {
        this.manualDisconnect = true;
        this.connectEpoch += 1;
        this.reconnectPolicy?.stop();
        this.reconnectPolicy = null;
        this.detachLifecycle();
        this.retireSocket("client-close", "connection closed");
    }

    /**
     * Replaces the socket now, open or not, within this client: the backoff restarts and the
     * next open is reported through `onReconnect`.
     */
    retry(): void {
        if (this.manualDisconnect || this.status === "unauthorized") return;
        this.redialNow();
    }

    /**
     * Disconnects at once, then asks the machine to revoke the token. Resolves true when the
     * machine confirmed it (a 401 means it was already revoked), false when it couldn't be
     * reached in time.
     */
    async logout(): Promise<boolean> {
        const token = this.target.token;
        // Disconnect at once so signing out does not wait on an offline phone or backend.
        this.stopForUnauthorized();

        const controller =
            typeof AbortController !== "undefined" ? new AbortController() : undefined;
        let cancelTimeout: () => void = () => {};
        let confirmed = false;
        try {
            const timeoutPromise = new Promise<"timeout">((resolve) => {
                cancelTimeout = this.schedule(() => {
                    controller?.abort();
                    resolve("timeout");
                }, this.authProbeTimeoutMs);
            });
            const fetchPromise = this.fetchFn(`${this.target.origin}/api/mobile/auth/logout`, {
                method: "POST",
                headers: { Authorization: `Bearer ${token}` },
                cache: "no-store",
                ...(controller ? { signal: controller.signal } : {}),
            });
            void fetchPromise.catch(() => {});
            const raced = await Promise.race([fetchPromise, timeoutPromise]);
            confirmed = raced !== "timeout" && (raced.ok || raced.status === 401);
        } catch {
            // The local session is already closed even if remote revocation fails.
        } finally {
            cancelTimeout();
        }
        this.notifyUnauthorized();
        return confirmed;
    }

    sendRequest<TRes>(type: string, payload: unknown, timeoutMs?: number): Promise<TRes> {
        const ws = this.ws;
        // While a long wake is being probed (or its probe was dropped by a background) the open
        // socket is still the live one: requests go out on it and fail with "connection lost"
        // if it is retired. While reconnecting without an open socket there is nothing to use.
        const usable = this.status === "connected" || this.status === "reconnecting";
        if (!ws || ws.readyState !== WS_OPEN || !usable) {
            return Promise.reject(new ConnectionLostError("Not connected to Taskflow"));
        }
        return this.requestOn<TRes>(ws, type, payload, timeoutMs);
    }

    private requestOn<TRes>(
        ws: MobileWebSocketLike,
        type: string,
        payload: unknown,
        timeoutMs = this.requestTimeoutMs,
    ): Promise<TRes> {
        const correlationId = `m-${this.nextCorrelationId++}`;
        const request: WsRequest = { correlationId, type, payload };

        return new Promise<TRes>((resolve, reject) => {
            const cancelTimeout = this.schedule(() => {
                if (this.pendingRequests.delete(correlationId)) {
                    reject(new Error(`Request timed out: ${type}`));
                }
            }, timeoutMs);

            this.pendingRequests.set(correlationId, {
                resolve: (value) => resolve(value as TRes),
                reject,
                cancelTimeout,
            });

            try {
                ws.send(JSON.stringify(request));
            } catch (err) {
                cancelTimeout();
                this.pendingRequests.delete(correlationId);
                reject(err instanceof Error ? err : new Error("Failed to send WebSocket message"));
            }
        });
    }

    private createPolicy(epoch: number): ReturnType<typeof createReconnectPolicy> {
        return createReconnectPolicy({
            attempt: () => this.openSocketAttempt(epoch, true),
            schedule: this.schedule,
            random: this.random,
        });
    }

    /**
     * Dials now under a fresh policy. Replacing the policy, rather than waking the old one,
     * means an attempt it still has in flight can't swallow the redial by reporting success,
     * and the backoff starts again from its first step.
     */
    private dialWithFreshPolicy(): void {
        this.reconnectPolicy?.stop();
        this.reconnectPolicy = this.createPolicy(this.connectEpoch);
        this.reconnectPolicy.start();
        this.reconnectPolicy.retryNow();
    }

    private setStatus(next: MobileConnectionStatus): void {
        if (this.status === next) return;
        this.status = next;
        for (const handler of this.statusHandlers) {
            handler(next);
        }
    }

    private stopForUnauthorized(): void {
        this.manualDisconnect = true;
        this.connectEpoch += 1;
        this.reconnectPolicy?.stop();
        this.reconnectPolicy = null;
        this.detachLifecycle();
        this.retireSocket("client-close", "connection closed");
        this.setStatus("unauthorized");
    }

    private notifyUnauthorized(): void {
        if (this.unauthorizedNotified) return;
        this.unauthorizedNotified = true;
        this.onUnauthorizedCallback?.();
    }

    private handleUnauthorized(): void {
        this.stopForUnauthorized();
        this.notifyUnauthorized();
    }

    /**
     * Detaches and closes the current socket, rejects its pending requests and settles its
     * attempt if it has not opened, so the reconnect policy never waits on a dead attempt.
     */
    private retireSocket(reason: string, pendingMessage: string, code = 1000): void {
        this.stopHeartbeat();
        this.cancelHandshakeTimer?.();
        this.cancelHandshakeTimer = null;
        this.stopWakeProbe();
        const ws = this.ws;
        this.ws = null;
        if (ws) {
            ws.onopen = null;
            ws.onmessage = null;
            ws.onclose = null;
            ws.onerror = null;
            try {
                ws.close(code, reason);
            } catch {
                // Ignore close errors on stalled sockets.
            }
        }
        this.rejectAllPending(pendingMessage);
        const settle = this.settleCurrentAttempt;
        this.settleCurrentAttempt = null;
        settle?.(false);
    }

    /** Drops the current socket, open or not, and dials again without waiting for backoff. */
    private redialNow(): void {
        if (this.manualDisconnect) return;
        this.retireSocket("redial", CONNECTION_LOST, 4000);
        this.setStatus("reconnecting");
        this.dialWithFreshPolicy();
    }

    private rejectAllPending(message: string): void {
        const error = new ConnectionLostError(message);
        for (const [id, pending] of this.pendingRequests) {
            pending.cancelTimeout();
            this.pendingRequests.delete(id);
            pending.reject(error);
        }
    }

    private openSocketAttempt(epoch: number, fromPolicy: boolean): Promise<boolean> {
        if (this.manualDisconnect || this.connectEpoch !== epoch) {
            return Promise.resolve(true);
        }

        this.retireSocket("client-close", CONNECTION_LOST);
        const token = this.target.token;
        const url = buildMobileWsUrl(this.target.origin);
        const protocols = ["taskflow", `taskflow.mobile.${token}`];

        let ws: MobileWebSocketLike;
        try {
            ws = this.createWebSocket(url, protocols);
        } catch {
            if (!fromPolicy) {
                this.setStatus("reconnecting");
            }
            return Promise.resolve(false);
        }

        this.ws = ws;
        let opened = false;
        let attemptSettled = false;

        return new Promise<boolean>((resolveAttempt) => {
            const settleAttempt = (value: boolean) => {
                if (attemptSettled) return;
                attemptSettled = true;
                if (this.settleCurrentAttempt === settleAttempt) {
                    this.settleCurrentAttempt = null;
                }
                resolveAttempt(value);
            };
            this.settleCurrentAttempt = settleAttempt;
            this.cancelHandshakeTimer = this.schedule(() => {
                this.cancelHandshakeTimer = null;
                if (this.ws !== ws || opened) return;
                this.retireSocket("handshake-timeout", CONNECTION_LOST, 4000);
                if (!fromPolicy) this.setStatus("reconnecting");
            }, HANDSHAKE_TIMEOUT_MS);

            ws.onopen = () => {
                if (this.ws !== ws || this.manualDisconnect || this.connectEpoch !== epoch) {
                    try {
                        ws.close(1000, "stale");
                    } catch {
                        // Ignore close errors.
                    }
                    settleAttempt(true);
                    return;
                }
                opened = true;
                this.cancelHandshakeTimer?.();
                this.cancelHandshakeTimer = null;
                const isReconnect = this.hasConnectedBefore;
                this.hasConnectedBefore = true;
                this.setStatus("connected");
                this.reconnectPolicy?.setConnected(true);
                this.scheduleNextHeartbeat();
                settleAttempt(true);

                if (isReconnect) {
                    for (const handler of this.reconnectHandlers) {
                        handler();
                    }
                }
            };

            ws.onmessage = (event) => {
                if (this.ws !== ws) return;
                this.handleIncomingMessage(event.data);
            };

            ws.onerror = () => {
                // An error is followed by close; classification runs on close.
            };

            ws.onclose = (event) => {
                if (this.ws !== ws) {
                    settleAttempt(true);
                    return;
                }
                // Detach first: the attempt settles below once the disconnect is classified.
                this.settleCurrentAttempt = null;
                this.cancelHandshakeTimer?.();
                this.cancelHandshakeTimer = null;
                this.stopWakeProbe();
                this.ws = null;
                this.stopHeartbeat();
                this.rejectAllPending(CONNECTION_LOST);
                this.reconnectPolicy?.setConnected(false);

                if (this.manualDisconnect || this.connectEpoch !== epoch) {
                    settleAttempt(true);
                    return;
                }

                if (event.code === WS_CLOSE_UNAUTHORIZED) {
                    this.handleUnauthorized();
                    settleAttempt(true);
                    return;
                }

                this.setStatus("reconnecting");

                void this.classifyDisconnect(epoch).then((isUnauthorized) => {
                    if (this.manualDisconnect || this.connectEpoch !== epoch) {
                        settleAttempt(true);
                        return;
                    }
                    if (isUnauthorized) {
                        this.handleUnauthorized();
                        settleAttempt(true);
                        return;
                    }
                    if (opened) {
                        // The connection had opened, so the policy is idle: restart it, unless
                        // a redial during the probe already put a newer socket in place.
                        if (this.ws === null) this.reconnectPolicy?.start();
                        settleAttempt(true);
                    } else {
                        // The handshake failed before open; the policy schedules the backoff.
                        settleAttempt(false);
                    }
                });
            };
        });
    }

    private async classifyDisconnect(epoch: number): Promise<boolean> {
        const controller =
            typeof AbortController !== "undefined" ? new AbortController() : undefined;
        let cancelTimeout: () => void = () => {};
        try {
            const timeoutPromise = new Promise<"timeout">((resolve) => {
                cancelTimeout = this.schedule(() => {
                    controller?.abort();
                    resolve("timeout");
                }, this.authProbeTimeoutMs);
            });
            const fetchPromise = this.fetchFn(`${this.target.origin}/api/mobile/auth/status`, {
                method: "GET",
                headers: { Authorization: `Bearer ${this.target.token}` },
                cache: "no-store",
                ...(controller ? { signal: controller.signal } : {}),
            });
            // Avoid an unhandled rejection if the timeout wins before fetch settles.
            void fetchPromise.catch(() => {});

            const raced = await Promise.race([fetchPromise, timeoutPromise]);
            if (raced === "timeout") {
                return false;
            }
            const res = raced;
            if (this.manualDisconnect || this.connectEpoch !== epoch) {
                return false;
            }
            // Only 401 means the token is bad. 403 is a Host/Origin refusal, e.g. Tailscale
            // not active yet after a backend restart; the pairing is still valid.
            if (res.status === 401) {
                return true;
            }
            if (res.ok) {
                try {
                    const data = (await res.json()) as { authenticated?: unknown } | null;
                    if (data?.authenticated === false) {
                        return true;
                    }
                } catch {
                    // Treat a malformed 200 as transient rather than dropping a valid pairing.
                }
            }
            return false;
        } catch {
            // Network error or unreachable backend: keep reconnecting.
            return false;
        } finally {
            cancelTimeout();
        }
    }

    private handleIncomingMessage(rawData: unknown): void {
        this.receivedCount += 1;
        if (typeof rawData !== "string") return;
        let parsed: unknown;
        try {
            parsed = JSON.parse(rawData);
        } catch {
            return;
        }
        if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return;

        const record = parsed as Record<string, unknown>;
        if (typeof record.correlationId === "string") {
            const pending = this.pendingRequests.get(record.correlationId);
            if (!pending) return;
            this.pendingRequests.delete(record.correlationId);
            pending.cancelTimeout();
            const response = parsed as WsResponse;
            if (typeof response.error === "string" && response.error.length > 0) {
                pending.reject(new RequestRefusedError(response.error));
            } else {
                pending.resolve(response.payload);
            }
            return;
        }

        if (typeof record.type === "string") {
            const event: WsEvent = {
                type: record.type,
                payload: record.payload,
            };
            for (const handler of this.eventHandlers) {
                handler(event);
            }
        }
    }

    private scheduleNextHeartbeat(): void {
        this.stopHeartbeat();
        if (this.status !== "connected" || this.backgrounded) return;
        this.cancelHeartbeatTimer = this.schedule(() => {
            this.cancelHeartbeatTimer = null;
            void this.runHeartbeat();
        }, this.heartbeatIntervalMs);
    }

    private stopHeartbeat(): void {
        this.cancelHeartbeatTimer?.();
        this.cancelHeartbeatTimer = null;
        this.heartbeatInFlight = false;
        this.heartbeatGeneration += 1;
    }

    private retireTimedOutSocket(activeWs: MobileWebSocketLike, epoch: number): void {
        if (this.ws !== activeWs || this.manualDisconnect || this.connectEpoch !== epoch) {
            return;
        }
        this.retireSocket("heartbeat-timeout", CONNECTION_LOST, 4000);
        this.reconnectPolicy?.setConnected(false);
        this.setStatus("reconnecting");
        void this.classifyDisconnect(epoch).then((isUnauthorized) => {
            if (this.manualDisconnect || this.connectEpoch !== epoch) return;
            if (isUnauthorized) {
                this.handleUnauthorized();
                return;
            }
            if (this.ws === null) this.reconnectPolicy?.start();
        });
    }

    private async runHeartbeat(): Promise<void> {
        if (this.status !== "connected" || this.backgrounded || this.heartbeatInFlight) {
            return;
        }
        const activeWs = this.ws;
        if (!activeWs || activeWs.readyState !== WS_OPEN) return;

        const epoch = this.connectEpoch;
        this.heartbeatInFlight = true;
        const generation = this.heartbeatGeneration;
        const isCurrent = () => this.heartbeatGeneration === generation;
        let timedOut = false;
        // Replies come in order, so on a slow link this one waits behind a large download that
        // shows no progress until it is complete. Dropping the socket would only start that
        // download over: keep it while messages arrive or an earlier request is unanswered, up
        // to the time limit of the heartbeat's own request.
        const earlierRequests = [...this.pendingRequests.keys()];
        let receivedBefore = this.receivedCount;
        let cancelTimeout = () => {};
        const armTimeout = () => {
            cancelTimeout = this.schedule(() => {
                if (!isCurrent()) return;
                const isBusy =
                    this.receivedCount !== receivedBefore ||
                    earlierRequests.some((id) => this.pendingRequests.has(id));
                if (isBusy) {
                    receivedBefore = this.receivedCount;
                    armTimeout();
                    return;
                }
                timedOut = true;
                this.retireTimedOutSocket(activeWs, epoch);
            }, this.heartbeatTimeoutMs);
        };
        armTimeout();

        try {
            await this.sendRequest(MSG.SYSTEM_INFO, {});
        } catch {
            if (isCurrent() && !timedOut && this.ws === activeWs && this.status === "connected") {
                this.retireTimedOutSocket(activeWs, epoch);
            }
        } finally {
            cancelTimeout();
            if (isCurrent()) {
                this.heartbeatInFlight = false;
                if (!timedOut && this.ws === activeWs && this.status === "connected") {
                    this.scheduleNextHeartbeat();
                }
            }
        }
    }

    /**
     * After a long background an open socket may be dead without knowing it. Show
     * `reconnecting` and require a reply in FOREGROUND_PROBE_TIMEOUT_MS, or redial.
     */
    private probeAfterLongWake(ws: MobileWebSocketLike): void {
        if (this.wakeProbe?.ws === ws) return;
        this.stopWakeProbe();
        const epoch = this.connectEpoch;
        this.stopHeartbeat();
        this.setStatus("reconnecting");

        const fail = () => {
            if (this.wakeProbe !== probe) return;
            this.stopWakeProbe();
            if (this.ws !== ws || this.manualDisconnect || this.connectEpoch !== epoch) return;
            this.redialNow();
        };
        const probe = { ws, cancelTimeout: this.schedule(fail, FOREGROUND_PROBE_TIMEOUT_MS) };
        this.wakeProbe = probe;
        this.requestOn(ws, MSG.SYSTEM_INFO, {}).then(() => {
            if (this.wakeProbe !== probe) return;
            this.stopWakeProbe();
            if (this.ws !== ws || this.manualDisconnect || this.connectEpoch !== epoch) return;
            this.setStatus("connected");
            this.scheduleNextHeartbeat();
        }, fail);
    }

    /** Drops the pending wake probe: its deadline and reply no longer count. */
    private stopWakeProbe(): void {
        this.wakeProbe?.cancelTimeout();
        this.wakeProbe = null;
    }

    /** Restarts the backoff from its first step without touching the open socket. */
    private resetBackoff(): void {
        this.reconnectPolicy?.stop();
        this.reconnectPolicy = this.createPolicy(this.connectEpoch);
        this.reconnectPolicy.setConnected(true);
    }

    private networkChangedWhileBackgrounded = false;

    private readonly handleLifecycle = (signal: LifecycleSignal): void => {
        if (this.manualDisconnect) return;
        switch (signal) {
            case "background":
                this.backgrounded = true;
                this.stopHeartbeat();
                // The next foreground signal probes again with a full deadline.
                this.stopWakeProbe();
                return;
            case "foreground-long": {
                this.backgrounded = false;
                if (this.status === "unauthorized") return;
                if (this.networkChangedWhileBackgrounded) {
                    this.networkChangedWhileBackgrounded = false;
                    this.redialNow();
                    return;
                }
                const ws = this.ws;
                if (ws && this.settleCurrentAttempt === null && ws.readyState === WS_OPEN) {
                    this.probeAfterLongWake(ws);
                    return;
                }
                this.redialNow();
                return;
            }
            case "foreground-probe": {
                this.backgrounded = false;
                if (this.status === "unauthorized") return;
                if (this.networkChangedWhileBackgrounded) {
                    this.networkChangedWhileBackgrounded = false;
                    this.redialNow();
                    return;
                }
                const ws = this.ws;
                if (this.status === "connected") {
                    if (ws && ws.readyState === WS_OPEN) {
                        this.resetBackoff();
                        void this.runHeartbeat();
                        return;
                    }
                    this.redialNow();
                    return;
                }
                if (this.wakeProbe !== null) return;
                // An open socket whose wake probe was dropped by a background: probe it again.
                if (ws && this.settleCurrentAttempt === null && ws.readyState === WS_OPEN) {
                    this.resetBackoff();
                    this.probeAfterLongWake(ws);
                    return;
                }
                // Dial now with a reset backoff, replacing a handshake in flight.
                this.redialNow();
                return;
            }
            case "network-changed":
                if (this.backgrounded) {
                    this.networkChangedWhileBackgrounded = true;
                    return;
                }
                this.redialNow();
                return;
        }
    };

    private attachLifecycle(): void {
        if (this.unsubscribeLifecycle || !this.lifecycle) return;
        this.unsubscribeLifecycle = this.lifecycle.subscribe(this.handleLifecycle);
    }

    private detachLifecycle(): void {
        this.unsubscribeLifecycle?.();
        this.unsubscribeLifecycle = null;
    }
}
