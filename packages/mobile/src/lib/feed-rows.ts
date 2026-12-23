import {
    isSdkSlashCommandPrompt,
    type SdkAssistantMessageItem,
    type SdkHtmlRender,
    type SdkImageAttachment,
    type SdkPendingApprovalRequest,
    type SdkPendingRequest,
    type SdkPendingUserInputRequest,
    type SdkSecretRequestItem,
    type SdkTurnItem,
    type SdkUserMessageItem,
} from "@taskflow/shared";
import {
    buildTimelineSegments,
    collectWorkGroupMedia,
    collectWorkGroupRenders,
    findIntermediateAssistantIds,
    matchPlanApprovalsToItems,
    messageMediaItems,
    secretAnswerRow,
    secretRequestOutcome,
    shouldShowMinimalWorkingIndicator,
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
    /** True for intermediate thought process / narration between work steps rather than the answer. */
    intermediate: boolean;
    /** The item's own array, as `UserRow.attachments`. */
    generatedImages: SdkAssistantMessageItem["generatedImages"];
};

type HtmlRenderRow = {
    kind: "html-render";
    id: string;
    itemId: string;
    render: SdkHtmlRender;
};

type ToolImagesRow = {
    kind: "tool-images";
    id: string;
    outputImages: WorkGroupMedia["outputImages"];
};

type WorkRow = {
    kind: "work";
    id: string;
    itemIds: string[];
    preview: string;
    count: number;
    counts: ReturnType<typeof summarizeWorkGroup>["counts"];
};

type QueuedRow = {
    kind: "queued";
    id: string;
    promptId: string | null;
    text: string;
    attachments?: SdkImageAttachment[];
    pending: boolean;
    held: boolean;
    uncertain: boolean;
    canSendNow: boolean;
    readOnly: boolean;
};

export type FeedRow =
    | UserRow
    | AssistantRow
    | WorkRow
    | { kind: "working"; id: string }
    | ToolImagesRow
    | HtmlRenderRow
    | { kind: "plan"; id: string; itemId: string; approval: SdkPendingApprovalRequest | null }
    | { kind: "error"; id: string; message: string }
    | { kind: "approval"; id: string; request: SdkPendingApprovalRequest }
    | { kind: "question"; id: string; request: SdkPendingUserInputRequest }
    | { kind: "secret"; id: string; request: SdkSecretRequestItem }
    | { kind: "secret-row"; id: string; label: string; text: string }
    | QueuedRow;

function byCreatedAt(
    a: SdkPendingRequest | SdkSecretRequestItem,
    b: SdkPendingRequest | SdkSecretRequestItem,
): number {
    return a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0;
}

/** Store state → the rows the chat feed draws, in order. Row ids are stable across renders. */
export function buildFeedRows(
    state: SdkSessionState,
    sessionWorking: boolean,
    options: { htmlRenderSupported: boolean; hideWorkDetails?: boolean; readOnly?: boolean },
): FeedRow[] {
    const hideWorkDetails = options.hideWorkDetails === true;
    const readOnly = options.readOnly === true;
    const { itemOrder, itemsById, pendingRequests } = state;
    const intermediateAssistantIds = findIntermediateAssistantIds(
        itemOrder,
        itemsById,
        sessionWorking ? state.snapshotMeta.activeTurnId : null,
    );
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
            if (!hideWorkDetails) {
                const summary = summarizeWorkGroup(segment.itemIds, itemsById);
                const running =
                    summary.active ||
                    (segment.isTrailing && sessionWorking && !segment.hasFollowingAssistant);
                // Finished reasoning on its own leaves nothing to show.
                if (summary.stepIds.length > 0 || running) {
                    rows.push({
                        kind: "work",
                        id: segment.groupKey,
                        itemIds: summary.stepIds,
                        preview: summary.preview || "Thinking…",
                        count: summary.stepIds.length,
                        counts: summary.counts,
                    });
                }
            } else {
                const { outputImages } = collectWorkGroupMedia(segment.itemIds, itemsById);
                if (outputImages.length > 0) {
                    rows.push({
                        kind: "tool-images",
                        id: `tool-images:${segment.groupKey}`,
                        outputImages,
                    });
                }
            }
            if (options.htmlRenderSupported) {
                for (const { itemId, render } of collectWorkGroupRenders(
                    segment.itemIds,
                    itemsById,
                )) {
                    rows.push({
                        kind: "html-render",
                        id: `html-render:${itemId}`,
                        itemId,
                        render,
                    });
                }
            }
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
                    intermediate: intermediateAssistantIds.has(item.id),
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
            // The id is prefixed, because a card has the plain one until its request is settled.
            case "secret_request": {
                const text = secretRequestOutcome(item, readOnly);
                if (text !== null) {
                    rows.push({
                        kind: "secret-row",
                        id: `secret-row:${item.id}`,
                        label: item.label,
                        text,
                    });
                }
                break;
            }
            case "secret_answer": {
                const { label, outcome } = secretAnswerRow(item);
                rows.push({
                    kind: "secret-row",
                    id: `secret-row:${item.id}`,
                    label,
                    text: outcome,
                });
                break;
            }
            default:
                break;
        }
    }

    const openSecretRequests = readOnly ? [] : state.openSecretRequests;
    for (const request of [...pendingRequests, ...openSecretRequests].sort(byCreatedAt)) {
        if (request.kind === "secret_request") {
            rows.push({ kind: "secret", id: request.id, request });
            continue;
        }
        if (linkedRequestIds.has(request.requestId)) continue;
        rows.push(
            request.kind === "approval"
                ? { kind: "approval", id: request.requestId, request }
                : { kind: "question", id: request.requestId, request },
        );
    }
    if (
        hideWorkDetails &&
        shouldShowMinimalWorkingIndicator(
            itemOrder,
            itemsById,
            sessionWorking,
            pendingRequests.length,
        )
    ) {
        rows.push({ kind: "working", id: "minimal-working" });
    }

    const queuedPrompts = state.queuedPrompts;
    const optimisticQueued = state.optimisticQueuedPrompts;
    const queueHeld = state.queueHeld;
    const activeSteering = state.snapshotMeta.activeSteering === true;
    const serverClientIds = new Set<string>();
    for (const prompt of queuedPrompts) {
        if (prompt.clientMessageId) serverClientIds.add(prompt.clientMessageId);
        const canSendNow =
            !readOnly &&
            ((!sessionWorking && queueHeld) ||
                (sessionWorking &&
                    activeSteering &&
                    pendingRequests.length === 0 &&
                    !queueHeld &&
                    !isSdkSlashCommandPrompt(prompt.text)));
        rows.push({
            kind: "queued",
            id: `queued:${prompt.id}`,
            promptId: prompt.id,
            text: prompt.text,
            attachments: prompt.attachments,
            pending: false,
            held: queueHeld,
            uncertain: prompt.deliveryState === "uncertain",
            canSendNow,
            readOnly,
        });
    }
    for (const opt of optimisticQueued) {
        if (serverClientIds.has(opt.clientMessageId)) continue;
        rows.push({
            kind: "queued",
            id: `queued-opt:${opt.clientMessageId}`,
            promptId: null,
            text: opt.text,
            pending: true,
            held: queueHeld,
            uncertain: false,
            canSendNow: false,
            readOnly,
        });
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
        a.intermediate === b.intermediate &&
        a.generatedImages === b.generatedImages
    );
}

function sameHtmlRender(a: SdkHtmlRender, b: SdkHtmlRender): boolean {
    if (a === b) return true;
    if (a.renderId !== b.renderId || a.title !== b.title || a.height !== b.height) return false;
    if (a.heights === b.heights) return true;
    if (!a.heights || !b.heights || a.heights.length !== b.heights.length) return false;
    for (let i = 0; i < a.heights.length; i++) {
        const left = a.heights[i];
        const right = b.heights[i];
        if (!left || !right || left[0] !== right[0] || left[1] !== right[1]) return false;
    }
    return true;
}

/** `HtmlRenderRow`'s memo comparison: equal rows draw the same live page. */
export function sameHtmlRenderRow(a: HtmlRenderRow, b: HtmlRenderRow): boolean {
    return a.id === b.id && a.itemId === b.itemId && sameHtmlRender(a.render, b.render);
}

/** `WorkGroup`'s memo comparison: equal rows draw the same preview, step list, and category chips. */
export function sameWorkRow(a: WorkRow, b: WorkRow): boolean {
    return (
        a.id === b.id &&
        a.preview === b.preview &&
        a.count === b.count &&
        a.counts.reads === b.counts.reads &&
        a.counts.edits === b.counts.edits &&
        a.counts.commands === b.counts.commands &&
        a.counts.searches === b.counts.searches &&
        a.counts.tools === b.counts.tools &&
        a.counts.todos === b.counts.todos &&
        a.itemIds.length === b.itemIds.length &&
        a.itemIds.every((id, index) => id === b.itemIds[index])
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
