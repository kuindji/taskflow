import {
    MSG,
    RequestRefusedError,
    type ChatDraft,
    type ChatDraftBase,
    type ChatDraftLeavePayload,
    type ChatDraftListResponse,
    type ChatDraftSavePayload,
    type ChatDraftSaveResponse,
} from "@taskflow/shared";
import type { SdkTransport } from "../types";
import {
    NEW_DRAFT_RECORD,
    isTooLong,
    isUnsaved,
    mergeRemoteDraft,
    settleSentDraft,
    type DraftSyncRecord,
} from "./draft-merge";
import {
    makeClientId,
    makeSdkSessionKey,
    parseSdkSessionKey,
    setDraftSourceProvider,
    textAfterArrival,
    useSdkSessionStore,
    type SdkSessionStoreState,
    type SdkSubmittedDraft,
} from "./sdk-session-store";

/** A pause in typing this long saves the text. */
const PAUSE_MS = 800;
/** Typing without a pause is saved this often. */
const MAX_WAIT_MS = 3000;
/** After a request that failed although the connection is there. */
const RETRY_MS = 10_000;

export interface DraftSync {
    /** The connection is ready: loads the drafts, settles lost answers, sends what is unsaved. */
    connected(backendId: string, transport: SdkTransport): Promise<void>;
    disconnected(backendId: string): void;
    /** `CHAT_DRAFT_CHANGED` from that backend. */
    changed(backendId: string, draft: ChatDraft): void;
    /** The owner left the chat. */
    left(sessionKey: string): void;
    stop(): void;
}

interface DraftSyncDeps {
    deviceId: string;
    /** A message whose answer was lost or an error has arrived: its images go, as in `useArrivedDraft`. */
    onArrived(sessionKey: string, sent: SdkSubmittedDraft): void;
    now?: () => number;
    schedule?: (run: () => void, ms: number) => () => void;
}

/** One connection to a backend. */
interface Machine {
    backendId: string;
    transport: SdkTransport;
    /** Whether it keeps drafts: known once it answered the first list, or refused it. */
    support: "unknown" | "yes" | "no";
    cancelRetry: (() => void) | null;
}

interface RemoteDraft {
    draft: ChatDraft;
    source: "event" | "answer";
}

type PendingSave = NonNullable<DraftSyncRecord["pending"]>;

/** What goes on with one chat's draft. */
interface Chat {
    key: string;
    cancelPause: (() => void) | null;
    /** The first edit that no save has yet. */
    firstEditAt: number | null;
    /** The save whose answer is awaited on this connection. */
    openSave: PendingSave | null;
    /** The open save also tells that the owner left. */
    isLeftInSave: boolean;
    /** The newest draft that came while the text had to stay as it was. */
    waiting: RemoteDraft | null;
    /** Tell the backend that the owner left, with the next save or on its own. */
    left: boolean;
    /** The send has just ended; the app may still take the sent text out. */
    cancelSendEnd: (() => void) | null;
    /** Taken by the backend; the draft that shows it hasn't come yet. */
    taken: SdkSubmittedDraft | null;
    /** No save before a list that was asked for after this many others. */
    listAfter: number | null;
    /** The backend didn't take a save on this base: no other one until an edit or a new base. */
    heldBase: { base: ChatDraftBase | null } | null;
}

function scheduleTimeout(run: () => void, ms: number): () => void {
    const timer = setTimeout(run, ms);
    return () => clearTimeout(timer);
}

function baseOf({ draftId, revision }: DraftSyncRecord): ChatDraftBase | null {
    return draftId === null ? null : { draftId, revision };
}

function isSameBase(a: ChatDraftBase | null, b: ChatDraftBase | null): boolean {
    return a?.draftId === b?.draftId && a?.revision === b?.revision;
}

/** Unlike `isUnsaved`: false for a long text once the backend knows that it is too long. */
function needsSave(text: string, record: DraftSyncRecord): boolean {
    return isTooLong(text) ? !isTooLong(record.confirmedText) : isUnsaved(text, record);
}

function newerOf(known: RemoteDraft | null, next: RemoteDraft): RemoteDraft {
    if (known?.draft.draftId !== next.draft.draftId) return next;
    const isOlder = next.draft.revision < known.draft.revision;
    const isRepeated = next.draft.revision === known.draft.revision && next.source === "event";
    return isOlder || isRepeated ? known : next;
}

/**
 * Keeps each chat's unsent text and the backend's copy the same. Remote drafts wait while a save or
 * a send is open, and a new save starts only once both are settled.
 */
export function createDraftSync(deps: DraftSyncDeps): DraftSync {
    const { deviceId, onArrived, now = Date.now, schedule = scheduleTimeout } = deps;
    const store = useSdkSessionStore.getState;
    const machines = new Map<string, Machine>();
    const chats = new Map<string, Chat>();
    let listCount = 0;
    /** The engine itself changes the store. */
    let isApplying = false;

    function chatOf(key: string): Chat {
        let chat = chats.get(key);
        if (!chat) {
            chat = {
                key,
                cancelPause: null,
                firstEditAt: null,
                openSave: null,
                isLeftInSave: false,
                waiting: null,
                left: false,
                cancelSendEnd: null,
                taken: null,
                listAfter: null,
                heldBase: null,
            };
            chats.set(key, chat);
        }
        return chat;
    }

    function drop(chat: Chat): void {
        chat.cancelPause?.();
        chat.cancelSendEnd?.();
        chats.delete(chat.key);
    }

    const machineOf = (key: string) => machines.get(parseSdkSessionKey(key).backendId);
    const isOf = (backendId: string) => (key: string) =>
        parseSdkSessionKey(key).backendId === backendId;

    function read(key: string) {
        const { draftsBySession, draftSyncBySession, submittedBySession } = store();
        return {
            text: draftsBySession[key] ?? "",
            record: draftSyncBySession[key] ?? NEW_DRAFT_RECORD,
            submitted: submittedBySession[key],
        };
    }

    function apply(change: () => void): void {
        isApplying = true;
        try {
            change();
        } finally {
            isApplying = false;
        }
    }

    function setRecord(key: string, record: DraftSyncRecord): void {
        apply(() => store().setDraftSync(key, record));
    }

    function setDraft(key: string, text: string, record: DraftSyncRecord): void {
        const isUnsent = needsSave(text, record);
        const editedAt = isUnsent ? (record.editedAt ?? now()) : null;
        // An open save may still be sent again, with its time.
        const next = { ...record, editedAt: record.pending ? record.editedAt : editedAt };
        apply(() => {
            if (text === read(key).text) store().setDraftSync(key, next);
            else store().applyRemoteDraft(key, text, next);
        });
    }

    /** While true, the text stays as it is and nothing is saved. */
    function isBusy({ key, openSave, cancelSendEnd }: Chat): boolean {
        return openSave !== null || cancelSendEnd !== null || isSendOpen(key);
    }

    function isSendOpen(key: string): boolean {
        return read(key).submitted?.answer === "open";
    }

    function hasTaken(draft: ChatDraft, sent: SdkSubmittedDraft): boolean {
        return draft.devices[deviceId]?.messageId === sent.clientMessageId;
    }

    /** Brings the backend's draft into this device's text. */
    function merge(chat: Chat, { draft, source }: RemoteDraft): void {
        const { key, taken } = chat;
        const { text, record, submitted } = read(key);
        const sent = taken ?? submitted;
        if (!sent || !hasTaken(draft, sent)) {
            const merged = mergeRemoteDraft(text, record, draft, deviceId, source);
            setDraft(key, merged.text, merged.record);
            return;
        }
        let rest = text;
        if (!taken) {
            onArrived(key, sent);
            rest = textAfterArrival(text, sent);
        }
        chat.taken = null;
        chat.listAfter = null;
        const settled = settleSentDraft(rest, draft);
        setDraft(key, settled.text, { ...settled.record, editedAt: record.editedAt });
        if (!taken) apply(() => store().endSubmit(key, sent.clientMessageId, "taken"));
    }

    /** Does what is due for the chat, unless something open has to end first. */
    function advance(chat: Chat): void {
        const { key, waiting } = chat;
        if (isBusy(chat)) return;
        // A text that lost words meanwhile couldn't be compared with the message any more.
        const { submitted } = read(key);
        const isUnsure = submitted?.answer === "unknown" && chat.listAfter !== null;
        const sent = chat.taken ?? (isUnsure ? submitted : null);
        if (waiting && (!sent || hasTaken(waiting.draft, sent))) {
            chat.waiting = null;
            merge(chat, waiting);
        }
        const machine = machineOf(key);
        if (machine?.support !== "yes" || chat.cancelPause) return;
        if (chat.taken || chat.listAfter !== null) return;
        const { text, record } = read(key);
        // Its answer was lost: the next list tells whether it arrived.
        if (record.pending) return;
        if (needsSave(text, record)) {
            if (chat.heldBase && isSameBase(chat.heldBase.base, baseOf(record))) return;
            save(chat, machine, { saveId: makeClientId("save"), text, base: baseOf(record) });
        } else if (chat.left) {
            chat.left = false;
            if (text === "" || record.draftId === null) return;
            const { sessionId } = parseSdkSessionKey(key);
            const leave: ChatDraftLeavePayload = { sessionId, deviceId, draftId: record.draftId };
            // If it is lost, the chat is listed a minute after the last edit.
            void machine.transport.sendRequest(MSG.CHAT_DRAFT_LEAVE, leave).catch(() => {});
        }
    }

    function save(chat: Chat, { transport }: Machine, pending: PendingSave): void {
        const { key } = chat;
        const { text, record } = read(key);
        const tooLong = isTooLong(pending.text);
        // A repeated save may have an older text: the newer one would take the leaving back.
        const left = chat.left && pending.text === text;
        const payload: ChatDraftSavePayload = {
            sessionId: parseSdkSessionKey(key).sessionId,
            deviceId,
            saveId: pending.saveId,
            base: pending.base,
            text: tooLong ? "" : pending.text,
            editedAgoMs: record.editedAt === null ? 0 : Math.max(0, now() - record.editedAt),
            ...(tooLong && { tooLong }),
            ...(left && { left }),
        };
        chat.left &&= !left;
        chat.isLeftInSave = left;
        chat.firstEditAt = null;
        chat.heldBase = null;
        chat.openSave = pending;
        setRecord(key, { ...record, pending });
        const ended = (then: () => void) => {
            // Evicted, or the connection is another one by now.
            if (chats.get(key) !== chat || chat.openSave !== pending) return;
            chat.openSave = null;
            then();
        };
        transport.sendRequest<ChatDraftSaveResponse>(MSG.CHAT_DRAFT_SAVE, payload).then(
            (response) => ended(() => saveAnswered(chat, pending, response)),
            (error: unknown) => ended(() => saveFailed(chat, pending, error)),
        );
    }

    /** The backend may not have the open save, so it may not know either that the owner left. */
    function keepLeft(chat: Chat): void {
        if (chat.isLeftInSave && chat.firstEditAt === null) chat.left = true;
    }

    function saveAnswered(chat: Chat, pending: PendingSave, response: ChatDraftSaveResponse): void {
        const { key } = chat;
        if (response.status === "gone") {
            chat.waiting = null;
            chat.left = false;
            forgetText(key);
            return;
        }
        if (response.status === "stale") {
            keepLeft(chat);
            notTaken(chat, pending);
        }
        chat.waiting = newerOf(chat.waiting, { draft: response.draft, source: "answer" });
        advance(chat);
    }

    function saveFailed(chat: Chat, pending: PendingSave, error: unknown): void {
        const isSaved = chat.waiting?.draft.devices[deviceId]?.saveId === pending.saveId;
        keepLeft(chat);
        if (!(error instanceof RequestRefusedError)) retryLater(machineOf(chat.key));
        else if (!isSaved) notTaken(chat, pending);
        advance(chat);
    }

    function notTaken(chat: Chat, { base }: PendingSave): void {
        chat.heldBase = { base };
        setRecord(chat.key, { ...read(chat.key).record, pending: null });
    }

    /** The chat was closed. */
    function forgetText(key: string): void {
        apply(() => {
            store().applyRemoteDraft(key, "", NEW_DRAFT_RECORD);
            store().setUnsentSince(key, null);
        });
    }

    /** No save before a list from now on has answered. */
    function askForList(chat: Chat): void {
        const machine = machineOf(chat.key);
        if (machine?.support === "no") {
            chat.taken = null;
            return;
        }
        chat.listAfter = listCount;
        if (machine) void loadList(machine);
    }

    /** A list tells what became of the requests that failed. */
    function retryLater(machine: Machine | undefined): void {
        if (!machine || machines.get(machine.backendId) !== machine) return;
        machine.cancelRetry ??= schedule(() => void loadList(machine), RETRY_MS);
    }

    async function loadList(machine: Machine): Promise<void> {
        const { backendId, transport } = machine;
        listCount += 1;
        const number = listCount;
        machine.cancelRetry?.();
        machine.cancelRetry = null;
        let response: ChatDraftListResponse;
        try {
            response = await transport.sendRequest<ChatDraftListResponse>(MSG.CHAT_DRAFT_LIST, {});
        } catch (error) {
            if (machine.support === "unknown" && error instanceof RequestRefusedError) {
                machine.support = "no";
            } else {
                retryLater(machine);
            }
            return;
        }
        if (machines.get(backendId) !== machine) return;
        machine.support = "yes";
        applyList(backendId, number, response);
    }

    function applyList(
        backendId: string,
        number: number,
        { drafts, unreadable }: ChatDraftListResponse,
    ): void {
        const byKey = new Map(
            drafts.map((draft) => [makeSdkSessionKey(backendId, draft.sessionId), draft]),
        );
        const unreadableKeys = new Set(unreadable.map((id) => makeSdkSessionKey(backendId, id)));
        const { draftsBySession, draftSyncBySession, unsentSinceBySession } = store();
        const keys = new Set([
            ...byKey.keys(),
            ...[draftsBySession, draftSyncBySession, unsentSinceBySession]
                .flatMap((record) => Object.keys(record))
                .filter(isOf(backendId)),
        ]);
        for (const key of keys) {
            const draft = byKey.get(key);
            showListed(key, draft);
            const chat = chatOf(key);
            chat.heldBase = null;
            if (chat.listAfter !== null && number > chat.listAfter) {
                chat.listAfter = null;
                if (chat.taken && !(draft && hasTaken(draft, chat.taken))) chat.taken = null;
            }
            // Written before drafts were synced, so the owner left it long ago.
            if (!(key in draftSyncBySession) && key in draftsBySession) chat.left = true;
            if (draft) applyListed(chat, draft);
            else applyMissing(chat, unreadableKeys.has(key));
        }
    }

    function showListed(key: string, draft: ChatDraft | undefined): void {
        store().setUnsentSince(key, draft?.listed ? draft.editedAt : null);
    }

    function applyListed(chat: Chat, draft: ChatDraft): void {
        const { record, submitted } = read(chat.key);
        const sent = chat.taken ?? submitted;
        const isPendingKnown =
            draft.devices[deviceId]?.saveId === record.pending?.saveId ||
            (sent !== undefined && hasTaken(draft, sent));
        if (!isPendingKnown && repeatSave(chat)) return;
        chat.waiting = newerOf(chat.waiting, { draft, source: "answer" });
        advance(chat);
    }

    function applyMissing(chat: Chat, isUnreadable: boolean): void {
        const { key } = chat;
        if (isBusy(chat)) return;
        const { text, record } = read(key);
        if (isUnreadable) setDraft(key, text, { ...NEW_DRAFT_RECORD, editedAt: record.editedAt });
        else if (repeatSave(chat)) return;
        else if (record.draftId !== null && !isUnsaved(text, record)) forgetText(key);
        advance(chat);
    }

    /** Sends a save again whose answer was lost: it may still be on its way. */
    function repeatSave(chat: Chat): boolean {
        const machine = machineOf(chat.key);
        const { pending } = read(chat.key).record;
        if (!machine || !pending || isBusy(chat) || chat.taken) return false;
        save(chat, machine, pending);
        return true;
    }

    /** A pause in typing, or the owner left. */
    function pauseEnded(chat: Chat): void {
        chat.cancelPause?.();
        chat.cancelPause = null;
        advance(chat);
    }

    function edited(key: string, isByOwner: boolean): void {
        const chat = chatOf(key);
        const time = now();
        setRecord(key, { ...read(key).record, editedAt: time });
        if (isByOwner) chat.left = false;
        chat.heldBase = null;
        chat.firstEditAt ??= time;
        chat.cancelPause?.();
        const wait = Math.min(PAUSE_MS, Math.max(0, chat.firstEditAt + MAX_WAIT_MS - time));
        chat.cancelPause = schedule(() => pauseEnded(chat), wait);
    }

    /** The app takes the sent text out, or adds the files that waited: the owner didn't type. */
    function isSendSettling(
        key: string,
        { draftsBySession }: SdkSessionStoreState,
        before: SdkSessionStoreState,
    ): boolean {
        // Still in the same moment as the end of the send.
        if (chats.get(key)?.cancelSendEnd) return true;
        const sent = before.submittedBySession[key];
        if (sent?.answer !== "open") return false;
        const textBefore = before.draftsBySession[key] ?? "";
        return (draftsBySession[key] ?? "") === textAfterArrival(textBefore, sent);
    }

    function sendStarted(key: string): void {
        const chat = chatOf(key);
        chat.cancelPause?.();
        chat.cancelPause = null;
        chat.cancelSendEnd?.();
        chat.cancelSendEnd = null;
        const { record } = read(key);
        if (!chat.taken) {
            setRecord(key, record);
            return;
        }
        // The message before this one took what the backend has. If this one fails, its text must
        // not lose a beginning that is the same.
        chat.taken = null;
        chat.listAfter = listCount;
        const pending = record.pending && { ...record.pending, text: "" };
        setRecord(key, { ...record, confirmedText: "", pending });
    }

    function sendEnded(key: string, taken: SdkSubmittedDraft | null): void {
        const chat = chatOf(key);
        chat.taken = taken;
        chat.cancelSendEnd?.();
        chat.cancelSendEnd = schedule(() => {
            chat.cancelSendEnd = null;
            const { submitted, record } = read(key);
            const isSettled = chat.waiting !== null && taken && hasTaken(chat.waiting.draft, taken);
            const isUnsure =
                taken !== null || submitted?.answer === "unknown" || chat.listAfter !== null;
            const isPendingLost = record.pending !== null && !chat.openSave;
            if (!isSettled && (isUnsure || isPendingLost)) askForList(chat);
            advance(chat);
        }, 0);
    }

    function follow(state: SdkSessionStoreState, before: SdkSessionStoreState): void {
        if (isApplying) return;
        const evicted = new Set<string>();
        if (state.draftSyncBySession !== before.draftSyncBySession) {
            for (const key of Object.keys(before.draftSyncBySession)) {
                if (key in state.draftSyncBySession) continue;
                evicted.add(key);
                const chat = chats.get(key);
                if (chat) drop(chat);
            }
        }
        const sends = state.submittedBySession;
        const sendsBefore = before.submittedBySession;
        if (sends !== sendsBefore) {
            for (const key of new Set([...Object.keys(sendsBefore), ...Object.keys(sends)])) {
                const send = sends[key];
                const sendBefore = sendsBefore[key];
                if (send === sendBefore || evicted.has(key)) continue;
                const wasOpen = sendBefore?.answer === "open";
                if (!send) sendEnded(key, sendBefore);
                else if (send.answer === "open" && !wasOpen) sendStarted(key);
                else if (send.answer !== "open" && wasOpen) sendEnded(key, null);
            }
        }
        const revisions = state.draftRevisionsBySession;
        if (revisions !== before.draftRevisionsBySession) {
            for (const key of Object.keys(revisions)) {
                if (revisions[key] === before.draftRevisionsBySession[key]) continue;
                edited(key, !isSendSettling(key, state, before));
            }
        }
    }

    function disconnected(backendId: string): void {
        machines.get(backendId)?.cancelRetry?.();
        machines.delete(backendId);
        for (const chat of chats.values()) {
            if (!chat.openSave || !isOf(backendId)(chat.key)) continue;
            chat.openSave = null;
            keepLeft(chat);
        }
    }

    const unsubscribe = useSdkSessionStore.subscribe(follow);
    setDraftSourceProvider((key) => {
        if (machineOf(key)?.support === "no") return null;
        const { record } = read(key);
        return { deviceId, base: baseOf(record), saveId: record.pending?.saveId ?? null };
    });

    return {
        async connected(backendId, transport) {
            disconnected(backendId);
            const machine: Machine = {
                backendId,
                transport,
                support: "unknown",
                cancelRetry: null,
            };
            machines.set(backendId, machine);
            await loadList(machine);
        },
        disconnected,
        changed(backendId, draft) {
            const key = makeSdkSessionKey(backendId, draft.sessionId);
            showListed(key, draft);
            const chat = chatOf(key);
            chat.waiting = newerOf(chat.waiting, { draft, source: "event" });
            advance(chat);
        },
        left(key) {
            const existing = chats.get(key);
            if (!existing) {
                const state = useSdkSessionStore.getState();
                const hasText = (state.draftsBySession[key] ?? "").length > 0;
                const hasSync = key in state.draftSyncBySession;
                const hasOpenSend = state.submittedBySession[key]?.answer === "open";
                if (!hasText && !hasSync && !hasOpenSend) return;
            }
            const chat = existing ?? chatOf(key);
            chat.left = true;
            chat.heldBase = null;
            pauseEnded(chat);
        },
        stop() {
            unsubscribe();
            setDraftSourceProvider(null);
            for (const backendId of [...machines.keys()]) disconnected(backendId);
            for (const chat of [...chats.values()]) drop(chat);
        },
    };
}
