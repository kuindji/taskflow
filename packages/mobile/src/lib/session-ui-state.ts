import type { QuestionDraft } from "@taskflow/session-ui/core";

/**
 * Row state that must outlive the virtualized list recycling a row: question answers, the denial
 * reason typed into an approval card, and which work groups the owner opened or closed.
 */
export interface SessionUiState {
    drafts: Record<string, Record<string, QuestionDraft>>;
    denyReasons: Record<string, string>;
    workOpen: Record<string, boolean>;
    /** A prompt send is in flight, so a remounted composer keeps Send disabled. */
    sending: boolean;
    /** The last composer error (a failed send, interrupt or setting), shown under the field. */
    composerError: string | null;
}

export const EMPTY_SESSION_UI: SessionUiState = {
    drafts: {},
    denyReasons: {},
    workOpen: {},
    sending: false,
    composerError: null,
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
