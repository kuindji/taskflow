import { MSG, type TerminalOutputEvent, type WsEvent } from "@taskflow/shared";

export interface BroadcastOptions {
    dropOnBackpressure?: boolean;
    /** Deliver only to this kind of client; the default is everyone the usual filters allow. */
    audience?: "local" | "mobile";
}

const BACKPRESSURE_THRESHOLD = 1_048_576;

export function createTerminalBroadcaster<
    T extends {
        getBufferedAmount(): number;
        send(data: string, compress?: boolean): number;
    },
>(
    clients: Iterable<T>,
    shouldDeliver?: (client: T, event: WsEvent, opts?: BroadcastOptions) => boolean,
    shouldCompress?: (client: T) => boolean,
): {
    broadcast(event: WsEvent, opts?: BroadcastOptions): void;
    drain(client: T): void;
    forget(client: T): void;
    clear(): void;
} {
    const dirty = new Map<T, Set<string>>();
    return {
        broadcast(event, opts) {
            let data: string | null = null;
            for (const client of clients) {
                if (shouldDeliver && !shouldDeliver(client, event, opts)) {
                    continue;
                }
                if (
                    opts?.dropOnBackpressure &&
                    client.getBufferedAmount() > BACKPRESSURE_THRESHOLD
                ) {
                    if (event.type === MSG.TERMINAL_OUTPUT) {
                        let sessions = dirty.get(client);
                        if (!sessions) dirty.set(client, (sessions = new Set()));
                        sessions.add((event.payload as TerminalOutputEvent).sessionId);
                    }
                    continue;
                }
                data ??= JSON.stringify(event);
                client.send(data, shouldCompress?.(client));
            }
        },
        drain(client) {
            const sessions = dirty.get(client);
            if (!sessions) return;
            // It may have detached, or lost access, since the output was dropped.
            const sessionIds = [...sessions].filter((sessionId) => {
                const payload: TerminalOutputEvent = { sessionId, data: "", sequence: 0 };
                return shouldDeliver?.(client, { type: MSG.TERMINAL_OUTPUT, payload }) ?? true;
            });
            if (
                sessionIds.length === 0 ||
                client.send(
                    JSON.stringify({ type: MSG.TERMINAL_RESYNC, payload: { sessionIds } }),
                    shouldCompress?.(client),
                ) !== 0
            ) {
                dirty.delete(client);
            }
        },
        forget(client) {
            dirty.delete(client);
        },
        clear() {
            dirty.clear();
        },
    };
}
