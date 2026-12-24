import { createDraftSync, parseSdkSessionKey, type DraftSync } from "@taskflow/session-ui/core";
import { MSG, type ChatDraft } from "@taskflow/shared";

import type { ConnectionScope } from "../lib/connection-controller";
import { draftStorage, loadDraftDeviceId } from "../native/draft-storage";
import { attachmentDrafts } from "../session/attachment-drafts-store";
import { sessionUi } from "../session/session-ui-store";

/** Keeps unsent texts on this device, and the same on the owner's other ones. */
export interface ConnectionDrafts {
    /** Runs before the client connects; the returned function before the stores are reset. */
    attach(scope: ConnectionScope): () => void;
    /** Requests are allowed on a new socket. Settles once the stored texts are in the store. */
    ready(): Promise<void>;
    /** The owner left the chat. */
    left(sessionKey: string): void;
    /** Settles when every text is stored. */
    flush(): Promise<void>;
    /** The machine isn't paired any more. */
    forgetMachine(machineId: string): void;
}

interface Attached {
    backendId: string;
    restored: Promise<void>;
    ready(): void;
}

function forgetArrived(sessionKey: string, attachmentIds: string[]): void {
    attachmentDrafts.peek(sessionKey)?.drafts.clear(attachmentIds);
    sessionUi.setComposerError(sessionKey, null);
}

export function createConnectionDrafts(): ConnectionDrafts {
    let sync: DraftSync | null = null;
    let attached: Attached | null = null;
    const started = loadDraftDeviceId().then((deviceId) => {
        sync = createDraftSync({
            deviceId,
            onArrived: (sessionKey, sent) => forgetArrived(sessionKey, sent.attachmentIds),
        });
    });

    function attach({ machine, client, backendId, transport, isCurrent }: ConnectionScope) {
        let isRestored = false;
        /** Requests are allowed on the socket. */
        let isReady = false;
        let isDetached = false;
        let stopFollowing = () => {};

        async function restore(): Promise<void> {
            await started;
            try {
                await draftStorage.restore(machine.id, backendId, isCurrent);
            } catch (error) {
                console.warn("[taskflow] couldn't load the unsent messages", error);
            }
            if (isDetached) return;
            stopFollowing = draftStorage.follow(machine.id, backendId);
            isRestored = true;
            connect();
        }

        function connect(): void {
            if (isRestored && isReady && !isDetached) void sync?.connected(backendId, transport);
        }

        const stops = [
            client.onStatusChange((status) => {
                if (status !== "connected") {
                    sync?.disconnected(backendId);
                    return;
                }
                // The same socket answered a probe. A new one is reported right after this, and
                // has to pass the handshake first.
                void Promise.resolve().then(connect);
            }),
            client.onReconnect(() => {
                isReady = false;
            }),
            transport.subscribeEvents(({ type, payload }) => {
                // What comes before the restore is in the list that is loaded after it.
                if (type !== MSG.CHAT_DRAFT_CHANGED || !isRestored) return;
                sync?.changed(backendId, payload as ChatDraft);
            }),
        ];

        const own: Attached = {
            backendId,
            restored: restore(),
            ready() {
                isReady = true;
                connect();
            },
        };
        attached = own;
        return () => {
            isDetached = true;
            if (attached === own) attached = null;
            for (const stop of stops) stop();
            stopFollowing();
            sync?.disconnected(backendId);
        };
    }

    return {
        attach,
        async ready() {
            attached?.ready();
            await attached?.restored;
        },
        left(sessionKey) {
            if (parseSdkSessionKey(sessionKey).backendId === attached?.backendId) {
                sync?.left(sessionKey);
            }
        },
        flush: () => draftStorage.flush(),
        forgetMachine(machineId) {
            draftStorage.forgetMachine(machineId).catch((error: unknown) => {
                console.warn("[taskflow] couldn't delete a machine's unsent messages", error);
            });
        },
    };
}
