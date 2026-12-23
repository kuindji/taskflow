import { MSG, type MasterSessionsListResponse, type SessionExitedEvent } from "@taskflow/shared";
import {
    makeSdkSessionKey,
    queuedEditImageScope,
    useSdkSessionStore,
    type SdkSessionStoreState,
    type SdkStoredDrafts,
} from "@taskflow/session-ui";
import { useProjectStore } from "@/stores/project-store";
import { registerBackendReset } from "@/stores/store-reset";
import { useTaskStore } from "@/stores/task-store";
import { onBackendReady } from "./backend-ready";
import { onEvent, sendRequest } from "./connection-registry";
import { isEvictingDrafts } from "./draft-eviction";
import { openDraftImageDb, type DraftImageDb } from "./draft-image-db";
import {
    chatsWithImages,
    forgetDraftImages,
    loadDraftImages,
    unloadDraftImages,
} from "./draft-images";
import { draftOwner, forgetDraftPart, onFlushDrafts, saveDraftPart } from "./draft-writes";

/** Keeps unsent messages across a relaunch. */

const WRITE_DELAY_MS = 300;
/** The message that was being sent, to recognize it if it was cut off. */
const SUBMITTED_PREFIX = "taskflow.submitted.";

type StoredQueuedEdit = SdkStoredDrafts["queuedEdits"][string];
type StoredSubmitted = SdkStoredDrafts["submitted"][string];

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
        return JSON.stringify(stored satisfies StoredQueuedEdit);
    },
    all: (state) => state.queuedEditsBySession,
};

/** The stored objects that have a string in both `fields`; anything else isn't ours. */
function parseAll<T>(texts: Record<string, string>, fields: [keyof T, keyof T]): Record<string, T> {
    const parsed: Record<string, T> = {};
    for (const [sessionKey, json] of Object.entries(texts)) {
        try {
            const value = JSON.parse(json) as T | null;
            if (value && fields.every((field) => typeof value[field] === "string")) {
                parsed[sessionKey] = value;
            }
        } catch {
            // Not readable: as if it weren't there.
        }
    }
    return parsed;
}

function storedTexts(prefix: string): Record<string, string> {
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
    const drafts = storedTexts(DRAFT.prefix);
    const queuedEdits = parseAll<StoredQueuedEdit>(storedTexts(QUEUED_EDIT.prefix), [
        "promptId",
        "text",
    ]);
    const submitted = parseAll<StoredSubmitted>(storedTexts(SUBMITTED_PREFIX), [
        "clientMessageId",
        "text",
    ]);
    noteRestored([drafts, queuedEdits, submitted].flatMap((stored) => Object.keys(stored)));
    useSdkSessionStore.getState().restoreDrafts({ drafts, queuedEdits, submitted });
}

function noteRestored(sessionKeys: string[]): void {
    for (const key of sessionKeys) restoredKeys.add(key);
}

// Its chats may be closed while it is detached.
registerBackendReset("draft-persistence", (backendId) => {
    const { draftsBySession, queuedEditsBySession } = useSdkSessionStore.getState();
    noteRestored(
        [
            ...Object.keys(draftsBySession),
            ...Object.keys(queuedEditsBySession),
            ...chatsWithImages(),
        ].filter((key) => draftOwner(key).backendId === backendId),
    );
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

    /** At once: the restart that cuts the message off can come in the next moment. */
    function storeSubmitted(state: SdkSessionStoreState, before: SdkSessionStoreState): void {
        const now = state.submittedBySession;
        const then = before.submittedBySession;
        if (now === then) return;
        for (const sessionKey of new Set([...Object.keys(then), ...Object.keys(now)])) {
            const submitted = now[sessionKey];
            if (submitted === then[sessionKey]) continue;
            const name = SUBMITTED_PREFIX + sessionKey;
            if (!submitted) {
                localStorage.removeItem(name);
                continue;
            }
            const { pending: _pending, ...stored } = submitted;
            try {
                localStorage.setItem(name, JSON.stringify(stored satisfies StoredSubmitted));
            } catch (error) {
                console.error("[drafts] Couldn't note the message being sent:", error);
            }
        }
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
        storeSubmitted(state, before);
        for (const [sessionKey, { promptId }] of Object.entries(before.queuedEditsBySession)) {
            if (state.queuedEditsBySession[sessionKey]?.promptId === promptId) continue;
            forgetDraftImages(sessionKey, queuedEditImageScope(promptId));
        }
    }

    restoreTexts();
    const imagesLoaded = loadDraftImages(imageDb).then(() => noteRestored(chatsWithImages()));
    const stops = [
        useSdkSessionStore.subscribe(follow),
        onFlushDrafts(flush),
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
        if (timer) clearTimeout(timer);
        window.removeEventListener("pagehide", flush);
        for (const stop of stops) stop();
        restoredKeys.clear();
        unloadDraftImages();
    };
}
