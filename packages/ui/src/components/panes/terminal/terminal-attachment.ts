import type { TerminalResyncEvent } from "@taskflow/shared";

export function subscribeTerminalRecovery(deps: {
    sessionId: string;
    backendId(): string | null;
    onResync(handler: (payload: TerminalResyncEvent, backendId: string) => void): () => void;
    onReady(handler: (backendId: string) => void): () => void;
    resync(): Promise<void>;
    reconnect(): Promise<void>;
    /** Resizes made while the connection was down never reached the PTY. */
    resize(): void;
}): () => void {
    const offResync = deps.onResync((payload, backendId) => {
        if (backendId === deps.backendId() && payload.sessionIds.includes(deps.sessionId))
            void deps.resync().catch(() => undefined);
    });
    const offReady = deps.onReady((backendId) => {
        if (backendId !== deps.backendId()) return;
        deps.resize();
        void deps.reconnect().catch(() => undefined);
    });
    return () => {
        offResync();
        offReady();
    };
}
