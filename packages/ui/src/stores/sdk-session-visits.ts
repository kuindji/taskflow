import {
    MSG,
    type SdkSessionVisitPayload,
    type SessionStatus,
    type UnseenOutcome,
} from "@taskflow/shared";
import { onBackendReady } from "@/lib/backend-ready";
import { sendRequest } from "@/lib/connection-registry";
import { overlayRects, subscribeOverlays } from "@/lib/overlay-registry";
import { registerBackendReset } from "./store-reset";
import { makeSdkSessionKey, useSdkSessionStore } from "@taskflow/session-ui";

/**
 * Marks an SDK session's unseen outcome (a finished turn or an error) seen while its pane is
 * really on screen: mounted and connected, in a focused window, with no dialog over the
 * workspace. Only the backend clears the status; this module only sends the visits.
 */

interface VisitStoreState {
    sessionStatus: Partial<Record<string, SessionStatus>>;
    sdkOutcomes?: Record<string, UnseenOutcome>;
}

interface VisitStoreApi {
    getState(): VisitStoreState;
    subscribe(listener: (state: VisitStoreState, prevState: VisitStoreState) => void): () => void;
}

/** Session ID → the confirmed machine of the panes showing it, and how many there are. */
const rendered = new Map<string, { backendId: string; count: number }>();

/**
 * Visits sent or in flight, as `sentKey(backendId, sessionId, outcome)`. A rejected visit
 * stays here too, so it is retried only once its machine is ready again.
 */
const sent = new Set<string>();

let sweepActive: (() => void) | null = null;

function sentKey(backendId: string, sessionId: string, outcome: string): string {
    return JSON.stringify([backendId, sessionId, outcome]);
}

function parseSentKey(key: string): [backendId: string, sessionId: string, outcome: string] {
    return JSON.parse(key) as [string, string, string];
}

function dropSent(match: (backendId: string, sessionId: string, outcome: string) => boolean) {
    for (const key of sent) {
        if (match(...parseSentKey(key))) sent.delete(key);
    }
}

registerBackendReset("sdk-session-visits", (backendId) => {
    dropSent((keyBackend) => keyBackend === backendId);
});

/**
 * Called by a mounted SDK pane whose conversation is showing. `backendId` is the pane's
 * confirmed workspace machine. Returns the disposer for unmount.
 */
export function registerRenderedSdkSession(backendId: string, sessionId: string): () => void {
    const entry = rendered.get(sessionId);
    rendered.set(sessionId, { backendId, count: (entry?.count ?? 0) + 1 });
    sweepActive?.();
    let disposed = false;
    return () => {
        if (disposed) return;
        disposed = true;
        const current = rendered.get(sessionId);
        if (!current) return;
        if (current.count <= 1) rendered.delete(sessionId);
        else rendered.set(sessionId, { ...current, count: current.count - 1 });
    };
}

export function initSdkSessionVisits(store: VisitStoreApi): () => void {
    const pageFocused = () => document.hasFocus() && document.visibilityState === "visible";
    let focused = pageFocused();

    /** The pane shows the current transcript: connected, and not mid-(re)subscribe. */
    const transcriptCurrent = (backendId: string, sessionId: string): boolean => {
        const sdk = useSdkSessionStore.getState().sessions[makeSdkSessionKey(backendId, sessionId)];
        return sdk?.connectionState === "ready" && !sdk.syncing;
    };

    const sweep = () => {
        if (!focused || overlayRects().length > 0) return;
        const outcomes = store.getState().sdkOutcomes ?? {};
        for (const [sessionId, { backendId }] of rendered) {
            const outcome = outcomes[sessionId]?.id;
            if (!outcome || !transcriptCurrent(backendId, sessionId)) continue;
            const key = sentKey(backendId, sessionId, outcome);
            if (sent.has(key)) continue;
            sent.add(key);
            const payload: SdkSessionVisitPayload = { sessionId, outcome };
            // On success the backend's status event updates the store; nothing clears locally.
            sendRequest(backendId, MSG.SDK_SESSION_VISIT, payload).catch(() => {});
        }
    };

    const unsubStore = store.subscribe((state, prev) => {
        const outcomes = state.sdkOutcomes ?? {};
        const prevOutcomes = prev.sdkOutcomes ?? {};
        if (outcomes !== prevOutcomes) {
            // A session's outcome cleared or replaced: forget its older visits, so one that a
            // stale list brings back is sent again.
            for (const [sessionId, { id }] of Object.entries(prevOutcomes)) {
                const current = outcomes[sessionId]?.id;
                if (current === id) continue;
                dropSent((_, keySession, keyOutcome) => {
                    return keySession === sessionId && keyOutcome !== current;
                });
            }
        }
        if (outcomes !== prevOutcomes || state.sessionStatus !== prev.sessionStatus) sweep();
    });

    const setFocused = (next: boolean) => {
        focused = next;
        if (focused) sweep();
    };
    let unsubFocus: () => void;
    if (window.taskflow?.onWindowFocusChanged) {
        unsubFocus = window.taskflow.onWindowFocusChanged(setFocused);
    } else {
        // Browser dev mode has no window focus events: follow the page's own focus.
        const onPageFocus = () => setFocused(pageFocused());
        window.addEventListener("focus", onPageFocus);
        window.addEventListener("blur", onPageFocus);
        document.addEventListener("visibilitychange", onPageFocus);
        unsubFocus = () => {
            window.removeEventListener("focus", onPageFocus);
            window.removeEventListener("blur", onPageFocus);
            document.removeEventListener("visibilitychange", onPageFocus);
        };
    }

    const unsubOverlays = subscribeOverlays(sweep);
    // A remounted pane can show its old transcript while it resubscribes: sweep again once a
    // rendered session's sync settles.
    const unsubSdk = useSdkSessionStore.subscribe((state, prev) => {
        for (const [sessionId, { backendId }] of rendered) {
            const key = makeSdkSessionKey(backendId, sessionId);
            const next = state.sessions[key];
            const before = prev.sessions[key];
            if (
                next?.syncing !== before?.syncing ||
                next?.connectionState !== before?.connectionState
            ) {
                sweep();
                return;
            }
        }
    });
    const unsubReady = onBackendReady((backendId) => {
        // A reconnect retries an unchanged outcome, and corrects a stale list.
        dropSent((keyBackend) => keyBackend === backendId);
        sweep();
    });

    sweepActive = sweep;
    sweep();

    return () => {
        unsubStore();
        unsubFocus();
        unsubOverlays();
        unsubSdk();
        unsubReady();
        if (sweepActive === sweep) sweepActive = null;
    };
}
