import type {
    SdkPendingApprovalRequest,
    SdkPendingRequest,
    SdkProposedPlanItem,
    SdkTurnItem,
} from "@taskflow/shared";

export interface PlanItemRef {
    id: string;
    turnId: string;
    status: SdkProposedPlanItem["status"];
}

export function serializePlanItemRefs(
    itemOrder: readonly string[],
    itemsById: Record<string, SdkTurnItem>,
): string {
    const parts: string[] = [];
    for (const id of itemOrder) {
        const item = itemsById[id];
        if (item?.kind === "proposed_plan") {
            parts.push(`${item.id}\u0000${item.turnId}\u0000${item.status}`);
        }
    }
    return parts.join("\u0001");
}

export function deserializePlanItemRefs(serialized: string): PlanItemRef[] {
    if (!serialized) return [];
    const refs: PlanItemRef[] = [];
    for (const entry of serialized.split("\u0001")) {
        const [id, turnId, status] = entry.split("\u0000");
        if (
            id &&
            turnId &&
            (status === "proposed" || status === "approved" || status === "rejected")
        ) {
            refs.push({ id, turnId, status });
        }
    }
    return refs;
}

function isPlanCardSupportedApproval(req: SdkPendingRequest): req is SdkPendingApprovalRequest {
    if (req.kind !== "approval" || req.requestKind !== "plan") {
        return false;
    }
    return req.options.every((opt) => opt === "allow_once" || opt === "deny");
}

export function matchPlanApprovalsToItems(
    planItems: readonly PlanItemRef[],
    pendingRequests: readonly SdkPendingRequest[],
): Map<string, SdkPendingApprovalRequest> {
    const planApprovals = pendingRequests.filter(isPlanCardSupportedApproval);
    const result = new Map<string, SdkPendingApprovalRequest>();
    if (planApprovals.length === 0) return result;

    const proposedById = new Map<string, PlanItemRef>();
    for (const item of planItems) {
        if (item.status === "proposed") {
            proposedById.set(item.id, item);
        }
    }
    if (proposedById.size === 0) return result;

    for (const approval of planApprovals) {
        if (!approval.planItemId) continue;
        const matchedItem = proposedById.get(approval.planItemId);
        if (matchedItem && !result.has(matchedItem.id)) {
            result.set(matchedItem.id, approval);
        }
    }
    return result;
}
