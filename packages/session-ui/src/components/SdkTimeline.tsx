import {
    memo,
    useCallback,
    useLayoutEffect,
    useMemo,
    useRef,
    useState,
    type ReactNode,
} from "react";
import { useShallow } from "zustand/react/shallow";
import type {
    SdkApprovalDecision,
    SdkImageAttachment,
    SdkItemDeltaField,
    SdkPendingApprovalRequest,
    SdkPendingRequest,
} from "@taskflow/shared";
import { useSdkSessionStore } from "../store/sdk-session-store";
import { SdkMarkdown } from "../markdown/SdkMarkdown";
import { SdkProposedPlanCard } from "./SdkProposedPlanCard";
import { SdkToolCallCard } from "./SdkToolCallCard";
import {
    buildTimelineSegments,
    findIntermediateAssistantIds,
    isToolItem,
    shouldShowMinimalWorkingIndicator,
    summarizeWorkGroup,
} from "../timeline/segments";
import { WorkLogBlock, WorkLogButton, WorkLogList } from "./WorkLog";
import {
    deserializePlanItemRefs,
    matchPlanApprovalsToItems,
    serializePlanItemRefs,
} from "./plan-approval-link";
import { cn } from "../utils/cn";
import { ChatImage } from "../media/ChatImage";
import { ChatThumbnail, PendingThumbnail } from "../media/ChatThumbnail";
import { collageCellFrame } from "../media/lone-image-frame";
import { mediaItemFromFilePath, messageMediaItems, type MediaItem } from "../media/media-items";
import {
    collectWorkGroupMedia,
    collectWorkGroupRenders,
    type WorkGroupMedia,
    type WorkGroupRender,
} from "../media/work-group-media";
import { HtmlRenderFrame } from "../html-render/HtmlRenderFrame";

const AUTO_FOLLOW_THRESHOLD_PX = 32;

const EMPTY_ITEM_ORDER: string[] = [];
const EMPTY_PENDING_REQUESTS: SdkPendingRequest[] = [];
const EMPTY_ID_SET: ReadonlySet<string> = new Set();
/** The viewed-images strip under a work group draws images at most 10rem tall. */
const VIEWED_STRIP_MAX_PX = 160;
/** A lone attached image is at most 12rem tall (`loneImageFrameSize`'s default). */
const LONE_ATTACHMENT_MAX_PX = 192;

function isAttachmentItem(item: MediaItem): boolean {
    return item.source.kind === "resource" && item.source.resource.kind === "attachment";
}

// Ported from t3code (MIT): apps/web/src/components/chat/TimelineUserMessageRow.tsx at 9fee7d719e (media above the bubble: a lone image in its own shape, several in one rounded collage split by hairlines).
function UserMessageMedia({
    attachments,
    gallery,
}: {
    attachments: SdkImageAttachment[];
    gallery: MediaItem[];
}) {
    const images = gallery.filter(isAttachmentItem);
    if (images.length === 0) return null;
    const sizeOf = (item: MediaItem) => {
        const resource = item.source.kind === "resource" ? item.source.resource : null;
        const attachment =
            resource?.kind === "attachment"
                ? attachments.find((candidate) => candidate.id === resource.attachmentId)
                : undefined;
        return attachment?.width !== undefined && attachment.height !== undefined
            ? { width: attachment.width, height: attachment.height }
            : undefined;
    };

    if (images.length === 1) {
        const [image] = images;
        if (!image) return null;
        return (
            <ChatThumbnail
                item={image}
                gallery={gallery}
                maxHeight={LONE_ATTACHMENT_MAX_PX}
                knownSize={sizeOf(image)}
                fit="cover"
                className="rounded-2xl"
            />
        );
    }

    const count = images.length;
    return (
        <div
            data-attachment-collage=""
            className={cn(
                "bg-border/60 grid w-80 max-w-full gap-px overflow-hidden rounded-2xl",
                count === 2
                    ? "auto-rows-[12rem] grid-cols-2"
                    : count === 3
                      ? "auto-rows-[calc(6rem-0.5px)] grid-cols-[3fr_2fr]"
                      : "auto-rows-[6rem] grid-cols-2",
            )}>
            {images.map((image, index) => (
                <div
                    key={image.key}
                    className={cn(
                        "bg-background overflow-hidden",
                        count === 3 && index === 0 && "row-span-2",
                        count > 3 && count % 2 === 1 && index === count - 1 && "col-span-2",
                    )}>
                    <ChatImage
                        item={image}
                        gallery={gallery}
                        alt={image.name}
                        frame={collageCellFrame(count, index)}
                        className="block max-w-full rounded-none border-0"
                    />
                </div>
            ))}
        </div>
    );
}

/** The work group's viewed images, each once; a pending read holds an empty frame. */
function ViewedImagesStrip({ viewed }: { viewed: WorkGroupMedia["viewed"] }) {
    const gallery = useMemo(
        () =>
            messageMediaItems({
                viewedPaths: viewed.filter((entry) => !entry.pending).map((entry) => entry.path),
            }),
        [viewed],
    );
    if (viewed.length === 0) return null;
    return (
        <div className="flex flex-wrap items-start gap-2 px-0.5 pt-2" data-image-gallery="">
            {viewed.map(({ path, pending }) => {
                if (pending) {
                    return <PendingThumbnail key={path} size={VIEWED_STRIP_MAX_PX} label={path} />;
                }
                const item = mediaItemFromFilePath(path);
                return item ? (
                    <ChatThumbnail
                        key={path}
                        item={item}
                        gallery={gallery}
                        maxHeight={VIEWED_STRIP_MAX_PX}
                    />
                ) : null;
            })}
        </div>
    );
}

const WorkLogLeafRow = memo(function WorkLogLeafRow({
    sessionKey,
    itemId,
    workspaceRoot,
    onOpenFile,
    onOpenDiff,
    onLoadDetail,
    mediaGallery,
}: {
    sessionKey: string;
    itemId: string;
    workspaceRoot?: string;
    onOpenFile?: (path: string, line?: number) => void;
    onOpenDiff?: (path: string) => void;
    onLoadDetail?: (itemId: string, field: SdkItemDeltaField) => void;
    mediaGallery: MediaItem[];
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
                mediaGallery={mediaGallery}
            />
        );
    }

    return null;
});

const WorkGroupOutputsOnly = memo(function WorkGroupOutputsOnly({
    sessionKey,
    itemIds,
}: {
    sessionKey: string;
    itemIds: readonly string[];
}) {
    const outputImagesKey = useSdkSessionStore((state) =>
        JSON.stringify(
            collectWorkGroupMedia(itemIds, state.sessions[sessionKey]?.itemsById ?? {})
                .outputImages,
        ),
    );
    const outputImageItems = useMemo(() => {
        const outputImages = JSON.parse(outputImagesKey) as WorkGroupMedia["outputImages"];
        return messageMediaItems({ outputImages });
    }, [outputImagesKey]);

    const rendersKey = useSdkSessionStore((state) =>
        JSON.stringify(
            collectWorkGroupRenders(itemIds, state.sessions[sessionKey]?.itemsById ?? {}),
        ),
    );
    const groupRenders = useMemo(() => JSON.parse(rendersKey) as WorkGroupRender[], [rendersKey]);
    if (outputImageItems.length === 0 && groupRenders.length === 0) return null;
    return (
        <>
            {outputImageItems.length > 0 ? (
                <div data-tool-output-images="" className="my-1.5 flex flex-wrap gap-2">
                    {outputImageItems.map((media) => (
                        <ChatImage key={media.key} item={media} gallery={outputImageItems} />
                    ))}
                </div>
            ) : null}
            {groupRenders.length > 0 ? (
                <div className="my-1.5 flex flex-col gap-2" data-html-renders="">
                    {groupRenders.map(({ itemId, render }) => (
                        <HtmlRenderFrame
                            key={`${itemId}:${render.renderId}`}
                            itemId={itemId}
                            render={render}
                        />
                    ))}
                </div>
            ) : null}
        </>
    );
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
    const [userExpanded, setUserExpanded] = useState(false);

    // Scalars only: a fresh array or nested object from the selector would never compare equal.
    const groupSummary = useSdkSessionStore(
        useShallow((state) => {
            const summary = summarizeWorkGroup(
                itemIds,
                state.sessions[sessionKey]?.itemsById ?? {},
            );
            return {
                active: summary.active,
                preview: summary.preview,
                stepCount: summary.stepIds.length,
                readCount: summary.counts.reads,
                editCount: summary.counts.edits,
                commandCount: summary.counts.commands,
                searchCount: summary.counts.searches,
                toolCount: summary.counts.tools,
                todoCount: summary.counts.todos,
            };
        }),
    );

    // A string, like the summary's scalars: equal media keeps the same selection.
    const mediaKey = useSdkSessionStore((state) =>
        JSON.stringify(collectWorkGroupMedia(itemIds, state.sessions[sessionKey]?.itemsById ?? {})),
    );
    const groupMedia = useMemo(() => {
        const media = JSON.parse(mediaKey) as WorkGroupMedia;
        const gallery = messageMediaItems({
            viewedPaths: media.viewed.filter((entry) => !entry.pending).map((entry) => entry.path),
            outputImages: media.outputImages,
        });
        return { viewed: media.viewed, gallery };
    }, [mediaKey]);

    const rendersKey = useSdkSessionStore((state) =>
        JSON.stringify(
            collectWorkGroupRenders(itemIds, state.sessions[sessionKey]?.itemsById ?? {}),
        ),
    );
    const groupRenders = useMemo(() => JSON.parse(rendersKey) as WorkGroupRender[], [rendersKey]);

    const isActivelyRunning =
        groupSummary.active || (isTrailing && isSessionWorking && !hasFollowingAssistant);
    const { stepCount } = groupSummary;
    // Finished reasoning on its own leaves nothing to show.
    if (stepCount === 0 && !isActivelyRunning) return null;
    // Steps stay folded until asked for: the header's live status is enough while it runs.
    const expanded = stepCount > 0 && userExpanded;

    const stepLabel = stepCount === 1 ? "1 step" : `${stepCount} steps`;
    const headerTitle =
        stepCount === 0
            ? "Thinking…"
            : isActivelyRunning
              ? `Working · ${stepLabel}`
              : `Worked through ${stepLabel}`;
    const preview = stepCount === 0 ? "" : groupSummary.preview;

    return (
        <WorkLogBlock layout="standalone">
            <div className="border-border/70 rounded-xl border bg-[color-mix(in_srgb,var(--card)_96%,var(--foreground))] px-2 py-1">
                <WorkLogButton
                    aria-expanded={stepCount > 0 ? expanded : undefined}
                    disabled={stepCount === 0}
                    wrapLabel
                    onClick={() => setUserExpanded(!expanded)}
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
                        <span className="flex min-w-0 flex-col gap-1 text-xs">
                            <span className="flex min-w-0 items-baseline gap-2">
                                <span className="text-foreground shrink-0 font-medium">
                                    {headerTitle}
                                </span>
                                {preview ? (
                                    <span className="text-muted-foreground min-w-0 truncate font-mono">
                                        {preview}
                                    </span>
                                ) : null}
                            </span>
                            {stepCount > 0 ? (
                                <span className="flex flex-wrap items-center gap-1 font-mono text-[11px]">
                                    {groupSummary.readCount > 0 ? (
                                        <span className="rounded-full bg-[color-mix(in_srgb,var(--ansi-cyan,var(--accent))_14%,var(--card))] px-1.5 py-0.5 text-[var(--ansi-cyan,var(--accent))]">
                                            {groupSummary.readCount} read
                                        </span>
                                    ) : null}
                                    {groupSummary.searchCount > 0 ? (
                                        <span className="rounded-full bg-[color-mix(in_srgb,var(--ansi-blue,var(--accent))_14%,var(--card))] px-1.5 py-0.5 text-[var(--ansi-blue,var(--accent))]">
                                            {groupSummary.searchCount} search
                                        </span>
                                    ) : null}
                                    {groupSummary.editCount > 0 ? (
                                        <span className="rounded-full bg-[color-mix(in_srgb,var(--ansi-green,var(--success))_14%,var(--card))] px-1.5 py-0.5 text-[var(--ansi-green,var(--success))]">
                                            {groupSummary.editCount} edit
                                        </span>
                                    ) : null}
                                    {groupSummary.commandCount > 0 ? (
                                        <span className="rounded-full bg-[color-mix(in_srgb,var(--ansi-yellow,var(--warning))_14%,var(--card))] px-1.5 py-0.5 text-[var(--ansi-yellow,var(--warning))]">
                                            {groupSummary.commandCount} cmd
                                        </span>
                                    ) : null}
                                    {groupSummary.toolCount > 0 ? (
                                        <span className="rounded-full bg-[color-mix(in_srgb,var(--ansi-magenta,var(--accent))_14%,var(--card))] px-1.5 py-0.5 text-[var(--ansi-magenta,var(--accent))]">
                                            {groupSummary.toolCount} tool
                                        </span>
                                    ) : null}
                                    {groupSummary.todoCount > 0 ? (
                                        <span className="rounded-full bg-[color-mix(in_srgb,var(--ansi-accent,var(--accent))_14%,var(--card))] px-1.5 py-0.5 text-[var(--ansi-accent,var(--accent))]">
                                            {groupSummary.todoCount}{" "}
                                            {groupSummary.todoCount === 1
                                                ? "checklist"
                                                : "checklists"}
                                        </span>
                                    ) : null}
                                </span>
                            ) : null}
                        </span>
                    }
                    trailing={
                        stepCount > 0 ? (
                            <span className="text-muted-foreground shrink-0 text-xs">
                                {expanded ? "Hide" : "Show"}
                            </span>
                        ) : null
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
                                    mediaGallery={groupMedia.gallery}
                                />
                            ))}
                        </WorkLogList>
                    </div>
                ) : null}
            </div>
            <ViewedImagesStrip viewed={groupMedia.viewed} />
            {groupRenders.length > 0 ? (
                <div className="mt-2 flex flex-col gap-2" data-html-renders="">
                    {groupRenders.map(({ itemId, render }) => (
                        <HtmlRenderFrame
                            key={`${itemId}:${render.renderId}`}
                            itemId={itemId}
                            render={render}
                        />
                    ))}
                </div>
            ) : null}
        </WorkLogBlock>
    );
});

const TimelineItemLeafRow = memo(function TimelineItemLeafRow({
    sessionKey,
    itemId,
    intermediate = false,
    pendingPlanApproval,
    isRespondingToPlan,
    onOpenFile,
    onLoadDetail,
    onRespondPlanApproval,
}: {
    sessionKey: string;
    itemId: string;
    intermediate?: boolean;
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
    // One gallery per message: an assistant's markdown and generated images open together. A user
    // message renders its text plain, so only its attachments are media.
    const gallery = useMemo(() => {
        if (item?.kind === "user_message") {
            return messageMediaItems({ attachments: item.attachments });
        }
        if (item?.kind === "assistant_message") {
            return messageMediaItems({
                markdown: item.text,
                generatedImages: item.generatedImages,
            });
        }
        return undefined;
    }, [item]);

    if (!item) return null;

    switch (item.kind) {
        case "user_message": {
            const hasText = item.text.trim() !== "" || item.textTruncated === true;
            return (
                <div className="flex flex-col items-end gap-1 py-1.5">
                    {item.attachments?.length && gallery ? (
                        <UserMessageMedia attachments={item.attachments} gallery={gallery} />
                    ) : null}
                    {hasText ? (
                        <div className="text-foreground max-w-[85%] rounded-2xl rounded-br-[5px] border border-[color-mix(in_srgb,var(--accent)_30%,var(--border))] bg-[color-mix(in_srgb,var(--accent)_13%,var(--card))] px-3.5 py-2.5 text-sm leading-relaxed break-words whitespace-pre-wrap shadow-xs select-text">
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
                    ) : null}
                </div>
            );
        }

        case "assistant_message": {
            const generated = (item.generatedImages ?? []).flatMap((image) => {
                const media = mediaItemFromFilePath(image.path);
                return media?.kind === "image" ? [media] : [];
            });
            return (
                <div
                    data-assistant-intermediate={intermediate ? "" : undefined}
                    className={
                        intermediate ? "border-border/70 my-0.5 border-l-2 py-0.5 pl-3" : "py-1.5"
                    }>
                    <SdkMarkdown
                        text={item.text}
                        isStreaming={item.streaming}
                        muted={intermediate}
                        onOpenFile={onOpenFile}
                        mediaItems={gallery}
                    />
                    {generated.length > 0 && gallery ? (
                        <div data-generated-images="" className="mt-2 flex flex-wrap gap-2">
                            {generated.map((media) => (
                                <ChatImage key={media.key} item={media} gallery={gallery} />
                            ))}
                        </div>
                    ) : null}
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
        }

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
    const queueRevision = useSdkSessionStore(
        (state) => state.sessions[sessionKey]?.queueRevision ?? 0,
    );
    const optimisticCount = useSdkSessionStore(
        (state) => state.sessions[sessionKey]?.optimisticQueuedPrompts?.length ?? 0,
    );

    useLayoutEffect(() => {
        const scroller = scrollerRef.current;
        if (scroller && pinnedRef.current) {
            scroller.scrollTop = scroller.scrollHeight;
        }
    }, [lastSequence, itemCount, queueRevision, optimisticCount, scrollerRef, pinnedRef]);

    // Keep a pinned timeline anchored to the bottom when composer autogrow shrinks the viewport.
    useLayoutEffect(() => {
        const scroller = scrollerRef.current;
        if (!scroller || typeof ResizeObserver === "undefined") return undefined;
        const observer = new ResizeObserver(() => {
            if (pinnedRef.current) {
                scroller.scrollTop = scroller.scrollHeight;
            }
        });
        observer.observe(scroller);
        return () => observer.disconnect();
    }, [scrollerRef, pinnedRef]);

    return null;
}

export interface SdkTimelineProps {
    sessionKey: string;
    workspaceRoot?: string;
    /** Hide thinking steps, tool calls, and commands; show only a minimal working indicator. */
    hideWorkDetails?: boolean;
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
    /** Rendered inside the scrollable timeline column after the last message (e.g. queued prompts). */
    footer?: ReactNode;
    className?: string;
}

export const SdkTimeline = memo(function SdkTimeline({
    sessionKey,
    workspaceRoot,
    hideWorkDetails = false,
    linkedPlanApprovals,
    respondingRequestIds,
    onLoadOlderHistory,
    onOpenFile,
    onOpenDiff,
    onLoadDetail,
    onRespondPlanApproval,
    footer,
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
    const showMinimalWorking = useSdkSessionStore((state) => {
        if (!hideWorkDetails) return false;
        const session = state.sessions[sessionKey];
        if (!session) return false;
        const meta = session.snapshotMeta;
        const working = meta?.state === "working" || meta?.activeTurnId != null;
        return shouldShowMinimalWorkingIndicator(
            session.itemOrder,
            session.itemsById,
            working,
            session.pendingRequests.length,
        );
    });
    const planItemRefsKey = useSdkSessionStore((state) => {
        if (linkedPlanApprovals) return "";
        const session = state.sessions[sessionKey];
        if (!session) return "";
        return serializePlanItemRefs(session.itemOrder, session.itemsById);
    });
    const intermediateIdsKey = useSdkSessionStore((state) => {
        const session = state.sessions[sessionKey];
        if (!session) return "";
        return [
            ...findIntermediateAssistantIds(
                session.itemOrder,
                session.itemsById,
                session.snapshotMeta.activeTurnId,
            ),
        ].join("\0");
    });

    const scrollerRef = useRef<HTMLDivElement>(null);
    const pinnedRef = useRef(true);
    const prevScrollHeightRef = useRef<number | null>(null);
    const [showJumpToLatest, setShowJumpToLatest] = useState(false);

    const segments = useMemo(
        () => buildTimelineSegments(itemOrder, itemKinds),
        [itemOrder, itemKinds],
    );
    const intermediateAssistantIds = useMemo(
        () => (intermediateIdsKey ? new Set(intermediateIdsKey.split("\0")) : EMPTY_ID_SET),
        [intermediateIdsKey],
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

                {segments.length === 0 && !showMinimalWorking && !footer ? (
                    <div className="text-muted-foreground flex h-full min-h-32 items-center justify-center text-sm">
                        Send a prompt to start the conversation.
                    </div>
                ) : (
                    <div className="mx-auto flex w-full max-w-3xl flex-col gap-1">
                        {segments.map((segment) => {
                            if (segment.type === "work_group") {
                                if (hideWorkDetails) {
                                    return (
                                        <WorkGroupOutputsOnly
                                            key={segment.groupKey}
                                            sessionKey={sessionKey}
                                            itemIds={segment.itemIds}
                                        />
                                    );
                                }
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
                                    intermediate={intermediateAssistantIds.has(segment.itemId)}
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
                        {showMinimalWorking ? (
                            <div
                                data-testid="sdk-minimal-working"
                                role="status"
                                aria-live="polite"
                                className="text-muted-foreground flex items-center gap-2 py-2 text-xs">
                                <span
                                    aria-hidden="true"
                                    className="bg-accent inline-block size-2 animate-pulse rounded-full"
                                />
                                <span>Working…</span>
                            </div>
                        ) : null}
                        {footer}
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
