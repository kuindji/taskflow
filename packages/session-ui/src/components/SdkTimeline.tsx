import { memo, useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import type {
    SdkApprovalDecision,
    SdkItemDeltaField,
    SdkPendingApprovalRequest,
    SdkPendingRequest,
    SdkReasoningItem,
    SdkTurnItem,
} from "@taskflow/shared";
import { useSdkSessionStore } from "../store/sdk-session-store";
import { SdkMarkdown } from "../markdown/SdkMarkdown";
import { SdkProposedPlanCard } from "./SdkProposedPlanCard";
import { SdkToolCallCard, type SdkToolItem } from "./SdkToolCallCard";
import { WorkLogBlock, WorkLogButton, WorkLogDetails, WorkLogList, WorkLogRow } from "./WorkLog";
import {
    deserializePlanItemRefs,
    matchPlanApprovalsToItems,
    serializePlanItemRefs,
} from "./plan-approval-link";
import { cn } from "../utils/cn";

const AUTO_FOLLOW_THRESHOLD_PX = 32;

const EMPTY_ITEM_ORDER: string[] = [];
const EMPTY_PENDING_REQUESTS: SdkPendingRequest[] = [];

function isWorkLogKind(kind: SdkTurnItem["kind"] | undefined): boolean {
    return (
        kind === "reasoning" ||
        kind === "command_execution" ||
        kind === "file_change" ||
        kind === "file_read" ||
        kind === "file_search" ||
        kind === "tool_call" ||
        kind === "todo_list"
    );
}

function isToolItem(item: SdkTurnItem): item is SdkToolItem {
    return (
        item.kind === "command_execution" ||
        item.kind === "file_change" ||
        item.kind === "file_read" ||
        item.kind === "file_search" ||
        item.kind === "tool_call" ||
        item.kind === "todo_list"
    );
}

function isItemActive(item: SdkTurnItem | undefined): boolean {
    if (!item) return false;
    if (
        item.kind === "reasoning" ||
        item.kind === "assistant_message" ||
        item.kind === "proposed_plan"
    ) {
        return item.streaming;
    }
    if (
        item.kind === "command_execution" ||
        item.kind === "file_change" ||
        item.kind === "file_read" ||
        item.kind === "file_search" ||
        item.kind === "tool_call"
    ) {
        return item.status === "running";
    }
    return false;
}

function describeWorkItemPreview(item: SdkTurnItem | undefined): string {
    if (!item) return "";
    switch (item.kind) {
        case "reasoning":
            return item.streaming ? "Thinking…" : "Thought process";
        case "command_execution":
            return item.command ? `$ ${item.command}` : "Running command";
        case "file_change":
            return `${item.operation}: ${item.path}`;
        case "file_read":
            return `Read ${item.path}`;
        case "file_search":
            return `Search ${item.pattern ?? item.query}`;
        case "tool_call":
            return item.inputSummary ? `${item.toolName}: ${item.inputSummary}` : item.toolName;
        case "todo_list":
            return `Tasks (${item.items.length})`;
        default:
            return "";
    }
}

type TimelineSegment =
    | { type: "item"; itemId: string }
    | {
          type: "work_group";
          groupKey: string;
          itemIds: string[];
          hasFollowingAssistant: boolean;
          isTrailing: boolean;
      };

function buildTimelineSegments(
    itemOrder: readonly string[],
    itemKinds: readonly (SdkTurnItem["kind"] | undefined)[],
): TimelineSegment[] {
    const segments: TimelineSegment[] = [];
    let currentWorkIds: string[] = [];

    const flushWorkGroup = (nextKind: SdkTurnItem["kind"] | undefined, isTrailing: boolean) => {
        if (currentWorkIds.length === 0) return;
        const firstId = currentWorkIds[0] ?? "group";
        segments.push({
            type: "work_group",
            groupKey: `work:${firstId}`,
            itemIds: currentWorkIds,
            hasFollowingAssistant: nextKind === "assistant_message",
            isTrailing,
        });
        currentWorkIds = [];
    };

    for (let i = 0; i < itemOrder.length; i += 1) {
        const itemId = itemOrder[i];
        const kind = itemKinds[i];
        if (!itemId) continue;
        if (isWorkLogKind(kind)) {
            currentWorkIds.push(itemId);
        } else {
            flushWorkGroup(kind, false);
            segments.push({ type: "item", itemId });
        }
    }
    flushWorkGroup(undefined, true);
    return segments;
}

const ReasoningLeafRow = memo(function ReasoningLeafRow({
    item,
    loadingDetail,
    onLoadDetail,
    onOpenFile,
}: {
    item: SdkReasoningItem;
    loadingDetail: boolean;
    onLoadDetail?: (itemId: string, field: SdkItemDeltaField) => void;
    onOpenFile?: (path: string, line?: number) => void;
}) {
    const [expanded, setExpanded] = useState(item.streaming);

    return (
        <WorkLogRow
            icon={
                item.streaming ? (
                    <span
                        aria-label="Thinking"
                        className="bg-accent inline-block size-2 animate-pulse rounded-full"
                    />
                ) : (
                    <span aria-hidden="true" className="text-muted-foreground text-xs">
                        ◦
                    </span>
                )
            }
            label={
                <span className="text-muted-foreground text-xs italic">
                    {item.streaming ? "Thinking…" : "Thought process"}
                </span>
            }
            trailing={
                <span className="text-muted-foreground shrink-0 text-xs">
                    {expanded ? "▾" : "▸"}
                </span>
            }
            toggle={{
                role: "button",
                tabIndex: 0,
                "aria-expanded": expanded,
                onClick: () => setExpanded((prev) => !prev),
                onKeyDown: (event) => {
                    if (event.key === "Enter" || event.key === " ") {
                        event.preventDefault();
                        setExpanded((prev) => !prev);
                    }
                },
            }}>
            {expanded ? (
                <WorkLogDetails kind="text" followLive={item.streaming}>
                    <SdkMarkdown
                        text={item.text}
                        isStreaming={item.streaming}
                        onOpenFile={onOpenFile}
                        className="text-muted-foreground text-xs"
                    />
                    {item.textTruncated ? (
                        item.streaming ? (
                            <div className="text-muted-foreground text-xs italic">
                                Reasoning truncated while streaming — full text available once
                                finished
                            </div>
                        ) : onLoadDetail ? (
                            <button
                                type="button"
                                disabled={loadingDetail}
                                onClick={() => onLoadDetail(item.id, "text")}
                                className="text-accent hover:text-accent/80 self-start text-xs font-medium disabled:opacity-50">
                                {loadingDetail ? "Loading…" : "Load full reasoning"}
                            </button>
                        ) : null
                    ) : null}
                </WorkLogDetails>
            ) : null}
        </WorkLogRow>
    );
});

const WorkLogLeafRow = memo(function WorkLogLeafRow({
    sessionKey,
    itemId,
    workspaceRoot,
    onOpenFile,
    onOpenDiff,
    onLoadDetail,
}: {
    sessionKey: string;
    itemId: string;
    workspaceRoot?: string;
    onOpenFile?: (path: string, line?: number) => void;
    onOpenDiff?: (path: string) => void;
    onLoadDetail?: (itemId: string, field: SdkItemDeltaField) => void;
}) {
    const item = useSdkSessionStore((state) => state.sessions[sessionKey]?.itemsById[itemId]);
    const fileSearchFullOutput = useSdkSessionStore(
        (state) => state.sessions[sessionKey]?.fileSearchFullOutputByItemId[itemId],
    );
    const fileSearchStreamOutput = useSdkSessionStore(
        (state) => state.sessions[sessionKey]?.fileSearchStreamOutputByItemId[itemId],
    );
    const loadingField = useSdkSessionStore((state) => {
        const loadingMap = state.sessions[sessionKey]?.itemDetailLoading;
        if (!loadingMap) return null;
        const fields: SdkItemDeltaField[] = ["output", "diff", "content", "text", "markdown"];
        for (const field of fields) {
            if (loadingMap[`${itemId}:${field}`]) return field;
        }
        return null;
    });

    if (!item) return null;

    if (item.kind === "reasoning") {
        return (
            <ReasoningLeafRow
                item={item}
                loadingDetail={loadingField === "text"}
                onLoadDetail={onLoadDetail}
                onOpenFile={onOpenFile}
            />
        );
    }

    if (isToolItem(item)) {
        return (
            <SdkToolCallCard
                item={item}
                workspaceRoot={workspaceRoot}
                fileSearchFullOutput={fileSearchFullOutput}
                fileSearchStreamOutput={fileSearchStreamOutput}
                loadingField={loadingField}
                onOpenFile={onOpenFile}
                onOpenDiff={onOpenDiff}
                onLoadDetail={onLoadDetail}
            />
        );
    }

    return null;
});

const WorkLogGroupRow = memo(function WorkLogGroupRow({
    sessionKey,
    itemIds,
    hasFollowingAssistant,
    isTrailing,
    isSessionWorking,
    workspaceRoot,
    onOpenFile,
    onOpenDiff,
    onLoadDetail,
}: {
    sessionKey: string;
    itemIds: readonly string[];
    hasFollowingAssistant: boolean;
    isTrailing: boolean;
    isSessionWorking: boolean;
    workspaceRoot?: string;
    onOpenFile?: (path: string, line?: number) => void;
    onOpenDiff?: (path: string) => void;
    onLoadDetail?: (itemId: string, field: SdkItemDeltaField) => void;
}) {
    const [userExpanded, setUserExpanded] = useState<boolean | null>(null);

    const groupSummary = useSdkSessionStore(
        useShallow((state) => {
            const itemsById = state.sessions[sessionKey]?.itemsById;
            let anyRunning = false;
            let livePreview = "";
            for (const id of itemIds) {
                const item = itemsById?.[id];
                if (isItemActive(item)) {
                    anyRunning = true;
                    livePreview = describeWorkItemPreview(item);
                }
            }
            if (!livePreview && itemIds.length > 0) {
                const lastItem = itemsById?.[itemIds[itemIds.length - 1] ?? ""];
                livePreview = describeWorkItemPreview(lastItem);
            }
            return { anyRunning, livePreview };
        }),
    );

    const isActivelyRunning =
        groupSummary.anyRunning || (isTrailing && isSessionWorking && !hasFollowingAssistant);
    const autoExpanded = isActivelyRunning && !hasFollowingAssistant;
    const expanded = userExpanded ?? autoExpanded;

    const stepCount = itemIds.length;
    const stepLabel = stepCount === 1 ? "1 step" : `${stepCount} steps`;
    const headerTitle = isActivelyRunning
        ? `Working · ${stepLabel}`
        : `Worked through ${stepLabel}`;

    return (
        <WorkLogBlock layout="standalone">
            <div className="border-border/60 bg-card/40 rounded-xl border px-2 py-1">
                <WorkLogButton
                    aria-expanded={expanded}
                    onClick={() => setUserExpanded((prev) => !(prev ?? autoExpanded))}
                    icon={
                        isActivelyRunning ? (
                            <span
                                aria-hidden="true"
                                className="bg-accent inline-block size-2 animate-pulse rounded-full"
                            />
                        ) : (
                            <span aria-hidden="true" className="text-muted-foreground text-xs">
                                {expanded ? "▾" : "▸"}
                            </span>
                        )
                    }
                    label={
                        <span className="inline-flex min-w-0 items-baseline gap-2 text-xs">
                            <span className="text-foreground font-medium">{headerTitle}</span>
                            {groupSummary.livePreview ? (
                                <span className="text-muted-foreground truncate font-mono">
                                    {groupSummary.livePreview}
                                </span>
                            ) : null}
                        </span>
                    }
                    trailing={
                        <span className="text-muted-foreground shrink-0 text-xs">
                            {expanded ? "Hide" : "Show"}
                        </span>
                    }
                />
                {expanded ? (
                    <div className="border-border/50 mt-1 border-t pt-1">
                        <WorkLogList>
                            {itemIds.map((itemId) => (
                                <WorkLogLeafRow
                                    key={itemId}
                                    sessionKey={sessionKey}
                                    itemId={itemId}
                                    workspaceRoot={workspaceRoot}
                                    onOpenFile={onOpenFile}
                                    onOpenDiff={onOpenDiff}
                                    onLoadDetail={onLoadDetail}
                                />
                            ))}
                        </WorkLogList>
                    </div>
                ) : null}
            </div>
        </WorkLogBlock>
    );
});

const TimelineItemLeafRow = memo(function TimelineItemLeafRow({
    sessionKey,
    itemId,
    pendingPlanApproval,
    isRespondingToPlan,
    onOpenFile,
    onLoadDetail,
    onRespondPlanApproval,
}: {
    sessionKey: string;
    itemId: string;
    pendingPlanApproval?: SdkPendingApprovalRequest;
    isRespondingToPlan?: boolean;
    onOpenFile?: (path: string, line?: number) => void;
    onLoadDetail?: (itemId: string, field: SdkItemDeltaField) => void;
    onRespondPlanApproval?: (
        requestId: string,
        decision: SdkApprovalDecision,
        feedback?: string,
    ) => Promise<void> | void;
}) {
    const item = useSdkSessionStore((state) => state.sessions[sessionKey]?.itemsById[itemId]);
    const loadingText = useSdkSessionStore(
        (state) => state.sessions[sessionKey]?.itemDetailLoading[`${itemId}:text`] ?? false,
    );
    const loadingMarkdown = useSdkSessionStore(
        (state) => state.sessions[sessionKey]?.itemDetailLoading[`${itemId}:markdown`] ?? false,
    );

    if (!item) return null;

    switch (item.kind) {
        case "user_message":
            return (
                <div className="flex justify-end py-1.5">
                    <div className="bg-secondary/90 text-foreground border-border/70 max-w-[85%] rounded-2xl border px-3.5 py-2.5 text-sm leading-relaxed break-words whitespace-pre-wrap select-text">
                        <div>{item.text}</div>
                        {item.textTruncated && onLoadDetail ? (
                            <button
                                type="button"
                                disabled={loadingText}
                                onClick={() => onLoadDetail(item.id, "text")}
                                className="text-accent hover:text-accent/80 mt-1.5 block text-xs font-medium disabled:opacity-50">
                                {loadingText ? "Loading…" : "Load full message"}
                            </button>
                        ) : null}
                    </div>
                </div>
            );

        case "assistant_message":
            return (
                <div className="py-1.5">
                    <SdkMarkdown
                        text={item.text}
                        isStreaming={item.streaming}
                        onOpenFile={onOpenFile}
                    />
                    {item.textTruncated ? (
                        item.streaming ? (
                            <div className="text-muted-foreground mt-1.5 text-xs italic">
                                Response truncated while streaming — full message available once
                                finished
                            </div>
                        ) : onLoadDetail ? (
                            <button
                                type="button"
                                disabled={loadingText}
                                onClick={() => onLoadDetail(item.id, "text")}
                                className="text-accent hover:text-accent/80 mt-1.5 text-xs font-medium disabled:opacity-50">
                                {loadingText ? "Loading…" : "Load full message"}
                            </button>
                        ) : null
                    ) : null}
                </div>
            );

        case "proposed_plan":
            return (
                <div className="py-1.5">
                    <SdkProposedPlanCard
                        item={item}
                        pendingPlanApproval={pendingPlanApproval}
                        isResponding={isRespondingToPlan}
                        loadingDetail={loadingMarkdown}
                        onOpenFile={onOpenFile}
                        onLoadFullMarkdown={
                            onLoadDetail ? () => onLoadDetail(item.id, "markdown") : undefined
                        }
                        onRespondPlanApproval={onRespondPlanApproval}
                    />
                </div>
            );

        case "error":
            return (
                <div
                    role="alert"
                    className="border-destructive/40 bg-destructive/10 text-destructive my-1.5 rounded-xl border px-3.5 py-2.5 text-sm">
                    <div className="font-medium">
                        {item.code ? `Error (${item.code})` : "Error"}
                    </div>
                    <div className="mt-0.5 break-words whitespace-pre-wrap">{item.message}</div>
                </div>
            );

        default:
            return null;
    }
});

/**
 * Subscribes to `lastSequence` in isolation so streaming deltas trigger tail-scroll
 * without forcing the parent timeline list to re-render.
 */
function TimelineTailScroller({
    sessionKey,
    scrollerRef,
    pinnedRef,
}: {
    sessionKey: string;
    scrollerRef: React.RefObject<HTMLDivElement | null>;
    pinnedRef: React.RefObject<boolean>;
}) {
    const lastSequence = useSdkSessionStore(
        (state) => state.sessions[sessionKey]?.lastSequence ?? 0,
    );
    const itemCount = useSdkSessionStore(
        (state) => state.sessions[sessionKey]?.itemOrder.length ?? 0,
    );

    useLayoutEffect(() => {
        const scroller = scrollerRef.current;
        if (scroller && pinnedRef.current) {
            scroller.scrollTop = scroller.scrollHeight;
        }
    }, [lastSequence, itemCount, scrollerRef, pinnedRef]);

    return null;
}

export interface SdkTimelineProps {
    sessionKey: string;
    workspaceRoot?: string;
    linkedPlanApprovals?: ReadonlyMap<string, SdkPendingApprovalRequest>;
    respondingRequestIds?: ReadonlySet<string>;
    onLoadOlderHistory?: () => void;
    onOpenFile?: (path: string, line?: number) => void;
    onOpenDiff?: (path: string) => void;
    onLoadDetail?: (itemId: string, field: SdkItemDeltaField) => void;
    onRespondPlanApproval?: (
        requestId: string,
        decision: SdkApprovalDecision,
        feedback?: string,
    ) => Promise<void> | void;
    className?: string;
}

export const SdkTimeline = memo(function SdkTimeline({
    sessionKey,
    workspaceRoot,
    linkedPlanApprovals,
    respondingRequestIds,
    onLoadOlderHistory,
    onOpenFile,
    onOpenDiff,
    onLoadDetail,
    onRespondPlanApproval,
    className,
}: SdkTimelineProps) {
    const itemOrder = useSdkSessionStore(
        (state) => state.sessions[sessionKey]?.itemOrder ?? EMPTY_ITEM_ORDER,
    );
    const itemKinds = useSdkSessionStore(
        useShallow((state) => {
            const session = state.sessions[sessionKey];
            if (!session) return [];
            return session.itemOrder.map((id) => session.itemsById[id]?.kind);
        }),
    );
    const hasMoreHistory = useSdkSessionStore(
        (state) => state.sessions[sessionKey]?.hasMoreHistory ?? false,
    );
    const loadingHistory = useSdkSessionStore(
        (state) => state.sessions[sessionKey]?.loadingHistory ?? false,
    );
    const isSessionWorking = useSdkSessionStore((state) => {
        const meta = state.sessions[sessionKey]?.snapshotMeta;
        return meta?.state === "working" || meta?.activeTurnId != null;
    });
    const pendingRequests = useSdkSessionStore(
        (state) => state.sessions[sessionKey]?.pendingRequests ?? EMPTY_PENDING_REQUESTS,
    );
    const planItemRefsKey = useSdkSessionStore((state) => {
        if (linkedPlanApprovals) return "";
        const session = state.sessions[sessionKey];
        if (!session) return "";
        return serializePlanItemRefs(session.itemOrder, session.itemsById);
    });

    const scrollerRef = useRef<HTMLDivElement>(null);
    const pinnedRef = useRef(true);
    const prevScrollHeightRef = useRef<number | null>(null);
    const [showJumpToLatest, setShowJumpToLatest] = useState(false);

    const segments = useMemo(
        () => buildTimelineSegments(itemOrder, itemKinds),
        [itemOrder, itemKinds],
    );

    const fallbackPlanApprovals = useMemo(() => {
        if (linkedPlanApprovals) return linkedPlanApprovals;
        return matchPlanApprovalsToItems(deserializePlanItemRefs(planItemRefsKey), pendingRequests);
    }, [linkedPlanApprovals, planItemRefsKey, pendingRequests]);

    // Preserve scroll position when older history items are prepended.
    useLayoutEffect(() => {
        const scroller = scrollerRef.current;
        if (scroller && !loadingHistory && prevScrollHeightRef.current !== null) {
            const delta = scroller.scrollHeight - prevScrollHeightRef.current;
            if (delta > 0) {
                scroller.scrollTop += delta;
            }
            prevScrollHeightRef.current = null;
        }
    }, [loadingHistory, itemOrder]);

    const handleScroll = useCallback(() => {
        const scroller = scrollerRef.current;
        if (!scroller) return;
        const distanceFromBottom =
            scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight;
        const isAtBottom = distanceFromBottom <= AUTO_FOLLOW_THRESHOLD_PX;
        pinnedRef.current = isAtBottom;
        setShowJumpToLatest(!isAtBottom);
    }, []);

    const handleJumpToLatest = useCallback(() => {
        const scroller = scrollerRef.current;
        if (scroller) {
            scroller.scrollTop = scroller.scrollHeight;
        }
        pinnedRef.current = true;
        setShowJumpToLatest(false);
    }, []);

    const handleLoadOlder = useCallback(() => {
        if (!onLoadOlderHistory) return;
        const scroller = scrollerRef.current;
        if (scroller) {
            prevScrollHeightRef.current = scroller.scrollHeight;
        }
        pinnedRef.current = false;
        onLoadOlderHistory();
    }, [onLoadOlderHistory]);

    return (
        <div className={cn("relative flex min-h-0 flex-1 flex-col", className)}>
            <div
                ref={scrollerRef}
                onScroll={handleScroll}
                data-testid="sdk-timeline-scroller"
                className="flex-1 overflow-y-auto overscroll-contain px-3 py-3 sm:px-4">
                {hasMoreHistory && onLoadOlderHistory ? (
                    <div className="mb-3 flex justify-center">
                        <button
                            type="button"
                            disabled={loadingHistory}
                            onClick={handleLoadOlder}
                            className="border-border bg-secondary/60 text-foreground hover:bg-secondary focus-visible:ring-ring rounded-full border px-3.5 py-1.5 text-xs font-medium transition-colors focus-visible:ring-2 focus-visible:outline-none disabled:opacity-50">
                            {loadingHistory ? "Loading older messages…" : "Load older messages"}
                        </button>
                    </div>
                ) : null}

                {segments.length === 0 ? (
                    <div className="text-muted-foreground flex h-full min-h-32 items-center justify-center text-sm">
                        Send a prompt to start the conversation.
                    </div>
                ) : (
                    <div className="mx-auto flex w-full max-w-3xl flex-col gap-1">
                        {segments.map((segment) => {
                            if (segment.type === "work_group") {
                                return (
                                    <WorkLogGroupRow
                                        key={segment.groupKey}
                                        sessionKey={sessionKey}
                                        itemIds={segment.itemIds}
                                        hasFollowingAssistant={segment.hasFollowingAssistant}
                                        isTrailing={segment.isTrailing}
                                        isSessionWorking={isSessionWorking}
                                        workspaceRoot={workspaceRoot}
                                        onOpenFile={onOpenFile}
                                        onOpenDiff={onOpenDiff}
                                        onLoadDetail={onLoadDetail}
                                    />
                                );
                            }
                            const linkedPlan = fallbackPlanApprovals.get(segment.itemId);
                            return (
                                <TimelineItemLeafRow
                                    key={segment.itemId}
                                    sessionKey={sessionKey}
                                    itemId={segment.itemId}
                                    pendingPlanApproval={linkedPlan}
                                    isRespondingToPlan={
                                        linkedPlan
                                            ? respondingRequestIds?.has(linkedPlan.requestId)
                                            : false
                                    }
                                    onOpenFile={onOpenFile}
                                    onLoadDetail={onLoadDetail}
                                    onRespondPlanApproval={onRespondPlanApproval}
                                />
                            );
                        })}
                    </div>
                )}
            </div>

            {showJumpToLatest ? (
                <div className="pointer-events-none absolute inset-x-0 bottom-3 flex justify-center">
                    <button
                        type="button"
                        onClick={handleJumpToLatest}
                        className="border-border bg-popover text-popover-foreground hover:bg-secondary focus-visible:ring-ring pointer-events-auto rounded-full border px-3.5 py-1.5 text-xs font-medium shadow-md transition-colors focus-visible:ring-2 focus-visible:outline-none">
                        Jump to latest
                    </button>
                </div>
            ) : null}
            <TimelineTailScroller
                sessionKey={sessionKey}
                scrollerRef={scrollerRef}
                pinnedRef={pinnedRef}
            />
        </div>
    );
});
