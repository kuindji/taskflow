import {
    createDraftSync,
    createShownChats,
    parseSdkSessionKey,
    type DraftSync,
} from "@taskflow/session-ui/core";
import { MSG, type ChatDraft } from "@taskflow/shared";

import type { ConnectionScope } from "../lib/connection-controller";
import { draftStorage, loadDraftDeviceId } from "../native/draft-storage";
import { attachmentDrafts } from "../session/attachment-drafts-store";
import { sessionUi } from "../session/session-ui-store";

/** Reads of the stored drafts, before the chats are shown without them. */
const READ_TRIES = 3;
const READ_RETRY_MS = 200;
/** A chat moves between its own screen and the pane when the width changes. */
const MOVE_MS = 500;

/** Keeps unsent texts on this device, and the same on the owner's other ones. */
export interface ConnectionDrafts {
    /** Runs before the client connects; the returned function before the stores are reset. */
    attach(scope: ConnectionScope): () => void;
    /** Requests are allowed on a new socket. Settles once the stored texts are in the store. */
    ready(): Promise<void>;
    /** Called by a view that shows the chat; the returned function when it no longer does. */
    shown(sessionKey: string): () => void;
    /** The owner left the chat, although it is still shown: the app is in the background. */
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

        async function readStored(): Promise<boolean> {
            for (let tries = 1; !isDetached; tries++) {
                try {
                    await draftStorage.restore(machine.id, backendId, isCurrent);
                    return true;
                } catch (error) {
                    console.warn("[taskflow] couldn't load the unsent messages", error);
                    if (tries === READ_TRIES) return false;
                    await new Promise((resolve) => setTimeout(resolve, READ_RETRY_MS));
                }
            }
            return false;
        }

        async function restore(): Promise<void> {
            await started;
            const isRead = await readStored();
            if (isDetached) return;
            // Otherwise what is typed now would replace texts nobody has seen. The machine still
            // gets it.
            if (isRead) stopFollowing = draftStorage.follow(machine.id, backendId);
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

    function left(sessionKey: string): void {
        if (parseSdkSessionKey(sessionKey).backendId === attached?.backendId) {
            sync?.left(sessionKey);
        }
    }
    const shown = createShownChats(left, MOVE_MS);

    return {
        attach,
        async ready() {
            attached?.ready();
            await attached?.restored;
        },
        shown: shown.show,
        left,
        flush: () => draftStorage.flush(),
        forgetMachine(machineId) {
            draftStorage.forgetMachine(machineId).catch((error: unknown) => {
                console.warn("[taskflow] couldn't delete a machine's unsent messages", error);
            });
        },
    };
}
