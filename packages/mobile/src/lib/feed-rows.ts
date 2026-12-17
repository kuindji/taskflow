import type {
    SdkPendingApprovalRequest,
    SdkPendingRequest,
    SdkPendingUserInputRequest,
} from "@taskflow/shared";
import {
    buildTimelineSegments,
    describeWorkItemPreview,
    isItemActive,
    matchPlanApprovalsToItems,
    type PlanItemRef,
    type SdkSessionState,
} from "@taskflow/session-ui/core";

export type FeedRow =
    | { kind: "user"; id: string; text: string; truncated: boolean }
    | { kind: "assistant"; id: string; text: string; streaming: boolean; truncated: boolean }
    | {
          kind: "work";
          id: string;
          itemIds: string[];
          preview: string;
          count: number;
          autoExpanded: boolean;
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
            const lastItem = itemsById[segment.itemIds[segment.itemIds.length - 1] ?? ""];
            const anyActive = segment.itemIds.some((id) => isItemActive(itemsById[id]));
            const running =
                anyActive ||
                (segment.isTrailing && sessionWorking && !segment.hasFollowingAssistant);
            rows.push({
                kind: "work",
                id: segment.groupKey,
                itemIds: segment.itemIds,
                preview: describeWorkItemPreview(lastItem),
                count: segment.itemIds.length,
                autoExpanded: running && !segment.hasFollowingAssistant,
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
                });
                break;
            case "assistant_message":
                rows.push({
                    kind: "assistant",
                    id: item.id,
                    text: item.text,
                    streaming: item.streaming,
                    truncated: item.textTruncated === true,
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
