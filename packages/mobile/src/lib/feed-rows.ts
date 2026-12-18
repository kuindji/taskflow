import type {
    SdkAssistantMessageItem,
    SdkPendingApprovalRequest,
    SdkPendingRequest,
    SdkPendingUserInputRequest,
    SdkTurnItem,
    SdkUserMessageItem,
} from "@taskflow/shared";
import {
    buildTimelineSegments,
    collectWorkGroupMedia,
    matchPlanApprovalsToItems,
    messageMediaItems,
    summarizeWorkGroup,
    type MediaItem,
    type PlanItemRef,
    type SdkSessionState,
    type WorkGroupMedia,
} from "@taskflow/session-ui/core";

type UserRow = {
    kind: "user";
    id: string;
    text: string;
    truncated: boolean;
    /** The item's own array, so an unchanged message keeps it and compares cheaply. */
    attachments: SdkUserMessageItem["attachments"];
};

type AssistantRow = {
    kind: "assistant";
    id: string;
    text: string;
    streaming: boolean;
    truncated: boolean;
    /** The item's own array, as `UserRow.attachments`. */
    generatedImages: SdkAssistantMessageItem["generatedImages"];
};

export type FeedRow =
    | UserRow
    | AssistantRow
    | {
          kind: "work";
          id: string;
          itemIds: string[];
          preview: string;
          count: number;
      }
    | { kind: "plan"; id: string; itemId: string; approval: SdkPendingApprovalRequest | null }
    | { kind: "error"; id: string; message: string }
    | { kind: "approval"; id: string; request: SdkPendingApprovalRequest }
    | { kind: "question"; id: string; request: SdkPendingUserInputRequest };

function byCreatedAt(a: SdkPendingRequest, b: SdkPendingRequest): number {
    return a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0;
}

/** Store state → the rows the chat feed draws, in order. Row ids are stable across renders. */
export function buildFeedRows(state: SdkSessionState, sessionWorking: boolean): FeedRow[] {
    const { itemOrder, itemsById, pendingRequests } = state;
    const segments = buildTimelineSegments(
        itemOrder,
        itemOrder.map((id) => itemsById[id]?.kind),
    );
    const planItems = itemOrder.flatMap((id): PlanItemRef[] => {
        const item = itemsById[id];
        return item?.kind === "proposed_plan"
            ? [{ id: item.id, turnId: item.turnId, status: item.status }]
            : [];
    });
    const planApprovals = matchPlanApprovalsToItems(planItems, pendingRequests);
    const linkedRequestIds = new Set<string>();
    for (const approval of planApprovals.values()) linkedRequestIds.add(approval.requestId);

    const rows: FeedRow[] = [];
    for (const segment of segments) {
        if (segment.type === "work_group") {
            const summary = summarizeWorkGroup(segment.itemIds, itemsById);
            const running =
                summary.active ||
                (segment.isTrailing && sessionWorking && !segment.hasFollowingAssistant);
            // Finished reasoning on its own leaves nothing to show.
            if (summary.stepIds.length === 0 && !running) continue;
            rows.push({
                kind: "work",
                id: segment.groupKey,
                itemIds: summary.stepIds,
                preview: summary.preview || "Thinking…",
                count: summary.stepIds.length,
            });
            continue;
        }
        const item = itemsById[segment.itemId];
        if (!item) continue;
        switch (item.kind) {
            case "user_message":
                rows.push({
                    kind: "user",
                    id: item.id,
                    text: item.text,
                    truncated: item.textTruncated === true,
                    attachments: item.attachments,
                });
                break;
            case "assistant_message":
                rows.push({
                    kind: "assistant",
                    id: item.id,
                    text: item.text,
                    streaming: item.streaming,
                    truncated: item.textTruncated === true,
                    generatedImages: item.generatedImages,
                });
                break;
            case "proposed_plan":
                rows.push({
                    kind: "plan",
                    id: item.id,
                    itemId: item.id,
                    approval: planApprovals.get(item.id) ?? null,
                });
                break;
            case "error":
                rows.push({ kind: "error", id: item.id, message: item.message });
                break;
            default:
                break;
        }
    }

    for (const request of [...pendingRequests].sort(byCreatedAt)) {
        if (linkedRequestIds.has(request.requestId)) continue;
        rows.push(
            request.kind === "approval"
                ? { kind: "approval", id: request.requestId, request }
                : { kind: "question", id: request.requestId, request },
        );
    }
    return rows;
}

/** The row that shows a pending request: its own row, or the plan row a plan approval is linked to. */
export function rowIndexForRequest(rows: readonly FeedRow[], requestId: string): number {
    return rows.findIndex(
        (row) =>
            row.id === requestId || (row.kind === "plan" && row.approval?.requestId === requestId),
    );
}

/** `UserTurn`'s memo comparison: equal rows draw the same message. */
export function sameUserRow(a: UserRow, b: UserRow): boolean {
    return (
        a.id === b.id &&
        a.text === b.text &&
        a.truncated === b.truncated &&
        a.attachments === b.attachments
    );
}

/** `AssistantText`'s memo comparison: equal rows draw the same answer. */
export function sameAssistantRow(a: AssistantRow, b: AssistantRow): boolean {
    return (
        a.id === b.id &&
        a.text === b.text &&
        a.streaming === b.streaming &&
        a.truncated === b.truncated &&
        a.generatedImages === b.generatedImages
    );
}

/**
 * A work group's media as a string, for a store selector: equal media gives an equal string, so
 * an unrelated item update doesn't re-render the group.
 */
export function workGroupMediaKey(
    itemIds: readonly string[],
    itemsById: Readonly<Record<string, SdkTurnItem | undefined>>,
): string {
    return JSON.stringify(collectWorkGroupMedia(itemIds, itemsById));
}

/**
 * The media behind `workGroupMediaKey`, with the group's gallery (viewed images, then tool
 * output) and the viewed images paired into rows for the two-column grid.
 */
export function parseWorkGroupMedia(key: string): WorkGroupMedia & {
    gallery: MediaItem[];
    viewedRows: WorkGroupMedia["viewed"][];
} {
    const media = JSON.parse(key) as WorkGroupMedia;
    const gallery = messageMediaItems({
        viewedPaths: media.viewed.filter((entry) => !entry.pending).map((entry) => entry.path),
        outputImages: media.outputImages,
    });
    const viewedRows: WorkGroupMedia["viewed"][] = [];
    for (let i = 0; i < media.viewed.length; i += 2) viewedRows.push(media.viewed.slice(i, i + 2));
    return { ...media, gallery, viewedRows };
}
