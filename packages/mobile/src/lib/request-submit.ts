import type { SdkPendingRequest } from "@taskflow/shared";

export interface SubmitState {
    submitting: string[];
    errors: Record<string, string>;
}

export const EMPTY_SUBMIT_STATE: SubmitState = { submitting: [], errors: {} };

export function beginSubmit(state: SubmitState, requestId: string): SubmitState {
    const { [requestId]: _cleared, ...errors } = state.errors;
    return {
        submitting: state.submitting.includes(requestId)
            ? state.submitting
            : [...state.submitting, requestId],
        errors,
    };
}

export function endSubmit(
    state: SubmitState,
    requestId: string,
    error: string | null,
): SubmitState {
    const errors = Object.fromEntries(
        Object.entries(state.errors).filter(([id]) => id !== requestId),
    );
    if (error !== null) errors[requestId] = error;
    return { submitting: state.submitting.filter((id) => id !== requestId), errors };
}

/** Still pending and not mid-submit. */
export function isActionable(
    state: SubmitState,
    requestId: string,
    pending: readonly SdkPendingRequest[],
): boolean {
    return (
        !state.submitting.includes(requestId) &&
        pending.some((request) => request.requestId === requestId)
    );
}

/** Drops state for requests that are no longer pending (resolved, reply lost). */
export function pruneSubmit(
    state: SubmitState,
    pending: readonly SdkPendingRequest[],
): SubmitState {
    const live = new Set(pending.map((request) => request.requestId));
    const submitting = state.submitting.filter((id) => live.has(id));
    const errorIds = Object.keys(state.errors);
    const errors = errorIds.every((id) => live.has(id))
        ? state.errors
        : Object.fromEntries(Object.entries(state.errors).filter(([id]) => live.has(id)));
    if (submitting.length === state.submitting.length && errors === state.errors) return state;
    return { submitting, errors };
}
