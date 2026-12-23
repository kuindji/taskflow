import {
    isClosedChatsOutdated,
    MSG,
    type ClosedChat,
    type ClosedChatDeletePayload,
    type ClosedChatListResponse,
    type ClosedChatRestorePayload,
    type ClosedChatRestoreResponse,
    type ClosedChatsChangedPayload,
} from "@taskflow/shared";
import type { SdkTransport } from "@taskflow/session-ui/core";

import type { MobileSessionOwner } from "./session-launch";

/** The machine answers once the agent runs, whose start has several steps of up to 20 seconds. */
const RESTORE_TIMEOUT_MS = 120_000;

export type ClosedChatOwner = { taskId: string } | { projectId: string };

/** Whose history a session goes into when it closes. Null in master, which keeps none. */
export function closedChatOwner(owner: MobileSessionOwner): ClosedChatOwner | null {
    return "master" in owner ? null : owner;
}

export type ClosedChatsState =
    | { kind: "loading" }
    /** The machine's Taskflow is from before chat history. */
    | { kind: "outdated" }
    | { kind: "error"; message: string }
    | { kind: "ready"; chats: ClosedChat[] };

export interface ClosedChatsSnapshot {
    state: ClosedChatsState;
    /** Why the rows shown could not be refreshed. */
    refreshError: string | null;
}

/** Never rejects: a failure is a state. */
export async function loadClosedChats(
    transport: SdkTransport,
    owner: ClosedChatOwner,
): Promise<ClosedChatsState> {
    try {
        const { chats } = await transport.sendRequest<ClosedChatListResponse>(
            MSG.CLOSED_CHAT_LIST,
            owner,
        );
        return { kind: "ready", chats };
    } catch (error) {
        if (isClosedChatsOutdated(error)) return { kind: "outdated" };
        return { kind: "error", message: error instanceof Error ? error.message : String(error) };
    }
}

export function restoreClosedChat(
    transport: SdkTransport,
    sessionId: string,
): Promise<ClosedChatRestoreResponse> {
    const payload: ClosedChatRestorePayload = { sessionId };
    return transport.sendRequest(MSG.CLOSED_CHAT_RESTORE, payload, RESTORE_TIMEOUT_MS);
}

export async function deleteClosedChat(transport: SdkTransport, sessionId: string): Promise<void> {
    const payload: ClosedChatDeletePayload = { sessionId };
    await transport.sendRequest(MSG.CLOSED_CHAT_DELETE, payload);
}

interface ClosedChatsLoader {
    getSnapshot(): ClosedChatsSnapshot;
    /** While somebody listens, it asks again whenever the owner's history changes. */
    subscribe(listener: () => void): () => void;
    load(): Promise<void>;
}

const LOADING: ClosedChatsSnapshot = { state: { kind: "loading" }, refreshError: null };

/** The closed chats of one owner on one connection. Another owner or machine needs a new one. */
export function createClosedChatsLoader(
    transport: SdkTransport,
    owner: ClosedChatOwner,
): ClosedChatsLoader {
    let snapshot = LOADING;
    let latest: symbol | null = null;
    let stopEvents: (() => void) | null = null;
    const listeners = new Set<() => void>();

    function isThisOwner({ taskId, projectId }: ClosedChatsChangedPayload): boolean {
        return "taskId" in owner ? taskId === owner.taskId : projectId === owner.projectId;
    }

    async function load(): Promise<void> {
        const request = Symbol();
        latest = request;
        const state = await loadClosedChats(transport, owner);
        // A newer request answers for what changed since this one, or nobody listens any more.
        if (latest !== request) return;
        const keepsRows = state.kind === "error" && snapshot.state.kind === "ready";
        snapshot = keepsRows
            ? { state: snapshot.state, refreshError: state.message }
            : { state, refreshError: null };
        for (const listener of listeners) listener();
    }

    return {
        getSnapshot: () => snapshot,
        subscribe(listener) {
            listeners.add(listener);
            stopEvents ??= transport.subscribeEvents((event) => {
                if (event.type !== MSG.CLOSED_CHATS_CHANGED) return;
                if (isThisOwner(event.payload as ClosedChatsChangedPayload)) void load();
            });
            return () => {
                listeners.delete(listener);
                if (listeners.size > 0) return;
                latest = null;
                stopEvents?.();
                stopEvents = null;
            };
        },
        load,
    };
}
