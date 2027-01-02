import { useEffect, useMemo, useState, type ReactNode } from "react";
import { initConnectivity } from "../hooks/useConnectivity";
import { MSG, type SystemInfoResponse } from "@taskflow/shared";
import {
    onPrimaryStatusChange,
    onStatusChange,
    openConnection,
    sendRequest,
} from "../lib/connection-registry";
import {
    LOCAL_BACKEND_ID,
    publishBackendMedia,
    setPrimaryBackend,
    useBackendStore,
} from "../stores/backend-store";
import { notifyBackendReady } from "../lib/backend-ready";
import { WsContext } from "./ws-context";

/** The dev renderer has no handshake; ask the backend what it supports, as one would. */
async function publishDevMedia(): Promise<void> {
    try {
        const info = await sendRequest<SystemInfoResponse>(LOCAL_BACKEND_ID, MSG.SYSTEM_INFO, {});
        publishBackendMedia(LOCAL_BACKEND_ID, info);
    } catch {
        // Chats show media as unavailable until the next reconnect asks again.
    }
}

/** The non-Electron dev renderer: one connection to `VITE_BACKEND_PORT`, no machines. */
async function connectDevRenderer(): Promise<() => void> {
    const rawPort: string | undefined = import.meta.env.VITE_BACKEND_PORT as string | undefined;
    if (!rawPort) {
        throw new Error("VITE_BACKEND_PORT must be set when running the renderer outside Electron");
    }
    const token = import.meta.env.VITE_BACKEND_TOKEN as string | undefined;
    if (!token) {
        throw new Error(
            "VITE_BACKEND_TOKEN must be set when running the renderer outside Electron",
        );
    }
    const port = parseInt(rawPort, 10);
    if (!Number.isInteger(port) || port <= 0) {
        throw new Error(`Invalid backend port: ${port}`);
    }
    setPrimaryBackend(LOCAL_BACKEND_ID);
    await openConnection(LOCAL_BACKEND_ID, `http://localhost:${port}`, token);
    void publishDevMedia();
    let wasConnected = true;
    return onStatusChange(LOCAL_BACKEND_ID, (status) => {
        if (status.connected && !wasConnected) {
            void publishDevMedia();
            notifyBackendReady(LOCAL_BACKEND_ID);
        }
        wasConnected = status.connected;
    });
}

async function attachAll(taskflow: NonNullable<Window["taskflow"]>): Promise<void> {
    const store = useBackendStore.getState();
    // Primary first: the provider's status subscription follows it, and
    // subscribed on mount, before anything connected.
    setPrimaryBackend(LOCAL_BACKEND_ID);
    // Every known machine gets a row, local's included (from `getAttached()`).
    await store.refresh();
    const localId = await store.attach(LOCAL_BACKEND_ID);
    if (!localId) {
        const local = useBackendStore.getState().machines.find((m) => m.id === LOCAL_BACKEND_ID);
        throw new Error(local?.failure?.message ?? "Could not connect to the local backend");
    }
    initConnectivity(localId);
    // The persisted intent, not `getAttached()`: main no longer dials on its
    // own, so at launch it holds no tunnels. Each machine attaches on its own
    // and none blocks the render.
    for (const id of await taskflow.attachedRecordIds()) {
        void store.attach(id);
    }
}

export function WebSocketProvider({ children }: { children: ReactNode }) {
    const [connected, setConnected] = useState(false);
    const [error, setError] = useState<string | null>(null);

    useEffect(() => {
        let disposed = false;
        let offReady = () => {};
        const unsubscribe = onPrimaryStatusChange((status) => {
            setConnected(status.connected);
            if (status.connected || status.reconnecting) {
                setError(null);
            }
        });

        async function connect() {
            try {
                setError(null);
                if (window.taskflow) {
                    await attachAll(window.taskflow);
                } else {
                    const off = await connectDevRenderer();
                    if (disposed) {
                        off();
                        return;
                    }
                    offReady = off;
                    initConnectivity(LOCAL_BACKEND_ID);
                }
            } catch (err) {
                setError(err instanceof Error ? err.message : "Connection failed");
            }
        }
        void connect();

        return () => {
            disposed = true;
            unsubscribe();
            offReady();
        };
    }, []);

    const value = useMemo(() => ({ connected, error }), [connected, error]);

    return <WsContext.Provider value={value}>{children}</WsContext.Provider>;
}
