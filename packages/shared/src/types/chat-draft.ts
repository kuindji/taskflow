/** A longer text stays on the device that wrote it. */
export const CHAT_DRAFT_MAX_LENGTH = 100_000;

/** What the backend last took from one device. */
export interface ChatDraftDevice {
    saveId: string | null;
    /** The revision `saveId` made. */
    revision: number;
    /** `clientMessageId` of its last message that was accepted or queued. */
    messageId: string | null;
}

/** The unsent text of one chat, as the backend keeps it. */
export interface ChatDraft {
    sessionId: string;
    /** New when a chat gets a draft again after it was closed. */
    draftId: string;
    revision: number;
    /** Empty after a send, after the owner cleared it, and when `tooLong`. */
    text: string;
    /** The text is only on the device that wrote it. */
    tooLong: boolean;
    /** The revision that last emptied the text by a send or by clearing; 0: never. */
    emptiedAt: number;
    /** ISO */
    editedAt: string;
    /** Device id of the last edit. */
    editedBy: string;
    /** Shown in Attention. */
    listed: boolean;
    devices: Record<string, ChatDraftDevice>;
}

export interface ChatDraftBase {
    draftId: string;
    revision: number;
}

export interface ChatDraftSavePayload {
    sessionId: string;
    deviceId: string;
    saveId: string;
    /** Null: this device knows no draft of the chat. */
    base: ChatDraftBase | null;
    text: string;
    tooLong?: true;
    /** How long ago the edit was made; the clocks of two devices differ. */
    editedAgoMs: number;
    left?: true;
}

/** `stale`: not based on the current draft. `gone`: the chat is closed, or was since `base`. */
export type ChatDraftSaveResponse =
    { status: "saved" | "stale"; draft: ChatDraft } | { status: "gone" };

export interface ChatDraftLeavePayload {
    sessionId: string;
    deviceId: string;
    draftId: string;
}

export interface ChatDraftListResponse {
    drafts: ChatDraft[];
    /** Open chats whose stored draft couldn't be read: an app keeps its text and saves it again. */
    unreadable: string[];
}

/** The draft a prompt was sent from. */
export interface ChatDraftSource {
    deviceId: string;
    base: ChatDraftBase | null;
    /** A save that was still on its way. */
    saveId: string | null;
}
