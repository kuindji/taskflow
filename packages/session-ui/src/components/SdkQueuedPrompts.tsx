import { memo, useEffect, useId, useMemo, useRef, useState } from "react";
import {
    isSdkSlashCommandPrompt,
    type SdkImageAttachment,
    type SdkQueuedPrompt,
} from "@taskflow/shared";
import type { SdkOptimisticQueuedPrompt } from "../store/sdk-session-store";
import { MessageSender } from "./MessageSender";
import { ChatThumbnail } from "../media/ChatThumbnail";
import { localMediaItem, messageMediaItems } from "../media/media-items";
import { useSessionMedia } from "../media/media-context";
import { cn } from "../utils/cn";

const QUEUE_VISIBLE_ROWS = 3;

export interface SdkQueuedPromptsProps {
    queuedPrompts: readonly SdkQueuedPrompt[];
    optimisticQueuedPrompts?: readonly SdkOptimisticQueuedPrompt[];
    queueHeld: boolean;
    isRunning: boolean;
    activeSteering?: boolean;
    pendingRequestsCount: number;
    editingPromptId?: string | null;
    readOnly?: boolean;
    isMac?: boolean;
    onEdit?: (prompt: SdkQueuedPrompt) => void;
    onCancelEdit?: () => void;
    onRemove?: (promptId: string) => Promise<void> | void;
    onReorder?: (promptId: string, beforePromptId: string | null) => Promise<void> | void;
    onSendNow?: (promptId: string) => Promise<void> | void;
}

interface RenderedQueueRow {
    key: string;
    prompt: SdkQueuedPrompt | null;
    promptId: string | null;
    serverIndex: number | null;
    text: string;
    attachments: readonly SdkImageAttachment[];
    optimisticPreviews?: SdkOptimisticQueuedPrompt["previewImages"];
    pending: boolean;
    uncertain: boolean;
}

function QueuedThumbnails({
    attachments,
    optimisticPreviews,
}: {
    attachments: readonly SdkImageAttachment[];
    optimisticPreviews?: SdkOptimisticQueuedPrompt["previewImages"];
}) {
    const media = useSessionMedia();
    const closeViewer = media?.closeViewer;
    const optimisticGallery = useMemo(
        () =>
            optimisticPreviews && optimisticPreviews.length > 0
                ? optimisticPreviews.map((p) => localMediaItem(p.previewUrl, p.name, "image/png"))
                : null,
        [optimisticPreviews],
    );
    const openedGalleryRef = useRef<ReturnType<typeof localMediaItem>[] | null>(null);
    useEffect(() => {
        return () => {
            if (openedGalleryRef.current) {
                closeViewer?.(openedGalleryRef.current);
                openedGalleryRef.current = null;
            }
        };
    }, [closeViewer, optimisticGallery]);
    if (attachments.length > 0) {
        const gallery = messageMediaItems({ attachments: [...attachments] });
        return (
            <div className="flex flex-wrap items-center gap-1.5">
                {attachments.map((att, idx) => {
                    const item = gallery[idx];
                    if (!item) return null;
                    return (
                        <ChatThumbnail
                            key={att.id}
                            item={item}
                            gallery={gallery}
                            maxHeight={40}
                            knownSize={
                                att.width && att.height
                                    ? { width: att.width, height: att.height }
                                    : undefined
                            }
                            fit="cover"
                            className="size-10 rounded-md"
                        />
                    );
                })}
            </div>
        );
    }
    if (optimisticPreviews && optimisticPreviews.length > 0 && optimisticGallery) {
        return (
            <div className="flex flex-wrap items-center gap-1.5">
                {optimisticPreviews.map((preview, idx) => (
                    <button
                        key={preview.id}
                        type="button"
                        aria-label={`Preview ${preview.name}`}
                        onClick={() => {
                            openedGalleryRef.current = optimisticGallery;
                            media?.openViewer?.(optimisticGallery, idx);
                        }}
                        className="border-border/70 bg-background size-10 overflow-hidden rounded-md border">
                        <img
                            src={preview.previewUrl}
                            alt={preview.name}
                            className="size-full object-cover"
                        />
                    </button>
                ))}
            </div>
        );
    }
    return null;
}

export const SdkQueuedPrompts = memo(function SdkQueuedPrompts({
    queuedPrompts,
    optimisticQueuedPrompts = [],
    queueHeld,
    isRunning,
    activeSteering = false,
    pendingRequestsCount,
    editingPromptId = null,
    readOnly = false,
    isMac = false,
    onEdit,
    onCancelEdit,
    onRemove,
    onReorder,
    onSendNow,
}: SdkQueuedPromptsProps) {
    const [showAll, setShowAll] = useState(false);
    const [busyPromptId, setBusyPromptId] = useState<string | null>(null);
    const listId = useId();

    const serverClientIds = new Set<string>();
    for (const p of queuedPrompts) {
        if (p.clientMessageId) serverClientIds.add(p.clientMessageId);
    }

    const rows: RenderedQueueRow[] = [
        ...queuedPrompts.map((prompt, serverIndex) => ({
            key: prompt.id,
            prompt,
            promptId: prompt.id,
            serverIndex,
            text: prompt.text,
            attachments: prompt.attachments ?? [],
            pending: false,
            uncertain: prompt.deliveryState === "uncertain",
        })),
        ...optimisticQueuedPrompts
            .filter((opt) => !serverClientIds.has(opt.clientMessageId))
            .map((opt) => ({
                key: opt.clientMessageId,
                prompt: null,
                promptId: null,
                serverIndex: null,
                text: opt.text,
                attachments: [],
                optimisticPreviews: opt.previewImages,
                pending: true,
                uncertain: false,
            })),
    ];

    if (rows.length === 0) return null;

    const collapsible = rows.length > QUEUE_VISIBLE_ROWS;
    const visibleRows = collapsible && !showAll ? rows.slice(0, QUEUE_VISIBLE_ROWS - 1) : rows;
    const shortcutLabel = isMac ? "⌘⇧↵" : "Ctrl+Shift+↵";

    const canSendRow = (row: RenderedQueueRow): boolean => {
        if (readOnly || row.promptId === null) return false;
        if (!isRunning && queueHeld) return true;
        if (
            isRunning &&
            activeSteering &&
            pendingRequestsCount === 0 &&
            !queueHeld &&
            // An agent's message can't be a command: a line that names the sender goes in front.
            (row.prompt?.sender || !isSdkSlashCommandPrompt(row.text))
        ) {
            return true;
        }
        return false;
    };

    const runAction = async (promptId: string, fn: () => Promise<void> | void) => {
        if (busyPromptId !== null) return;
        setBusyPromptId(promptId);
        try {
            await fn();
        } finally {
            setBusyPromptId(null);
        }
    };

    return (
        <section
            aria-label={`${rows.length} queued ${rows.length === 1 ? "message" : "messages"}`}
            data-sdk-queued-prompts="true"
            className="relative mt-2 flex w-full flex-col gap-2 pb-1">
            <span className="sr-only" aria-live="polite">
                {`${rows.length} queued`}
            </span>

            {queueHeld && !isRunning ? (
                <div
                    data-testid="sdk-queue-paused-label"
                    className="text-muted-foreground flex justify-end pe-1 text-[11px] font-medium">
                    Queue paused
                </div>
            ) : null}

            <ol id={listId} className="flex flex-col items-end gap-2.5">
                {visibleRows.map((row, position) => {
                    const isEditing = row.promptId !== null && row.promptId === editingPromptId;
                    const rowBusy = busyPromptId !== null;
                    const showSendNow = canSendRow(row) && !isEditing;
                    const serverIndex = row.serverIndex;
                    const canMoveUp = serverIndex !== null && serverIndex > 0;
                    const canMoveDown =
                        serverIndex !== null && serverIndex < queuedPrompts.length - 1;
                    const lastCollapsedRow =
                        collapsible && !showAll && position === visibleRows.length - 1;

                    return (
                        <li
                            key={row.key}
                            data-testid="sdk-queued-prompt-row"
                            aria-label={`Queued message ${position + 1} of ${rows.length}, not sent`}
                            aria-posinset={position + 1}
                            aria-setsize={rows.length}
                            aria-current={isEditing ? "true" : undefined}
                            className="group/queued flex w-full flex-col items-end gap-1">
                            {row.prompt?.sender ? (
                                <MessageSender sender={row.prompt.sender} />
                            ) : null}
                            <div
                                className={cn(
                                    "flex max-w-[85%] min-w-0 flex-col gap-2 rounded-2xl border border-dashed px-3.5 py-2 text-sm leading-5",
                                    isEditing
                                        ? "border-accent/70 text-foreground"
                                        : row.uncertain
                                          ? "border-warning/70 text-foreground"
                                          : "border-muted-foreground/40 text-muted-foreground",
                                )}>
                                {row.uncertain ? (
                                    <span
                                        data-testid="sdk-queued-uncertain-badge"
                                        className="text-warning text-[11px] font-medium">
                                        Delivery unconfirmed
                                    </span>
                                ) : null}
                                <QueuedThumbnails
                                    attachments={row.attachments}
                                    optimisticPreviews={row.optimisticPreviews}
                                />
                                {row.text.length > 0 ? (
                                    <div className="break-words whitespace-pre-wrap">
                                        {row.text}
                                    </div>
                                ) : null}
                            </div>

                            {!readOnly ? (
                                <div className="text-muted-foreground flex items-center gap-1 pe-1 text-xs">
                                    {row.pending ? (
                                        <span className="inline-flex items-center gap-1 px-1">
                                            <svg
                                                aria-hidden="true"
                                                viewBox="0 0 24 24"
                                                fill="none"
                                                stroke="currentColor"
                                                strokeWidth="2"
                                                strokeLinecap="round"
                                                strokeLinejoin="round"
                                                className="size-3">
                                                <circle cx="12" cy="12" r="10" />
                                                <polyline points="12 6 12 12 16 14" />
                                            </svg>
                                            <span>Saving</span>
                                        </span>
                                    ) : isEditing ? (
                                        <>
                                            <span className="text-foreground px-1 font-medium">
                                                Editing in the composer
                                            </span>
                                            <button
                                                type="button"
                                                onClick={() => onCancelEdit?.()}
                                                className="hover:bg-secondary/70 hover:text-foreground focus-visible:ring-ring rounded-md px-1.5 py-0.5 text-xs transition-colors focus-visible:ring-2 focus-visible:outline-none">
                                                Cancel
                                            </button>
                                        </>
                                    ) : (
                                        <>
                                            {queuedPrompts.length > 1 && serverIndex !== null ? (
                                                <span className="flex items-center gap-0.5 opacity-0 transition-opacity duration-150 group-hover/queued:opacity-100 focus-within:opacity-100 [@media(pointer:coarse)]:opacity-100">
                                                    <button
                                                        type="button"
                                                        aria-label="Move queued message up"
                                                        title="Move up"
                                                        disabled={!canMoveUp || rowBusy}
                                                        onClick={() => {
                                                            const id = row.promptId;
                                                            if (id === null || !canMoveUp) {
                                                                return;
                                                            }
                                                            const beforeId =
                                                                queuedPrompts[serverIndex - 1]
                                                                    ?.id ?? null;
                                                            void runAction(id, () =>
                                                                onReorder?.(id, beforeId),
                                                            );
                                                        }}
                                                        className="hover:bg-secondary/70 hover:text-foreground focus-visible:ring-ring inline-flex size-6 items-center justify-center rounded-md transition-colors focus-visible:ring-2 focus-visible:outline-none disabled:pointer-events-none disabled:opacity-35">
                                                        <svg
                                                            aria-hidden="true"
                                                            viewBox="0 0 24 24"
                                                            fill="none"
                                                            stroke="currentColor"
                                                            strokeWidth="2"
                                                            strokeLinecap="round"
                                                            strokeLinejoin="round"
                                                            className="size-3.5">
                                                            <path d="m18 15-6-6-6 6" />
                                                        </svg>
                                                    </button>
                                                    <button
                                                        type="button"
                                                        aria-label="Move queued message down"
                                                        title="Move down"
                                                        disabled={!canMoveDown || rowBusy}
                                                        onClick={() => {
                                                            const id = row.promptId;
                                                            if (id === null || !canMoveDown) {
                                                                return;
                                                            }
                                                            if (lastCollapsedRow) setShowAll(true);
                                                            const beforeId =
                                                                queuedPrompts[serverIndex + 2]
                                                                    ?.id ?? null;
                                                            void runAction(id, () =>
                                                                onReorder?.(id, beforeId),
                                                            );
                                                        }}
                                                        className="hover:bg-secondary/70 hover:text-foreground focus-visible:ring-ring inline-flex size-6 items-center justify-center rounded-md transition-colors focus-visible:ring-2 focus-visible:outline-none disabled:pointer-events-none disabled:opacity-35">
                                                        <svg
                                                            aria-hidden="true"
                                                            viewBox="0 0 24 24"
                                                            fill="none"
                                                            stroke="currentColor"
                                                            strokeWidth="2"
                                                            strokeLinecap="round"
                                                            strokeLinejoin="round"
                                                            className="size-3.5">
                                                            <path d="m6 9 6 6 6-6" />
                                                        </svg>
                                                    </button>
                                                </span>
                                            ) : null}

                                            {showSendNow ? (
                                                <button
                                                    type="button"
                                                    disabled={rowBusy}
                                                    title={
                                                        !isRunning && queueHeld
                                                            ? `Start a turn with this message${serverIndex === 0 ? ` (${shortcutLabel})` : ""}`
                                                            : `Send into the current turn${serverIndex === 0 ? ` (${shortcutLabel})` : ""}`
                                                    }
                                                    onClick={() => {
                                                        const id = row.promptId;
                                                        if (id === null) return;
                                                        void runAction(id, () => onSendNow?.(id));
                                                    }}
                                                    className="hover:bg-secondary/70 hover:text-foreground focus-visible:ring-ring inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-xs font-medium transition-colors focus-visible:ring-2 focus-visible:outline-none disabled:pointer-events-none disabled:opacity-40">
                                                    <svg
                                                        aria-hidden="true"
                                                        viewBox="0 0 24 24"
                                                        fill="none"
                                                        stroke="currentColor"
                                                        strokeWidth="2.2"
                                                        strokeLinecap="round"
                                                        strokeLinejoin="round"
                                                        className="size-3">
                                                        <path d="M12 19V5" />
                                                        <path d="m5 12 7-7 7 7" />
                                                    </svg>
                                                    <span>Send now</span>
                                                    {serverIndex === 0 ? (
                                                        <kbd className="border-border bg-card hidden rounded border px-1 py-0 text-[10px] font-normal sm:inline">
                                                            {shortcutLabel}
                                                        </kbd>
                                                    ) : null}
                                                </button>
                                            ) : null}

                                            <button
                                                type="button"
                                                aria-label="Edit queued message"
                                                title={
                                                    editingPromptId !== null
                                                        ? isEditing
                                                            ? "Currently editing"
                                                            : "Save or cancel current edit first"
                                                        : "Edit in the composer"
                                                }
                                                disabled={
                                                    rowBusy ||
                                                    row.prompt === null ||
                                                    editingPromptId !== null
                                                }
                                                onClick={() => {
                                                    if (row.prompt && editingPromptId === null) {
                                                        onEdit?.(row.prompt);
                                                    }
                                                }}
                                                className="hover:bg-secondary/70 hover:text-foreground focus-visible:ring-ring inline-flex size-6 items-center justify-center rounded-md transition-colors focus-visible:ring-2 focus-visible:outline-none disabled:pointer-events-none disabled:opacity-40">
                                                <svg
                                                    aria-hidden="true"
                                                    viewBox="0 0 24 24"
                                                    fill="none"
                                                    stroke="currentColor"
                                                    strokeWidth="2"
                                                    strokeLinecap="round"
                                                    strokeLinejoin="round"
                                                    className="size-3.5">
                                                    <path d="M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z" />
                                                </svg>
                                            </button>

                                            <button
                                                type="button"
                                                aria-label="Remove queued message"
                                                title="Remove from queue"
                                                disabled={rowBusy || row.promptId === null}
                                                onClick={() => {
                                                    const id = row.promptId;
                                                    if (id === null) return;
                                                    void runAction(id, () => onRemove?.(id));
                                                }}
                                                className="hover:bg-secondary/70 hover:text-foreground focus-visible:ring-ring inline-flex size-6 items-center justify-center rounded-md transition-colors focus-visible:ring-2 focus-visible:outline-none disabled:pointer-events-none disabled:opacity-40">
                                                <svg
                                                    aria-hidden="true"
                                                    viewBox="0 0 24 24"
                                                    fill="none"
                                                    stroke="currentColor"
                                                    strokeWidth="2"
                                                    strokeLinecap="round"
                                                    strokeLinejoin="round"
                                                    className="size-3.5">
                                                    <path d="M18 6 6 18" />
                                                    <path d="m6 6 12 12" />
                                                </svg>
                                            </button>
                                        </>
                                    )}
                                </div>
                            ) : null}
                        </li>
                    );
                })}
            </ol>

            {collapsible ? (
                <div className="flex justify-end pe-1">
                    <button
                        type="button"
                        aria-expanded={showAll}
                        aria-controls={listId}
                        onPointerDown={(event) => event.preventDefault()}
                        onClick={() => setShowAll((prev) => !prev)}
                        className="text-muted-foreground hover:text-foreground focus-visible:ring-ring inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-xs transition-colors focus-visible:ring-2 focus-visible:outline-none">
                        <span>{showAll ? "Show fewer" : `Show all ${rows.length} queued`}</span>
                        <svg
                            aria-hidden="true"
                            viewBox="0 0 24 24"
                            fill="none"
                            stroke="currentColor"
                            strokeWidth="2"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                            className={cn(
                                "size-3.5 transition-transform duration-150",
                                showAll && "rotate-180",
                            )}>
                            <path d="m6 9 6 6 6-6" />
                        </svg>
                    </button>
                </div>
            ) : null}
        </section>
    );
});
