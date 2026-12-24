import {
    changedKeys,
    isDraftSyncRecord,
    isUrgentToStore,
    isWorthStoring,
    makeSdkSessionKey,
    parseSdkSessionKey,
    useSdkSessionStore,
    type DraftSyncRecord,
    type SdkSessionStoreState,
    type SdkSubmittedDraft,
} from "@taskflow/session-ui/core";

/** Keeps unsent texts across a relaunch, one entry per machine and chat. */

const PREFIX = "taskflow.draft.";
const WRITE_DELAY_MS = 300;
const KEEP_MS = 30 * 24 * 60 * 60 * 1000;

interface StoredChatDraft {
    text: string;
    sync: DraftSyncRecord | null;
    /** A message whose answer didn't come. */
    submitted?: SdkSubmittedDraft;
    /** Epoch ms of the last write. */
    at: number;
}

type DraftContent = Omit<StoredChatDraft, "at">;

/** The parts of AsyncStorage it uses. */
export interface DraftStorageBackend {
    getAllKeys(): Promise<readonly string[]>;
    getItem(name: string): Promise<string | null>;
    setItem(name: string, value: string): Promise<void>;
    removeItem(name: string): Promise<void>;
    multiRemove(names: readonly string[]): Promise<void>;
}

export interface DraftStorage {
    /** Puts the machine's stored drafts into the store under this connection's keys. */
    restore(machineId: string, backendId: string, isCurrent: () => boolean): Promise<void>;
    /** Follows the store for this connection; the returned function writes what is waiting and stops. */
    follow(machineId: string, backendId: string): () => void;
    /** Writes what is waiting now, e.g. when the app goes to the background. */
    flush(): Promise<void>;
    /** Deletes a machine's drafts, once it isn't followed any more. */
    forgetMachine(machineId: string): Promise<void>;
}

interface DraftStorageDeps {
    storage: DraftStorageBackend;
    now?: () => number;
    schedule?: (run: () => void, ms: number) => () => void;
}

function scheduleTimeout(run: () => void, ms: number): () => void {
    const timer = setTimeout(run, ms);
    return () => clearTimeout(timer);
}

const machinePrefix = (machineId: string) => `${PREFIX}${machineId}.`;

function parseEntry(json: string | null): StoredChatDraft | null {
    try {
        const entry = JSON.parse(json ?? "null") as Partial<StoredChatDraft> | null;
        if (typeof entry?.text !== "string" || typeof entry.at !== "number") return null;
        const { text, sync, submitted, at } = entry;
        const isSubmitted =
            typeof submitted?.clientMessageId === "string" && typeof submitted.text === "string";
        return {
            text,
            sync: isDraftSyncRecord(sync) ? sync : null,
            ...(isSubmitted && { submitted }),
            at,
        };
    } catch {
        return null;
    }
}

/** What the chat's entry has to hold; null when it needs none. */
function contentOf(state: SdkSessionStoreState, sessionKey: string): DraftContent | null {
    const text = state.draftsBySession[sessionKey] ?? "";
    const sync = state.draftSyncBySession[sessionKey] ?? null;
    const submitted = state.submittedBySession[sessionKey];
    if (!submitted && !isWorthStoring(text, sync)) return null;
    return { text, sync, ...(submitted && { submitted }) };
}

const sources = (state: SdkSessionStoreState) => [
    state.draftsBySession,
    state.draftSyncBySession,
    state.submittedBySession,
];

export function createDraftStorage(deps: DraftStorageDeps): DraftStorage {
    const { storage, now = Date.now, schedule = scheduleTimeout } = deps;
    /** What each entry holds, without its time; null: there is no entry. */
    const known = new Map<string, string | null>();
    /** The newest content of entries that couldn't be written, until they are. */
    const failed = new Map<string, DraftContent | null>();
    /** Couldn't be read: what they hold must not be replaced by what is known without them. */
    const unread = new Set<string>();
    let queue: Promise<void> = Promise.resolve();
    let writeWaiting = () => {};

    /** Storage calls run one after the other, so the last write of an entry is the newest one. */
    function enqueue(run: () => Promise<void>): Promise<void> {
        const done = queue.then(run);
        queue = done.catch(() => {});
        return done;
    }

    async function writeEntry(name: string, content: DraftContent | null): Promise<void> {
        if (!content) return storage.removeItem(name);
        const entry: StoredChatDraft = { ...content, at: now() };
        try {
            await storage.setItem(name, JSON.stringify(entry));
        } catch (error) {
            // Only that it was cleared is lost; the old text would come back.
            if (content.text === "" && !content.submitted) await storage.removeItem(name);
            throw error;
        }
    }

    function write(name: string, content: DraftContent | null): void {
        const next = content && JSON.stringify(content);
        if (failed.has(name)) failed.set(name, content);
        if (unread.has(name) || known.get(name) === next) return;
        known.set(name, next);
        enqueue(async () => {
            await writeEntry(name, content);
            if (known.get(name) === next) failed.delete(name);
        }).catch((error: unknown) => {
            console.warn("[taskflow] couldn't store an unsent message", error);
            if (known.get(name) !== next) return;
            known.delete(name);
            failed.set(name, content);
        });
    }

    function retryFailed(): void {
        for (const [name, content] of [...failed]) write(name, content);
    }

    function forget(prefix: string): void {
        for (const entries of [known, failed]) {
            for (const name of [...entries.keys()]) {
                if (name.startsWith(prefix)) entries.delete(name);
            }
        }
    }

    /** One that can't be read doesn't cost the others. */
    async function read(name: string): Promise<{ name: string; json: string | null }[]> {
        try {
            return [{ name, json: await storage.getItem(name) }];
        } catch (error) {
            console.warn("[taskflow] couldn't read an unsent message", error);
            unread.add(name);
            return [];
        }
    }

    return {
        restore(machineId, backendId, isCurrent) {
            return enqueue(async () => {
                const names = (await storage.getAllKeys()).filter((n) => n.startsWith(PREFIX));
                const prefix = machinePrefix(machineId);
                // Newer than what is stored, which doesn't have to be read then.
                const contents = new Map(failed);
                const outdated: string[] = [];
                unread.clear();
                const older = names.filter((name) => !contents.has(name));
                const entries = await Promise.all(older.map(read));
                for (const { name, json } of entries.flat()) {
                    const entry = parseEntry(json);
                    if (!entry || now() - entry.at > KEEP_MS) {
                        outdated.push(name);
                        known.delete(name);
                        continue;
                    }
                    const { at: _, ...content } = entry;
                    known.set(name, JSON.stringify(content));
                    contents.set(name, content);
                }
                const drafts: Record<string, string> = {};
                const syncs: Record<string, DraftSyncRecord> = {};
                const submitted: Record<string, SdkSubmittedDraft> = {};
                for (const [name, content] of contents) {
                    if (!content || !name.startsWith(prefix)) continue;
                    const key = makeSdkSessionKey(backendId, name.slice(prefix.length));
                    if (content.text !== "") drafts[key] = content.text;
                    if (content.sync) syncs[key] = content.sync;
                    if (content.submitted) submitted[key] = content.submitted;
                }
                if (isCurrent()) {
                    const { restoreDrafts } = useSdkSessionStore.getState();
                    restoreDrafts({ drafts, syncs, submitted, queuedEdits: {} });
                }
                if (outdated.length === 0) return;
                await storage.multiRemove(outdated).catch((error: unknown) => {
                    console.warn("[taskflow] couldn't delete old unsent messages", error);
                });
            });
        },

        follow(machineId, backendId) {
            /** The chats that may have changed since their last write. */
            const waiting = new Set<string>();
            /** Sent just now: the composer still has to take the text out. */
            const settling = new Map<string, () => void>();
            let cancelPause: (() => void) | null = null;

            function store(sessionKey: string): void {
                waiting.delete(sessionKey);
                settling.get(sessionKey)?.();
                settling.delete(sessionKey);
                const { sessionId } = parseSdkSessionKey(sessionKey);
                write(
                    machinePrefix(machineId) + sessionId,
                    contentOf(useSdkSessionStore.getState(), sessionKey),
                );
            }

            function storeWaiting(): void {
                cancelPause?.();
                cancelPause = null;
                for (const sessionKey of [...waiting]) store(sessionKey);
                retryFailed();
            }

            function storeLater(sessionKey: string): void {
                waiting.add(sessionKey);
                cancelPause ??= schedule(storeWaiting, WRITE_DELAY_MS);
            }

            const isOwn = (key: string) => parseSdkSessionKey(key).backendId === backendId;

            function onChange(state: SdkSessionStoreState, before: SdkSessionStoreState): void {
                for (const key of changedKeys(sources(state), sources(before))) {
                    if (!isOwn(key)) continue;
                    const sent = state.submittedBySession[key];
                    const sentBefore = before.submittedBySession[key];
                    if (sentBefore && !sent && !settling.has(key)) {
                        waiting.add(key);
                        settling.set(
                            key,
                            schedule(() => store(key), 0),
                        );
                    } else if (sent !== sentBefore || isUrgentToStore(state, before, key)) {
                        store(key);
                    } else if (settling.has(key)) {
                        continue;
                    } else {
                        storeLater(key);
                    }
                }
            }

            // Typed before now, or changed by the restore.
            const present = sources(useSdkSessionStore.getState()).flatMap(Object.keys);
            for (const key of present.filter(isOwn)) storeLater(key);
            const unsubscribe = useSdkSessionStore.subscribe(onChange);
            writeWaiting = storeWaiting;
            return () => {
                unsubscribe();
                storeWaiting();
                if (writeWaiting === storeWaiting) writeWaiting = () => {};
            };
        },

        flush() {
            writeWaiting();
            retryFailed();
            return queue;
        },

        forgetMachine(machineId) {
            const prefix = machinePrefix(machineId);
            // Now, so that no flush writes them after the removal.
            forget(prefix);
            return enqueue(async () => {
                forget(prefix);
                const names = (await storage.getAllKeys()).filter((n) => n.startsWith(prefix));
                if (names.length > 0) await storage.multiRemove(names);
            });
        },
    };
}
