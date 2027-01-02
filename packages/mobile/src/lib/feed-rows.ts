import {
    isSdkSlashCommandPrompt,
    type SdkAssistantMessageItem,
    type SdkHtmlRender,
    type SdkImageAttachment,
    type SdkMessageSender,
    type SdkPendingApprovalRequest,
    type SdkTurnItem,
    type SdkUserMessageItem,
} from "@taskflow/shared";
import {
    buildTimelineSegments,
    collectWorkGroupMedia,
    collectWorkGroupRenders,
    findFoldedNoteIds,
    matchPlanApprovalsToItems,
    messageMediaItems,
    requestsForPanel,
    secretAnswerRow,
    secretRequestOutcome,
    shouldShowMinimalWorkingIndicator,
    summarizeWorkGroup,
    workGroupCountLabels,
    type MediaItem,
    type PanelRequest,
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
    /** The agent that wrote it; undefined for the owner's own. */
    sender: SdkMessageSender | undefined;
    /** Undefined when the message started its turn. */
    steer: SdkUserMessageItem["steer"];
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
    /** Its steps, and the notes the agent wrote between them. */
    itemIds: string[];
    /** What the group does now while it runs, what it did once it is done. */
    label: string;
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
    /** As `UserRow.sender`. */
    sender: SdkMessageSender | undefined;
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
    | { kind: "secret-row"; id: string; label: string; text: string }
    | QueuedRow;

const EMPTY_PLAN_APPROVALS = new Map<string, SdkPendingApprovalRequest>();

/** Plan approvals by the plan item whose card shows them. */
function planApprovalsOf(state: SdkSessionState): Map<string, SdkPendingApprovalRequest> {
    if (state.pendingRequests.length === 0) return EMPTY_PLAN_APPROVALS;
    const planItems = state.itemOrder.flatMap((id): PlanItemRef[] => {
        const item = state.itemsById[id];
        return item?.kind === "proposed_plan"
            ? [{ id: item.id, turnId: item.turnId, status: item.status }]
            : [];
    });
    return matchPlanApprovalsToItems(planItems, state.pendingRequests);
}

/** What the agent waits for in the panel behind the composer, oldest first. */
export function buildPanelRequests(state: SdkSessionState): PanelRequest[] {
    return requestsForPanel(
        state.pendingRequests,
        state.openSecretRequests,
        planApprovalsOf(state).values(),
    );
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
    const foldedNoteIds = findFoldedNoteIds(itemOrder, itemsById);
    const segments = buildTimelineSegments(
        itemOrder,
        itemOrder.map((id) => itemsById[id]?.kind),
        foldedNoteIds,
    );
    const planApprovals = planApprovalsOf(state);

    const rows: FeedRow[] = [];
    for (const segment of segments) {
        if (segment.type === "work_group") {
            if (!hideWorkDetails) {
                const summary = summarizeWorkGroup(segment.itemIds, itemsById);
                const running =
                    summary.active ||
                    (segment.isTrailing && sessionWorking && !segment.hasFollowingAssistant);
                const hasSteps = summary.stepIds.length > 0;
                // Finished reasoning on its own leaves nothing to show.
                if (hasSteps || summary.noteCount > 0 || running) {
                    const steps = new Set(summary.stepIds);
                    rows.push({
                        kind: "work",
                        id: segment.groupKey,
                        itemIds: segment.itemIds.filter(
                            (id) => steps.has(id) || foldedNoteIds.has(id),
                        ),
                        label: running
                            ? summary.preview || "Thinking…"
                            : hasSteps
                              ? workGroupCountLabels(summary.counts).join(" · ")
                              : "Notes",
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
                    sender: item.sender,
                    steer: item.steer,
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
                    // An agent's message can't be a command: a line that names the sender goes in front.
                    (prompt.sender !== undefined || !isSdkSlashCommandPrompt(prompt.text))));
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
            sender: prompt.sender,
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
            sender: undefined,
        });
    }
    return rows;
}

/** The plan row that shows an approval, or -1: every other request is in the panel. */
export function planRowIndexForRequest(rows: readonly FeedRow[], requestId: string): number {
    return rows.findIndex((row) => row.kind === "plan" && row.approval?.requestId === requestId);
}

function sameSender(a: SdkMessageSender | undefined, b: SdkMessageSender | undefined): boolean {
    return a?.sessionId === b?.sessionId && a?.label === b?.label && a?.canReply === b?.canReply;
}

/** `UserTurn`'s memo comparison: equal rows draw the same message. */
export function sameUserRow(a: UserRow, b: UserRow): boolean {
    return (
        a.id === b.id &&
        a.text === b.text &&
        a.truncated === b.truncated &&
        a.attachments === b.attachments &&
        a.steer === b.steer &&
        sameSender(a.sender, b.sender)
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

/** `WorkGroup`'s memo comparison: equal rows draw the same line and step list. */
export function sameWorkRow(a: WorkRow, b: WorkRow): boolean {
    return (
        a.id === b.id &&
        a.label === b.label &&
        a.itemIds.length === b.itemIds.length &&
        a.itemIds.every((id, index) => id === b.itemIds[index])
    );
}

/** `ToolImagesGroup`'s memo comparison: equal rows draw the same tool output images. */
export function sameToolImagesRow(a: ToolImagesRow, b: ToolImagesRow): boolean {
    if (a.id !== b.id || a.outputImages.length !== b.outputImages.length) return false;
    for (let i = 0; i < a.outputImages.length; i++) {
        const x = a.outputImages[i];
        const y = b.outputImages[i];
        if (x.itemId !== y.itemId || x.images.length !== y.images.length) return false;
        for (let j = 0; j < x.images.length; j++) {
            if (
                x.images[j].index !== y.images[j].index ||
                x.images[j].mimeType !== y.images[j].mimeType
            ) {
                return false;
            }
        }
    }
    return true;
}

/** `QueuedRow`'s memo comparison: equal rows draw the same queued prompt and actions. */
export function sameQueuedRow(a: QueuedRow, b: QueuedRow): boolean {
    return (
        a.id === b.id &&
        a.promptId === b.promptId &&
        a.text === b.text &&
        a.attachments === b.attachments &&
        a.pending === b.pending &&
        a.held === b.held &&
        a.uncertain === b.uncertain &&
        a.canSendNow === b.canSendNow &&
        a.readOnly === b.readOnly &&
        sameSender(a.sender, b.sender)
    );
}

/** Structural comparison for `LegendList.itemsAreEqual`, covering every `FeedRow` kind. */
export function sameFeedRow(prev: FeedRow, next: FeedRow): boolean {
    if (prev === next) return true;
    switch (prev.kind) {
        case "user":
            return next.kind === "user" && sameUserRow(prev, next);
        case "assistant":
            return next.kind === "assistant" && sameAssistantRow(prev, next);
        case "work":
            return next.kind === "work" && sameWorkRow(prev, next);
        case "working":
            return next.kind === "working" && prev.id === next.id;
        case "tool-images":
            return next.kind === "tool-images" && sameToolImagesRow(prev, next);
        case "html-render":
            return next.kind === "html-render" && sameHtmlRenderRow(prev, next);
        case "plan":
            return (
                next.kind === "plan" &&
                prev.id === next.id &&
                prev.itemId === next.itemId &&
                prev.approval === next.approval
            );
        case "error":
            return next.kind === "error" && prev.id === next.id && prev.message === next.message;
        case "secret-row":
            return (
                next.kind === "secret-row" &&
                prev.id === next.id &&
                prev.label === next.label &&
                prev.text === next.text
            );
        case "queued":
            return next.kind === "queued" && sameQueuedRow(prev, next);
    }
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
