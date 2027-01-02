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
    SdkAssistantMessageItem,
    SdkImageAttachment,
    SdkItemDeltaField,
    SdkPendingApprovalRequest,
    SdkPendingRequest,
    SdkTurnItem,
} from "@taskflow/shared";
import { useSdkSessionStore } from "../store/sdk-session-store";
import { MessageSender } from "./MessageSender";
import { SdkMarkdown } from "../markdown/SdkMarkdown";
import { SdkProposedPlanCard } from "./SdkProposedPlanCard";
import { SdkSecretRequestRow } from "./SdkSecretRequestRow";
import { SdkToolCallCard } from "./SdkToolCallCard";
import {
    buildTimelineSegments,
    findFoldedNoteIds,
    isToolItem,
    shouldShowMinimalWorkingIndicator,
    summarizeWorkGroup,
    workGroupCountLabels,
} from "../timeline/segments";
import { steerLabel } from "../timeline/steer-label";
import { secretAnswerRow, secretRequestOutcome } from "../requests/secret-requests";
import { WorkLogBlock, WorkLogButton, WorkLogList } from "./WorkLog";
import {
    deserializePlanItemRefs,
    matchPlanApprovalsToItems,
    serializePlanItemRefs,
} from "./plan-approval-link";
import { cn } from "../utils/cn";
import { Reveal, revealTiming } from "../utils/Reveal";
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

const NO_MEDIA_ITEMS: MediaItem[] = [];
const EMPTY_IDS: readonly string[] = [];

function sameItemsForIds(
    itemIds: readonly string[],
    prevIds: readonly string[],
    prevItems: readonly (SdkTurnItem | undefined)[],
    itemsById: Record<string, SdkTurnItem>,
): boolean {
    if (itemIds.length !== prevIds.length) return false;
    for (let i = 0; i < itemIds.length; i++) {
        if (itemIds[i] !== prevIds[i] || itemsById[itemIds[i]] !== prevItems[i]) return false;
    }
    return true;
}

function AssistantMessage({
    item,
    muted,
    loadingText,
    onOpenFile,
    onLoadDetail,
}: {
    item: SdkAssistantMessageItem;
    /** A note between steps, not a reply. */
    muted: boolean;
    loadingText: boolean;
    onOpenFile?: (path: string, line?: number) => void;
    onLoadDetail?: (itemId: string, field: SdkItemDeltaField) => void;
}) {
    // One gallery per message: its markdown and generated images open together.
    // Serialize to a string key so streaming text deltas without media changes keep
    // the exact same array reference and do not invalidate MarkdownMessageContext.
    const galleryJson = useMemo(() => {
        const items = messageMediaItems({
            markdown: item.text,
            generatedImages: item.generatedImages,
        });
        return items.length === 0 ? "" : JSON.stringify(items);
    }, [item.text, item.generatedImages]);
    const gallery = useMemo<MediaItem[]>(
        () => (galleryJson ? (JSON.parse(galleryJson) as MediaItem[]) : NO_MEDIA_ITEMS),
        [galleryJson],
    );
    const generated = (item.generatedImages ?? []).flatMap((image) => {
        const media = mediaItemFromFilePath(image.path);
        return media?.kind === "image" ? [media] : [];
    });
    return (
        <div className={muted ? "py-0.5" : "py-1.5"}>
            <SdkMarkdown
                text={item.text}
                isStreaming={item.streaming}
                muted={muted}
                onOpenFile={onOpenFile}
                mediaItems={gallery}
            />
            {generated.length > 0 ? (
                <div data-generated-images="" className="mt-2 flex flex-wrap gap-2">
                    {generated.map((media) => (
                        <ChatImage key={media.key} item={media} gallery={gallery} />
                    ))}
                </div>
            ) : null}
            {item.textTruncated ? (
                item.streaming ? (
                    <div className="text-muted-foreground mt-1.5 text-xs italic">
                        Response truncated while streaming — full message available once finished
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

    if (item.kind === "assistant_message") {
        return (
            <div data-work-note="" className="px-1">
                <AssistantMessage
                    item={item}
                    muted
                    loadingText={loadingField === "text"}
                    onOpenFile={onOpenFile}
                    onLoadDetail={onLoadDetail}
                />
            </div>
        );
    }

    return null;
});

const WorkGroupOutputsOnly = memo(function WorkGroupOutputsOnly({
    sessionKey,
    itemIdsKey,
}: {
    sessionKey: string;
    itemIdsKey: string;
}) {
    const itemIds = useMemo(() => (itemIdsKey ? itemIdsKey.split("\0") : EMPTY_IDS), [itemIdsKey]);
    const cacheRef = useRef<{
        itemIds: readonly string[];
        items: (SdkTurnItem | undefined)[];
        outputImagesKey: string;
        rendersKey: string;
    } | null>(null);

    const { outputImagesKey, rendersKey } = useSdkSessionStore(
        useShallow((state) => {
            const itemsById = state.sessions[sessionKey]?.itemsById ?? {};
            const cached = cacheRef.current;
            if (cached && sameItemsForIds(itemIds, cached.itemIds, cached.items, itemsById)) {
                return {
                    outputImagesKey: cached.outputImagesKey,
                    rendersKey: cached.rendersKey,
                };
            }
            const nextOutputImagesKey = JSON.stringify(
                collectWorkGroupMedia(itemIds, itemsById).outputImages,
            );
            const nextRendersKey = JSON.stringify(collectWorkGroupRenders(itemIds, itemsById));
            cacheRef.current = {
                itemIds,
                items: itemIds.map((id) => itemsById[id]),
                outputImagesKey: nextOutputImagesKey,
                rendersKey: nextRendersKey,
            };
            return { outputImagesKey: nextOutputImagesKey, rendersKey: nextRendersKey };
        }),
    );
    const outputImageItems = useMemo(() => {
        const outputImages = JSON.parse(outputImagesKey) as WorkGroupMedia["outputImages"];
        return messageMediaItems({ outputImages });
    }, [outputImagesKey]);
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
    itemIdsKey,
    hasFollowingAssistant,
    isTrailing,
    isSessionWorking,
    workspaceRoot,
    onOpenFile,
    onOpenDiff,
    onLoadDetail,
}: {
    sessionKey: string;
    itemIdsKey: string;
    hasFollowingAssistant: boolean;
    isTrailing: boolean;
    isSessionWorking: boolean;
    workspaceRoot?: string;
    onOpenFile?: (path: string, line?: number) => void;
    onOpenDiff?: (path: string) => void;
    onLoadDetail?: (itemId: string, field: SdkItemDeltaField) => void;
}) {
    const itemIds = useMemo(() => (itemIdsKey ? itemIdsKey.split("\0") : EMPTY_IDS), [itemIdsKey]);
    const [userExpanded, setUserExpanded] = useState(false);
    const cacheRef = useRef<{
        itemIds: readonly string[];
        items: (SdkTurnItem | undefined)[];
        summary: ReturnType<typeof summarizeWorkGroup>["counts"] & {
            active: boolean;
            preview: string;
            stepCount: number;
            noteCount: number;
        };
        mediaKey: string;
        rendersKey: string;
    } | null>(null);

    const groupDerived = useSdkSessionStore(
        useShallow((state) => {
            const itemsById = state.sessions[sessionKey]?.itemsById ?? {};
            const cached = cacheRef.current;
            if (cached && sameItemsForIds(itemIds, cached.itemIds, cached.items, itemsById)) {
                return {
                    ...cached.summary,
                    mediaKey: cached.mediaKey,
                    rendersKey: cached.rendersKey,
                };
            }
            const summary = summarizeWorkGroup(itemIds, itemsById);
            const nextSummary = {
                active: summary.active,
                preview: summary.preview,
                stepCount: summary.stepIds.length,
                noteCount: summary.noteCount,
                ...summary.counts,
            };
            const nextMediaKey = JSON.stringify(collectWorkGroupMedia(itemIds, itemsById));
            const nextRendersKey = JSON.stringify(collectWorkGroupRenders(itemIds, itemsById));
            cacheRef.current = {
                itemIds,
                items: itemIds.map((id) => itemsById[id]),
                summary: nextSummary,
                mediaKey: nextMediaKey,
                rendersKey: nextRendersKey,
            };
            return {
                ...nextSummary,
                mediaKey: nextMediaKey,
                rendersKey: nextRendersKey,
            };
        }),
    );

    const groupSummary = groupDerived;
    const { mediaKey, rendersKey } = groupDerived;
    const groupMedia = useMemo(() => {
        const media = JSON.parse(mediaKey) as WorkGroupMedia;
        const gallery = messageMediaItems({
            viewedPaths: media.viewed.filter((entry) => !entry.pending).map((entry) => entry.path),
            outputImages: media.outputImages,
        });
        return { viewed: media.viewed, gallery };
    }, [mediaKey]);

    const groupRenders = useMemo(() => JSON.parse(rendersKey) as WorkGroupRender[], [rendersKey]);

    const isActivelyRunning =
        groupSummary.active || (isTrailing && isSessionWorking && !hasFollowingAssistant);
    const { stepCount, noteCount } = groupSummary;
    const canOpen = stepCount + noteCount > 0;
    // Finished reasoning on its own leaves nothing to show.
    if (!canOpen && !isActivelyRunning) return null;
    // Steps stay folded until asked for: the header's live status is enough while it runs.
    const expanded = canOpen && userExpanded;

    const stepLabel = stepCount === 1 ? "1 step" : `${stepCount} steps`;
    const headerTitle =
        stepCount === 0
            ? isActivelyRunning
                ? "Thinking…"
                : "Notes"
            : isActivelyRunning
              ? `Working · ${stepLabel}`
              : `Worked through ${stepLabel}`;
    // What it does now while it runs, what it did once it is done.
    const details = isActivelyRunning
        ? [stepCount === 0 ? "" : groupSummary.preview].filter(Boolean)
        : workGroupCountLabels(groupSummary);

    return (
        <WorkLogBlock layout="standalone">
            <div>
                <WorkLogButton
                    aria-expanded={canOpen ? expanded : undefined}
                    disabled={!canOpen}
                    onClick={() => setUserExpanded(!expanded)}
                    icon={
                        isActivelyRunning ? (
                            <span
                                aria-hidden="true"
                                className="bg-accent inline-block size-1.5 animate-pulse rounded-full"
                            />
                        ) : (
                            <span
                                aria-hidden="true"
                                className={cn(
                                    "text-muted-foreground/70 inline-block text-[10px] transition-transform",
                                    revealTiming(expanded),
                                    expanded && "rotate-90",
                                )}>
                                ▸
                            </span>
                        )
                    }
                    label={
                        <span className="text-muted-foreground group-hover/timeline-row:text-foreground text-xs transition-colors">
                            {[headerTitle, ...details].join(" · ")}
                        </span>
                    }
                />
                <Reveal open={expanded}>
                    <div className="border-border/60 ml-3.5 border-l pl-2">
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
                </Reveal>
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
    readOnly,
    pendingPlanApproval,
    isRespondingToPlan,
    onOpenFile,
    onLoadDetail,
    onRespondPlanApproval,
}: {
    sessionKey: string;
    itemId: string;
    readOnly: boolean;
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
    // A user message renders its text plain, so only its attachments are media.
    const gallery = useMemo(
        () =>
            item?.kind === "user_message"
                ? messageMediaItems({ attachments: item.attachments })
                : undefined,
        [item],
    );

    if (!item) return null;

    switch (item.kind) {
        case "user_message": {
            const hasText = item.text.trim() !== "" || item.textTruncated === true;
            const steer = steerLabel(item.steer);
            return (
                <div className="flex flex-col items-end gap-1 py-1.5">
                    {item.sender ? <MessageSender sender={item.sender} /> : null}
                    {item.attachments?.length && gallery ? (
                        <UserMessageMedia attachments={item.attachments} gallery={gallery} />
                    ) : null}
                    {hasText ? (
                        <div
                            className={cn(
                                "text-foreground max-w-[85%] rounded-2xl rounded-br-[5px] border px-3.5 py-2.5 text-sm leading-relaxed break-words whitespace-pre-wrap shadow-xs select-text",
                                item.sender
                                    ? "border-border bg-card"
                                    : "border-[color:var(--message-border,color-mix(in_srgb,var(--accent)_30%,var(--border)))] bg-[var(--message-fill,color-mix(in_srgb,var(--accent)_13%,var(--card)))]",
                            )}>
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
                    {steer ? (
                        <div
                            data-testid="sdk-message-steer"
                            className="text-muted-foreground px-1 text-xs">
                            {steer}
                        </div>
                    ) : null}
                </div>
            );
        }

        case "assistant_message":
            return (
                <AssistantMessage
                    item={item}
                    muted={false}
                    loadingText={loadingText}
                    onOpenFile={onOpenFile}
                    onLoadDetail={onLoadDetail}
                />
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

        case "secret_request": {
            const outcome = secretRequestOutcome(item, readOnly);
            return outcome ? <SdkSecretRequestRow label={item.label} outcome={outcome} /> : null;
        }

        case "secret_answer":
            return <SdkSecretRequestRow {...secretAnswerRow(item)} />;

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
    contentEl,
    pinnedRef,
    loadingHistory,
    prevScrollHeightRef,
}: {
    sessionKey: string;
    scrollerRef: React.RefObject<HTMLDivElement | null>;
    contentEl: HTMLDivElement | null;
    pinnedRef: React.RefObject<boolean>;
    loadingHistory: boolean;
    prevScrollHeightRef: React.RefObject<number | null>;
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

    const loadingHistoryRef = useRef(loadingHistory);
    const rafRef = useRef<number | null>(null);

    useLayoutEffect(() => {
        loadingHistoryRef.current = loadingHistory;
    }, [loadingHistory]);

    const scheduleScrollToBottom = useCallback(() => {
        if (rafRef.current !== null) return;
        const run = () => {
            rafRef.current = null;
            const scroller = scrollerRef.current;
            if (
                scroller &&
                pinnedRef.current &&
                !loadingHistoryRef.current &&
                prevScrollHeightRef.current === null
            ) {
                scroller.scrollTop = scroller.scrollHeight;
            }
        };
        if (typeof requestAnimationFrame === "function") {
            rafRef.current = requestAnimationFrame(run);
        } else {
            run();
        }
    }, [scrollerRef, pinnedRef, prevScrollHeightRef]);

    useLayoutEffect(() => {
        return () => {
            if (rafRef.current !== null && typeof cancelAnimationFrame === "function") {
                cancelAnimationFrame(rafRef.current);
                rafRef.current = null;
            }
        };
    }, []);

    useLayoutEffect(() => {
        if (
            pinnedRef.current &&
            !loadingHistoryRef.current &&
            prevScrollHeightRef.current === null
        ) {
            scheduleScrollToBottom();
        }
    }, [
        lastSequence,
        itemCount,
        queueRevision,
        optimisticCount,
        pinnedRef,
        prevScrollHeightRef,
        scheduleScrollToBottom,
    ]);

    // Keep a pinned timeline anchored to the bottom when the viewport shrinks, the space kept
    // for the floating composer grows, or async content (HTML renders, images, details) expands.
    useLayoutEffect(() => {
        const scroller = scrollerRef.current;
        if (!scroller || typeof ResizeObserver === "undefined") return undefined;
        const observer = new ResizeObserver(() => {
            if (
                pinnedRef.current &&
                !loadingHistoryRef.current &&
                prevScrollHeightRef.current === null
            ) {
                scheduleScrollToBottom();
            }
        });
        observer.observe(scroller);
        if (contentEl) observer.observe(contentEl);
        return () => observer.disconnect();
    }, [scrollerRef, contentEl, pinnedRef, prevScrollHeightRef, scheduleScrollToBottom]);

    return null;
}

/** Leaves `--sdk-floating-height` free at the bottom for what the host floats over it. */
export interface SdkTimelineProps {
    sessionKey: string;
    workspaceRoot?: string;
    /** Hide thinking steps, tool calls, and commands; show only a minimal working indicator. */
    hideWorkDetails?: boolean;
    /** The chat isn't live: a key request nobody answered has no card, so its row says it. */
    readOnly?: boolean;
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
    readOnly = false,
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
    const foldedNoteIdsKey = useSdkSessionStore((state) => {
        const session = state.sessions[sessionKey];
        if (!session) return "";
        return [...findFoldedNoteIds(session.itemOrder, session.itemsById)].join("\0");
    });

    const scrollerRef = useRef<HTMLDivElement>(null);
    const [contentEl, setContentEl] = useState<HTMLDivElement | null>(null);
    const pinnedRef = useRef(true);
    const prevScrollHeightRef = useRef<number | null>(null);
    const [showJumpToLatest, setShowJumpToLatest] = useState(false);

    const segments = useMemo(
        () =>
            buildTimelineSegments(
                itemOrder,
                itemKinds,
                foldedNoteIdsKey ? new Set(foldedNoteIdsKey.split("\0")) : undefined,
            ),
        [itemOrder, itemKinds, foldedNoteIdsKey],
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
                className="flex-1 scroll-pb-[var(--sdk-floating-height,0px)] overflow-y-auto overscroll-contain px-3 pt-3 pb-[calc(var(--sdk-floating-height,0px)+12px)] sm:px-4">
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
                    <div
                        ref={setContentEl}
                        className="mx-auto flex w-full max-w-3xl flex-col gap-1">
                        {segments.map((segment) => {
                            if (segment.type === "work_group") {
                                const itemIdsKey = segment.itemIds.join("\0");
                                if (hideWorkDetails) {
                                    return (
                                        <WorkGroupOutputsOnly
                                            key={segment.groupKey}
                                            sessionKey={sessionKey}
                                            itemIdsKey={itemIdsKey}
                                        />
                                    );
                                }
                                return (
                                    <WorkLogGroupRow
                                        key={segment.groupKey}
                                        sessionKey={sessionKey}
                                        itemIdsKey={itemIdsKey}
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
                                    readOnly={readOnly}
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
                <div className="pointer-events-none absolute inset-x-0 bottom-[calc(var(--sdk-floating-height,0px)+12px)] flex justify-center">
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
                contentEl={contentEl}
                pinnedRef={pinnedRef}
                loadingHistory={loadingHistory}
                prevScrollHeightRef={prevScrollHeightRef}
            />
        </div>
    );
});
