import type { SdkTurnItemBase } from "./sdk";

export interface SecretRequestField {
    name: string;
    label: string;
    placeholder?: string;
    /** `false` shows the text while it is typed, e.g. for an email address. */
    secret?: boolean;
    optional?: boolean;
}

/** What an agent asks for. Never contains a value. */
export interface SecretRequestDetails {
    label: string;
    reason: string;
    /** The http(s) page where the owner gets the value. */
    url?: string;
    placeholder?: string;
    /** Several values in one card; absent for a single one. */
    fields?: SecretRequestField[];
}

export type SecretRequestStatus = "pending" | "saved" | "declined" | "cancelled";

/**
 * How far an answer got. `sending`: handed over, no sign of the agent yet.
 * `unconfirmed`: it may not have reached the agent.
 */
export type SecretAnswerDelivery = "sending" | "queued" | "sent" | "unconfirmed";

export interface SdkSecretRequestItem extends SdkTurnItemBase, SecretRequestDetails {
    kind: "secret_request";
    status: SecretRequestStatus;
    /** Only when saved or declined. */
    delivery?: SecretAnswerDelivery;
    /** Paths by key, only when saved. */
    files?: Record<string, string>;
}

/** Stands in the chat for the message that carries a late answer. Doesn't say that it arrived. */
export interface SdkSecretAnswerItem extends SdkTurnItemBase {
    kind: "secret_answer";
    requestId: string;
    label: string;
    answer: "saved" | "declined";
}

/**
 * `values` is keyed by field name; a request without fields uses the key "value".
 * The last two are for an unconfirmed answer.
 */
export type SecretRequestReply =
    | { type: "save"; values: Record<string, string> }
    | { type: "decline" }
    | { type: "resend" }
    | { type: "dismiss" };

export interface SdkSessionAnswerSecretPayload {
    sessionId: string;
    requestId: string;
    reply: SecretRequestReply;
}
