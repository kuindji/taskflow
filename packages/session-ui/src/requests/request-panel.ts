import type { SdkPendingRequest, SdkSecretRequestItem } from "@taskflow/shared";
import { SECRET_UNCONFIRMED_TEXT } from "./secret-requests";

/** Something the agent waits for the owner to answer. */
export type PanelRequest = SdkPendingRequest | SdkSecretRequestItem;

export function byCreatedAt(a: PanelRequest, b: PanelRequest): number {
    return a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0;
}

export function panelRequestId(request: PanelRequest): string {
    return request.kind === "secret_request" ? request.id : request.requestId;
}

/** A request's title, and the short text next to it while it is collapsed. */
export function panelRequestHeading(request: PanelRequest): { title: string; summary: string } {
    switch (request.kind) {
        case "user_input":
            return {
                title:
                    request.questions.length > 1
                        ? `Has ${request.questions.length} questions`
                        : "Has a question",
                summary: request.questions[0]?.question ?? "",
            };
        case "approval":
            return {
                title: request.title,
                summary: request.command ?? request.filePath ?? request.detail ?? "",
            };
        case "secret_request":
            return {
                title: request.label,
                summary: request.status === "pending" ? request.reason : SECRET_UNCONFIRMED_TEXT,
            };
    }
}

/**
 * Which request is open once `ids` are there. The open one stays; when it goes, the oldest one
 * opens. When the owner has collapsed them all, a new one opens nothing.
 */
export function nextOpenRequest(
    previous: { ids: readonly string[]; openId: string | null },
    ids: readonly string[],
): string | null {
    const { openId } = previous;
    if (openId !== null && ids.includes(openId)) return openId;
    if (openId === null && previous.ids.some((id) => ids.includes(id))) return null;
    return ids[0] ?? null;
}
