import { MSG, type MasterSessionsListResponse, type SessionExitedEvent } from "@taskflow/shared";
import {
    makeSdkSessionKey,
    parseSdkSessionKey,
    queuedEditImageScope,
    useSdkSessionStore,
    type DraftSyncRecord,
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
import { forgetDraftPart, onFlushDrafts, saveDraftPart } from "./draft-writes";

/** Keeps unsent messages across a relaunch. */

const WRITE_DELAY_MS = 300;
/** The message that was being sent, to recognize it if it was cut off. */
const SUBMITTED_PREFIX = "taskflow.submitted.";
/** Texts from before drafts were synced. */
const OLD_DRAFT_PREFIX = "taskflow.draft.";

type StoredQueuedEdit = SdkStoredDrafts["queuedEdits"][string];
type StoredSubmitted = SdkStoredDrafts["submitted"][string];

/** A text and what the backend has of it, in one entry so that they always belong together. */
interface StoredDraft {
    text: string;
    /** Null: the text was never compared with the backend's. */
    sync: DraftSyncRecord | null;
}

interface StoredText {
    /** Its name in the unsaved work. */
    part: string;
    prefix: string;
    /** What is stored; undefined when there is nothing to store. */
    read(state: SdkSessionStoreState, sessionKey: string): string | undefined;
    /** The parts of the state it is read from. */
    sources(state: SdkSessionStoreState): Record<string, unknown>[];
    /** Whether the change can't wait for a pause in the typing. */
    isUrgent(state: SdkSessionStoreState, before: SdkSessionStoreState, key: string): boolean;
}

const DRAFT: StoredText = {
    part: "text",
    prefix: "taskflow.draft-synced.",
    read(state, sessionKey) {
        const text = state.draftsBySession[sessionKey] ?? "";
        const sync = state.draftSyncBySession[sessionKey] ?? null;
        // The backend has to learn that the text was cleared, also after a relaunch.
        const isClearing = sync !== null && (sync.confirmedText !== "" || sync.pending !== null);
        if (text === "" && !isClearing) return undefined;
        return JSON.stringify({ text, sync } satisfies StoredDraft);
    },
    sources: (state) => [state.draftsBySession, state.draftSyncBySession],
    isUrgent(state, before, sessionKey) {
        // A sent text must not come back, and a save on its way must be known as this device's own.
        const saveId = state.draftSyncBySession[sessionKey]?.pending?.saveId;
        return (
            !state.draftsBySession[sessionKey] ||
            (saveId !== undefined &&
                saveId !== before.draftSyncBySession[sessionKey]?.pending?.saveId)
        );
    },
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
    sources: (state) => [state.queuedEditsBySession],
    isUrgent: (state, _before, sessionKey) => !state.queuedEditsBySession[sessionKey],
};

/** The stored objects that have a string in all `fields`; anything else isn't ours. */
function parseAll<T>(texts: Record<string, string>, fields: (keyof T)[]): Record<string, T> {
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

function isSyncRecord(value: unknown): value is DraftSyncRecord {
    if (typeof value !== "object" || value === null) return false;
    const { draftId, revision, confirmedText, pending }: Partial<DraftSyncRecord> = value;
    return (
        (draftId === null || typeof draftId === "string") &&
        typeof revision === "number" &&
        typeof confirmedText === "string" &&
        (pending === null ||
            (typeof pending?.saveId === "string" && typeof pending.text === "string"))
    );
}

function storedDrafts(): Pick<SdkStoredDrafts, "drafts"> & {
    syncs: Record<string, DraftSyncRecord>;
} {
    const texts = storedTexts(OLD_DRAFT_PREFIX);
    const syncs: Record<string, DraftSyncRecord> = {};
    const synced = parseAll<StoredDraft>(storedTexts(DRAFT.prefix), ["text"]);
    for (const [sessionKey, { text, sync }] of Object.entries(synced)) {
        texts[sessionKey] = text;
        if (isSyncRecord(sync)) syncs[sessionKey] = sync;
    }
    const drafts = Object.fromEntries(Object.entries(texts).filter(([, text]) => text !== ""));
    return { drafts, syncs };
}

/** The keys that differ in at least one pair of records. */
function changedKeys(now: Record<string, unknown>[], then: Record<string, unknown>[]): Set<string> {
    const keys = new Set<string>();
    now.forEach((record, index) => {
        const before = then[index];
        if (record === before) return;
        for (const key of [...Object.keys(before), ...Object.keys(record)]) {
            if (record[key] !== before[key]) keys.add(key);
        }
    });
    return keys;
}

/** The chats whose drafts came from storage: their session may be gone by now. */
const restoredKeys = new Set<string>();

/** Answers with the chats whose entries have to be written again. */
function restoreTexts(): string[] {
    const { drafts, syncs } = storedDrafts();
    const queuedEdits = parseAll<StoredQueuedEdit>(storedTexts(QUEUED_EDIT.prefix), [
        "promptId",
        "text",
    ]);
    const submitted = parseAll<StoredSubmitted>(storedTexts(SUBMITTED_PREFIX), [
        "clientMessageId",
        "text",
    ]);
    noteRestored([drafts, queuedEdits, submitted].flatMap((stored) => Object.keys(stored)));
    useSdkSessionStore.getState().restoreDrafts({ drafts, queuedEdits, submitted, syncs });
    // A text from before the sync moves, and one that was being sent has the files added since.
    return [...Object.keys(storedTexts(OLD_DRAFT_PREFIX)), ...Object.keys(submitted)];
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
        ].filter((key) => parseSdkSessionKey(key).backendId === backendId),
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
    const ofBackend = [...restoredKeys].filter(
        (key) => parseSdkSessionKey(key).backendId === backendId,
    );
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
        const { sessionId } = parseSdkSessionKey(sessionKey);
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
    /** The chats whose stored text is an older one. */
    const outdated = new Set<string>();
    let timer: ReturnType<typeof setTimeout> | null = null;

    /** At once: the restart that cuts the message off can come in the next moment. */
    function storeSubmitted(sessionKey: string): void {
        const submitted = useSdkSessionStore.getState().submittedBySession[sessionKey];
        const name = SUBMITTED_PREFIX + sessionKey;
        if (submitted) {
            try {
                localStorage.setItem(name, JSON.stringify(submitted));
            } catch (error) {
                console.error("[drafts] Couldn't note the message being sent:", error);
            }
        } else if (!outdated.has(sessionKey)) {
            // Not before the text without the message is stored: a part of it would come back.
            localStorage.removeItem(name);
        }
    }

    function draftStored(sessionKey: string): void {
        localStorage.removeItem(OLD_DRAFT_PREFIX + sessionKey);
        outdated.delete(sessionKey);
        if (!useSdkSessionStore.getState().submittedBySession[sessionKey]) {
            storeSubmitted(sessionKey);
        }
    }

    /** What is in memory now: a write that failed may be tried again much later. */
    function write(kind: StoredText, sessionKey: string): void {
        const name = kind.prefix + sessionKey;
        const state = useSdkSessionStore.getState();
        const text = kind.read(state, sessionKey);
        try {
            if (text === undefined) localStorage.removeItem(name);
            else localStorage.setItem(name, text);
        } catch (error) {
            if (kind !== DRAFT || state.draftsBySession[sessionKey]) throw error;
            // Only that it was cleared is lost; the old text would come back.
            localStorage.removeItem(name);
        }
        if (kind === DRAFT) draftStored(sessionKey);
    }

    function store(kind: StoredText, sessionKey: string): void {
        waiting.delete(kind.prefix + sessionKey);
        if (kind.read(useSdkSessionStore.getState(), sessionKey) === undefined) {
            write(kind, sessionKey);
            forgetDraftPart(sessionKey, kind.part);
        } else {
            void saveDraftPart(sessionKey, kind.part, async () => write(kind, sessionKey));
        }
    }

    function flush(): void {
        if (timer) clearTimeout(timer);
        timer = null;
        for (const { kind, sessionKey } of [...waiting.values()]) store(kind, sessionKey);
    }

    function follow(state: SdkSessionStoreState, before: SdkSessionStoreState): void {
        if (isEvictingDrafts()) return;
        for (const kind of [DRAFT, QUEUED_EDIT]) {
            for (const sessionKey of changedKeys(kind.sources(state), kind.sources(before))) {
                if (kind === DRAFT) outdated.add(sessionKey);
                if (kind.isUrgent(state, before, sessionKey)) {
                    store(kind, sessionKey);
                    continue;
                }
                waiting.set(kind.prefix + sessionKey, { kind, sessionKey });
                timer ??= setTimeout(flush, WRITE_DELAY_MS);
            }
        }
        for (const sessionKey of changedKeys(
            [state.submittedBySession],
            [before.submittedBySession],
        )) {
            if (outdated.has(sessionKey)) store(DRAFT, sessionKey);
            storeSubmitted(sessionKey);
        }
        for (const [sessionKey, { promptId }] of Object.entries(before.queuedEditsBySession)) {
            if (state.queuedEditsBySession[sessionKey]?.promptId === promptId) continue;
            forgetDraftImages(sessionKey, queuedEditImageScope(promptId));
        }
    }

    for (const sessionKey of restoreTexts()) {
        store(DRAFT, sessionKey);
        storeSubmitted(sessionKey);
    }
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
