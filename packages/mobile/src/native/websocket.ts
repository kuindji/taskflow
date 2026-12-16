import type { MobileWebSocketLike } from "@taskflow/mobile-core";
import { requireOptionalNativeModule } from "expo";

import { NativeSocketRouter, type NativeSocketModule } from "../lib/websocket-events";

const native = requireOptionalNativeModule<NativeSocketModule>("TaskflowWebSocket");
const router = native === null ? null : new NativeSocketRouter(native);

/** False in a dev client built before the module was added; the app then uses RN's WebSocket. */
export function isNativeWebSocketAvailable(): boolean {
    return router !== null;
}

function reactNativeWebSocket(url: string, protocols: string[]): MobileWebSocketLike {
    const ws = new WebSocket(url, protocols);
    const socket: MobileWebSocketLike = {
        get readyState() {
            return ws.readyState;
        },
        send: (data) => ws.send(data),
        close: (code, reason) => ws.close(code, reason),
        onopen: null,
        onmessage: null,
        onclose: null,
        onerror: null,
    };
    ws.onopen = (event) => socket.onopen?.(event);
    ws.onmessage = (event) => socket.onmessage?.({ data: event.data });
    ws.onclose = (event) => socket.onclose?.({ code: event.code, reason: event.reason });
    ws.onerror = (event) => socket.onerror?.(event);
    return socket;
}

/** A socket over the URLSession module, or React Native's WebSocket when the module is missing. */
export function createNativeWebSocket(url: string, protocols: string[]): MobileWebSocketLike {
    return router === null ? reactNativeWebSocket(url, protocols) : router.open(url, protocols);
}
