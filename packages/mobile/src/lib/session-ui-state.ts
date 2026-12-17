import type { QuestionDraft } from "@taskflow/session-ui/core";

import { NO_STOP, type ComposerStopState } from "./composer-state";
import { EMPTY_SUBMIT_STATE, type SubmitState } from "./request-submit";

/**
 * Screen state that must outlive a recycled row or a tab switch that unmounts the session view:
 * question answers, denial reasons, open work groups, the in-flight send and request replies, the
 * composer error and the Interrupt / Force stop progress of the running turn.
 */
export interface SessionUiState {
    drafts: Record<string, Record<string, QuestionDraft>>;
    denyReasons: Record<string, string>;
    workOpen: Record<string, boolean>;
    /** A prompt send is in flight, so a remounted composer keeps Send disabled. */
    sending: boolean;
    /** The last composer error (a failed send, interrupt or setting), shown under the field. */
    composerError: string | null;
    /** Approval and answer replies in flight, and their errors. */
    submit: SubmitState;
    stop: ComposerStopState;
    /** The latest live subscribe has finished syncing; the stop control waits for it. */
    synced: boolean;
}

export const EMPTY_SESSION_UI: SessionUiState = {
    drafts: {},
    denyReasons: {},
    workOpen: {},
    sending: false,
    composerError: null,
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
