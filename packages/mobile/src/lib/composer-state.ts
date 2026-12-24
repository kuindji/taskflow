import {
    FORCE_STOP_AFTER_MS,
    canSendPrompt,
    type AttachmentDraft,
} from "@taskflow/session-ui/core";

import type { SessionDrafts } from "../session/attachment-drafts-registry";
import type { prepareComposerImage } from "./composer-images";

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
 * Sends the trimmed text with the ready drafts' attachment ids, then reports them sent. The ids
 * stay submitted (a dispose meanwhile doesn't discard them) until the send settles. Returns false,
 * sending nothing, when a draft isn't ready or there is nothing to send; a failed send rejects.
 */
export async function sendComposer(deps: {
    text: string;
    readyIds(): string[] | null;
    submit(attachmentIds: string[]): () => void;
    sendPrompt(text: string, attachmentIds: string[]): Promise<void>;
    onSent(attachmentIds: string[]): void;
}): Promise<boolean> {
    const text = deps.text.trim();
    const ids = deps.readyIds();
    if (ids === null) return false;
    if (text === "" && ids.length === 0) return false;
    const release = deps.submit(ids);
    try {
        await deps.sendPrompt(text, ids);
        deps.onSent(ids);
    } finally {
        release();
    }
    return true;
}

/**
 * What a draft keeps once `sent` went out, for text typed meanwhile: locking the input would close
 * the keyboard. Null when the draft no longer starts with what was sent.
 */
export function draftTypedSince(draft: string, sent: string): string | null {
    return sent !== "" && draft.startsWith(sent) ? draft.slice(sent.length).trimStart() : null;
}

export function errorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

/**
 * Opens the picker and adds each prepared pick as a draft. The session counts as preparing from
 * before the picker opens until the last pick is added, so Send can't go out without them; a press
 * while a batch runs does nothing. Returns the failures, one per pick, or null when nothing ran
 * (a batch was running, or the picker was cancelled).
 */
export async function attachPhotos<A extends { uri: string; fileName?: string | null }>(deps: {
    attaching: { current: boolean };
    session: Pick<SessionDrafts, "beginPreparing" | "addFile">;
    launch(): Promise<{ canceled: true } | { canceled: false; assets: A[] }>;
    prepare(asset: A): ReturnType<typeof prepareComposerImage>;
    discard(uri: string): void;
}): Promise<string[] | null> {
    if (deps.attaching.current) return null;
    deps.attaching.current = true;
    const done = deps.session.beginPreparing();
    const messages: string[] = [];
    try {
        const result = await deps.launch();
        if (result.canceled) return null;
        for (const asset of result.assets) {
            const prepared = await deps.prepare(asset);
            if ("error" in prepared) {
                for (const uri of [...prepared.temporaries, asset.uri]) deps.discard(uri);
                messages.push(`${asset.fileName || "Image"}: ${prepared.error}`);
                continue;
            }
            const { uri, name, mimeType, sizeBytes, temporaries } = prepared;
            // The original pick goes with the draft when a render replaced it.
            const extra = uri === asset.uri ? temporaries : [...temporaries, asset.uri];
            const added = deps.session.addFile({ uri, name, mimeType, sizeBytes }, extra);
            if ("error" in added) messages.push(`${name}: ${added.error}`);
        }
    } catch (failure) {
        messages.push(errorMessage(failure));
    } finally {
        done();
        deps.attaching.current = false;
    }
    return messages;
}
