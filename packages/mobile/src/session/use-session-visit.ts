import { useMobileStore } from "@taskflow/mobile-core";
import { useIsFocused } from "@react-navigation/native";
import type { SdkTransport } from "@taskflow/session-ui/core";
import { MSG, type SdkSessionVisitPayload } from "@taskflow/shared";
import { useEffect, useRef, useState } from "react";
import { AppState } from "react-native";

import { useConnection } from "../connection/useConnection";
import { sessionUi } from "./session-ui-store";
import { isSessionOnScreen, shouldVisitSession } from "../lib/session-visit";
import { clearPushes } from "../native/push";

function useAppActive(): boolean {
    const [active, setActive] = useState(() => AppState.currentState === "active");
    useEffect(() => {
        const sub = AppState.addEventListener("change", (next) => setActive(next === "active"));
        return () => sub.remove();
    }, []);
    return active;
}

/**
 * Marks the session's unseen outcome seen while the owner is looking at it: the screen is
 * focused, no sheet covers it, the app is in the foreground, the chat has loaded and the
 * connection is ready. Sent once per outcome per ready socket; the backend's status broadcast
 * then clears the dot, so nothing is cleared here. Looking at a chat also takes its notification
 * away.
 */
export function useSessionVisit(args: {
    transport: SdkTransport | null;
    sessionId: string;
    mode: "sdk" | "cli";
    state: "live" | "interrupted" | "resuming";
    obscured: boolean;
    chatReady: boolean;
    /** Rechecked when the visit would go out: a remount renders once with the last mount's sync. */
    sessionKey: string | null;
}): void {
    const { transport, sessionId } = args;
    const outcome = useMobileStore((s) => s.sessionOutcomes[sessionId]?.id);
    const { readyEpoch } = useConnection();
    const screenFocused = useIsFocused();
    const appActive = useAppActive();
    /** `${readyEpoch}:${outcome}` of the last visit sent (ids are unique, epochs only grow). */
    const sent = useRef<string | null>(null);

    const view = {
        outcome,
        mode: args.mode,
        state: args.state,
        screenFocused,
        appActive,
        obscured: args.obscured,
        connected: readyEpoch > 0,
        chatReady: args.chatReady,
    };
    const visit = shouldVisitSession(view);
    const onScreen = isSessionOnScreen(view);

    useEffect(() => {
        if (onScreen) clearPushes(sessionId);
    }, [onScreen, sessionId, outcome]);

    useEffect(() => {
        if (!visit || !transport || outcome === undefined) return;
        // This screen's resubscribe (run by an earlier effect) may have reset the sync since
        // the render: wait for it to land, which re-renders and re-runs this effect.
        if (args.sessionKey && !sessionUi.isSynced(args.sessionKey)) return;
        const key = `${readyEpoch}:${outcome}`;
        if (sent.current === key) return;
        // A failed send keeps its key: the next ready socket (a new epoch) retries.
        sent.current = key;
        const payload: SdkSessionVisitPayload = { sessionId, outcome };
        transport.sendRequest(MSG.SDK_SESSION_VISIT, payload).catch((err: unknown) => {
            console.warn("[taskflow] marking the session seen failed", err);
        });
    }, [visit, transport, sessionId, outcome, readyEpoch, args.sessionKey]);
}
