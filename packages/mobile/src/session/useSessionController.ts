import { useSdkSessionStore, type SdkTransport } from "@taskflow/session-ui/core";
import type { SdkApprovalDecision, SdkItemDeltaField, SecretRequestReply } from "@taskflow/shared";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { beginSubmit, endSubmit, pruneSubmit, type SubmitState } from "../lib/request-submit";
import type { SessionActions } from "./SessionContexts";
import { sessionUi, useSessionUi } from "./session-ui-store";

function errorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

/**
 * The actions of one open session: detail loads, request replies (with their submitting state) and
 * the last action error. Rows read the actions through context, so the object stays stable.
 */
export function useSessionController(
    sessionKey: string,
    sessionId: string,
    transport: SdkTransport,
    readOnly: boolean,
): {
    actions: SessionActions;
    submit: SubmitState;
    actionError: string | null;
    dismissActionError: () => void;
    registerScroll: (scroll: ((requestId: string, offsetY: number) => void) | null) => void;
} {
    const submit = useSessionUi(sessionKey, (ui) => ui.submit);
    const [actionError, setActionError] = useState<string | null>(null);
    const scrollRequestRef = useRef<((requestId: string, offsetY: number) => void) | null>(null);
    const registerScroll = useCallback(
        (scroll: ((requestId: string, offsetY: number) => void) | null) => {
            scrollRequestRef.current = scroll;
        },
        [],
    );
    const pending = useSdkSessionStore((state) => state.sessions[sessionKey]?.pendingRequests);

    // A request resolved by the backend (reply lost) disappears after resync.
    useEffect(() => {
        if (pending) sessionUi.updateSubmit(sessionKey, (state) => pruneSubmit(state, pending));
    }, [sessionKey, pending]);

    const loadDetail = useCallback(
        async (itemId: string, field: SdkItemDeltaField) => {
            setActionError(null);
            try {
                await useSdkSessionStore
                    .getState()
                    .loadItemDetail(sessionKey, transport, sessionId, itemId, field);
            } catch (error) {
                setActionError(errorMessage(error));
            }
        },
        [sessionKey, transport, sessionId],
    );

    const respond = useCallback(
        async (
            requestId: string,
            payload: {
                decision?: SdkApprovalDecision;
                feedback?: string;
                answers?: Record<string, string | string[]>;
            },
        ) => {
            setActionError(null);
            sessionUi.updateSubmit(sessionKey, (state) => beginSubmit(state, requestId));
            let failure: string | null = null;
            try {
                await useSdkSessionStore
                    .getState()
                    .respondRequest(transport, { sessionId, requestId, ...payload });
            } catch (error) {
                failure = errorMessage(error);
            } finally {
                sessionUi.updateSubmit(sessionKey, (state) => endSubmit(state, requestId, failure));
            }
        },
        [sessionKey, transport, sessionId],
    );

    const answerSecret = useCallback(
        (requestId: string, reply: SecretRequestReply) =>
            useSdkSessionStore
                .getState()
                .answerSecretRequest(transport, { sessionId, requestId, reply }),
        [transport, sessionId],
    );

    const promoteQueuedPrompt = useCallback(
        async (promptId: string) => {
            setActionError(null);
            try {
                await useSdkSessionStore
                    .getState()
                    .promoteQueuedPrompt(transport, sessionId, promptId);
            } catch (error) {
                setActionError(errorMessage(error));
            }
        },
        [transport, sessionId],
    );

    const removeQueuedPrompt = useCallback(
        async (promptId: string) => {
            setActionError(null);
            try {
                await useSdkSessionStore
                    .getState()
                    .removeQueuedPrompt(transport, sessionId, promptId);
            } catch (error) {
                setActionError(errorMessage(error));
            }
        },
        [transport, sessionId],
    );

    const actions = useMemo<SessionActions>(
        () => ({
            sessionKey,
            readOnly,
            loadDetail,
            respondApproval: (requestId, decision, feedback) =>
                respond(requestId, {
                    decision,
                    ...(feedback !== undefined ? { feedback } : {}),
                }),
            respondInput: (requestId, answers) => respond(requestId, { answers }),
            answerSecret,
            promoteQueuedPrompt,
            removeQueuedPrompt,
            scrollToRequest: (requestId, offsetY) => scrollRequestRef.current?.(requestId, offsetY),
        }),
        [
            sessionKey,
            readOnly,
            loadDetail,
            respond,
            answerSecret,
            promoteQueuedPrompt,
            removeQueuedPrompt,
        ],
    );

    return {
        actions,
        submit,
        actionError,
        dismissActionError: () => setActionError(null),
        registerScroll,
    };
}
