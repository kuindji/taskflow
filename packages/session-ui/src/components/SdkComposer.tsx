import {
    memo,
    useCallback,
    useEffect,
    useLayoutEffect,
    useRef,
    useState,
    type ReactNode,
} from "react";
import { Popover } from "radix-ui";
import {
    SENDABLE_IMAGE_MIME_TYPES,
    type SdkSessionConfig,
    type SdkSessionSetConfigPayload,
} from "@taskflow/shared";
import type { SdkComposerConfigOptions, SdkConfigOption } from "../types";
import { canSendPrompt, type UploadFn } from "../media/attachment-drafts";
import { ComposerAttachmentStrip } from "../media/ComposerAttachmentStrip";
import {
    fetchUpload,
    useChatPaneImagePaste,
    useComposerAttachments,
    type ComposerAttachmentTarget,
} from "../media/composer-attachments";
import { useSessionMedia } from "../media/media-context";
import { localMediaItem, type MediaItem } from "../media/media-items";
import { cn } from "../utils/cn";
import { FORCE_STOP_AFTER_MS } from "../timeline/segments";
import { turnKeyFor } from "../timeline/turn-key";

export type SdkConfigPatch = Omit<SdkSessionSetConfigPayload, "sessionId">;

export interface SdkComposerProps {
    isRunning: boolean;
    activeTurnId?: string | null;
    disabled?: boolean;
    config?: SdkSessionConfig;
    configOptions?: SdkComposerConfigOptions;
    forceStopDelayMs?: number;
    placeholder?: string;
    value?: string;
    onValueChange?: (value: string) => void;
    clearDraftOnSend?: boolean;
    /** `attachments`: the ready drafts' attachment ids (empty without images). */
    onSendPrompt: (text: string, attachments: string[]) => Promise<void> | void;
    onInterrupt: (force?: boolean) => Promise<void> | void;
    onSetConfig?: (patch: SdkConfigPatch) => Promise<void> | void;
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
    className?: string;
}

const ATTACH_ACCEPT = SENDABLE_IMAGE_MIME_TYPES.join(",");
const PAPERCLIP_PATH =
    "m16 6-8.414 8.586a2 2 0 0 0 2.829 2.829l8.414-8.586a4 4 0 1 0-5.657-5.657l-8.379 8.551a6 6 0 1 0 8.485 8.485l8.379-8.551";

function hasFiles(data: DataTransfer | null): boolean {
    return data !== null && Array.from(data.types).includes("Files");
}

const SELECT_CLASS =
    "border-border bg-secondary/60 text-foreground focus-visible:ring-ring min-h-9 w-full truncate rounded-lg border px-2 py-1 text-xs focus-visible:ring-2 focus-visible:outline-none disabled:opacity-50";

function ensureOptionPresent(
    options: readonly SdkConfigOption[] | undefined,
    currentValue: string | undefined,
): SdkConfigOption[] {
    const list = options ? [...options] : [];
    if (currentValue && !list.some((opt) => opt.value === currentValue)) {
        list.unshift({ value: currentValue, label: currentValue });
    }
    return list;
}

export const SdkComposer = memo(function SdkComposer({
    isRunning,
    activeTurnId = null,
    disabled = false,
    config,
    configOptions,
    forceStopDelayMs = FORCE_STOP_AFTER_MS,
    placeholder = "Message the agent…",
    value,
    onValueChange,
    clearDraftOnSend = true,
    onSendPrompt,
    onInterrupt,
    onSetConfig,
    interruptOnEscape = false,
    optionsIcon,
    imageInput = false,
    attachmentTarget,
    uploadAttachment = fetchUpload,
    className,
}: SdkComposerProps) {
    const [optionsOpen, setOptionsOpen] = useState(false);
    const [uncontrolledText, setUncontrolledText] = useState("");
    const uncontrolledRevRef = useRef(0);
    const text = value ?? uncontrolledText;
    const updateText = useCallback(
        (next: string) => {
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
    const rootRef = useRef<HTMLDivElement>(null);
    const fileInputRef = useRef<HTMLInputElement>(null);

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
    const attachments = useComposerAttachments(
        canAttach ? (attachmentTarget ?? null) : null,
        uploadAttachment,
        beforeRevoke,
    );
    const { drafts, addFiles } = attachments;
    const attachEnabled = attachments.enabled && !disabled;
    const attachFiles = useCallback((files: File[]) => void addFiles(files), [addFiles]);
    useChatPaneImagePaste(rootRef, textareaRef, attachEnabled ? attachFiles : null);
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
    const canSend = !disabled && !sending && !attachments.preparing && canSendPrompt(text, drafts);

    const turnKey = turnKeyFor(isRunning, activeTurnId);
    const interruptInProgress = turnKey !== null && interruptedTurnKey === turnKey;
    const showForceStop = turnKey !== null && forceReadyTurnKey === turnKey;

    useEffect(() => {
        if (!interruptInProgress || turnKey === null) return;
        const timer = setTimeout(() => {
            setForceReadyTurnKey(turnKey);
        }, forceStopDelayMs);
        return () => clearTimeout(timer);
    }, [interruptInProgress, turnKey, forceStopDelayMs]);

    useLayoutEffect(() => {
        const textarea = textareaRef.current;
        if (!textarea) return;
        textarea.style.height = "auto";
        const nextHeight = Math.min(textarea.scrollHeight, 160);
        if (nextHeight > 0) {
            textarea.style.height = `${nextHeight}px`;
        }
    }, [text]);

    const { readyIds, clearSent, submit } = attachments;
    const handleSend = useCallback(async () => {
        if (!canSend) return;
        const trimmed = text.trim();
        const attachmentIds = readyIds();
        if (attachmentIds === null) return;
        const submittedRev = uncontrolledRevRef.current;
        setSending(true);
        // An unmount meanwhile disposes the drafts: it must not discard what this send claims.
        const release = submit(attachmentIds);
        try {
            await onSendPrompt(trimmed, attachmentIds);
            clearSent(attachmentIds);
            if (clearDraftOnSend) {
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
    }, [canSend, text, readyIds, submit, onSendPrompt, clearSent, clearDraftOnSend, onValueChange]);

    const handleKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
        if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
            event.preventDefault();
            void handleSend();
            return;
        }
        if (
            event.key === "Escape" &&
            interruptOnEscape &&
            isRunning &&
            !event.nativeEvent.isComposing
        ) {
            event.preventDefault();
            // A soft interrupt only, once per turn: Force Stop can end the session,
            // so it stays behind its own button.
            if (event.repeat || interruptInProgress || disabled || turnKey === null) return;
            setInterruptedTurnKey(turnKey);
            void onInterrupt(false);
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

    const permissionField = configOptions?.permissionField ?? "permissionMode";
    const currentPermissionValue =
        permissionField === "approvalPolicy"
            ? config?.approvalPolicy
            : permissionField === "mode"
              ? config?.mode
              : config?.permissionMode;

    const modelOptions = ensureOptionPresent(configOptions?.models, config?.model);
    const effortOptions = ensureOptionPresent(configOptions?.efforts, config?.effort);
    const permissionOptions = ensureOptionPresent(
        configOptions?.permissionModes,
        currentPermissionValue,
    );

    const hasConfigBar =
        onSetConfig !== undefined &&
        (modelOptions.length > 0 || effortOptions.length > 0 || permissionOptions.length > 0);

    const permissionLabel = currentPermissionValue
        ? (permissionOptions.find((opt) => opt.value === currentPermissionValue)?.label ??
          currentPermissionValue)
        : undefined;
    // Plan stops the agent from editing, so it stays visible on the closed button.
    const planActive = currentPermissionValue === "plan";

    return (
        <div
            ref={rootRef}
            data-sdk-composer=""
            onDragOver={(event) => {
                if (!attachEnabled || !hasFiles(event.dataTransfer)) return;
                event.preventDefault();
                event.dataTransfer.dropEffect = "copy";
            }}
            onDrop={(event) => {
                if (!attachEnabled || !hasFiles(event.dataTransfer)) return;
                event.preventDefault();
                attachFiles(Array.from(event.dataTransfer.files));
            }}
            className={cn(
                "border-border/80 bg-card/90 border-t px-3 pt-2.5 pb-3 sm:px-4",
                className,
            )}>
            <div className="mx-auto flex w-full max-w-3xl flex-col gap-2">
                <ComposerAttachmentStrip
                    drafts={drafts}
                    errors={attachments.errors}
                    locked={sending}
                    onOpen={openDraft}
                    onRemove={attachments.remove}
                    onRetry={attachments.retry}
                />
                <div className="flex items-end gap-2">
                    {attachments.enabled ? (
                        <>
                            <button
                                type="button"
                                disabled={disabled}
                                aria-label="Attach images"
                                title="Attach images"
                                onClick={() => fileInputRef.current?.click()}
                                className="border-border bg-secondary/60 text-muted-foreground hover:text-foreground focus-visible:ring-ring inline-flex min-h-[44px] shrink-0 items-center justify-center rounded-xl border px-3 focus-visible:ring-2 focus-visible:outline-none disabled:opacity-50">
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
                                accept={ATTACH_ACCEPT}
                                multiple
                                hidden
                                tabIndex={-1}
                                onChange={(event) => {
                                    const input = event.currentTarget;
                                    const files = input.files ? Array.from(input.files) : [];
                                    // The same file can be picked again after a removal.
                                    input.value = "";
                                    attachFiles(files);
                                }}
                            />
                        </>
                    ) : null}
                    {hasConfigBar ? (
                        <Popover.Root open={optionsOpen} onOpenChange={setOptionsOpen}>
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
                                    className="border-border bg-secondary/60 text-muted-foreground hover:text-foreground focus-visible:ring-ring inline-flex min-h-[44px] shrink-0 items-center justify-center gap-1.5 rounded-xl border px-3 text-xs font-medium focus-visible:ring-2 focus-visible:outline-none disabled:opacity-50">
                                    {optionsIcon ?? <span aria-hidden>Options</span>}
                                    {planActive ? (
                                        <span className="text-foreground">{permissionLabel}</span>
                                    ) : null}
                                </button>
                            </Popover.Trigger>
                            <Popover.Portal>
                                <Popover.Content
                                    side="top"
                                    align="start"
                                    sideOffset={6}
                                    aria-label="Session options"
                                    className="border-border bg-popover text-popover-foreground z-50 flex min-w-[220px] flex-col gap-2 rounded-lg border p-2.5 shadow-lg">
                                    {modelOptions.length > 0 ? (
                                        <label className="flex flex-col gap-1 text-xs">
                                            <span className="text-muted-foreground">Model</span>
                                            <select
                                                aria-label="Model"
                                                disabled={disabled}
                                                value={config?.model ?? ""}
                                                onChange={(event) => {
                                                    if (event.target.value) {
                                                        void onSetConfig?.({
                                                            model: event.target.value,
                                                        });
                                                    }
                                                }}
                                                className={SELECT_CLASS}>
                                                {!config?.model ? (
                                                    <option value="" disabled>
                                                        Default
                                                    </option>
                                                ) : null}
                                                {modelOptions.map((opt) => (
                                                    <option key={opt.value} value={opt.value}>
                                                        {opt.label}
                                                    </option>
                                                ))}
                                            </select>
                                        </label>
                                    ) : null}
                                    {effortOptions.length > 0 ? (
                                        <label className="flex flex-col gap-1 text-xs">
                                            <span className="text-muted-foreground">Effort</span>
                                            <select
                                                aria-label="Effort"
                                                disabled={disabled}
                                                value={config?.effort ?? ""}
                                                onChange={(event) => {
                                                    if (event.target.value) {
                                                        void onSetConfig?.({
                                                            effort: event.target.value,
                                                        });
                                                    }
                                                }}
                                                className={SELECT_CLASS}>
                                                {!config?.effort ? (
                                                    <option value="" disabled>
                                                        Default
                                                    </option>
                                                ) : null}
                                                {effortOptions.map((opt) => (
                                                    <option key={opt.value} value={opt.value}>
                                                        {opt.label}
                                                    </option>
                                                ))}
                                            </select>
                                        </label>
                                    ) : null}
                                    {permissionOptions.length > 0 ? (
                                        <label className="flex flex-col gap-1 text-xs">
                                            <span className="text-muted-foreground">
                                                Permissions
                                            </span>
                                            <select
                                                aria-label="Permission mode"
                                                disabled={disabled}
                                                value={currentPermissionValue ?? ""}
                                                onChange={(event) => {
                                                    const value = event.target.value;
                                                    if (!value) return;
                                                    if (permissionField === "approvalPolicy") {
                                                        void onSetConfig?.({
                                                            approvalPolicy: value,
                                                        });
                                                    } else if (permissionField === "mode") {
                                                        void onSetConfig?.({ mode: value });
                                                    } else {
                                                        void onSetConfig?.({
                                                            permissionMode: value,
                                                        });
                                                    }
                                                }}
                                                className={SELECT_CLASS}>
                                                {!currentPermissionValue ? (
                                                    <option value="" disabled>
                                                        Default
                                                    </option>
                                                ) : null}
                                                {permissionOptions.map((opt) => (
                                                    <option key={opt.value} value={opt.value}>
                                                        {opt.label}
                                                    </option>
                                                ))}
                                            </select>
                                        </label>
                                    ) : null}
                                </Popover.Content>
                            </Popover.Portal>
                        </Popover.Root>
                    ) : null}

                    <textarea
                        ref={textareaRef}
                        rows={1}
                        value={text}
                        disabled={disabled || sending}
                        onChange={(event) => updateText(event.target.value)}
                        onKeyDown={handleKeyDown}
                        placeholder={placeholder}
                        aria-label="Prompt input"
                        className="border-border bg-background text-foreground placeholder:text-muted-foreground focus-visible:ring-ring max-h-40 min-h-[44px] flex-1 resize-none rounded-xl border px-3 py-2.5 text-base leading-snug focus-visible:ring-2 focus-visible:outline-none disabled:opacity-50 sm:text-sm"
                    />

                    {isRunning ? (
                        <button
                            type="button"
                            disabled={disabled}
                            onClick={handleInterruptClick}
                            className={cn(
                                "focus-visible:ring-ring inline-flex min-h-[44px] shrink-0 items-center justify-center rounded-xl px-3.5 py-2 text-sm font-medium transition-colors focus-visible:ring-2 focus-visible:outline-none disabled:opacity-50",
                                showForceStop
                                    ? "bg-destructive text-destructive-foreground hover:bg-destructive/90"
                                    : "border-warning/50 bg-warning/15 text-warning hover:bg-warning/25 border",
                            )}>
                            {showForceStop
                                ? "Force Stop"
                                : interruptInProgress
                                  ? "Stopping…"
                                  : "Interrupt"}
                        </button>
                    ) : null}

                    <button
                        type="button"
                        disabled={!canSend}
                        onClick={() => void handleSend()}
                        className="bg-accent text-accent-foreground hover:bg-accent/90 focus-visible:ring-ring inline-flex min-h-[44px] shrink-0 items-center justify-center rounded-xl px-4 py-2 text-sm font-medium transition-colors focus-visible:ring-2 focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-50">
                        Send
                    </button>
                </div>
            </div>
        </div>
    );
});
