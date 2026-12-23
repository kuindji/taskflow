import type {
    SdkApprovalDecision,
    SdkItemDeltaField,
    SdkPendingRequest,
    SecretRequestReply,
} from "@taskflow/shared";
import { createContext, useContext } from "react";

import { EMPTY_SUBMIT_STATE, type SubmitState } from "../lib/request-submit";

/** Stable callbacks for one open session; rows read these instead of taking props. */
export interface SessionActions {
    sessionKey: string;
    readOnly: boolean;
    loadDetail: (itemId: string, field: SdkItemDeltaField) => Promise<void>;
    respondApproval: (
        requestId: string,
        decision: SdkApprovalDecision,
        feedback?: string,
    ) => Promise<void>;
    respondInput: (requestId: string, answers: Record<string, string | string[]>) => Promise<void>;
    /** Rejects when the answer wasn't taken; the card says why. */
    answerSecret: (requestId: string, reply: SecretRequestReply) => Promise<void>;
    promoteQueuedPrompt: (promptId: string) => Promise<void>;
    removeQueuedPrompt: (promptId: string) => Promise<void>;
    /** Scrolls the feed to a pending-request row, `offsetY` px down into it. */
    scrollToRequest: (requestId: string, offsetY: number) => void;
}

export const SessionActionsContext = createContext<SessionActions | null>(null);

export function useSessionActions(): SessionActions {
    const value = useContext(SessionActionsContext);
    if (!value) throw new Error("useSessionActions() needs a session screen");
    return value;
}

export interface RequestSubmitValue {
    submit: SubmitState;
    pending: readonly SdkPendingRequest[];
}

export const RequestSubmitContext = createContext<RequestSubmitValue>({
    submit: EMPTY_SUBMIT_STATE,
    pending: [],
});

export function useRequestSubmit(): RequestSubmitValue {
    return useContext(RequestSubmitContext);
}
