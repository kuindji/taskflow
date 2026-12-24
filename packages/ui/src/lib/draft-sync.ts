import { MSG, type ChatDraft } from "@taskflow/shared";
import { createDraftSync, makeSdkSessionKey, type DraftSync } from "@taskflow/session-ui";
import { onBackendReady } from "./backend-ready";
import { onEvent, onStatusChange } from "./connection-registry";
import { composerImages } from "./draft-images";
import { desktopSdkTransport } from "./sdk-transport";

/** Keeps unsent texts the same on every device, each through the machine its chat runs on. */

const DEVICE_KEY = "taskflow.draft-device";

let active: DraftSync | null = null;
/** How many panes show each chat. */
const shown = new Map<string, number>();

/** Tells the backend this app from the owner's other devices. */
function deviceId(): string {
    const known = localStorage.getItem(DEVICE_KEY);
    if (known) return known;
    const id = crypto.randomUUID();
    try {
        localStorage.setItem(DEVICE_KEY, id);
    } catch (error) {
        console.error("[drafts] Couldn't store this device's id:", error);
    }
    return id;
}

/** Call it after `startDraftPersistence`: what is stored has to be in the store by then. */
export function startDraftSync(): () => void {
    const sync = createDraftSync({
        deviceId: deviceId(),
        onArrived: (sessionKey, { imageIds }) => composerImages(sessionKey).remove(imageIds),
    });
    active = sync;
    const watched = new Map<string, () => void>();

    function watch(backendId: string): void {
        if (watched.has(backendId)) return;
        const stop = onStatusChange(backendId, ({ connected }) => {
            if (!connected) sync.disconnected(backendId);
        });
        watched.set(backendId, stop);
    }

    function leaveAll(): void {
        for (const sessionKey of shown.keys()) sync.left(sessionKey);
    }

    const stops = [
        onBackendReady((backendId) => {
            watch(backendId);
            void sync.connected(backendId, desktopSdkTransport(backendId));
        }),
        onEvent(MSG.CHAT_DRAFT_CHANGED, (payload, backendId) => {
            sync.changed(backendId, payload as ChatDraft);
        }),
    ];
    window.addEventListener("pagehide", leaveAll);

    return () => {
        window.removeEventListener("pagehide", leaveAll);
        for (const stop of [...stops, ...watched.values()]) stop();
        sync.stop();
        if (active === sync) active = null;
    };
}

/** Called by a pane that shows the chat. The owner left once no pane shows it any more. */
export function draftChatShown(backendId: string, sessionId: string): () => void {
    const sessionKey = makeSdkSessionKey(backendId, sessionId);
    shown.set(sessionKey, (shown.get(sessionKey) ?? 0) + 1);
    return () => {
        const others = (shown.get(sessionKey) ?? 1) - 1;
        if (others > 0) shown.set(sessionKey, others);
        else shown.delete(sessionKey);
        // A tab moved to the other side is mounted there in the same moment.
        setTimeout(() => {
            if (!shown.has(sessionKey)) active?.left(sessionKey);
        }, 0);
    };
}
