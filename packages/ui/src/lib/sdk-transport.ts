import { MSG } from "@taskflow/shared";
import type { WsEvent } from "@taskflow/shared";
import type { SdkTransport } from "@taskflow/session-ui";
import { onEvent, onStatusChange, sendRequest } from "@/lib/connection-registry";

const SDK_STREAM_EVENT_TYPES = [
    MSG.SDK_SESSION_EVENT,
    MSG.SDK_SESSION_RESYNC,
    MSG.SDK_SESSION_QUEUE_CHANGED,
] as const;

/**
 * One transport per machine, reused across pane remounts: the session store
 * compares transports by identity, and a fresh object per mount would let a
 * stale cleanup unsubscribe the remounted pane's live subscription.
 */
const transports = new Map<string, SdkTransport>();

/**
 * `@taskflow/session-ui`'s transport over one attached machine's connection.
 * Registry listeners are shared by every connection, so events are kept only
 * when they came from `backendId`.
 */
function desktopSdkTransport(backendId: string): SdkTransport {
    let transport = transports.get(backendId);
    if (!transport) {
        transport = createTransport(backendId);
        transports.set(backendId, transport);
    }
    return transport;
}

function createTransport(backendId: string): SdkTransport {
    return {
        sendRequest<TRes>(type: string, payload: unknown, timeoutMs?: number): Promise<TRes> {
            return sendRequest<TRes>(backendId, type, payload, timeoutMs);
        },
        subscribeEvents(handler: (event: WsEvent) => void): () => void {
            const offs = SDK_STREAM_EVENT_TYPES.map((type) =>
                onEvent(type, (payload, eventBackendId) => {
                    if (eventBackendId === backendId) handler({ type, payload });
                }),
            );
            return () => {
                for (const off of offs) off();
            };
        },
        onReconnect(handler: () => void): () => void {
            // `onStatusChange` reports the current status on subscription; only a
            // later transition from disconnected to connected is a reconnect.
            let wasConnected: boolean | null = null;
            return onStatusChange(backendId, (status) => {
                if (status.connected && wasConnected === false) handler();
                wasConnected = status.connected;
            });
        },
    };
}

export { desktopSdkTransport };
