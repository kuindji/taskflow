import {
    FORCE_STOP_AFTER_MS,
    canSendPrompt,
    type AttachmentDraft,
} from "@taskflow/session-ui/core";

/** The stop control only; Send is a separate button. */
export type ComposerMode = "none" | "interrupt" | "interrupting" | "force-stop" | "stopping";

export interface ComposerStopState {
    interruptedTurnKey: string | null;
    interruptedAt: number | null;
    forceSentTurnKey: string | null;
}

export const NO_STOP: ComposerStopState = {
    interruptedTurnKey: null,
    interruptedAt: null,
    forceSentTurnKey: null,
};

/** Stop state only counts for the turn it was made for: a new turn key reads as "interrupt" again. */
export function composerMode(
    turnKey: string | null,
    stop: ComposerStopState,
    now: number,
): ComposerMode {
    if (turnKey === null) return "none";
    if (stop.forceSentTurnKey === turnKey) return "stopping";
    if (stop.interruptedTurnKey !== turnKey || stop.interruptedAt === null) return "interrupt";
    return now - stop.interruptedAt >= FORCE_STOP_AFTER_MS ? "force-stop" : "interrupting";
}

/** Send is enabled with text or images, every image uploaded, and nothing in flight. */
export function canSendComposer(input: {
    text: string;
    drafts: AttachmentDraft[];
    preparing: boolean;
    sending: boolean;
    closed: boolean;
}): boolean {
    return (
        !input.sending &&
        !input.closed &&
        !input.preparing &&
        canSendPrompt(input.text, input.drafts)
    );
}

/**
 * Sends the trimmed text with the ready drafts' attachment ids, then reports them sent. Returns
 * false, sending nothing, when a draft isn't ready or there is nothing to send; a failed send
 * rejects.
 */
export async function sendComposer(deps: {
    text: string;
    readyIds(): string[] | null;
    sendPrompt(text: string, attachmentIds: string[]): Promise<void>;
    onSent(attachmentIds: string[]): void;
}): Promise<boolean> {
    const text = deps.text.trim();
    const ids = deps.readyIds();
    if (ids === null) return false;
    if (text === "" && ids.length === 0) return false;
    await deps.sendPrompt(text, ids);
    deps.onSent(ids);
    return true;
}
