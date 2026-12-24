import type {
    SdkPendingApprovalRequest,
    SdkPendingRequest,
    SdkSecretRequestItem,
} from "@taskflow/shared";
import { secretCardKey, SECRET_UNCONFIRMED_TEXT } from "./secret-requests";

/** Something the agent waits for the owner to answer. */
export type PanelRequest = SdkPendingRequest | SdkSecretRequestItem;

function byCreatedAt(a: PanelRequest, b: PanelRequest): number {
    return a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0;
}

export function panelRequestId(request: PanelRequest): string {
    return request.kind === "secret_request" ? request.id : request.requestId;
}

/** What the panel shows, oldest first. A plan's own card shows the approval that belongs to it. */
export function requestsForPanel(
    pending: readonly SdkPendingRequest[],
    openSecretRequests: readonly SdkSecretRequestItem[],
    planApprovals: Iterable<SdkPendingApprovalRequest>,
): PanelRequest[] {
    const onPlans = new Set(Array.from(planApprovals, (approval) => approval.requestId));
    return [
        ...pending.filter((request) => !onPlans.has(request.requestId)),
        ...openSecretRequests,
    ].sort(byCreatedAt);
}

/** Outlines on a 16px grid, drawn with a 1.4px line: a question mark, a terminal and a key. */
export const REQUEST_ICON_PATHS: Record<PanelRequest["kind"], string> = {
    user_input:
        "M1.7 8a6.3 6.3 0 1 0 12.6 0a6.3 6.3 0 1 0-12.6 0M6.2 6.2a1.9 1.9 0 1 1 2.7 1.7c-.6.3-.9.7-.9 1.3M8 11.4v.1",
    approval:
        "M3.8 3h8.4a2 2 0 0 1 2 2v6a2 2 0 0 1-2 2H3.8a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2zM4.6 6.2l2 1.8-2 1.8M8.4 10h2.8",
    secret_request: "M2.2 10.8a3 3 0 1 0 6 0a3 3 0 1 0-6 0M7.4 8.6l6-6M11 5l2 2",
};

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

export interface PanelEntry {
    request: PanelRequest;
    /** It came while the panel was there, so it moves in. */
    arrived: boolean;
    /** It is gone, and stays until it has moved out: open or collapsed, as it was. */
    leaving: { open: boolean } | null;
}

export interface PanelState {
    requests: readonly PanelRequest[];
    entries: readonly PanelEntry[];
    openId: string | null;
}

export const panelEntryId = (entry: PanelEntry) => panelRequestId(entry.request);

/** Changes when a request gets a fresh form. */
export const panelFormKey = (request: PanelRequest) =>
    request.kind === "secret_request" ? secretCardKey(request) : request.requestId;

export function initialPanelState(requests: readonly PanelRequest[]): PanelState {
    return {
        requests,
        entries: requests.map((request) => ({ request, arrived: false, leaving: null })),
        openId: nextOpenRequest({ ids: [], openId: null }, requests.map(panelRequestId)),
    };
}

export function withPanelRequests(
    state: PanelState,
    requests: readonly PanelRequest[],
): PanelState {
    const byId = new Map(requests.map((request) => [panelRequestId(request), request]));
    const kept = state.entries.map((entry): PanelEntry => {
        const id = panelEntryId(entry);
        const request = byId.get(id);
        byId.delete(id);
        if (request) return { ...entry, request, leaving: null };
        return { ...entry, leaving: entry.leaving ?? { open: state.openId === id } };
    });
    const added = Array.from(byId.values(), (request): PanelEntry => ({
        request,
        arrived: true,
        leaving: null,
    }));
    return {
        requests,
        // Stable, so requests of the same moment never change places.
        entries: [...kept, ...added].sort((a, b) => byCreatedAt(a.request, b.request)),
        openId: nextOpenRequest(
            { ids: state.requests.map(panelRequestId), openId: state.openId },
            requests.map(panelRequestId),
        ),
    };
}

/** Opens a request, if it is still there. */
export function withOpenRequest(state: PanelState, id: string): PanelState {
    const isThere = state.entries.some(
        (entry) => entry.leaving === null && panelEntryId(entry) === id,
    );
    return isThere ? { ...state, openId: id } : state;
}

/** Drops a request that has moved out. */
export function withoutPanelEntry(state: PanelState, id: string): PanelState {
    return {
        ...state,
        entries: state.entries.filter(
            (entry) => entry.leaving === null || panelEntryId(entry) !== id,
        ),
    };
}
