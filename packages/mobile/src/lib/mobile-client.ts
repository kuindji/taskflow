import {
    MSG,
    WS_CLOSE_UNAUTHORIZED,
    type MobileDeviceSummary,
    type WsEvent,
    type WsRequest,
    type WsResponse,
} from "@taskflow/shared";
import { createReconnectPolicy } from "@taskflow/shared/remote/reconnect-policy";
import type { SdkTransport } from "@taskflow/session-ui";

export const MOBILE_TOKEN_STORAGE_KEY = "taskflow.mobile.token";
export const DEFAULT_HEARTBEAT_INTERVAL_MS = 15_000;
export const DEFAULT_HEARTBEAT_TIMEOUT_MS = 10_000;
export const DEFAULT_REQUEST_TIMEOUT_MS = 30_000;
export const DEFAULT_AUTH_PROBE_TIMEOUT_MS = 5_000;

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

export interface StorageLike {
    getItem(key: string): string | null;
    setItem(key: string, value: string): void;
    removeItem(key: string): void;
}

export interface VisibilityDocumentLike {
    readonly visibilityState: string;
    addEventListener(type: "visibilitychange", listener: () => void): void;
    removeEventListener(type: "visibilitychange", listener: () => void): void;
}

export interface NetworkWindowLike {
    addEventListener(type: "online" | "offline", listener: () => void): void;
    removeEventListener(type: "online" | "offline", listener: () => void): void;
}

export type FetchLike = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

export interface MobileClientOptions {
    storage?: StorageLike | null;
    fetch?: FetchLike;
    createWebSocket?: (url: string, protocols: string[]) => MobileWebSocketLike;
    location?: Pick<Location, "protocol" | "host">;
    document?: VisibilityDocumentLike | null;
    window?: NetworkWindowLike | null;
    heartbeatIntervalMs?: number;
    heartbeatTimeoutMs?: number;
    requestTimeoutMs?: number;
    authProbeTimeoutMs?: number;
    schedule?: (run: () => void, delayMs: number) => () => void;
    random?: () => number;
}

export interface PairExchangeSuccess {
    ok: true;
    token: string;
    device: MobileDeviceSummary;
}

export interface PairExchangeFailure {
    ok: false;
    error: string;
    status: number;
}

export type PairExchangeResult = PairExchangeSuccess | PairExchangeFailure;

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

function defaultStorage(): StorageLike | null {
    try {
        if (typeof globalThis.localStorage !== "undefined") {
            return globalThis.localStorage;
        }
    } catch {
        // Ignore Safari private mode or restricted storage errors.
    }
    return null;
}

function defaultDocument(): VisibilityDocumentLike | null {
    return typeof globalThis.document !== "undefined" ? globalThis.document : null;
}

function defaultWindow(): NetworkWindowLike | null {
    return typeof globalThis.window !== "undefined" ? globalThis.window : null;
}

function defaultLocation(): Pick<Location, "protocol" | "host"> {
    if (typeof globalThis.location !== "undefined") {
        return globalThis.location;
    }
    return { protocol: "https:", host: "localhost" };
}

function defaultCreateWebSocket(url: string, protocols: string[]): MobileWebSocketLike {
    return new WebSocket(url, protocols) as unknown as MobileWebSocketLike;
}

function defaultFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
    return globalThis.fetch(input, init);
}

export function buildMobileWsUrl(loc: Pick<Location, "protocol" | "host">): string {
    const wsProtocol = loc.protocol === "https:" ? "wss:" : "ws:";
    return `${wsProtocol}//${loc.host}/`;
}

export function extractPairCodeFromHash(hash: string): string | null {
    const trimmed = hash.startsWith("#") ? hash.slice(1) : hash;
    if (!trimmed) return null;
    const params = new URLSearchParams(trimmed);
    const code = params.get("code")?.trim();
    return code ? code : null;
}

export async function exchangeMobilePairCode(
    code: string,
    deviceName?: string,
    fetchImpl: FetchLike = defaultFetch,
): Promise<PairExchangeResult> {
    try {
        const res = await fetchImpl("/api/mobile/pair/exchange", {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
            },
            cache: "no-store",
            body: JSON.stringify({
                code: code.trim(),
                ...(deviceName?.trim() ? { deviceName: deviceName.trim() } : {}),
            }),
        });
        let data: Record<string, unknown> | null = null;
        try {
            data = (await res.json()) as Record<string, unknown>;
        } catch {
            data = null;
        }
        if (!res.ok) {
            const msg =
                typeof data?.error === "string" && data.error.trim()
                    ? data.error
                    : res.status === 429
                      ? "Too many pairing attempts. Wait a minute and try again."
                      : "Invalid or expired pairing code.";
            return { ok: false, error: msg, status: res.status };
        }
        if (
            data?.ok === true &&
            typeof data.token === "string" &&
            data.token.length > 0 &&
            data.device &&
            typeof data.device === "object"
        ) {
            return {
                ok: true,
                token: data.token,
                device: data.device as MobileDeviceSummary,
            };
        }
        return { ok: false, error: "Unexpected response from server.", status: res.status };
    } catch {
        return { ok: false, error: "Unable to reach Taskflow server.", status: 0 };
    }
}

export class MobileClient implements SdkTransport {
    private readonly storage: StorageLike | null;
    private readonly fetchFn: FetchLike;
    private readonly createWebSocket: (url: string, protocols: string[]) => MobileWebSocketLike;
    private readonly location: Pick<Location, "protocol" | "host">;
    private readonly doc: VisibilityDocumentLike | null;
    private readonly win: NetworkWindowLike | null;
    private readonly heartbeatIntervalMs: number;
    private readonly heartbeatTimeoutMs: number;
    private readonly requestTimeoutMs: number;
    private readonly authProbeTimeoutMs: number;
    private readonly schedule: (run: () => void, delayMs: number) => () => void;
    private readonly random: () => number;

    private _status: MobileConnectionStatus = "unauthorized";
    private ws: MobileWebSocketLike | null = null;
    private connectEpoch = 0;
    private manualDisconnect = false;
    private hasConnectedBefore = false;
    private nextCorrelationId = 1;
    private readonly pendingRequests = new Map<string, PendingRpc>();
    private readonly eventHandlers = new Set<(event: WsEvent) => void>();
    private readonly reconnectHandlers = new Set<() => void>();
    private readonly statusHandlers = new Set<(status: MobileConnectionStatus) => void>();

    private cancelHeartbeatTimer: (() => void) | null = null;
    private heartbeatInFlight = false;
    private reconnectPolicy: ReturnType<typeof createReconnectPolicy> | null = null;
    private listenersAttached = false;
    private memoryToken: string | null = null;

    constructor(options: MobileClientOptions = {}) {
        this.storage = options.storage !== undefined ? options.storage : defaultStorage();
        this.fetchFn = options.fetch ?? defaultFetch;
        this.createWebSocket = options.createWebSocket ?? defaultCreateWebSocket;
        this.location = options.location ?? defaultLocation();
        this.doc = options.document !== undefined ? options.document : defaultDocument();
        this.win = options.window !== undefined ? options.window : defaultWindow();
        this.heartbeatIntervalMs = options.heartbeatIntervalMs ?? DEFAULT_HEARTBEAT_INTERVAL_MS;
        this.heartbeatTimeoutMs = options.heartbeatTimeoutMs ?? DEFAULT_HEARTBEAT_TIMEOUT_MS;
        this.requestTimeoutMs = options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
        this.authProbeTimeoutMs = options.authProbeTimeoutMs ?? DEFAULT_AUTH_PROBE_TIMEOUT_MS;
        this.schedule = options.schedule ?? defaultSchedule;
        this.random = options.random ?? Math.random;

        this.memoryToken = this.readStoredToken();
        this._status = this.memoryToken ? "connecting" : "unauthorized";
    }

    get status(): MobileConnectionStatus {
        return this._status;
    }

    getStatus(): MobileConnectionStatus {
        return this._status;
    }

    getToken(): string | null {
        const stored = this.readStoredToken();
        if (stored !== null) {
            this.memoryToken = stored;
            return stored;
        }
        return this.memoryToken;
    }

    setToken(token: string): void {
        const trimmed = token.trim();
        this.memoryToken = trimmed || null;
        if (this.storage) {
            try {
                if (trimmed) {
                    this.storage.setItem(MOBILE_TOKEN_STORAGE_KEY, trimmed);
                } else {
                    this.storage.removeItem(MOBILE_TOKEN_STORAGE_KEY);
                }
            } catch {
                // Keep in-memory token if storage fails.
            }
        }
    }

    clearToken(): void {
        this.memoryToken = null;
        if (this.storage) {
            try {
                this.storage.removeItem(MOBILE_TOKEN_STORAGE_KEY);
            } catch {
                // Ignore storage errors.
            }
        }
    }

    subscribeStatus(handler: (status: MobileConnectionStatus) => void): () => void {
        this.statusHandlers.add(handler);
        return () => {
            this.statusHandlers.delete(handler);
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
        const token = this.getToken();
        if (!token) {
            this.handleUnauthorized();
            return;
        }

        this.teardownSocketOnly();
        this.reconnectPolicy?.stop();
        this.reconnectPolicy = null;

        this.manualDisconnect = false;
        this.hasConnectedBefore = false;
        const epoch = ++this.connectEpoch;
        this.attachEnvironmentListeners();
        this.setStatus("connecting");

        this.reconnectPolicy = createReconnectPolicy({
            attempt: () => this.openSocketAttempt(epoch, true),
            schedule: this.schedule,
            random: this.random,
        });

        void this.openSocketAttempt(epoch, false).then((settledWithoutRetry) => {
            if (settledWithoutRetry) return;
            if (this.manualDisconnect || this.connectEpoch !== epoch) return;
            if (this._status === "unauthorized") return;
            this.reconnectPolicy?.start();
        });
    }

    disconnect(): void {
        this.manualDisconnect = true;
        this.connectEpoch += 1;
        this.reconnectPolicy?.stop();
        this.reconnectPolicy = null;
        this.detachEnvironmentListeners();
        this.teardownSocketOnly();
    }

    async logout(): Promise<void> {
        const token = this.getToken();
        // Clear local credentials and disconnect immediately so signing out does not
        // stay blocked if the phone is offline or the backend is unreachable.
        this.handleUnauthorized();
        if (!token) return;

        const controller =
            typeof AbortController !== "undefined" ? new AbortController() : undefined;
        let cancelTimeout: () => void = () => {};
        try {
            const timeoutPromise = new Promise<void>((resolve) => {
                cancelTimeout = this.schedule(() => {
                    controller?.abort();
                    resolve();
                }, this.authProbeTimeoutMs);
            });
            const fetchPromise = this.fetchFn("/api/mobile/auth/logout", {
                method: "POST",
                headers: {
                    Authorization: `Bearer ${token}`,
                },
                cache: "no-store",
                ...(controller ? { signal: controller.signal } : {}),
            });
            void fetchPromise.catch(() => {});
            await Promise.race([fetchPromise, timeoutPromise]);
        } catch {
            // Local credentials are already cleared even if remote revocation fails.
        } finally {
            cancelTimeout();
        }
    }

    sendRequest<TRes>(type: string, payload: unknown): Promise<TRes> {
        const ws = this.ws;
        if (!ws || ws.readyState !== WS_OPEN || this._status !== "connected") {
            return Promise.reject(new Error("Not connected to Taskflow"));
        }

        const correlationId = `m-${this.nextCorrelationId++}`;
        const request: WsRequest = {
            correlationId,
            type,
            payload,
        };

        return new Promise<TRes>((resolve, reject) => {
            const cancelTimeout = this.schedule(() => {
                if (this.pendingRequests.delete(correlationId)) {
                    reject(new Error(`Request timed out: ${type}`));
                }
            }, this.requestTimeoutMs);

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

    private readStoredToken(): string | null {
        if (!this.storage) return null;
        try {
            const value = this.storage.getItem(MOBILE_TOKEN_STORAGE_KEY);
            return value && value.trim().length > 0 ? value.trim() : null;
        } catch {
            return null;
        }
    }

    private setStatus(next: MobileConnectionStatus): void {
        if (this._status === next) return;
        this._status = next;
        for (const handler of this.statusHandlers) {
            handler(next);
        }
    }

    private handleUnauthorized(): void {
        this.clearToken();
        this.manualDisconnect = true;
        this.connectEpoch += 1;
        this.reconnectPolicy?.stop();
        this.reconnectPolicy = null;
        this.detachEnvironmentListeners();
        this.teardownSocketOnly();
        this.setStatus("unauthorized");
    }

    private teardownSocketOnly(): void {
        this.stopHeartbeat();
        const ws = this.ws;
        this.ws = null;
        if (ws) {
            ws.onopen = null;
            ws.onmessage = null;
            ws.onclose = null;
            ws.onerror = null;
            try {
                ws.close(1000, "client-close");
            } catch {
                // Ignore close errors.
            }
        }
        this.rejectAllPending("Connection closed");
    }

    private rejectAllPending(message: string): void {
        const error = new Error(message);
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

        const token = this.getToken();
        if (!token) {
            this.handleUnauthorized();
            return Promise.resolve(true);
        }

        this.teardownSocketOnly();
        const url = buildMobileWsUrl(this.location);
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
                resolveAttempt(value);
            };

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
                // Browsers follow error with close; classification runs on close.
            };

            ws.onclose = (event) => {
                if (this.ws !== ws) {
                    settleAttempt(true);
                    return;
                }
                this.ws = null;
                this.stopHeartbeat();
                this.rejectAllPending("WebSocket closed");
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

                void this.classifyDisconnect(epoch, token).then((isUnauthorized) => {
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
                        // Connection was previously open; reconnectPolicy is idle, so restart it.
                        this.reconnectPolicy?.start();
                        settleAttempt(true);
                    } else {
                        // Handshake failed before open; let reconnectPolicy schedule backoff.
                        settleAttempt(false);
                    }
                });
            };
        });
    }

    private async classifyDisconnect(epoch: number, token: string): Promise<boolean> {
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
            const fetchPromise = this.fetchFn("/api/mobile/auth/status", {
                method: "GET",
                headers: {
                    Authorization: `Bearer ${token}`,
                },
                cache: "no-store",
                ...(controller ? { signal: controller.signal } : {}),
            });
            // Avoid unhandled rejection if timeout wins before fetch settles.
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
                    const data = (await res.json()) as { authenticated?: unknown };
                    if (data.authenticated === false) {
                        return true;
                    }
                } catch {
                    // Treat malformed 200 as transient rather than wiping valid credentials.
                }
            }
            return false;
        } catch {
            // Network error / unreachable backend -> keep reconnecting.
            return false;
        } finally {
            cancelTimeout();
        }
    }

    private handleIncomingMessage(rawData: unknown): void {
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
                pending.reject(new Error(response.error));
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

    private isDocumentVisible(): boolean {
        return !this.doc || this.doc.visibilityState !== "hidden";
    }

    private scheduleNextHeartbeat(): void {
        this.stopHeartbeat();
        if (this._status !== "connected" || !this.isDocumentVisible()) return;
        this.cancelHeartbeatTimer = this.schedule(() => {
            this.cancelHeartbeatTimer = null;
            void this.runHeartbeat();
        }, this.heartbeatIntervalMs);
    }

    private stopHeartbeat(): void {
        this.cancelHeartbeatTimer?.();
        this.cancelHeartbeatTimer = null;
        this.heartbeatInFlight = false;
    }

    private retireTimedOutSocket(activeWs: MobileWebSocketLike, epoch: number): void {
        if (this.ws !== activeWs || this.manualDisconnect || this.connectEpoch !== epoch) {
            return;
        }
        const token = this.getToken();
        this.ws = null;
        this.stopHeartbeat();
        activeWs.onopen = null;
        activeWs.onmessage = null;
        activeWs.onclose = null;
        activeWs.onerror = null;
        try {
            activeWs.close(4000, "heartbeat-timeout");
        } catch {
            // Ignore close errors on stalled sockets.
        }
        this.rejectAllPending("Heartbeat timed out");
        this.reconnectPolicy?.setConnected(false);

        if (!token) {
            this.handleUnauthorized();
            return;
        }
        this.setStatus("reconnecting");
        void this.classifyDisconnect(epoch, token).then((isUnauthorized) => {
            if (this.manualDisconnect || this.connectEpoch !== epoch) return;
            if (isUnauthorized) {
                this.handleUnauthorized();
                return;
            }
            this.reconnectPolicy?.start();
        });
    }

    private async runHeartbeat(): Promise<void> {
        if (this._status !== "connected" || !this.isDocumentVisible() || this.heartbeatInFlight) {
            return;
        }
        const activeWs = this.ws;
        if (!activeWs || activeWs.readyState !== WS_OPEN) return;

        const epoch = this.connectEpoch;
        this.heartbeatInFlight = true;
        let timedOut = false;
        const cancelTimeout = this.schedule(() => {
            timedOut = true;
            this.retireTimedOutSocket(activeWs, epoch);
        }, this.heartbeatTimeoutMs);

        try {
            await this.sendRequest(MSG.SYSTEM_INFO, {});
        } catch {
            if (!timedOut && this.ws === activeWs && this._status === "connected") {
                this.retireTimedOutSocket(activeWs, epoch);
            }
        } finally {
            cancelTimeout();
            this.heartbeatInFlight = false;
            if (!timedOut && this.ws === activeWs && this._status === "connected") {
                this.scheduleNextHeartbeat();
            }
        }
    }

    private readonly handleVisibilityChange = (): void => {
        if (this.manualDisconnect) return;
        if (!this.isDocumentVisible()) {
            this.stopHeartbeat();
            return;
        }
        if (this._status === "reconnecting") {
            this.reconnectPolicy?.retryNow();
            return;
        }
        if (this._status === "connected") {
            void this.runHeartbeat();
        }
    };

    private readonly handleOnline = (): void => {
        if (this.manualDisconnect) return;
        if (this._status === "reconnecting") {
            this.reconnectPolicy?.retryNow();
            return;
        }
        if (this._status === "connected" && this.isDocumentVisible()) {
            void this.runHeartbeat();
        }
    };

    private readonly handleOffline = (): void => {
        // Keep the socket until close/heartbeat detects a real break on cellular handoffs.
    };

    private attachEnvironmentListeners(): void {
        if (this.listenersAttached) return;
        this.listenersAttached = true;
        this.doc?.addEventListener("visibilitychange", this.handleVisibilityChange);
        this.win?.addEventListener("online", this.handleOnline);
        this.win?.addEventListener("offline", this.handleOffline);
    }

    private detachEnvironmentListeners(): void {
        if (!this.listenersAttached) return;
        this.listenersAttached = false;
        this.doc?.removeEventListener("visibilitychange", this.handleVisibilityChange);
        this.win?.removeEventListener("online", this.handleOnline);
        this.win?.removeEventListener("offline", this.handleOffline);
    }
}
