import type { QuestionDraft, SecretDraft } from "@taskflow/session-ui/core";

import { NO_STOP, type ComposerStopState } from "./composer-state";
import { EMPTY_SUBMIT_STATE, type SubmitState } from "./request-submit";

/** What the owner typed into a key request's card. Only in memory, never in storage. */
export interface SecretCardState {
    draft: SecretDraft;
    /** The answer is on its way; the card shows its fields empty meanwhile. */
    sending: boolean;
    error: string | null;
}

export const EMPTY_SECRET_CARD: SecretCardState = { draft: {}, sending: false, error: null };

/**
 * Screen state that must outlive a recycled row or a tab switch that unmounts the session view:
 * question answers, typed keys, denial reasons, open work groups, the in-flight send and request replies, the
 * composer error and the Interrupt / Force stop progress of the running turn.
 */
export interface SessionUiState {
    drafts: Record<string, Record<string, QuestionDraft>>;
    /** By `secretCardKey`. */
    secrets: Record<string, SecretCardState>;
    denyReasons: Record<string, string>;
    workOpen: Record<string, boolean>;
    /** A prompt send is in flight, so a remounted composer keeps Send disabled. */
    sending: boolean;
    /** The last composer error (a failed send, interrupt or setting), shown under the field. */
    composerError: string | null;
    /** The open list of earlier messages, newest first; null while it is closed. */
    recall: string[] | null;
    /** Approval and answer replies in flight, and their errors. */
    submit: SubmitState;
    stop: ComposerStopState;
    /** The latest live subscribe has finished syncing; the stop control waits for it. */
    synced: boolean;
}

export const EMPTY_SESSION_UI: SessionUiState = {
    drafts: {},
    secrets: {},
    denyReasons: {},
    workOpen: {},
    sending: false,
    composerError: null,
    recall: null,
    submit: EMPTY_SUBMIT_STATE,
    stop: NO_STOP,
    synced: false,
};

export function setQuestionDrafts(
    state: SessionUiState,
    requestId: string,
    drafts: Record<string, QuestionDraft>,
): SessionUiState {
    return { ...state, drafts: { ...state.drafts, [requestId]: drafts } };
}

function setSecret(state: SessionUiState, cardKey: string, card: SecretCardState): SessionUiState {
    return { ...state, secrets: { ...state.secrets, [cardKey]: card } };
}

export function typeSecret(
    state: SessionUiState,
    cardKey: string,
    inputKey: string,
    value: string,
): SessionUiState {
    const card = state.secrets[cardKey] ?? EMPTY_SECRET_CARD;
    if (card.sending) return state;
    return setSecret(state, cardKey, { ...card, draft: { ...card.draft, [inputKey]: value } });
}

/** The same object when an answer is already on its way. */
export function beginSecret(state: SessionUiState, cardKey: string): SessionUiState {
    const card = state.secrets[cardKey] ?? EMPTY_SECRET_CARD;
    return card.sending
        ? state
        : setSecret(state, cardKey, { ...card, sending: true, error: null });
}

/** Drops the typed text once the answer was taken; a failure gives it back with the reason. */
export function endSecret(
    state: SessionUiState,
    cardKey: string,
    error: string | null,
): SessionUiState {
    const card = state.secrets[cardKey];
    // The request was settled or the chat closed meanwhile: nothing may come back.
    if (!card) return state;
    if (error !== null) return setSecret(state, cardKey, { ...card, sending: false, error });
    const { [cardKey]: _taken, ...secrets } = state.secrets;
    return { ...state, secrets };
}

/** Drops what was typed for requests that are no longer open; same object if none. */
export function pruneSecrets(state: SessionUiState, openKeys: readonly string[]): SessionUiState {
    const kept = Object.entries(state.secrets).filter(([key]) => openKeys.includes(key));
    return kept.length === Object.keys(state.secrets).length
        ? state
        : { ...state, secrets: Object.fromEntries(kept) };
}

export function setDenyReason(
    state: SessionUiState,
    requestId: string,
    reason: string,
): SessionUiState {
    return { ...state, denyReasons: { ...state.denyReasons, [requestId]: reason } };
}

export function setWorkOpen(state: SessionUiState, groupId: string, open: boolean): SessionUiState {
    return { ...state, workOpen: { ...state.workOpen, [groupId]: open } };
}

export function setSending(state: SessionUiState, sending: boolean): SessionUiState {
    return state.sending === sending ? state : { ...state, sending };
}

export function setComposerError(state: SessionUiState, error: string | null): SessionUiState {
    return state.composerError === error ? state : { ...state, composerError: error };
}

export function setRecall(state: SessionUiState, recall: string[] | null): SessionUiState {
    return state.recall === recall ? state : { ...state, recall };
}

export function setSubmit(state: SessionUiState, submit: SubmitState): SessionUiState {
    return state.submit === submit ? state : { ...state, submit };
}

export function setStop(state: SessionUiState, stop: ComposerStopState): SessionUiState {
    return state.stop === stop ? state : { ...state, stop };
}

export function setSynced(state: SessionUiState, synced: boolean): SessionUiState {
    return state.synced === synced ? state : { ...state, synced };
}

/** Drops the answers and reasons of requests that are no longer pending; same object if none. */
export function pruneRequestState(
    state: SessionUiState,
    pendingIds: readonly string[],
): SessionUiState {
    const keep = new Set(pendingIds);
    const stale = (record: Record<string, unknown>) =>
        Object.keys(record).some((k) => !keep.has(k));
    if (!stale(state.drafts) && !stale(state.denyReasons)) return state;
    const only = <T>(record: Record<string, T>) =>
        Object.fromEntries(Object.entries(record).filter(([key]) => keep.has(key)));
    return { ...state, drafts: only(state.drafts), denyReasons: only(state.denyReasons) };
}
