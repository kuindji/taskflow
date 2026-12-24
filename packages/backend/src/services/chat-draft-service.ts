import type {
    ChatDraft,
    ChatDraftDevice,
    ChatDraftLeavePayload,
    ChatDraftListResponse,
    ChatDraftSavePayload,
    ChatDraftSaveResponse,
    ChatDraftSource,
} from "@taskflow/shared";
import { randomUUID } from "crypto";
import { mkdir, readFile, readdir, rename, rm } from "fs/promises";
import { join } from "path";
import { KeyedQueue } from "./keyed-queue";
import { isJsonParseError } from "./task-store-helpers";
import { writeJsonAtomic } from "./write-file-atomic";

/** Without an edit for this long, an unsent text is listed although nobody left the chat. */
const LISTED_AFTER_MS = 60_000;
const MAX_DEVICES = 20;
/** Session ids become file names. */
const PATH_SAFE_ID = /^[A-Za-z0-9_-]+$/;
const DRAFT_SUFFIX = ".json";
const CORRUPT_SUFFIX = ".corrupt";

interface ChatDraftServiceDeps {
    /** This instance's own folder. */
    dir: string;
    /** Must not wait for the session queue: closing a chat holds that queue and waits for `forget`. */
    chatState(sessionId: string): Promise<"open" | "closed" | "unknown">;
    /** Settles once every app that may see the chat was sent the event. */
    publish(draft: ChatDraft): Promise<void>;
    now?: () => number;
    schedule?: (run: () => void, ms: number) => () => void;
}

interface SentMessage {
    text: string;
    clientMessageId: string | null;
    source: ChatDraftSource | null;
}

/** Throws when the caller may not use the chat. Runs right before the change. */
type AccessCheck = () => Promise<void>;

interface ChatDraftService {
    init(): Promise<void>;
    list(): ChatDraftListResponse;
    save(payload: ChatDraftSavePayload, assertAccess?: AccessCheck): Promise<ChatDraftSaveResponse>;
    leave(payload: ChatDraftLeavePayload, assertAccess?: AccessCheck): Promise<void>;
    /** The owner's message was accepted, or kept in the queue. */
    messageTaken(sessionId: string, sent: SentMessage): Promise<void>;
    /** The chat is closed or about to be restored. */
    forget(sessionId: string): Promise<void>;
    /**
     * Deletes the drafts of chats that aren't in `known` and returns how many chats that were.
     * Null: some project or task file can't be read; removes nothing.
     */
    sweep(known: ReadonlySet<string> | null): Promise<number>;
    /** Stops the timers, repeats failed writes and waits for all of them. */
    stop(): Promise<void>;
}

/** What a file holds. `listed` depends on the time, so it is worked out when it is needed. */
interface StoredDraft extends Omit<ChatDraft, "listed"> {
    /** The owner left the chat after the last edit. */
    left: boolean;
    /** The revision that last changed the text: a message that took nothing out of it doesn't. */
    textRevision: number;
}

const NEW_DEVICE: ChatDraftDevice = { saveId: null, revision: 0, messageId: null };

function assertPathSafe(sessionId: string): void {
    if (!PATH_SAFE_ID.test(sessionId)) throw new Error("Invalid session id");
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isDevice(value: unknown): value is ChatDraftDevice {
    if (!isRecord(value) || typeof value.revision !== "number") return false;
    return [value.saveId, value.messageId].every((id) => id === null || typeof id === "string");
}

function isStoredDraft(value: unknown, sessionId: string): value is StoredDraft {
    return (
        isRecord(value) &&
        value.sessionId === sessionId &&
        typeof value.draftId === "string" &&
        typeof value.revision === "number" &&
        typeof value.text === "string" &&
        typeof value.tooLong === "boolean" &&
        typeof value.emptiedAt === "number" &&
        typeof value.editedAt === "string" &&
        Number.isFinite(Date.parse(value.editedAt)) &&
        typeof value.editedBy === "string" &&
        typeof value.left === "boolean" &&
        typeof value.textRevision === "number" &&
        isRecord(value.devices) &&
        Object.values(value.devices).every(isDevice)
    );
}

function deviceOf(draft: StoredDraft | undefined, deviceId: string): ChatDraftDevice {
    return draft && Object.hasOwn(draft.devices, deviceId) ? draft.devices[deviceId] : NEW_DEVICE;
}

/** The entry goes last, so the first ones are those that weren't used for the longest time. */
function withDevice(
    devices: StoredDraft["devices"],
    deviceId: string,
    device: ChatDraftDevice,
): StoredDraft["devices"] {
    const others = Object.entries(devices).filter(([id]) => id !== deviceId);
    return { ...Object.fromEntries(others.slice(1 - MAX_DEVICES)), [deviceId]: device };
}

/** Whether the draft is what the message was sent from, or that device's save on top of it. */
function isSentFrom(draft: StoredDraft, { deviceId, base, saveId }: ChatDraftSource): boolean {
    // The sender never had that text.
    if (draft.tooLong && draft.editedBy !== deviceId) return false;
    // A newer base than the draft: the backend lost a write.
    const isKnownBase = base?.draftId === draft.draftId && base.revision <= draft.revision;
    if (isKnownBase && base.revision >= draft.textRevision) return true;
    const device = deviceOf(draft, deviceId);
    return saveId !== null && device.saveId === saveId && device.revision >= draft.textRevision;
}

/** What a message leaves of the draft; null when it took nothing out of it. */
function restAfterSend(draft: StoredDraft, { text, source }: SentMessage): string | null {
    const sent = text.trim();
    if (!source) return draft.text !== "" && draft.text.trim() === sent ? "" : null;
    if (isSentFrom(draft, source)) return "";
    // The apps trim what they send, but not the draft.
    const written = draft.text.trimStart();
    return sent !== "" && written.startsWith(sent) ? written.slice(sent.length).trimStart() : null;
}

function scheduleTimeout(run: () => void, ms: number): () => void {
    const timer = setTimeout(run, ms);
    return () => clearTimeout(timer);
}

/**
 * Keeps the unsent text of each chat, one file per chat, and decides when it is listed in
 * Attention. Memory is the source. Every step for a chat runs in its own queue; who holds
 * the chat's session queue may wait for this one, never the other way round.
 */
function createChatDraftService(deps: ChatDraftServiceDeps): ChatDraftService {
    const { dir, now = Date.now, schedule = scheduleTimeout } = deps;
    const drafts = new Map<string, StoredDraft>();
    const unreadable = new Set<string>();
    /** Chats whose last write failed: the file is older than what is in memory. */
    const unwritten = new Set<string>();
    const timers = new Map<string, { cancel: () => void }>();
    const queue = new KeyedQueue();
    let stopped = false;

    const pathOf = (sessionId: string, suffix: string) => join(dir, `${sessionId}${suffix}`);

    function inQueue<T>(sessionId: string, step: () => Promise<T>): Promise<T> {
        return queue.run(sessionId, async () => {
            assertPathSafe(sessionId);
            return step();
        });
    }

    function isListed({ text, left, editedAt }: StoredDraft): boolean {
        return text.trim() !== "" && (left || now() - Date.parse(editedAt) >= LISTED_AFTER_MS);
    }

    function toChatDraft(stored: StoredDraft): ChatDraft {
        const { left: _left, textRevision: _textRevision, ...draft } = stored;
        return { ...draft, listed: isListed(stored) };
    }

    async function publish(draft: StoredDraft): Promise<void> {
        try {
            await deps.publish(toChatDraft(draft));
        } catch (error) {
            console.error(`[chat-drafts] Failed to announce ${draft.sessionId}:`, error);
        }
    }

    function stopTimer(sessionId: string): void {
        timers.get(sessionId)?.cancel();
        timers.delete(sessionId);
    }

    /** Publishes the draft when it becomes listed by the time alone. */
    function startTimer(draft: StoredDraft): void {
        const { sessionId, text, editedAt } = draft;
        stopTimer(sessionId);
        if (stopped || text.trim() === "" || isListed(draft)) return;
        // At most the whole wait: the clock may have been set back since the edit.
        const wait = Math.min(LISTED_AFTER_MS, Date.parse(editedAt) + LISTED_AFTER_MS - now());
        const timer = {
            cancel: schedule(() => {
                void queue.run(sessionId, async () => {
                    // An edit, a send or a closing was queued before this.
                    if (timers.get(sessionId) !== timer) return;
                    timers.delete(sessionId);
                    if (isListed(draft)) await publish(draft);
                    else startTimer(draft);
                });
            }, wait),
        };
        timers.set(sessionId, timer);
    }

    async function write(draft: StoredDraft): Promise<void> {
        const { sessionId } = draft;
        unwritten.add(sessionId);
        await mkdir(dir, { recursive: true });
        await writeJsonAtomic(pathOf(sessionId, DRAFT_SUFFIX), draft);
        unwritten.delete(sessionId);
    }

    /** A failed write fails the request, but the change is in memory, so the apps hear of it. */
    async function store(draft: StoredDraft): Promise<void> {
        drafts.set(draft.sessionId, draft);
        unreadable.delete(draft.sessionId);
        startTimer(draft);
        try {
            await write(draft);
        } finally {
            await publish(draft);
        }
    }

    /** For a chat without a draft. Its revision counts from the first change on. */
    function newDraft(sessionId: string, deviceId: string): StoredDraft {
        return {
            sessionId,
            draftId: randomUUID(),
            revision: 0,
            text: "",
            tooLong: false,
            emptiedAt: 0,
            editedAt: new Date(now()).toISOString(),
            editedBy: deviceId,
            left: false,
            textRevision: 0,
            devices: {},
        };
    }

    async function load(sessionId: string): Promise<void> {
        const path = pathOf(sessionId, DRAFT_SUFFIX);
        try {
            const parsed: unknown = JSON.parse(await readFile(path, "utf-8"));
            if (isStoredDraft(parsed, sessionId)) {
                drafts.set(sessionId, parsed);
                startTimer(parsed);
                return;
            }
        } catch (error) {
            if (!isJsonParseError(error)) {
                // It may be readable at the next start.
                unreadable.add(sessionId);
                console.error(`[chat-drafts] Failed to read ${path}:`, error);
                return;
            }
        }
        unreadable.add(sessionId);
        console.error(`[chat-drafts] Setting aside a draft that can't be parsed: ${path}`);
        await rename(path, pathOf(sessionId, CORRUPT_SUFFIX)).catch((error: unknown) => {
            console.error(`[chat-drafts] Failed to set aside ${path}:`, error);
        });
    }

    async function deleteFiles(sessionId: string): Promise<void> {
        for (const suffix of [DRAFT_SUFFIX, CORRUPT_SUFFIX]) {
            await rm(pathOf(sessionId, suffix), { force: true });
        }
    }

    function forgetQueued(sessionId: string): Promise<void> {
        stopTimer(sessionId);
        drafts.delete(sessionId);
        unreadable.delete(sessionId);
        unwritten.delete(sessionId);
        return deleteFiles(sessionId);
    }

    async function saveQueued(
        payload: ChatDraftSavePayload,
        assertAccess?: AccessCheck,
    ): Promise<ChatDraftSaveResponse> {
        const { sessionId, deviceId, saveId, text } = payload;
        const state = await deps.chatState(sessionId);
        if (state === "closed") return { status: "gone" };
        if (state === "unknown") throw new Error("The chat can't be read right now. Try again.");
        await assertAccess?.();

        const draft = drafts.get(sessionId);
        const base = unreadable.has(sessionId) ? null : payload.base;
        const device = deviceOf(draft, deviceId);
        if (draft && device.saveId === saveId) {
            if (unwritten.has(sessionId)) await write(draft);
            return { status: "saved", draft: toChatDraft(draft) };
        }
        if (base && base.draftId !== draft?.draftId) return { status: "gone" };
        if (draft && base?.revision !== draft.revision) {
            return { status: "stale", draft: toChatDraft(draft) };
        }

        const previous = draft ?? newDraft(sessionId, deviceId);
        const revision = previous.revision + 1;
        const tooLong = payload.tooLong ?? false;
        const editedAt = Math.max(0, now() - Math.max(0, payload.editedAgoMs));
        const next: StoredDraft = {
            ...previous,
            revision,
            text: tooLong ? "" : text,
            tooLong,
            emptiedAt: text === "" && !tooLong ? revision : previous.emptiedAt,
            editedAt: new Date(editedAt).toISOString(),
            editedBy: deviceId,
            left: payload.left ?? false,
            textRevision: revision,
            devices: withDevice(previous.devices, deviceId, { ...device, saveId, revision }),
        };
        await store(next);
        return { status: "saved", draft: toChatDraft(next) };
    }

    async function messageTakenQueued(sessionId: string, sent: SentMessage): Promise<void> {
        const { source, clientMessageId } = sent;
        const existing = drafts.get(sessionId);
        if (!source && !existing) return;
        // It was closed while the message was on its way.
        if (!existing && (await deps.chatState(sessionId)) === "closed") return;

        const draft = existing ?? newDraft(sessionId, source?.deviceId ?? "");
        const rest = existing ? restAfterSend(existing, sent) : "";
        // With a source the sender waits for this event, and none of its older saves may land.
        if (!source && rest === null) return;
        const revision = draft.revision + 1;
        const text = rest ?? draft.text;
        // A text that is too long to be here is still on its device.
        const isEmptied = rest !== null || (text === "" && !draft.tooLong);
        const next: StoredDraft = {
            ...draft,
            revision,
            text,
            tooLong: rest === null && draft.tooLong,
            emptiedAt: isEmptied ? revision : draft.emptiedAt,
            left: draft.left && text !== "",
            textRevision: rest === null ? draft.textRevision : revision,
        };
        if (source) {
            const device = deviceOf(draft, source.deviceId);
            next.devices = withDevice(draft.devices, source.deviceId, {
                ...device,
                messageId: clientMessageId ?? device.messageId,
            });
        }
        await store(next);
    }

    return {
        async init() {
            await mkdir(dir, { recursive: true });
            const files = await readdir(dir);
            const idsWith = (suffix: string) =>
                files
                    .filter((file) => file.endsWith(suffix))
                    .map((file) => file.slice(0, -suffix.length))
                    .filter((id) => PATH_SAFE_ID.test(id));
            for (const sessionId of idsWith(CORRUPT_SUFFIX)) unreadable.add(sessionId);
            for (const sessionId of idsWith(DRAFT_SUFFIX)) {
                // It is newer than what was set aside.
                unreadable.delete(sessionId);
                await load(sessionId);
            }
        },

        list: () => ({
            drafts: [...drafts.values()].map(toChatDraft),
            unreadable: [...unreadable],
        }),

        save: (payload, assertAccess) =>
            inQueue(payload.sessionId, () => saveQueued(payload, assertAccess)),

        leave: ({ sessionId, deviceId, draftId }, assertAccess) =>
            inQueue(sessionId, async () => {
                const draft = drafts.get(sessionId);
                if (draft?.draftId !== draftId || draft.editedBy !== deviceId || draft.left) return;
                await assertAccess?.();
                await store({ ...draft, left: true });
            }),

        messageTaken: (sessionId, sent) =>
            inQueue(sessionId, () => messageTakenQueued(sessionId, sent)),

        forget: (sessionId) => inQueue(sessionId, () => forgetQueued(sessionId)),

        async sweep(known) {
            if (!known) return 0;
            // Session ids have no dot, so this also finds what a crashed write left behind.
            const stored = (await readdir(dir)).map((file) => ({ file, id: file.split(".")[0] }));
            const gone = stored.filter(({ id }) => PATH_SAFE_ID.test(id) && !known.has(id));
            const ids = new Set(gone.map(({ id }) => id));
            for (const id of ids) {
                await inQueue(id, () => forgetQueued(id));
            }
            await Promise.all(gone.map(({ file }) => rm(join(dir, file), { force: true })));
            return ids.size;
        },

        async stop() {
            stopped = true;
            for (const sessionId of [...timers.keys()]) stopTimer(sessionId);
            // The apps were told of these changes already.
            for (const sessionId of unwritten) {
                void inQueue(sessionId, async () => {
                    const draft = drafts.get(sessionId);
                    if (draft && unwritten.has(sessionId)) await write(draft);
                }).catch((error: unknown) => {
                    console.error(`[chat-drafts] Failed to write ${sessionId}:`, error);
                });
            }
            await queue.drain();
        },
    };
}

export { createChatDraftService };
export type { ChatDraftService };
