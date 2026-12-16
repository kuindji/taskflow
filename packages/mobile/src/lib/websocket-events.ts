// Adapted from pingdotgg/t3code@8f52da1d59d9f786251ff0bb2812e632a41fcfde,
// apps/mobile/src/native/nativeWebSocket.ios.ts.
// Copyright (c) 2026 T3 Tools Inc. MIT License; see THIRD_PARTY_LICENSES.md.
import type { MobileWebSocketLike } from "@taskflow/mobile-core";

/** Events of the TaskflowWebSocket native module, each tagged with the connection id. */
export interface NativeSocketEvents {
    open: { id: number };
    /** Binary frames arrive as `data` and are dropped: the protocol is text only. */
    message: { id: number; text?: string };
    error: { id: number; message: string };
    close: { id: number; code?: number; reason?: string };
}

export interface NativeSocketModule {
    connect(url: string, protocols: string[]): number;
    sendText(id: number, text: string): void;
    close(id: number, code: number, reason: string): void;
    addListener<K extends keyof NativeSocketEvents>(
        event: K,
        listener: (event: NativeSocketEvents[K]) => void,
    ): { remove(): void };
}

const CONNECTING = 0;
const OPEN = 1;
const CLOSING = 2;
const CLOSED = 3;
const ABNORMAL_CLOSURE = 1006;

class NativeSocket implements MobileWebSocketLike {
    readyState = CONNECTING;
    onopen: MobileWebSocketLike["onopen"] = null;
    onmessage: MobileWebSocketLike["onmessage"] = null;
    onclose: MobileWebSocketLike["onclose"] = null;
    onerror: MobileWebSocketLike["onerror"] = null;

    constructor(
        private readonly native: NativeSocketModule,
        private readonly id: number,
        private readonly onClosed: (id: number) => void,
    ) {}

    send(data: string): void {
        if (this.readyState !== OPEN) throw new Error("socket not open");
        this.native.sendText(this.id, data);
    }

    close(code = 1000, reason = ""): void {
        if (this.readyState >= CLOSING) return;
        this.readyState = CLOSING;
        this.native.close(this.id, code, reason);
    }

    handleOpen(): void {
        if (this.readyState !== CONNECTING) return;
        this.readyState = OPEN;
        this.onopen?.({ type: "open" });
    }

    handleMessage(event: NativeSocketEvents["message"]): void {
        if (this.readyState !== OPEN || event.text === undefined) return;
        this.onmessage?.({ data: event.text });
    }

    handleError(event: NativeSocketEvents["error"]): void {
        if (this.readyState === CLOSED) return;
        this.onerror?.({ type: "error", message: event.message });
    }

    handleClose(event: NativeSocketEvents["close"]): void {
        if (this.readyState === CLOSED) return;
        this.readyState = CLOSED;
        this.onClosed(this.id);
        this.onclose?.({ code: event.code ?? ABNORMAL_CLOSURE, reason: event.reason });
    }
}

/** Routes the native module's per-id events to the socket that owns each id. */
export class NativeSocketRouter {
    private readonly sockets = new Map<number, NativeSocket>();

    constructor(private readonly native: NativeSocketModule) {
        native.addListener("open", (event) => this.sockets.get(event.id)?.handleOpen());
        native.addListener("message", (event) => this.sockets.get(event.id)?.handleMessage(event));
        native.addListener("error", (event) => this.sockets.get(event.id)?.handleError(event));
        native.addListener("close", (event) => this.sockets.get(event.id)?.handleClose(event));
    }

    open(url: string, protocols: string[]): MobileWebSocketLike {
        const id = this.native.connect(url, protocols);
        const socket = new NativeSocket(this.native, id, (closedId) =>
            this.sockets.delete(closedId),
        );
        this.sockets.set(id, socket);
        return socket;
    }
}
