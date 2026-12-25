import { useMobileStore } from "@taskflow/mobile-core";
import { useSdkSessionStore, type SdkTransport } from "@taskflow/session-ui/core";
import type { SdkApprovalDecision, SdkItemDeltaField, SecretRequestReply } from "@taskflow/shared";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Alert } from "react-native";

import { SESSION_GONE } from "../lib/push-open";
import { beginSubmit, endSubmit, pruneSubmit, type SubmitState } from "../lib/request-submit";
import { findSessionContext } from "../lib/session-lookup";
import { navigationRef } from "../navigation/navigation-ref";
import { openAlert } from "../navigation/open-alert";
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
} {
    const submit = useSessionUi(sessionKey, (ui) => ui.submit);
    const [actionError, setActionError] = useState<string | null>(null);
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
            // Return and a tap can both send before a render.
            let isSending = false;
            sessionUi.updateSubmit(sessionKey, (state) => {
                isSending = state.submitting.includes(requestId);
                return isSending ? state : beginSubmit(state, requestId);
            });
            if (isSending) return;
            setActionError(null);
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

    const chatOpener = useCallback(
        (chatId: string) => {
            if (readOnly || !findSessionContext(useMobileStore.getState(), chatId)) return null;
            return () => {
                const target = { sessionId: chatId, requestId: null };
                // A subtask's chat is open, but the sidebar has no place for it.
                if (openAlert(navigationRef, target) === "missing") {
                    Alert.alert("Nothing to open", SESSION_GONE);
                }
            };
        },
        [readOnly],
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
            chatOpener,
        }),
        [
            sessionKey,
            readOnly,
            loadDetail,
            respond,
            answerSecret,
            promoteQueuedPrompt,
            removeQueuedPrompt,
            chatOpener,
        ],
    );

    return {
        actions,
        submit,
        actionError,
        dismissActionError: () => setActionError(null),
    };
}
