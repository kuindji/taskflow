import type { QuestionDraft } from "@taskflow/session-ui/core";
import { create } from "zustand";

import type { ComposerStopState } from "../lib/composer-state";
import type { SubmitState } from "../lib/request-submit";
import {
    beginSecret,
    EMPTY_SECRET_CARD,
    EMPTY_SESSION_UI,
    endSecret,
    pruneRequestState,
    pruneSecrets,
    setDenyReason,
    setComposerError,
    setQuestionDrafts,
    setRecall,
    setSending,
    setStop,
    setSubmit,
    setSynced,
    setWorkOpen,
    typeSecret,
    type SecretCardState,
    type SessionUiState,
} from "../lib/session-ui-state";

interface SessionUiStore {
    byKey: Record<string, SessionUiState>;
}

const useStore = create<SessionUiStore>(() => ({ byKey: {} }));

function update(sessionKey: string, change: (state: SessionUiState) => SessionUiState): void {
    useStore.setState((store) => {
        const current = store.byKey[sessionKey] ?? EMPTY_SESSION_UI;
        const next = change(current);
        return next === current ? store : { byKey: { ...store.byKey, [sessionKey]: next } };
    });
}

/** Reads one slice of a session's row state; select values that keep their identity. */
export function useSessionUi<T>(sessionKey: string, select: (ui: SessionUiState) => T): T {
    return useStore((store) => select(store.byKey[sessionKey] ?? EMPTY_SESSION_UI));
}

/** Writes row state outside React renders (event handlers and effects). */
export const sessionUi = {
    /** Forgets every session's state, e.g. when the machine is switched. */
    clearAll(): void {
        useStore.setState({ byKey: {} });
    },
    /** Forgets one session's state: a closed chat that is restored has the same id. */
    clear(sessionKey: string): void {
        useStore.setState(({ byKey: { [sessionKey]: _, ...byKey } }) => ({ byKey }));
    },
    updateDrafts(
        sessionKey: string,
        requestId: string,
        change: (drafts: Record<string, QuestionDraft>) => Record<string, QuestionDraft>,
    ): void {
        update(sessionKey, (ui) =>
            setQuestionDrafts(ui, requestId, change(ui.drafts[requestId] ?? {})),
        );
    },
    /** The live value, so a submit never works on the text of an older render. */
    getSecret(sessionKey: string, cardKey: string): SecretCardState {
        return useStore.getState().byKey[sessionKey]?.secrets[cardKey] ?? EMPTY_SECRET_CARD;
    },
    typeSecret(sessionKey: string, cardKey: string, inputKey: string, value: string): void {
        update(sessionKey, (ui) => typeSecret(ui, cardKey, inputKey, value));
    },
    beginSecret(sessionKey: string, cardKey: string): void {
        update(sessionKey, (ui) => beginSecret(ui, cardKey));
    },
    endSecret(sessionKey: string, cardKey: string, error: string | null): void {
        update(sessionKey, (ui) => endSecret(ui, cardKey, error));
    },
    setDenyReason(sessionKey: string, requestId: string, reason: string): void {
        update(sessionKey, (ui) => setDenyReason(ui, requestId, reason));
    },
    setComposerError(sessionKey: string, error: string | null): void {
        update(sessionKey, (ui) => setComposerError(ui, error));
    },
    /** Opens the list of earlier messages, or closes it with null. */
    setRecall(sessionKey: string, messages: string[] | null): void {
        update(sessionKey, (ui) => setRecall(ui, messages));
    },
    updateSubmit(sessionKey: string, change: (submit: SubmitState) => SubmitState): void {
        update(sessionKey, (ui) => setSubmit(ui, change(ui.submit)));
    },
    /** The live stop state, for handlers that must not trust a stale render. */
    getStop(sessionKey: string): ComposerStopState {
        return (useStore.getState().byKey[sessionKey] ?? EMPTY_SESSION_UI).stop;
    },
    updateStop(sessionKey: string, change: (stop: ComposerStopState) => ComposerStopState): void {
        update(sessionKey, (ui) => setStop(ui, change(ui.stop)));
    },
    /** The live value, for effects that must not trust a render from before a resubscribe. */
    isSynced(sessionKey: string): boolean {
        return (useStore.getState().byKey[sessionKey] ?? EMPTY_SESSION_UI).synced;
    },
    setSynced(sessionKey: string, synced: boolean): void {
        update(sessionKey, (ui) => setSynced(ui, synced));
    },
    /** The live value, so a second press from the same render can't send twice. */
    isSending(sessionKey: string): boolean {
        return (useStore.getState().byKey[sessionKey] ?? EMPTY_SESSION_UI).sending;
    },
    setSending(sessionKey: string, sending: boolean): void {
        update(sessionKey, (ui) => setSending(ui, sending));
    },
    setWorkOpen(sessionKey: string, groupId: string, open: boolean): void {
        update(sessionKey, (ui) => setWorkOpen(ui, groupId, open));
    },
    prune(sessionKey: string, pendingIds: readonly string[]): void {
        update(sessionKey, (ui) => pruneRequestState(ui, pendingIds));
    },
    /** The sessions that have something typed into a key request's card. */
    keysWithSecrets(): string[] {
        return Object.entries(useStore.getState().byKey).flatMap(([key, ui]) =>
            Object.keys(ui.secrets).length > 0 ? [key] : [],
        );
    },
    pruneSecrets(sessionKey: string, openKeys: readonly string[]): void {
        update(sessionKey, (ui) => pruneSecrets(ui, openKeys));
    },
};
