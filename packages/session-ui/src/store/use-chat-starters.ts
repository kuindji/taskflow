import { useEffect, useState } from "react";
import { MSG, type SdkSessionStartersResponse } from "@taskflow/shared";
import type { SdkTransport } from "../types";
import { useSdkSessionStore } from "./sdk-session-store";

/** Don't refetch on each edit. Each composer hides the choices while there's text. */
export function useChatStarters(
    sessionKey: string,
    sessionId: string,
    transport: SdkTransport,
    queueKnown: boolean,
) {
    const empty = useSdkSessionStore((state) => {
        const chat = state.sessions[sessionKey];
        return (
            queueKnown &&
            chat?.snapshotMeta.state === "idle" &&
            chat.snapshotMeta.turnStatus === null &&
            !chat.hasMoreHistory &&
            chat.itemOrder.length === 0 &&
            chat.queuedPrompts.length === 0 &&
            chat.optimisticQueuedPrompts.length === 0 &&
            chat.pendingRequests.length === 0
        );
    });
    const [result, setResult] = useState<{ key: string; starters: string[] } | null>(null);
    useEffect(() => {
        setResult(null);
        if (!empty) return;
        let left = false;
        void transport
            .sendRequest<SdkSessionStartersResponse>(MSG.SDK_SESSION_STARTERS, { sessionId })
            .then(({ starters }) => {
                if (!left && starters?.length) setResult({ key: sessionKey, starters });
            })
            .catch(() => {
                // Earlier machines don't offer openings. The input works either way.
            });
        return () => {
            left = true;
        };
    }, [empty, sessionKey, sessionId, transport]);
    return empty && result?.key === sessionKey ? result.starters : undefined;
}
