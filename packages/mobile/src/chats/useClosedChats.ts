import {
    createClosedChatsLoader,
    type ClosedChatOwner,
    type ClosedChatsSnapshot,
} from "@taskflow/mobile-core";
import { useCallback, useEffect, useMemo, useSyncExternalStore } from "react";

import { useConnection } from "../connection/useConnection";
import { useSocketUp } from "../connection/useSocketUp";
import { isReady } from "../lib/usage-limits-load";
import { useForeground } from "../native/use-foreground";

const NOTHING_LOADED: ClosedChatsSnapshot = { state: { kind: "loading" }, refreshError: null };
const getNothing = () => NOTHING_LOADED;
const listenToNothing = () => () => {};

/**
 * The closed chats of a task or project on the connected machine. Asks for them again when they
 * change, on every new connection and when the app comes back to the front.
 */
export function useClosedChats(
    owner: ClosedChatOwner | null,
): ClosedChatsSnapshot & { online: boolean; refresh: () => Promise<void> } {
    const { transport, readyEpoch } = useConnection();
    const online = isReady({ readyEpoch, socketUp: useSocketUp() });
    const canLoad = useForeground() && online;
    const taskId = owner && "taskId" in owner ? owner.taskId : null;
    const projectId = owner && "projectId" in owner ? owner.projectId : null;

    // The transport belongs to one connection to one machine. Leaving a loader drops its answers.
    const loader = useMemo(() => {
        const target = taskId !== null ? { taskId } : projectId !== null ? { projectId } : null;
        return transport && target ? createClosedChatsLoader(transport, target) : null;
    }, [transport, taskId, projectId]);
    const snapshot = useSyncExternalStore(
        loader?.subscribe ?? listenToNothing,
        loader?.getSnapshot ?? getNothing,
    );

    useEffect(() => {
        if (canLoad) void loader?.load();
    }, [loader, canLoad, readyEpoch]);

    const refresh = useCallback(async () => {
        if (canLoad) await loader?.load();
    }, [loader, canLoad]);
    return useMemo(() => ({ ...snapshot, online, refresh }), [snapshot, online, refresh]);
}
