import { restoreClosedChat, useMobileStore } from "@taskflow/mobile-core";
import {
    makeSdkSessionKey,
    useSdkSessionStore,
    type SdkTransport,
} from "@taskflow/session-ui/core";
import type { ThemeColors } from "@taskflow/shared";
import { create } from "zustand";

import { findSessionContext } from "../lib/session-lookup";
import { forgetSessionState } from "../session/forget-session-state";

/** The chats this device is restoring. The list that started one may be gone before it ends. */
const useRestoring = create<{ ids: ReadonlySet<string> }>(() => ({ ids: new Set() }));

function setRestoring(sessionId: string, restoring: boolean): void {
    const ids = new Set(useRestoring.getState().ids);
    if (restoring) ids.add(sessionId);
    else ids.delete(sessionId);
    useRestoring.setState({ ids });
}

export function useIsRestoring(sessionId: string): boolean {
    return useRestoring((s) => s.ids.has(sessionId));
}

/**
 * Puts a closed chat back into its task or project. Resolves true once it can be opened, and
 * false when it stays in history or is being restored already. Rejects with the reason.
 */
export async function restoreChat(options: {
    transport: SdkTransport;
    backendId: string;
    sessionId: string;
    /** What a terminal chat will be drawn with. */
    terminalColors: ThemeColors;
}): Promise<boolean> {
    const { transport, backendId, sessionId, terminalColors } = options;
    if (useRestoring.getState().ids.has(sessionId)) return false;
    setRestoring(sessionId, true);
    try {
        const { projects, tasks, refreshTasks } = useMobileStore.getState();
        // As when it closes, which this device may have missed. Not for a chat another device
        // has restored meanwhile: it may be open here.
        if (!findSessionContext(projects, tasks, sessionId)) {
            useSdkSessionStore.getState().forgetSession(backendId, sessionId);
            forgetSessionState(makeSdkSessionKey(backendId, sessionId));
        }
        const { outcome } = await restoreClosedChat(transport, { sessionId, terminalColors });
        if (outcome === "not-restorable") return false;
        await refreshTasks(transport);
        return true;
    } finally {
        setRestoring(sessionId, false);
    }
}
