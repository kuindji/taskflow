import {
    BackendUnauthorizedError,
    MSG,
    RequestRefusedError,
    WS_CLOSE_UNAUTHORIZED,
} from "@taskflow/shared";
import type { WsRequest } from "@taskflow/shared";

export interface ConnectionStatus {
    connected: boolean;
    reconnecting: boolean;
}

const MAX_RECONNECT_DELAY = 60_000;
const REQUEST_TIMEOUT = 30_000;
/** Git runs hooks, which may lint, typecheck and test; the backend sets them no limit. */
const GIT_HOOKS_TIMEOUT = 600_000;
const REQUEST_TIMEOUTS: Partial<Record<string, number>> = {
    [MSG.GIT_COMMIT]: GIT_HOOKS_TIMEOUT,
    [MSG.GIT_PUSH]: GIT_HOOKS_TIMEOUT,
    [MSG.GIT_PULL]: GIT_HOOKS_TIMEOUT,
    [MSG.GIT_CREATE_PR]: GIT_HOOKS_TIMEOUT,
    // The backend gives origin up to a minute, and then answers that it was not reached.
    [MSG.GIT_BRANCHES]: 120_000,
    // The same, when the task's branch is not known here yet.
    [MSG.TASK_CREATE]: 120_000,
    // Many branches, or one that git gives up on after half a minute.
    [MSG.GIT_BRANCH_STATES]: 120_000,
    // They wait for origin, and for other work in the repository.
    [MSG.GIT_BRANCH_DELETE_PREVIEW]: 300_000,
    [MSG.GIT_BRANCH_DELETE]: 300_000,
    // A little over what the backend gives the agent.
    [MSG.GIT_GENERATE_COMMIT_MSG]: 150_000,
};

interface Pending {
    resolve: (value: unknown) => void;
    reject: (reason: unknown) => void;
    timeoutId: ReturnType<typeof setTimeout>;
    /** The socket epoch that sent this. A reply on a later epoch is ignored. */
    epoch: number;
}

interface ConnectionHooks {
    /** Called for every event frame; the registry supplies the owning backend id. */
    onEvent(type: string, payload: unknown): void;
    onStatus(status: ConnectionStatus): void;
}

/**
 * One backend's socket, its pending requests and its reconnect timer.
 *
 * The epoch exists for reconnects, not for multiple backends: two backends are
 * two Connection objects and cannot confuse each other. Within one connection a
 * replaced socket can still deliver a late message, close or error, and without
 * the epoch a stale frame would resolve a request the new socket owns.
 */
export class Connection {
    /** Not readonly: a provisional record is refiled onto its uid at handshake,
     *  and this is the id every event is tagged with. */
    private id: string;
    private socket: WebSocket | null = null;
    private epoch = 0;
    private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    private reconnectAttempt = 0;
    private pending = new Map<string, Pending>();
    private status: ConnectionStatus = { connected: false, reconnecting: false };
    private closed = false;
    private unauthorized = false;
    /** Rejects the `open()` still waiting on its socket; null once it settles. */
    private rejectOpen: ((reason: Error) => void) | null = null;

    constructor(
        backendId: string,
        readonly origin: string,
        private hooks: ConnectionHooks,
        private readonly token: string | null = null,
    ) {
        this.id = backendId;
    }

    get authToken(): string | null {
        return this.token;
    }

    get backendId(): string {
        return this.id;
    }

    /** See `rekeyConnection`. Identity only; the socket is untouched. */
    rename(backendId: string): void {
        this.id = backendId;
    }

    getStatus(): ConnectionStatus {
        return this.status;
    }

    private setStatus(next: ConnectionStatus): void {
        this.status = next;
        this.hooks.onStatus(next);
    }

    private wsUrl(): string {
        return this.origin.replace(/^http/, "ws");
    }

    open(): Promise<void> {
        this.closed = false;
        if (this.reconnectTimer) {
            clearTimeout(this.reconnectTimer);
            this.reconnectTimer = null;
        }
        const epoch = ++this.epoch;
        // Defensive. A reconnect only runs after `onclose`, so the previous
        // socket is closed already and this is a no-op — but if a caller ever
        // reopens while connected, the old socket's handlers are dead (their
        // epoch is stale) and not closing it would leak a live socket.
        this.socket?.close();
        this.rejectOpen?.(new Error(`Backend ${this.backendId} was reopened`));
        return new Promise((resolve, reject) => {
            const fail = (reason: Error): void => {
                if (this.rejectOpen === fail) this.rejectOpen = null;
                reject(reason);
            };
            this.rejectOpen = fail;
            const socket = new WebSocket(
                this.wsUrl(),
                this.token === null ? [] : ["taskflow", `taskflow.auth.${this.token}`],
            );
            this.socket = socket;

            socket.onopen = () => {
                if (epoch !== this.epoch) return;
                if (this.rejectOpen === fail) this.rejectOpen = null;
                this.unauthorized = false;
                this.reconnectAttempt = 0;
                this.setStatus({ connected: true, reconnecting: false });
                resolve();
            };
            socket.onerror = () => {
                if (epoch !== this.epoch) return;
                fail(new Error(`WebSocket error for backend ${this.backendId}`));
            };
            socket.onmessage = (event) => {
                if (epoch !== this.epoch) return;
                this.receive(event.data as string, epoch);
            };
            socket.onclose = (event) => {
                if (epoch !== this.epoch) return;
                if (event.code === WS_CLOSE_UNAUTHORIZED) {
                    this.unauthorized = true;
                    fail(new BackendUnauthorizedError());
                    this.failPending(new BackendUnauthorizedError(), epoch);
                    this.setStatus({ connected: false, reconnecting: false });
                    return;
                }
                // A socket can close before it opens without an error event;
                // the open waiting on it must not hang.
                fail(new Error("WebSocket closed"));
                this.failPending(new Error("WebSocket closed"), epoch);
                this.setStatus({ connected: false, reconnecting: false });
                if (!this.closed) this.scheduleReconnect();
            };
        });
    }

    private receive(raw: string, epoch: number): void {
        const parsed: unknown = JSON.parse(raw);
        if (typeof parsed !== "object" || parsed === null) return;
        const data = parsed as Record<string, unknown>;

        if (typeof data.correlationId === "string") {
            const entry = this.pending.get(data.correlationId);
            if (!entry || entry.epoch !== epoch) return;
            clearTimeout(entry.timeoutId);
            this.pending.delete(data.correlationId);
            if (data.error) {
                entry.reject(
                    new RequestRefusedError(
                        typeof data.error === "string" ? data.error : "Unknown error",
                    ),
                );
            } else {
                entry.resolve(data.payload);
            }
            return;
        }
        if (typeof data.type === "string") this.hooks.onEvent(data.type, data.payload);
    }

    private failPending(reason: Error, epoch: number): void {
        for (const [id, entry] of [...this.pending]) {
            if (entry.epoch !== epoch) continue;
            clearTimeout(entry.timeoutId);
            this.pending.delete(id);
            entry.reject(reason);
        }
    }

    private scheduleReconnect(): void {
        if (this.reconnectTimer || this.closed) return;
        this.setStatus({ connected: false, reconnecting: true });
        const delay = Math.min(1000 * 2 ** this.reconnectAttempt, MAX_RECONNECT_DELAY);
        this.reconnectAttempt++;
        this.reconnectTimer = setTimeout(() => {
            this.reconnectTimer = null;
            void this.open().catch(() => {});
        }, delay);
    }

    sendRequest<T>(
        type: string,
        payload: unknown,
        timeoutMs = REQUEST_TIMEOUTS[type] ?? REQUEST_TIMEOUT,
    ): Promise<T> {
        return new Promise<T>((resolve, reject) => {
            if (this.unauthorized) {
                reject(new BackendUnauthorizedError());
                return;
            }
            if (
                !this.socket ||
                (!this.status.connected && this.socket.readyState !== WebSocket.OPEN)
            ) {
                reject(new Error(`Backend ${this.backendId} is not connected`));
                return;
            }
            const correlationId = crypto.randomUUID();
            const epoch = this.epoch;
            const timeoutId = setTimeout(() => {
                if (this.pending.delete(correlationId)) {
                    reject(new Error(`Request timeout: ${type}`));
                }
            }, timeoutMs);
            this.pending.set(correlationId, {
                resolve: resolve as (value: unknown) => void,
                reject,
                timeoutId,
                epoch,
            });
            const request: WsRequest = { correlationId, type, payload };
            // Bun can update readyState before delivering the close event.
            // Keep the request pending so that event supplies the close reason.
            if (this.socket.readyState === WebSocket.OPEN)
                this.socket.send(JSON.stringify(request));
        });
    }

    /** False when there is no open socket to send on. */
    sendFireAndForget(type: string, payload: unknown): boolean {
        if (!this.socket || this.socket.readyState !== WebSocket.OPEN) return false;
        this.socket.send(JSON.stringify({ type, payload }));
        return true;
    }

    /** Close for good. Pending requests reject with `reason` rather than timing out. */
    close(reason: Error): void {
        this.closed = true;
        if (this.reconnectTimer) {
            clearTimeout(this.reconnectTimer);
            this.reconnectTimer = null;
        }
        this.failPending(reason, this.epoch);
        // The bumped epoch silences the socket's handlers, so an open still in
        // flight would otherwise never settle.
        this.rejectOpen?.(reason);
        this.epoch++;
        this.socket?.close();
        this.socket = null;
        this.setStatus({ connected: false, reconnecting: false });
    }
}
