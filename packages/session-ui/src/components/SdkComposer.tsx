import {
    memo,
    useCallback,
    useEffect,
    useId,
    useLayoutEffect,
    useMemo,
    useRef,
    useState,
    type ReactNode,
} from "react";
import { Popover, RadioGroup } from "radix-ui";
import {
    DEFAULT_CHAT_FOLLOW_UP_BEHAVIOR,
    isSdkSlashCommandPrompt,
    isSendableImageMime,
    SENDABLE_IMAGE_MIME_TYPES,
    type ChatNotifications,
    type SdkImageAttachment,
    type SdkPromptFollowUpMode,
    type SdkSessionConfig,
    type SdkSessionSetConfigPayload,
} from "@taskflow/shared";
import { caretAfterMerge } from "../store/draft-merge";
import type { SdkCommandsState, SdkOptimisticQueuedPreview } from "../store/sdk-session-store";
import {
    applySlashPick,
    buildSlashMenu,
    isExactCommand,
    slashOptionId,
    slashQuery,
} from "../commands/slash-menu";
import {
    buildPermissionConfigPatch,
    ensureConfigOptionPresent,
    resolvePermissionFieldValue,
} from "../config/agent-options";
import {
    CHAT_NOTIFICATION_OPTIONS,
    chatNotificationsFromOption,
    chatNotificationsToOption,
} from "../config/chat-notifications";
import type { SdkComposerConfigOptions, SdkConfigOption } from "../types";
import { canSendPrompt, type UploadFn } from "../media/attachment-drafts";
import { ComposerAttachmentStrip } from "../media/ComposerAttachmentStrip";
import {
    DRAFT_IMAGE_SCOPE,
    fetchUpload,
    queuedEditImageScope,
    useChatPaneFilePaste,
    useComposerAttachments,
    type ComposerAttachmentTarget,
    type ComposerImageStore,
} from "../media/composer-attachments";
import { useSessionMedia } from "../media/media-context";
import { localMediaItem, type MediaItem } from "../media/media-items";
import { AnimatedHeight, EASE_OUT } from "../utils/AnimatedHeight";
import { cn } from "../utils/cn";
import { SELECTED_ROW } from "../utils/selected-row";
import { FORCE_STOP_AFTER_MS } from "../timeline/segments";
import { turnKeyFor } from "../timeline/turn-key";
import { recallOptionId, type Recall } from "../store/recall";
import { SdkRecallReel } from "./SdkRecallReel";
import { SdkSlashMenu } from "./SdkSlashMenu";

export type SdkConfigPatch = Omit<SdkSessionSetConfigPayload, "sessionId">;

export interface SdkChatNotifications {
    /** Null follows the phone's own setting. */
    value: ChatNotifications | null;
    onChange: (value: ChatNotifications | null) => Promise<void> | void;
}

export interface SdkComposerSendOptions {
    mode?: SdkPromptFollowUpMode;
    promote?: boolean;
    /** The stored images behind the attachments. */
    imageIds?: string[];
    previewImages?: SdkOptimisticQueuedPreview[];
}

export interface SdkComposerEditingQueued {
    promptId: string;
    promptRevision?: number;
    existingAttachments: readonly SdkImageAttachment[];
}

export interface SdkComposerProps {
    isRunning: boolean;
    activeTurnId?: string | null;
    disabled?: boolean;
    /** An earlier message of this chat is still going out, maybe from a composer since closed. */
    submitting?: boolean;
    config?: SdkSessionConfig;
    /** The session's context size, shown small above the input; null hides it. */
    contextLabel?: string | null;
    configOptions?: SdkComposerConfigOptions;
    modelsLoading?: boolean;
    modelsError?: boolean;
    onRetryModels?: () => void;
    onOptionsOpenChange?: (open: boolean) => void;
    forceStopDelayMs?: number;
    placeholder?: string;
    value?: string;
    onValueChange?: (value: string) => void;
    clearDraftOnSend?: boolean;
    /** Default follow-up behavior when submitting while a turn is active. */
    followUpBehavior?: SdkPromptFollowUpMode;
    /** Whether steering into the currently running turn is supported and allowed. */
    canSteer?: boolean;
    /** Whether the session's queue is currently paused (e.g. after Stop or resume). */
    queueHeld?: boolean;
    /** Whether there is at least one queued message in the session. */
    hasQueuedPrompts?: boolean;
    /** Active queued-message edit target, if the user is editing a queued item. */
    editingQueued?: SdkComposerEditingQueued | null;
    onRemoveEditingAttachment?: (attachmentId: string) => void;
    onCancelEditingQueued?: () => void;
    onResumeQueue?: () => Promise<void> | void;
    onPromoteFirstQueued?: () => Promise<void> | void;
    /** `attachments`: the ready drafts' attachment ids (empty without images). */
    onSendPrompt: (
        text: string,
        attachments: string[],
        options?: SdkComposerSendOptions,
    ) => Promise<void> | void;
    onInterrupt: (force?: boolean) => Promise<void> | void;
    onSetConfig?: (patch: SdkConfigPatch) => Promise<void> | void;
    /** Phone notifications for this chat; the option is hidden without it. */
    notifications?: SdkChatNotifications;
    /** Escape in the textarea interrupts a running turn, as the Interrupt button does. */
    interruptOnEscape?: boolean;
    /** Icon for the session-options button; the host supplies it from its icon set. */
    optionsIcon?: ReactNode;
    /** The agent takes images (the snapshot's `imageInput`). */
    imageInput?: boolean;
    /**
     * Where attached images upload. Attaching is offered only with it, `imageInput`, and a media
     * context whose backend takes attachments.
     */
    attachmentTarget?: ComposerAttachmentTarget;
    /** Sends an image's bytes; `fetch` by default. */
    uploadAttachment?: UploadFn;
    /** Keeps the unsent images; without it they go when the composer closes. */
    imageStore?: ComposerImageStore;
    /**
     * The text that names these files to the agent, for the ones it can't take as images; null
     * when it can't reach them. Without it only images can be added.
     */
    filePathText?: (files: File[]) => string | null;
    /** Gets the paths of files added while a message goes out: they are for the next one. */
    onHeldPaths?: (paths: string) => void;
    /** Told of the text input, so that the host can focus it. Must be stable. */
    onInputChange?: (input: HTMLTextAreaElement | null) => void;
    /** What the agent waits for between turns, shown above the input; null when nothing. */
    waitingLabel?: string | null;
    /** Something to know before sending, shown above the input. */
    notice?: string | null;
    /** What the agent can run, for the `/` menu. */
    commands?: SdkCommandsState;
    /** The messages that Up brings back into the empty input, newest first; asked when pressed. */
    getRecallable?: () => string[];
    /** The `/` menu opened: the host refreshes `commands`. */
    onCommandsNeeded?: () => void;
    className?: string;
}

const ATTACH_ACCEPT = SENDABLE_IMAGE_MIME_TYPES.join(",");
const PAPERCLIP_PATH =
    "m16 6-8.414 8.586a2 2 0 0 0 2.829 2.829l8.414-8.586a4 4 0 1 0-5.657-5.657l-8.379 8.551a6 6 0 1 0 8.485 8.485l8.379-8.551";

function hasFiles(data: DataTransfer | null): boolean {
    return data !== null && Array.from(data.types).includes("Files");
}

function isMacPlatform(): boolean {
    if (typeof navigator === "undefined") return false;
    return /mac|iphone|ipad|ipod/i.test(navigator.platform || navigator.userAgent);
}

interface SegmentedChoicesProps {
    label: string;
    /** ID of the element that explains the choice. */
    describedBy?: string;
    options: readonly SdkConfigOption[];
    /** More options than this wrap. */
    maxColumns: number;
    disabled?: boolean;
    value: string;
    onValueChange: (value: string) => void;
}

/** One choice of a few, side by side. */
function SegmentedChoices({
    label,
    describedBy,
    options,
    maxColumns,
    disabled,
    value,
    onValueChange,
}: SegmentedChoicesProps) {
    return (
        <RadioGroup.Root
            aria-label={label}
            aria-describedby={describedBy}
            disabled={disabled}
            value={value}
            onValueChange={onValueChange}
            className={cn(
                "border-border/70 bg-background/70 gap-1 rounded-lg border p-1",
                options.length <= maxColumns ? "grid auto-cols-fr grid-flow-col" : "flex flex-wrap",
            )}>
            {options.map((opt) => (
                <RadioGroup.Item
                    key={opt.value}
                    value={opt.value}
                    className={cn(
                        "focus-visible:ring-ring cursor-pointer truncate rounded-md px-2 py-1 text-center text-xs transition-colors focus-visible:ring-2 focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-50",
                        value !== opt.value
                            ? "text-muted-foreground hover:text-foreground"
                            : opt.value === "plan"
                              ? "bg-[color-mix(in_srgb,var(--ansi-magenta,var(--accent))_14%,var(--card))] font-semibold text-[var(--ansi-magenta,var(--accent))]"
                              : ["text-foreground font-semibold", SELECTED_ROW],
                    )}>
                    {opt.label}
                </RadioGroup.Item>
            ))}
        </RadioGroup.Root>
    );
}

export const SdkComposer = memo(function SdkComposer({
    isRunning,
    activeTurnId = null,
    disabled = false,
    submitting = false,
    config,
    contextLabel = null,
    configOptions,
    modelsLoading = false,
    modelsError = false,
    onRetryModels,
    onOptionsOpenChange,
    forceStopDelayMs = FORCE_STOP_AFTER_MS,
    placeholder = "Message the agent…",
    value,
    onValueChange,
    clearDraftOnSend = true,
    followUpBehavior = DEFAULT_CHAT_FOLLOW_UP_BEHAVIOR,
    canSteer = false,
    queueHeld = false,
    hasQueuedPrompts = false,
    editingQueued = null,
    onRemoveEditingAttachment,
    onCancelEditingQueued,
    onResumeQueue,
    onPromoteFirstQueued,
    onSendPrompt,
    onInterrupt,
    onSetConfig,
    notifications,
    interruptOnEscape = false,
    optionsIcon,
    imageInput = false,
    attachmentTarget,
    uploadAttachment = fetchUpload,
    imageStore,
    filePathText,
    onHeldPaths,
    onInputChange,
    waitingLabel = null,
    notice = null,
    commands,
    getRecallable,
    onCommandsNeeded,
    className,
}: SdkComposerProps) {
    const [optionsOpen, setOptionsOpen] = useState(false);
    const [uncontrolledText, setUncontrolledText] = useState("");
    const [isMultiline, setIsMultiline] = useState(false);
    const [isDragOver, setIsDragOver] = useState(false);
    const [isTextareaFocused, setIsTextareaFocused] = useState(false);
    const uncontrolledRevRef = useRef(0);
    const ownText = value ?? uncontrolledText;
    /** An earlier message in the input. The host has it as the draft once it is edited or sent. */
    const [recall, setRecall] = useState<Recall | null>(null);
    // Another device wrote a draft meanwhile, or a queued message is edited now.
    if (recall && (ownText || editingQueued || disabled)) setRecall(null);
    const recalled = recall?.messages[recall.index];
    const text = ownText || (recalled ?? "");
    const updateText = useCallback(
        (next: string) => {
            setRecall(null);
            if (onValueChange) {
                onValueChange(next);
            } else {
                uncontrolledRevRef.current += 1;
                setUncontrolledText(next);
            }
        },
        [onValueChange],
    );
    const [sending, setSending] = useState(false);
    const [interruptedTurnKey, setInterruptedTurnKey] = useState<string | null>(null);
    const [forceReadyTurnKey, setForceReadyTurnKey] = useState<string | null>(null);
    const textareaRef = useRef<HTMLTextAreaElement>(null);
    useEffect(() => {
        onInputChange?.(textareaRef.current);
        return () => onInputChange?.(null);
    }, [onInputChange]);
    const rootRef = useRef<HTMLDivElement>(null);
    const [capsule, setCapsule] = useState<HTMLDivElement | null>(null);
    const fileInputRef = useRef<HTMLInputElement>(null);

    /** The caret, with the text it was in: the host can swap the draft without a caret event. */
    const [slashCaret, setSlashCaret] = useState<{ text: string; caret: number } | null>(null);
    /** The selection by the owner's last step, or by the last render. */
    const selectionRef = useRef<{ text: string; start: number; end: number } | null>(null);
    const trackCaret = ({ value: nextText, selectionStart, selectionEnd }: HTMLTextAreaElement) => {
        selectionRef.current = { text: nextText, start: selectionStart, end: selectionEnd };
        setSlashCaret((prev) => {
            // Only a draft that starts with a slash can open the menu, and a selection has no caret.
            if (!nextText.startsWith("/") || selectionStart !== selectionEnd) return null;
            if (prev?.text === nextText && prev.caret === selectionEnd) return prev;
            return { text: nextText, caret: selectionEnd };
        });
    };
    const [slashDismissed, setSlashDismissed] = useState(false);
    if (slashDismissed && !text.startsWith("/")) setSlashDismissed(false);
    const slashWord =
        slashCaret?.text === text &&
        recall === null &&
        isTextareaFocused &&
        !slashDismissed &&
        !disabled &&
        !sending
            ? slashQuery(text, slashCaret.caret)
            : null;
    const slashWanted = slashWord !== null;
    const onCommandsNeededRef = useRef(onCommandsNeeded);
    useEffect(() => {
        onCommandsNeededRef.current = onCommandsNeeded;
    }, [onCommandsNeeded]);
    useEffect(() => {
        if (slashWanted) onCommandsNeededRef.current?.();
    }, [slashWanted]);

    const slashRows = useMemo(
        () =>
            slashWord === null || !commands || commands.status === "failed"
                ? []
                : buildSlashMenu(commands.commands, slashWord),
        [commands, slashWord],
    );
    const slashLoading =
        slashWanted && commands?.status === "loading" && commands.commands.length === 0;
    const slashOpen = slashLoading || slashRows.length > 0;
    const slashNameAt = (row: number) => {
        const entry = slashRows[row];
        return entry?.type === "command" ? entry.command.name : null;
    };
    /** The row moved to; null until then, and again once the query changes or the menu closes. */
    const [slashHighlight, setSlashHighlight] = useState<{
        query: string;
        row: number;
        name: string;
    } | null>(null);
    if (slashHighlight && slashHighlight.query !== slashWord) setSlashHighlight(null);
    const findSlashIndex = () => {
        if (slashHighlight?.query === slashWord) {
            const { row, name } = slashHighlight;
            if (slashNameAt(row) === name) return row;
            // A refreshed list can move the command to another row.
            const moved = slashRows.findIndex((_, index) => slashNameAt(index) === name);
            if (moved !== -1) return moved;
        }
        return slashRows.findIndex((entry) => entry.type === "command");
    };
    const slashIndex = findSlashIndex();
    const highlightSlash = (row: number) => {
        const name = slashNameAt(row);
        if (slashWord !== null && name !== null) setSlashHighlight({ query: slashWord, row, name });
    };
    /** Moves the highlight one command up or down, over headings; it stays put at the ends. */
    const moveSlashHighlight = (step: 1 | -1) => {
        let row = slashIndex + step;
        while (slashRows[row]?.type === "heading") row += step;
        highlightSlash(row);
    };
    const slashListboxId = useId();
    const recallListboxId = useId();
    const notificationsHintId = useId();

    /** Where an insertion puts the caret, once the textarea shows its text. */
    const nextCaretRef = useRef<{ text: string; caret: number } | null>(null);
    useLayoutEffect(() => {
        const next = nextCaretRef.current;
        const textarea = textareaRef.current;
        if (!textarea) return;
        const { value: shown } = textarea;
        const known = selectionRef.current;
        if (next?.text === shown) {
            nextCaretRef.current = null;
            textarea.setSelectionRange(next.caret, next.caret);
        } else if (!known) {
            // The owner goes on with the text; a browser would put the caret before it.
            textarea.setSelectionRange(shown.length, shown.length);
        } else if (known.text !== shown && document.activeElement === textarea) {
            // Another device changed the text, and the browser moved the caret to its end.
            const [start, end] = [known.start, known.end].map((caret) =>
                caretAfterMerge(known.text, shown, caret),
            );
            textarea.setSelectionRange(start, end);
        }
        const { selectionStart: start, selectionEnd: end } = textarea;
        selectionRef.current = { text: shown, start, end };
    });
    const pickSlashCommand = (name: string) => {
        const picked = applySlashPick(text, name);
        nextCaretRef.current = picked;
        setSlashCaret(picked);
        updateText(picked.text);
        textareaRef.current?.focus();
    };
    /** Puts `inserted` at the caret as a word of its own. */
    const insertText = useCallback(
        (inserted: string) => {
            const textarea = textareaRef.current;
            if (!textarea) return;
            const before = textarea.value.slice(0, textarea.selectionStart);
            const after = textarea.value.slice(textarea.selectionEnd);
            const head = `${before}${/\S$/.test(before) ? " " : ""}${inserted}${/^\s/.test(after) ? "" : " "}`;
            nextCaretRef.current = { text: head + after, caret: head.length };
            updateText(head + after);
            textarea.focus();
        },
        [updateText],
    );

    const media = useSessionMedia();
    const canAttach = imageInput && media?.attachmentsSupported === true;
    const openViewer = media?.openViewer;
    const closeViewer = media?.closeViewer;
    /** The draft gallery last handed to the viewer, and the preview URLs its items hold. */
    const viewedDraftsRef = useRef<{ items: MediaItem[]; urls: Set<string> } | null>(null);
    // A viewer must not outlive the URLs it shows: close it before they are revoked.
    const beforeRevoke = useCallback(
        (urls: ReadonlySet<string>) => {
            const viewed = viewedDraftsRef.current;
            if (!viewed || ![...viewed.urls].some((url) => urls.has(url))) return;
            viewedDraftsRef.current = null;
            closeViewer?.(viewed.items);
        },
        [closeViewer],
    );
    const existingAttachments = editingQueued?.existingAttachments ?? [];
    const editReservedBytes = existingAttachments.reduce((sum, a) => sum + a.sizeBytes, 0);
    // Keep the normal draft's attachment controller alive across edit mode so pending uploads
    // and previews on the normal draft are never discarded when editing a queued prompt.
    const draftAttachments = useComposerAttachments(
        canAttach ? (attachmentTarget ?? null) : null,
        uploadAttachment,
        beforeRevoke,
        undefined,
        undefined,
        imageStore,
    );
    const editAttachments = useComposerAttachments(
        canAttach && editingQueued ? (attachmentTarget ?? null) : null,
        uploadAttachment,
        beforeRevoke,
        { count: existingAttachments.length, bytes: editReservedBytes },
        editingQueued ? editingQueued.promptId : undefined,
        imageStore,
        editingQueued ? queuedEditImageScope(editingQueued.promptId) : DRAFT_IMAGE_SCOPE,
    );
    const attachments = editingQueued ? editAttachments : draftAttachments;
    const { drafts, addFiles } = attachments;
    const takesImages = attachments.enabled;
    const takesFiles = takesImages || filePathText !== undefined;
    const attachEnabled = takesFiles && !disabled && !(editingQueued && (sending || submitting));
    const attachFiles = useCallback(
        (files: File[]) => {
            if (!attachEnabled) return;
            const isImage = (file: File) => takesImages && isSendableImageMime(file.type);
            const others = files.filter((file) => !isImage(file));
            const paths = others.length > 0 ? (filePathText?.(others) ?? null) : null;
            if (paths !== null && (sending || submitting)) onHeldPaths?.(paths);
            else if (paths !== null) insertText(paths);
            // Without a path, a file that isn't an image is added too: that reports why it can't be.
            const added = paths === null ? files : files.filter(isImage);
            if (added.length > 0) void addFiles(added);
        },
        [
            attachEnabled,
            takesImages,
            filePathText,
            sending,
            submitting,
            onHeldPaths,
            insertText,
            addFiles,
        ],
    );
    useChatPaneFilePaste(
        rootRef,
        textareaRef,
        attachEnabled ? attachFiles : null,
        filePathText !== undefined,
    );
    const openDraft = useCallback(
        (index: number) => {
            if (!openViewer) return;
            const items = drafts.map((draft) =>
                localMediaItem(draft.previewUri, draft.name, draft.mimeType),
            );
            viewedDraftsRef.current = {
                items,
                urls: new Set(drafts.map((draft) => draft.previewUri)),
            };
            openViewer(items, index);
        },
        [drafts, openViewer],
    );
    const hasExistingAttachments = existingAttachments.length > 0;
    const canSend =
        !disabled &&
        !sending &&
        !submitting &&
        !attachments.preparing &&
        (hasExistingAttachments
            ? drafts.every((d) => d.state === "ready")
            : canSendPrompt(text, drafts));
    const hasDraftContent = text.trim().length > 0 || drafts.length > 0 || hasExistingAttachments;
    const hasAttachmentContent =
        hasExistingAttachments || drafts.length > 0 || attachments.errors.length > 0;

    // Focus textarea when entering edit mode for a queued message.
    const editingPromptId = editingQueued?.promptId ?? null;
    useEffect(() => {
        if (editingPromptId !== null) {
            textareaRef.current?.focus();
        }
    }, [editingPromptId]);

    const turnKey = turnKeyFor(isRunning, activeTurnId);
    const interruptInProgress = turnKey !== null && interruptedTurnKey === turnKey;
    const showForceStop = turnKey !== null && forceReadyTurnKey === turnKey;

    useEffect(() => {
        if (turnKey === null) {
            setInterruptedTurnKey(null);
            setForceReadyTurnKey(null);
        }
    }, [turnKey]);

    const permissionField = configOptions?.permissionField ?? "permissionMode";
    const currentPermissionValue = resolvePermissionFieldValue(
        config,
        permissionField,
        configOptions?.permissionModes,
    );

    const modelOptions = ensureConfigOptionPresent(configOptions?.models, config?.model);
    const effortOptions = ensureConfigOptionPresent(configOptions?.efforts, config?.effort);
    const permissionOptions = ensureConfigOptionPresent(
        configOptions?.permissionModes,
        currentPermissionValue,
    );

    const canSetConfig = onSetConfig !== undefined;
    const hasModelSection =
        canSetConfig && (modelOptions.length > 0 || modelsLoading || modelsError);
    const hasEffortSection = canSetConfig && effortOptions.length > 0;
    const hasPermissionSection = canSetConfig && permissionOptions.length > 0;
    const hasConfigBar =
        hasModelSection || hasEffortSection || hasPermissionSection || notifications !== undefined;

    const handleOptionsOpenChange = useCallback(
        (nextOpen: boolean) => {
            setOptionsOpen(nextOpen);
            onOptionsOpenChange?.(nextOpen);
        },
        [onOptionsOpenChange],
    );

    const permissionLabel = currentPermissionValue
        ? (permissionOptions.find((opt) => opt.value === currentPermissionValue)?.label ??
          currentPermissionValue)
        : undefined;
    // Plan stops the agent from editing, so it stays visible on the closed button and capsule frame.
    const planActive = currentPermissionValue === "plan";

    useEffect(() => {
        if (!interruptInProgress || turnKey === null) return;
        const timer = setTimeout(() => {
            setForceReadyTurnKey(turnKey);
        }, forceStopDelayMs);
        return () => clearTimeout(timer);
    }, [interruptInProgress, turnKey, forceStopDelayMs]);

    const updateMultiline = useCallback(() => {
        const textarea = textareaRef.current;
        if (!textarea) return;
        const style = getComputedStyle(textarea);
        const textHeight =
            textarea.scrollHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom);
        const multiline =
            textHeight > parseFloat(style.lineHeight) * 1.5 || textarea.value.includes("\n");
        setIsMultiline((prev) => (prev === multiline ? prev : multiline));
    }, []);

    useLayoutEffect(() => {
        updateMultiline();
    }, [
        updateMultiline,
        text,
        planActive,
        isRunning,
        showForceStop,
        interruptInProgress,
        hasDraftContent,
    ]);

    // A narrower pane, sibling controls or another font size can wrap the text differently.
    useEffect(() => {
        const textarea = textareaRef.current;
        if (!textarea || typeof ResizeObserver === "undefined") return undefined;
        const observer = new ResizeObserver(updateMultiline);
        observer.observe(textarea);
        return () => observer.disconnect();
    }, [updateMultiline]);

    const { readyIds, clearSent, submit, storedIds, snapshotPreviews } = attachments;
    const isMac = isMacPlatform();
    const isSlashPrompt = isSdkSlashCommandPrompt(text);
    const canPromoteEdit = (!isRunning && queueHeld) || (canSteer && !isSlashPrompt);
    const effectiveRunningMode: SdkPromptFollowUpMode =
        followUpBehavior === "steer" && canSteer && !isSlashPrompt ? "steer" : "queue";
    const showResumeButton =
        !isRunning &&
        queueHeld &&
        hasQueuedPrompts &&
        !hasDraftContent &&
        editingQueued === null &&
        onResumeQueue !== undefined;

    const handleSend = useCallback(
        async (submitOpts?: { invertMode?: boolean }) => {
            if (!canSend) return;
            const trimmed = text.trim();
            const attachmentIds = readyIds();
            if (attachmentIds === null) return;
            // From here on it is a draft like any other: a failed send leaves it in the input.
            if (recalled !== undefined) updateText(text);
            const submittedRev = uncontrolledRevRef.current;
            const sendOptions: SdkComposerSendOptions = {};
            if (editingQueued) {
                if (submitOpts?.invertMode && canPromoteEdit) {
                    sendOptions.promote = true;
                }
            } else if (isRunning) {
                if (submitOpts?.invertMode && canSteer && !isSlashPrompt) {
                    sendOptions.mode = effectiveRunningMode === "steer" ? "queue" : "steer";
                } else {
                    sendOptions.mode = effectiveRunningMode;
                }
            } else if (queueHeld && hasQueuedPrompts) {
                sendOptions.mode = "queue";
            }

            if (sendOptions.mode === "queue" && attachmentIds.length > 0) {
                const previews = snapshotPreviews(attachmentIds);
                if (previews.length > 0) sendOptions.previewImages = previews;
            }

            setSending(true);
            // Closed for good: a rejected send must not bring the menu back over its error.
            setSlashDismissed(true);
            // An unmount meanwhile disposes the drafts: it must not discard what this send claims.
            const release = submit(attachmentIds);
            const imageIds = storedIds(attachmentIds);
            if (imageIds.length > 0) sendOptions.imageIds = imageIds;
            try {
                await onSendPrompt(trimmed, attachmentIds, sendOptions);
                clearSent(attachmentIds);
                if (clearDraftOnSend && !editingQueued) {
                    if (onValueChange) {
                        onValueChange("");
                    } else if (uncontrolledRevRef.current === submittedRev) {
                        uncontrolledRevRef.current += 1;
                        setUncontrolledText("");
                    }
                }
            } catch {
                // Preserve draft text; parent handles surfacing the error.
            } finally {
                release();
                setSending(false);
            }
        },
        [
            canSend,
            text,
            recalled,
            updateText,
            readyIds,
            editingQueued,
            canPromoteEdit,
            canSteer,
            isRunning,
            queueHeld,
            isSlashPrompt,
            effectiveRunningMode,
            hasQueuedPrompts,
            snapshotPreviews,
            submit,
            storedIds,
            onSendPrompt,
            clearSent,
            clearDraftOnSend,
            onValueChange,
        ],
    );

    const handleResumeClick = useCallback(async () => {
        if (disabled || sending || !onResumeQueue) return;
        setSending(true);
        try {
            await onResumeQueue();
        } catch {
            // Parent surfaces the error.
        } finally {
            setSending(false);
        }
    }, [disabled, sending, onResumeQueue]);

    /** The last key the menu took; until it is pressed anew, its repeats are the same press. */
    const menuHeldKeyRef = useRef<string | null>(null);
    /** The open menu's keys; false leaves the key to the composer. */
    const handleSlashKey = (event: React.KeyboardEvent<HTMLTextAreaElement>): boolean => {
        if (!slashOpen || slashWord === null) return false;
        if (event.key === "Escape") {
            setSlashDismissed(true);
            return true;
        }
        const active = slashRows[slashIndex];
        if (
            active?.type !== "command" ||
            event.shiftKey ||
            event.metaKey ||
            event.ctrlKey ||
            event.altKey
        ) {
            return false;
        }
        switch (event.key) {
            case "ArrowDown":
                moveSlashHighlight(1);
                return true;
            case "ArrowUp":
                moveSlashHighlight(-1);
                return true;
            case "Enter":
                // A command typed in full is sent, wherever the highlight is.
                if (isExactCommand(commands?.commands ?? [], slashWord)) return false;
                pickSlashCommand(active.command.name);
                return true;
            case "Tab":
                pickSlashCommand(active.command.name);
                return true;
            default:
                return false;
        }
    };

    /** Brings an earlier message into the input; null, or one past the newest, empties it again. */
    const showRecalled = (next: Recall | null) => {
        const message = next?.messages[next.index];
        setRecall(message === undefined ? null : next);
        nextCaretRef.current = { text: message ?? "", caret: message?.length ?? 0 };
    };
    /** The keys for earlier messages; false leaves the key to the composer. */
    const handleRecallKey = (event: React.KeyboardEvent<HTMLTextAreaElement>): boolean => {
        // With any modifier, as Escape interrupts with any.
        if (recall && event.key === "Escape") {
            showRecalled(null);
            return true;
        }
        if (event.shiftKey || event.altKey || event.metaKey || event.ctrlKey) return false;
        if (!recall) {
            if (event.key !== "ArrowUp" || text || editingQueued || hasAttachmentContent) {
                return false;
            }
            const messages = getRecallable?.() ?? [];
            if (messages.length === 0) return false;
            showRecalled({ messages, index: 0 });
            return true;
        }
        switch (event.key) {
            case "ArrowUp":
                if (recall.index < recall.messages.length - 1) {
                    showRecalled({ ...recall, index: recall.index + 1 });
                }
                return true;
            case "ArrowDown":
                showRecalled({ ...recall, index: recall.index - 1 });
                return true;
            default:
                return false;
        }
    };

    const handleKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
        // The text stays as it is until it is known to be sent; Escape would drop an edit.
        if (sending) return;
        if (!event.nativeEvent.isComposing) {
            // A key held past the menu's closing does nothing more: Enter must not go on to
            // send the pick, nor Escape to interrupt.
            const sameKey = menuHeldKeyRef.current === event.key;
            if (handleSlashKey(event) || handleRecallKey(event)) {
                menuHeldKeyRef.current = event.key;
                event.preventDefault();
                return;
            }
            if (sameKey && event.repeat) {
                event.preventDefault();
                return;
            }
            if (sameKey) menuHeldKeyRef.current = null;
        }
        const modPressed = isMac
            ? event.metaKey && !event.ctrlKey
            : event.ctrlKey && !event.metaKey;
        if (
            event.key === "Enter" &&
            modPressed &&
            event.shiftKey &&
            !event.altKey &&
            !event.nativeEvent.isComposing
        ) {
            if (hasQueuedPrompts && !editingQueued && onPromoteFirstQueued) {
                event.preventDefault();
                if (!event.repeat) void onPromoteFirstQueued();
                return;
            }
        }
        if (
            event.key === "Enter" &&
            modPressed &&
            !event.shiftKey &&
            !event.altKey &&
            !event.nativeEvent.isComposing
        ) {
            event.preventDefault();
            void handleSend({ invertMode: true });
            return;
        }
        if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
            event.preventDefault();
            void handleSend();
            return;
        }
        if (event.key === "Escape" && !event.nativeEvent.isComposing) {
            if (editingQueued && onCancelEditingQueued) {
                event.preventDefault();
                onCancelEditingQueued();
                return;
            }
            if (interruptOnEscape && isRunning) {
                event.preventDefault();
                // A soft interrupt only, once per turn: Force Stop can end the session,
                // so it stays behind its own button.
                if (event.repeat || interruptInProgress || disabled || turnKey === null) return;
                setInterruptedTurnKey(turnKey);
                void onInterrupt(false);
            }
        }
    };

    const handleInterruptClick = () => {
        if (disabled || !isRunning || turnKey === null) return;
        if (showForceStop) {
            void onInterrupt(true);
            return;
        }
        setInterruptedTurnKey(turnKey);
        void onInterrupt(false);
    };

    const handlePermissionChange = (nextValue: string) => {
        if (!nextValue) return;
        void onSetConfig?.(buildPermissionConfigPatch(permissionField, nextValue));
    };

    const showSendButton = !isRunning || hasDraftContent || editingQueued !== null;
    const modHint = isMac ? "⌘↵" : "Ctrl+↵";
    const sendButtonKind: "resume" | "save_edit" | "steer" | "queue" | "send" = showResumeButton
        ? "resume"
        : editingQueued !== null
          ? "save_edit"
          : isRunning && hasDraftContent
            ? effectiveRunningMode === "steer"
                ? "steer"
                : "queue"
            : !isRunning && queueHeld && hasQueuedPrompts && hasDraftContent
              ? "queue"
              : "send";
    const sendAriaLabel =
        sendButtonKind === "resume"
            ? "Resume queue"
            : sendButtonKind === "save_edit"
              ? "Save queued message"
              : sendButtonKind === "steer"
                ? "Steer"
                : sendButtonKind === "queue"
                  ? "Queue message"
                  : "Send";
    const sendTitle =
        sendButtonKind === "resume"
            ? "Resume queued messages"
            : sendButtonKind === "save_edit"
              ? canPromoteEdit
                  ? `Save edit (Enter) · ${modHint} to save & send now`
                  : "Save edit (Enter)"
              : sendButtonKind === "steer"
                ? `Steer active turn (Enter) · ${modHint} to queue`
                : sendButtonKind === "queue"
                  ? isRunning && canSteer && !isSlashPrompt
                      ? `Queue message (Enter) · ${modHint} to steer`
                      : !isRunning && queueHeld
                        ? "Add to paused queue (Enter)"
                        : "Queue message (Enter)"
                  : "Send (Enter)";
    const stopButtonText = showForceStop
        ? "Force Stop"
        : interruptInProgress
          ? "Stopping…"
          : "Interrupt";
    const stopButtonCompact = !showForceStop && !interruptInProgress;
    const attachLabel = filePathText ? "Attach files" : "Attach images";
    const roundedExpanded = isMultiline || hasAttachmentContent;

    return (
        <div
            ref={rootRef}
            data-sdk-composer=""
            data-plan-mode={planActive ? "true" : undefined}
            data-multiline={isMultiline ? "true" : undefined}
            onDragOver={(event) => {
                if (!attachEnabled || !hasFiles(event.dataTransfer)) return;
                event.preventDefault();
                event.dataTransfer.dropEffect = "copy";
                setIsDragOver(true);
            }}
            onDragLeave={(event) => {
                if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
                    setIsDragOver(false);
                }
            }}
            onDrop={(event) => {
                setIsDragOver(false);
                if (!attachEnabled || !hasFiles(event.dataTransfer)) return;
                event.preventDefault();
                attachFiles(Array.from(event.dataTransfer.files));
            }}
            className={cn(
                "border-foreground/4 rounded-[32px] border bg-[color-mix(in_srgb,var(--card)_60%,transparent)] p-3.5 shadow-[0_8px_30px_rgba(0,0,0,0.16)] backdrop-blur-xl",
                className,
            )}>
            <div className="flex w-full flex-col gap-2.5">
                {notice ? (
                    <div
                        role="status"
                        data-composer-notice=""
                        className="px-3 text-[11.5px] text-[var(--ansi-comment,var(--muted-foreground))]">
                        {notice}
                    </div>
                ) : null}
                {isRunning || waitingLabel || contextLabel ? (
                    <div className="flex items-center gap-3 px-3 text-[11.5px] text-[var(--ansi-comment,var(--muted-foreground))]">
                        {isRunning || waitingLabel ? (
                            <span
                                data-composer-running-whisper=""
                                className="inline-flex items-center gap-2">
                                <span
                                    aria-hidden="true"
                                    className="bg-accent inline-block size-1.5 animate-pulse rounded-full"
                                />
                                <span>
                                    {!isRunning
                                        ? waitingLabel
                                        : interruptInProgress
                                          ? "Stopping…"
                                          : "Working…"}
                                </span>
                            </span>
                        ) : null}
                        {isRunning && interruptOnEscape && isTextareaFocused && !recall ? (
                            <span className="hidden sm:inline">
                                Press{" "}
                                <kbd className="border-border bg-card rounded border px-1 py-0.5 font-mono text-[10px] text-[var(--ansi-comment,var(--muted-foreground))]">
                                    Esc
                                </kbd>{" "}
                                to interrupt
                            </span>
                        ) : null}
                        {contextLabel ? (
                            <span
                                data-composer-context=""
                                title="Context size"
                                className="ml-auto text-[10.5px] tabular-nums">
                                {contextLabel}
                            </span>
                        ) : null}
                    </div>
                ) : null}

                {slashOpen && capsule ? (
                    <SdkSlashMenu
                        anchor={capsule}
                        rows={slashRows}
                        activeIndex={slashIndex}
                        listboxId={slashListboxId}
                        loading={slashLoading}
                        onPick={pickSlashCommand}
                        onHover={highlightSlash}
                    />
                ) : null}

                {/* Without a gap of its own, so that the closed reel takes no room. */}
                <div>
                    <SdkRecallReel
                        recall={recall}
                        listboxId={recallListboxId}
                        textareaRef={textareaRef}
                        onPick={(index) => {
                            if (recall) showRecalled({ ...recall, index });
                        }}
                    />
                    <div
                        ref={setCapsule}
                        data-composer-capsule=""
                        className={cn(
                            // The input's own color; its buttons use it too.
                            planActive
                                ? "[--composer-tone:var(--ansi-magenta,var(--accent))]"
                                : "[--composer-tone:var(--accent)]",
                            "border transition-[border-radius,border-color,box-shadow,background-color] duration-300",
                            EASE_OUT,
                            roundedExpanded ? "rounded-[18px]" : "rounded-[22px]",
                            planActive
                                ? "border-[color-mix(in_srgb,var(--composer-tone)_65%,var(--border))] bg-[color-mix(in_srgb,var(--composer-tone)_7%,color-mix(in_srgb,var(--card)_93%,var(--foreground)))] shadow-[0_6px_22px_rgba(0,0,0,0.18),0_0_0_2px_color-mix(in_srgb,var(--composer-tone)_14%,transparent)] focus-within:border-[var(--composer-tone)] focus-within:shadow-[0_8px_24px_rgba(0,0,0,0.22),0_0_0_3px_color-mix(in_srgb,var(--composer-tone)_20%,transparent)]"
                                : "border-[color-mix(in_srgb,var(--card)_88%,var(--foreground))] bg-[color-mix(in_srgb,var(--card)_93%,var(--foreground))] shadow-[inset_0_1px_0_color-mix(in_srgb,var(--foreground)_6%,transparent),0_6px_22px_rgba(0,0,0,0.18)] focus-within:border-[color-mix(in_srgb,var(--card)_79%,var(--foreground))] focus-within:shadow-[inset_0_1px_0_color-mix(in_srgb,var(--foreground)_7%,transparent),0_8px_26px_rgba(0,0,0,0.22)]",
                            isDragOver &&
                                "border-accent focus-within:border-accent shadow-[0_0_0_3px_color-mix(in_srgb,var(--accent)_24%,transparent)] focus-within:shadow-[0_0_0_3px_color-mix(in_srgb,var(--accent)_24%,transparent)]",
                        )}>
                        <AnimatedHeight>
                            {editingQueued ? (
                                <div
                                    data-testid="sdk-composer-editing-bar"
                                    className="border-border/50 flex items-center justify-between gap-2 border-b px-3 py-1.5 text-xs">
                                    <span className="text-foreground font-medium">
                                        Editing queued message
                                    </span>
                                    <button
                                        type="button"
                                        disabled={sending}
                                        onClick={() => onCancelEditingQueued?.()}
                                        className="text-muted-foreground hover:text-foreground focus-visible:ring-ring rounded px-1.5 py-0.5 text-xs font-medium transition-colors focus-visible:ring-2 focus-visible:outline-none disabled:opacity-50">
                                        Cancel
                                    </button>
                                </div>
                            ) : null}

                            {hasAttachmentContent ? (
                                <div className="border-border/50 border-b px-3 pt-2.5 pb-2">
                                    <ComposerAttachmentStrip
                                        drafts={drafts}
                                        existingAttachments={existingAttachments}
                                        errors={attachments.errors}
                                        locked={sending}
                                        onOpen={openDraft}
                                        onRemove={attachments.remove}
                                        onRetry={attachments.retry}
                                        onRemoveExisting={onRemoveEditingAttachment}
                                    />
                                </div>
                            ) : null}
                        </AnimatedHeight>

                        <div className="flex items-end gap-1 px-1.5 py-1.5">
                            {takesFiles ? (
                                <>
                                    <button
                                        type="button"
                                        disabled={!attachEnabled}
                                        aria-label={attachLabel}
                                        title={attachLabel}
                                        onClick={() => fileInputRef.current?.click()}
                                        className="text-muted-foreground hover:bg-secondary/70 hover:text-foreground focus-visible:ring-ring inline-flex size-8 shrink-0 items-center justify-center rounded-full transition-colors focus-visible:ring-2 focus-visible:outline-none disabled:opacity-50">
                                        <svg
                                            aria-hidden
                                            viewBox="0 0 24 24"
                                            fill="none"
                                            stroke="currentColor"
                                            strokeWidth="2"
                                            strokeLinecap="round"
                                            strokeLinejoin="round"
                                            className="size-4">
                                            <path d={PAPERCLIP_PATH} />
                                        </svg>
                                    </button>
                                    <input
                                        ref={fileInputRef}
                                        type="file"
                                        accept={filePathText ? undefined : ATTACH_ACCEPT}
                                        multiple
                                        hidden
                                        tabIndex={-1}
                                        onChange={(event) => {
                                            const input = event.currentTarget;
                                            const files = input.files
                                                ? Array.from(input.files)
                                                : [];
                                            // The same file can be picked again after a removal.
                                            input.value = "";
                                            attachFiles(files);
                                        }}
                                    />
                                </>
                            ) : null}

                            {hasConfigBar ? (
                                <Popover.Root
                                    open={optionsOpen}
                                    onOpenChange={handleOptionsOpenChange}>
                                    <Popover.Trigger asChild>
                                        <button
                                            type="button"
                                            disabled={disabled}
                                            aria-label={
                                                permissionLabel
                                                    ? `Session options (permissions: ${permissionLabel})`
                                                    : "Session options"
                                            }
                                            title="Session options"
                                            className={cn(
                                                "focus-visible:ring-ring inline-flex h-8 shrink-0 items-center justify-center gap-1.5 rounded-full text-xs font-medium transition-colors focus-visible:ring-2 focus-visible:outline-none disabled:opacity-50",
                                                planActive
                                                    ? "border border-[color-mix(in_srgb,var(--ansi-magenta,var(--accent))_40%,transparent)] bg-[color-mix(in_srgb,var(--ansi-magenta,var(--accent))_14%,var(--card))] px-2.5 text-[var(--ansi-magenta,var(--accent))]"
                                                    : "text-muted-foreground hover:bg-secondary/70 hover:text-foreground -ml-[5px] min-w-8 px-1.5",
                                            )}>
                                            {optionsIcon ?? <span aria-hidden>Options</span>}
                                            {planActive ? <span>{permissionLabel}</span> : null}
                                        </button>
                                    </Popover.Trigger>
                                    <Popover.Portal>
                                        <Popover.Content
                                            side="top"
                                            align="start"
                                            sideOffset={8}
                                            aria-label="Session options"
                                            className="border-border bg-popover text-popover-foreground z-50 flex w-72 max-w-[calc(100vw-2rem)] flex-col gap-3 rounded-xl border p-3 shadow-xl">
                                            {hasModelSection ? (
                                                <div className="flex flex-col gap-1.5">
                                                    <div className="flex items-center justify-between gap-2">
                                                        <span className="text-muted-foreground text-[10.5px] font-semibold tracking-wider uppercase">
                                                            Model
                                                        </span>
                                                        {modelsLoading ? (
                                                            <span className="text-muted-foreground text-[10.5px]">
                                                                Loading…
                                                            </span>
                                                        ) : modelsError && onRetryModels ? (
                                                            <button
                                                                type="button"
                                                                onClick={onRetryModels}
                                                                className="text-accent text-[10.5px] font-medium hover:underline">
                                                                Retry
                                                            </button>
                                                        ) : null}
                                                    </div>
                                                    {modelOptions.length > 0 ? (
                                                        <RadioGroup.Root
                                                            aria-label="Model"
                                                            disabled={disabled}
                                                            value={config?.model ?? ""}
                                                            onValueChange={(next) => {
                                                                if (next) {
                                                                    void onSetConfig?.({
                                                                        model: next,
                                                                    });
                                                                }
                                                            }}
                                                            className="flex max-h-48 flex-col gap-0.5 overflow-y-auto">
                                                            {modelOptions.map((opt) => {
                                                                const active =
                                                                    config?.model === opt.value;
                                                                return (
                                                                    <RadioGroup.Item
                                                                        key={opt.value}
                                                                        value={opt.value}
                                                                        className={cn(
                                                                            "focus-visible:ring-ring flex w-full cursor-pointer items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs transition-colors focus-visible:ring-2 focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-50",
                                                                            active
                                                                                ? [
                                                                                      "text-foreground font-semibold",
                                                                                      SELECTED_ROW,
                                                                                  ]
                                                                                : "text-foreground hover:bg-secondary/70",
                                                                        )}>
                                                                        <span className="truncate">
                                                                            {opt.label}
                                                                        </span>
                                                                        {active ? (
                                                                            <span
                                                                                aria-hidden="true"
                                                                                className="shrink-0 text-[var(--ansi-accent,var(--accent))]">
                                                                                ✓
                                                                            </span>
                                                                        ) : null}
                                                                    </RadioGroup.Item>
                                                                );
                                                            })}
                                                        </RadioGroup.Root>
                                                    ) : (
                                                        <span className="text-muted-foreground px-1 text-xs">
                                                            {modelsLoading
                                                                ? "Loading models…"
                                                                : "Couldn't load models."}
                                                        </span>
                                                    )}
                                                </div>
                                            ) : null}

                                            {hasEffortSection ? (
                                                <div className="flex flex-col gap-1.5">
                                                    <span className="text-muted-foreground text-[10.5px] font-semibold tracking-wider uppercase">
                                                        Effort
                                                    </span>
                                                    <SegmentedChoices
                                                        label="Effort"
                                                        options={effortOptions}
                                                        maxColumns={4}
                                                        disabled={disabled}
                                                        value={config?.effort ?? ""}
                                                        onValueChange={(next) => {
                                                            if (next) {
                                                                void onSetConfig?.({
                                                                    effort: next,
                                                                });
                                                            }
                                                        }}
                                                    />
                                                </div>
                                            ) : null}

                                            {hasPermissionSection ? (
                                                <div className="flex flex-col gap-1.5">
                                                    <span className="text-muted-foreground text-[10.5px] font-semibold tracking-wider uppercase">
                                                        Permissions
                                                    </span>
                                                    <SegmentedChoices
                                                        label="Permission mode"
                                                        options={permissionOptions}
                                                        maxColumns={3}
                                                        disabled={disabled}
                                                        value={currentPermissionValue ?? ""}
                                                        onValueChange={handlePermissionChange}
                                                    />
                                                </div>
                                            ) : null}

                                            {notifications ? (
                                                <div className="flex flex-col gap-1.5">
                                                    <span className="text-muted-foreground text-[10.5px] font-semibold tracking-wider uppercase">
                                                        Notifications
                                                    </span>
                                                    <SegmentedChoices
                                                        label="Notifications"
                                                        describedBy={notificationsHintId}
                                                        options={CHAT_NOTIFICATION_OPTIONS}
                                                        maxColumns={3}
                                                        disabled={disabled}
                                                        value={chatNotificationsToOption(
                                                            notifications.value,
                                                        )}
                                                        onValueChange={(next) =>
                                                            void notifications.onChange(
                                                                chatNotificationsFromOption(next),
                                                            )
                                                        }
                                                    />
                                                    <span
                                                        id={notificationsHintId}
                                                        className="text-muted-foreground text-[11px]">
                                                        For your phone. Chats started from this one
                                                        get the same setting.
                                                    </span>
                                                </div>
                                            ) : null}
                                        </Popover.Content>
                                    </Popover.Portal>
                                </Popover.Root>
                            ) : null}

                            <AnimatedHeight className="min-w-0 flex-1">
                                <textarea
                                    ref={textareaRef}
                                    rows={1}
                                    value={text}
                                    disabled={disabled}
                                    // Not disabled while sending: that would take the focus away.
                                    readOnly={sending}
                                    onChange={(event) => {
                                        trackCaret(event.target);
                                        updateText(event.target.value);
                                    }}
                                    onSelect={(event) => trackCaret(event.currentTarget)}
                                    onFocus={() => setIsTextareaFocused(true)}
                                    onBlur={() => setIsTextareaFocused(false)}
                                    onKeyDown={handleKeyDown}
                                    placeholder={placeholder}
                                    aria-label="Prompt input"
                                    aria-autocomplete="list"
                                    aria-controls={
                                        recall
                                            ? recallListboxId
                                            : slashRows.length > 0
                                              ? slashListboxId
                                              : undefined
                                    }
                                    aria-activedescendant={
                                        recall
                                            ? recallOptionId(recallListboxId, recall.index)
                                            : slashRows.length > 0
                                              ? slashOptionId(slashListboxId, slashIndex)
                                              : undefined
                                    }
                                    // The size of the messages. One line is as tall as the buttons beside it.
                                    className="text-foreground placeholder:text-muted-foreground read-only:text-muted-foreground block field-sizing-content max-h-[8lh] min-h-8 w-full resize-none bg-transparent px-1.5 py-[max(0px,calc((2rem-1lh)/2))] text-sm leading-[calc(20/14)] transition-colors focus:outline-none disabled:opacity-50"
                                />
                            </AnimatedHeight>

                            <div className="flex shrink-0 items-center gap-1.5">
                                {isRunning ? (
                                    <button
                                        key="stop-control"
                                        type="button"
                                        disabled={disabled}
                                        aria-label={stopButtonText}
                                        title={stopButtonText}
                                        onClick={handleInterruptClick}
                                        className={cn(
                                            "focus-visible:ring-ring inline-flex h-8 shrink-0 items-center justify-center gap-1.5 rounded-full text-xs font-semibold transition-colors focus-visible:ring-2 focus-visible:outline-none disabled:opacity-50",
                                            showForceStop
                                                ? "bg-destructive text-destructive-foreground hover:bg-destructive/90 px-3"
                                                : stopButtonCompact
                                                  ? "size-8 border border-[color-mix(in_srgb,var(--foreground)_14%,var(--card))] bg-[color-mix(in_srgb,var(--foreground)_8%,var(--card))] text-[var(--composer-tone)] hover:bg-[color-mix(in_srgb,var(--foreground)_13%,var(--card))]"
                                                  : "border border-[color-mix(in_srgb,var(--foreground)_14%,var(--card))] bg-[color-mix(in_srgb,var(--foreground)_8%,var(--card))] px-3 text-[var(--composer-tone)]",
                                        )}>
                                        <svg
                                            aria-hidden="true"
                                            viewBox="0 0 10 10"
                                            fill="currentColor"
                                            className="size-2.5">
                                            <rect width="10" height="10" rx="2" />
                                        </svg>
                                        {stopButtonCompact ? null : <span>{stopButtonText}</span>}
                                    </button>
                                ) : null}

                                {showSendButton ? (
                                    <button
                                        key="send-control"
                                        type="button"
                                        aria-label={sendAriaLabel}
                                        title={sendTitle}
                                        disabled={showResumeButton ? disabled || sending : !canSend}
                                        onClick={() => {
                                            void (showResumeButton
                                                ? handleResumeClick()
                                                : handleSend());
                                            textareaRef.current?.focus();
                                        }}
                                        className="text-accent-foreground focus-visible:ring-ring inline-flex size-8 shrink-0 items-center justify-center rounded-full bg-[var(--composer-tone)] transition-[background-color,opacity] duration-300 hover:bg-[color-mix(in_srgb,var(--composer-tone)_90%,transparent)] focus-visible:ring-2 focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-35">
                                        {sendButtonKind === "resume" ? (
                                            <svg
                                                aria-hidden="true"
                                                viewBox="0 0 24 24"
                                                fill="currentColor"
                                                className="size-3.5 translate-x-[1px]">
                                                <polygon points="6 3 20 12 6 21 6 3" />
                                            </svg>
                                        ) : sendButtonKind === "save_edit" ? (
                                            <svg
                                                aria-hidden="true"
                                                viewBox="0 0 24 24"
                                                fill="none"
                                                stroke="currentColor"
                                                strokeWidth="2.4"
                                                strokeLinecap="round"
                                                strokeLinejoin="round"
                                                className="size-4">
                                                <polyline points="20 6 9 17 4 12" />
                                            </svg>
                                        ) : sendButtonKind === "queue" ? (
                                            <svg
                                                aria-hidden="true"
                                                viewBox="0 0 24 24"
                                                fill="none"
                                                stroke="currentColor"
                                                strokeWidth="2.2"
                                                strokeLinecap="round"
                                                strokeLinejoin="round"
                                                className="size-4">
                                                <path d="M11 12H3" />
                                                <path d="M16 6H3" />
                                                <path d="M16 18H3" />
                                                <path d="M18 9v6" />
                                                <path d="M21 12h-6" />
                                            </svg>
                                        ) : sendButtonKind === "steer" ? (
                                            <svg
                                                aria-hidden="true"
                                                viewBox="0 0 24 24"
                                                fill="none"
                                                stroke="currentColor"
                                                strokeWidth="2.2"
                                                strokeLinecap="round"
                                                strokeLinejoin="round"
                                                className="size-4">
                                                <polyline points="15 14 20 9 15 4" />
                                                <path d="M4 20v-7a4 4 0 0 1 4-4h12" />
                                            </svg>
                                        ) : (
                                            <svg
                                                aria-hidden="true"
                                                viewBox="0 0 24 24"
                                                fill="none"
                                                stroke="currentColor"
                                                strokeWidth="2.4"
                                                strokeLinecap="round"
                                                strokeLinejoin="round"
                                                className="size-4">
                                                <path d="M12 19V5" />
                                                <path d="m5 12 7-7 7 7" />
                                            </svg>
                                        )}
                                    </button>
                                ) : null}
                            </div>
                        </div>
                    </div>
                </div>
            </div>
        </div>
    );
});
