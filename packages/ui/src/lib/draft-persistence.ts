import { MSG, type MasterSessionsListResponse, type SessionExitedEvent } from "@taskflow/shared";
import {
    makeSdkSessionKey,
    queuedEditImageScope,
    useSdkSessionStore,
    type SdkSessionStoreState,
    type SdkStoredQueuedEdit,
} from "@taskflow/session-ui";
import { useProjectStore } from "@/stores/project-store";
import { registerBackendReset } from "@/stores/store-reset";
import { useTaskStore } from "@/stores/task-store";
import { onBackendReady } from "./backend-ready";
import { onEvent, sendRequest } from "./connection-registry";
import { isEvictingDrafts, onBeforeDraftEviction } from "./draft-eviction";
import { openDraftImageDb, type DraftImageDb } from "./draft-image-db";
import { forgetDraftImages, loadDraftImages, unloadDraftImages } from "./draft-images";
import { draftOwner, forgetDraftPart, onFlushDrafts, saveDraftPart } from "./draft-writes";

/** Keeps unsent messages across a relaunch, and while their machine is detached. */

const WRITE_DELAY_MS = 300;

interface StoredText {
    /** Its name in the unsaved work. */
    part: string;
    prefix: string;
    /** What is stored; undefined when there is nothing to store. */
    read(state: SdkSessionStoreState, sessionKey: string): string | undefined;
    all(state: SdkSessionStoreState): Record<string, unknown>;
}

const DRAFT: StoredText = {
    part: "text",
    prefix: "taskflow.draft.",
    read: (state, sessionKey) => state.draftsBySession[sessionKey],
    all: (state) => state.draftsBySession,
};

const QUEUED_EDIT: StoredText = {
    part: "queued-edit",
    prefix: "taskflow.queued-edit.",
    read(state, sessionKey) {
        const edit = state.queuedEditsBySession[sessionKey];
        if (!edit) return undefined;
        const { editRevision: _revision, restored: _restored, ...stored } = edit;
        return JSON.stringify(stored satisfies SdkStoredQueuedEdit);
    },
    all: (state) => state.queuedEditsBySession,
};

function parseQueuedEdit(json: string): SdkStoredQueuedEdit | null {
    try {
        const edit = JSON.parse(json) as Partial<SdkStoredQueuedEdit> | null;
        return typeof edit?.promptId === "string" && typeof edit.text === "string"
            ? (edit as SdkStoredQueuedEdit)
            : null;
    } catch {
        return null;
    }
}

function storedTexts({ prefix }: StoredText): Record<string, string> {
    const texts: Record<string, string> = {};
    try {
        for (const name of Object.keys(localStorage)) {
            const text = name.startsWith(prefix) ? localStorage.getItem(name) : null;
            if (text !== null) texts[name.slice(prefix.length)] = text;
        }
    } catch (error) {
        console.error("[drafts] Couldn't load the unsent messages:", error);
    }
    return texts;
}

/** The chats whose drafts came from storage: their session may be gone by now. */
const restoredKeys = new Set<string>();

function restoreTexts(): void {
    const drafts = storedTexts(DRAFT);
    const edits: Record<string, SdkStoredQueuedEdit> = {};
    for (const [sessionKey, json] of Object.entries(storedTexts(QUEUED_EDIT))) {
        const edit = parseQueuedEdit(json);
        if (edit) edits[sessionKey] = edit;
    }
    for (const key of [...Object.keys(drafts), ...Object.keys(edits)]) restoredKeys.add(key);
    useSdkSessionStore.getState().restoreDrafts(drafts, edits);
}

let started = false;

// After the reset of the session store, which this module imports: attached again, the machine's
// chats have their drafts.
registerBackendReset("draft-persistence", () => {
    if (started) restoreTexts();
});

function hasSession(backendId: string, sessionId: string): boolean {
    return [...useTaskStore.getState().tasks, ...useProjectStore.getState().projects].some(
        (owner) =>
            owner.backendId === backendId && owner.sessions.some(({ id }) => id === sessionId),
    );
}

/** Drops the drafts of chats that were closed while this app didn't run. */
async function dropGoneDrafts(backendId: string): Promise<void> {
    const ofBackend = [...restoredKeys].filter((key) => draftOwner(key).backendId === backendId);
    if (ofBackend.length === 0) return;
    let master: MasterSessionsListResponse;
    try {
        master = await sendRequest<MasterSessionsListResponse>(
            backendId,
            MSG.MASTER_SESSIONS_LIST,
            {},
        );
    } catch {
        // It is asked again when the machine is back.
        return;
    }
    for (const sessionKey of ofBackend) {
        restoredKeys.delete(sessionKey);
        const { sessionId } = draftOwner(sessionKey);
        if (hasSession(backendId, sessionId)) continue;
        if (master.sessions.some(({ id }) => id === sessionId)) continue;
        useSdkSessionStore.getState().forgetSession(backendId, sessionId);
        forgetDraftImages(sessionKey);
    }
}

export function startDraftPersistence({
    imageDb = openDraftImageDb(),
}: { imageDb?: DraftImageDb } = {}): () => void {
    /** Changed texts, by their name in the storage. */
    const waiting = new Map<string, { kind: StoredText; sessionKey: string }>();
    let timer: ReturnType<typeof setTimeout> | null = null;

    function flush(): void {
        if (timer) clearTimeout(timer);
        timer = null;
        const state = useSdkSessionStore.getState();
        for (const [name, { kind, sessionKey }] of waiting) {
            const text = kind.read(state, sessionKey);
            if (text === undefined) continue;
            void saveDraftPart(sessionKey, kind.part, async () => localStorage.setItem(name, text));
        }
        waiting.clear();
    }

    function forget(kind: StoredText, sessionKey: string): void {
        const name = kind.prefix + sessionKey;
        waiting.delete(name);
        // At once: a message that was sent must not come back.
        localStorage.removeItem(name);
        forgetDraftPart(sessionKey, kind.part);
    }

    function follow(state: SdkSessionStoreState, before: SdkSessionStoreState): void {
        if (isEvictingDrafts()) return;
        for (const kind of [DRAFT, QUEUED_EDIT]) {
            const now = kind.all(state);
            const then = kind.all(before);
            if (now === then) continue;
            for (const sessionKey of Object.keys(then)) {
                if (!(sessionKey in now)) forget(kind, sessionKey);
            }
            for (const sessionKey of Object.keys(now)) {
                if (now[sessionKey] === then[sessionKey]) continue;
                waiting.set(kind.prefix + sessionKey, { kind, sessionKey });
                timer ??= setTimeout(flush, WRITE_DELAY_MS);
            }
        }
        for (const [sessionKey, { promptId }] of Object.entries(before.queuedEditsBySession)) {
            if (state.queuedEditsBySession[sessionKey]?.promptId === promptId) continue;
            forgetDraftImages(sessionKey, queuedEditImageScope(promptId));
        }
    }

    restoreTexts();
    started = true;
    const imagesLoaded = loadDraftImages(imageDb).then((keys) => {
        for (const key of keys) restoredKeys.add(key);
    });
    const stops = [
        useSdkSessionStore.subscribe(follow),
        onFlushDrafts(flush),
        onBeforeDraftEviction(flush),
        onBackendReady((backendId) => {
            void imagesLoaded.then(() => dropGoneDrafts(backendId));
        }),
        onEvent(MSG.SESSION_EXITED, (payload, backendId) => {
            const { sessionId } = payload as SessionExitedEvent;
            forgetDraftImages(makeSdkSessionKey(backendId, sessionId));
        }),
    ];
    window.addEventListener("pagehide", flush);

    return () => {
        started = false;
        if (timer) clearTimeout(timer);
        window.removeEventListener("pagehide", flush);
        for (const stop of stops) stop();
        restoredKeys.clear();
        unloadDraftImages();
    };
}
