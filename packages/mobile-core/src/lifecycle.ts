/**
 * App lifecycle events the client reacts to:
 * - `foreground-long`: back after a long background; an open socket must prove it is alive.
 * - `foreground-probe`: back after a short background; send a heartbeat, skip any backoff wait.
 * - `background`: stop heartbeats until the next foreground signal.
 * - `network-changed`: the network path changed; the current socket is retired and redialled.
 */
export type LifecycleSignal =
    "foreground-long" | "foreground-probe" | "background" | "network-changed";

export interface LifecycleSource {
    subscribe(listener: (signal: LifecycleSignal) => void): () => void;
}
