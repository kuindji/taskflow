import { CHAT_DRAFT_MAX_LENGTH, type ChatDraft, type ChatDraftBase } from "@taskflow/shared";

// One unsent text that is written on two devices: what each of them keeps.

/** What this device knows of the backend's draft. */
export interface DraftSyncRecord {
    /** Null: no draft of this chat was seen yet. */
    draftId: string | null;
    revision: number;
    /** The last text of this device that the backend has. */
    confirmedText: string;
    /** Sent, and not answered yet. */
    pending: { saveId: string; text: string; base: ChatDraftBase | null } | null;
    /** Epoch ms of the last local edit that isn't confirmed. */
    editedAt: number | null;
}

interface MergedDraft {
    text: string;
    record: DraftSyncRecord;
}

export const NEW_DRAFT_RECORD: DraftSyncRecord = {
    draftId: null,
    revision: 0,
    confirmedText: "",
    pending: null,
    editedAt: null,
};

export function isTooLong(text: string): boolean {
    return text.length > CHAT_DRAFT_MAX_LENGTH;
}

/** Whether the backend lacks this device's text. */
export function isUnsaved(text: string, record: DraftSyncRecord): boolean {
    return text !== record.confirmedText || isTooLong(text);
}

/** Between this device's text and the other one's, when both wrote something else. */
const SEPARATOR = "\n\n";

/** The own text goes first, so the cursor stays where it is. */
function join(own: string, other: string): string {
    if (own.startsWith(other)) return own;
    if (other.startsWith(own)) return other;
    return own + SEPARATOR + other;
}

function recordOf(remote: ChatDraft): DraftSyncRecord {
    return {
        ...NEW_DRAFT_RECORD,
        draftId: remote.draftId,
        revision: remote.revision,
        confirmedText: remote.text,
    };
}

/** The record for a text that stays here although the backend has another one. */
function recordOfKept(text: string, remote: ChatDraft, editedAt: number | null): DraftSyncRecord {
    const record = { ...recordOf(remote), editedAt };
    // The backend knows that the text is too long. Two devices that both have such a text would
    // otherwise answer each other's saves forever.
    return remote.tooLong && isTooLong(text) ? { ...record, confirmedText: text } : record;
}

/**
 * Applies the backend's draft to this device's text. `event`: may be older than what is known here;
 * `answer`: from a list or a save's answer, so it is what the backend has.
 */
export function mergeRemoteDraft(
    text: string,
    known: DraftSyncRecord,
    remote: ChatDraft,
    deviceId: string,
    source: "event" | "answer",
): MergedDraft {
    let record = known;
    const mine = remote.devices[deviceId];
    if (record.pending && mine?.saveId === record.pending.saveId) {
        record = {
            ...record,
            draftId: remote.draftId,
            revision: mine.revision,
            confirmedText: record.pending.text,
            pending: null,
        };
    }
    const adopt = (): MergedDraft => ({ text: remote.text, record: recordOf(remote) });
    const keep = (kept: string): MergedDraft => ({
        text: kept,
        record: recordOfKept(kept, remote, record.editedAt),
    });

    // Closed since: what is here belongs to the chat before that.
    if (record.draftId !== null && record.draftId !== remote.draftId) return adopt();
    // The backend lost a write. This device's text is the newer one.
    if (remote.revision < record.revision && source === "answer") return keep(text);
    if (remote.revision <= record.revision) return { text, record };
    if (!isUnsaved(text, record)) return adopt();
    // Another device's message took nothing out of the draft: only this device changed the text.
    const isSameText = !remote.tooLong && remote.text === record.confirmedText;
    if (isSameText && remote.emptiedAt <= record.revision) return keep(text);

    // The backend never had a text that is too long, so no other device can have sent or cleared it.
    const confirmed = isTooLong(record.confirmedText) ? "" : record.confirmedText;
    if (remote.emptiedAt > record.revision && confirmed !== "" && text.startsWith(confirmed)) {
        const added = text.slice(confirmed.length);
        // Another device sent the first part of what both had.
        const isRest = remote.text !== "" && confirmed.endsWith(remote.text);
        return keep(isRest ? remote.text + added : join(added.trimStart(), remote.text));
    }
    // `join` put it below this device's text, and the other device has gone on with it since.
    const joined = SEPARATOR + confirmed;
    const isJoined = confirmed !== "" && text.endsWith(joined);
    const own = isJoined ? text.slice(0, -joined.length) : text;
    return keep(join(own, remote.text));
}

/** The text and the draft once this device's own send was taken; the app took the sent text out. */
export function settleSentDraft(text: string, remote: ChatDraft): MergedDraft {
    const kept = join(text, remote.text);
    return { text: kept, record: recordOfKept(kept, remote, null) };
}

/** Where the caret goes when the input's text changes without the owner typing. */
export function caretAfterMerge(before: string, after: string, caret: number): number {
    const isAtEnd = caret === before.length && !after.startsWith(before + SEPARATOR);
    if (!isAtEnd && after.startsWith(before.slice(0, caret))) return caret;
    return Math.max(0, after.length - (before.length - caret));
}
