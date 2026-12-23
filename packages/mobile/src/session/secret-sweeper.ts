import { useMobileStore } from "@taskflow/mobile-core";
import { makeSdkSessionKey } from "@taskflow/session-ui/core";

import { findSessionContext } from "../lib/session-lookup";
import { sessionUi } from "./session-ui-store";

/** A chat that stops reports no open requests just before it is known to be interrupted. */
const SETTLE_MS = 5000;

/** Whether a card may still need what was typed into it. */
function mayStillAsk(sessionId: string): boolean {
    const { projects, tasks, pendingCountsBySession } = useMobileStore.getState();
    const context = findSessionContext(projects, tasks, sessionId);
    if (!context) return false;
    // The cards of an interrupted chat come back when it is resumed.
    const isLive = (context.ref.state ?? "live") === "live";
    return !isLive || (pendingCountsBySession[sessionId] ?? 0) > 0;
}

/**
 * Forgets keys typed into chats that aren't on the screen, once their requests were settled or
 * the chat was closed elsewhere. The chat on the screen does this itself, card by card.
 */
export function createSecretSweeper(deps: {
    backendId: string;
    isConnected: () => boolean;
    schedule: (run: () => void, delayMs: number) => () => void;
}): { request: () => void; dispose: () => void } {
    let cancel: (() => void) | null = null;

    const sweep = () => {
        cancel = null;
        const { initialLoaded, loading, loadError } = useMobileStore.getState();
        // The next load asks again.
        if (!deps.isConnected() || !initialLoaded || loading || loadError !== null) return;
        const prefix = makeSdkSessionKey(deps.backendId, "");
        for (const key of sessionUi.keysWithSecrets()) {
            if (key.startsWith(prefix) && !mayStillAsk(key.slice(prefix.length))) {
                sessionUi.pruneSecrets(key, []);
            }
        }
    };

    return {
        request() {
            if (cancel === null && sessionUi.keysWithSecrets().length > 0) {
                cancel = deps.schedule(sweep, SETTLE_MS);
            }
        },
        dispose() {
            cancel?.();
            cancel = null;
        },
    };
}
