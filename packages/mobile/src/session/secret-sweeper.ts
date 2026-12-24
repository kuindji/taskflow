import { useMobileStore } from "@taskflow/mobile-core";
import { makeSdkSessionKey } from "@taskflow/session-ui/core";

import { findSessionContext } from "../lib/session-lookup";
import { sessionUi } from "./session-ui-store";

/**
 * A chat that stops reports no open requests before it is known to be interrupted. When the whole
 * machine stops, it takes up to 5 s from that report until the connection ends.
 */
const SETTLE_MS = 10_000;

/** Whether a card may still need what was typed into it. */
function mayStillAsk(sessionId: string): boolean {
    const lists = useMobileStore.getState();
    const context = findSessionContext(lists, sessionId);
    if (!context) return false;
    // The cards of an interrupted chat come back when it is resumed.
    const isLive = (context.ref.state ?? "live") === "live";
    return !isLive || (lists.pendingCountsBySession[sessionId] ?? 0) > 0;
}

/**
 * Forgets keys typed into chats that aren't on the screen, once their requests were settled or
 * the chat was closed elsewhere. The chat on the screen does this itself, card by card.
 */
export function createSecretSweeper(deps: {
    backendId: string;
    isConnected: () => boolean;
    schedule: (run: () => void, delayMs: number) => () => void;
}): { requestsChanged: () => void; dispose: () => void } {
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

    const ensureCheck = () => {
        if (cancel === null && sessionUi.keysWithSecrets().length > 0) {
            cancel = deps.schedule(sweep, SETTLE_MS);
        }
    };

    // A load may bring changes the phone missed, and a removed task or project is only seen in the
    // lists. These don't put off a check: with agents at work the lists change all the time.
    const offStore = useMobileStore.subscribe((state, previous) => {
        const loaded = previous.loading && !state.loading;
        const changed =
            state.projects !== previous.projects ||
            state.tasks !== previous.tasks ||
            state.masterSessions !== previous.masterSessions;
        if (loaded || changed) ensureCheck();
    });

    return {
        /** The machine reported a chat's open requests: wait anew, the chat may be stopping. */
        requestsChanged() {
            cancel?.();
            cancel = null;
            ensureCheck();
        },
        dispose() {
            offStore();
            cancel?.();
            cancel = null;
        },
    };
}
