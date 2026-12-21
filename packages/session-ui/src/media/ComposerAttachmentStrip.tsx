// Ported from t3code (MIT): apps/web/src/components/chat/ComposerAttachmentStrip.tsx at 9fee7d719e (image tiles above the composer: preview, remove, upload progress, retry on failure).
import type { SdkImageAttachment } from "@taskflow/shared";
import type { AttachmentDraft } from "./attachment-drafts";
import { ChatThumbnail } from "./ChatThumbnail";
import { messageMediaItems } from "./media-items";

interface ComposerAttachmentStripProps {
    drafts: AttachmentDraft[];
    /** Existing claimed attachments when editing a queued prompt. */
    existingAttachments?: readonly SdkImageAttachment[];
    /** Validation errors from the last add, shown under the strip. */
    errors: string[];
    /** A send is in flight: remove and retry are disabled; previews still open. */
    locked: boolean;
    onOpen: (index: number) => void;
    onRemove: (localId: string) => void;
    onRetry: (localId: string) => void;
    onRemoveExisting?: (attachmentId: string) => void;
}

function Icon({ path, className }: { path: string; className: string }) {
    return (
        <svg
            aria-hidden
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            className={className}>
            <path d={path} />
        </svg>
    );
}

const X_PATH = "M18 6 6 18M6 6l12 12";
const RETRY_PATH = "M3 12a9 9 0 1 0 3-6.7L3 8M3 3v5h5";

/** 56 px thumbnails of the composer's image drafts. */
export function ComposerAttachmentStrip({
    drafts,
    existingAttachments = [],
    errors,
    locked,
    onOpen,
    onRemove,
    onRetry,
    onRemoveExisting,
}: ComposerAttachmentStripProps) {
    if (existingAttachments.length === 0 && drafts.length === 0 && errors.length === 0) return null;
    const existingGallery =
        existingAttachments.length > 0
            ? messageMediaItems({ attachments: [...existingAttachments] })
            : [];
    return (
        <div data-composer-attachments="" className="flex flex-col gap-1.5">
            {existingAttachments.length > 0 || drafts.length > 0 ? (
                <ul className="flex flex-wrap gap-2">
                    {existingAttachments.map((att, index) => {
                        const item = existingGallery[index];
                        if (!item) return null;
                        return (
                            <li
                                key={att.id}
                                data-existing-attachment=""
                                className="border-border/80 bg-background relative size-14 shrink-0 overflow-hidden rounded-lg border">
                                <ChatThumbnail
                                    item={item}
                                    gallery={existingGallery}
                                    maxHeight={56}
                                    knownSize={
                                        att.width && att.height
                                            ? { width: att.width, height: att.height }
                                            : undefined
                                    }
                                    fit="cover"
                                    className="size-14 rounded-none border-0"
                                />
                                {onRemoveExisting ? (
                                    <button
                                        type="button"
                                        aria-label={`Remove ${att.name}`}
                                        disabled={locked}
                                        onClick={() => onRemoveExisting(att.id)}
                                        className="bg-background/85 text-foreground hover:bg-background focus-visible:ring-ring absolute top-1 right-1 inline-flex size-5 items-center justify-center rounded-full focus-visible:ring-2 focus-visible:outline-none disabled:opacity-50">
                                        <Icon path={X_PATH} className="size-3" />
                                    </button>
                                ) : null}
                            </li>
                        );
                    })}
                    {drafts.map((draft, index) => (
                        <li
                            key={draft.localId}
                            data-draft-state={draft.state}
                            className="border-border/80 bg-background relative size-14 shrink-0 overflow-hidden rounded-lg border">
                            <button
                                type="button"
                                aria-label={`Preview ${draft.name}`}
                                onClick={() => onOpen(index)}
                                className="focus-visible:ring-ring size-full cursor-zoom-in focus-visible:ring-2 focus-visible:outline-none">
                                <img
                                    src={draft.previewUri}
                                    alt={draft.name}
                                    className="size-full object-cover"
                                />
                            </button>
                            {draft.state === "uploading" ? (
                                <span
                                    role="status"
                                    aria-label={`Uploading ${draft.name}`}
                                    className="bg-background/60 pointer-events-none absolute inset-0 flex items-center justify-center">
                                    <span className="border-foreground/30 border-t-foreground size-4 animate-spin rounded-full border-2" />
                                </span>
                            ) : null}
                            {draft.state === "failed" ? (
                                <button
                                    type="button"
                                    aria-label={`Retry upload for ${draft.name}`}
                                    title={draft.error ?? "Upload failed"}
                                    disabled={locked}
                                    onClick={() => onRetry(draft.localId)}
                                    className="bg-destructive text-destructive-foreground focus-visible:ring-ring absolute bottom-1 left-1 inline-flex size-5 items-center justify-center rounded-full focus-visible:ring-2 focus-visible:outline-none disabled:opacity-50">
                                    <Icon path={RETRY_PATH} className="size-3" />
                                </button>
                            ) : null}
                            <button
                                type="button"
                                aria-label={`Remove ${draft.name}`}
                                disabled={locked}
                                onClick={() => onRemove(draft.localId)}
                                className="bg-background/85 text-foreground hover:bg-background focus-visible:ring-ring absolute top-1 right-1 inline-flex size-5 items-center justify-center rounded-full focus-visible:ring-2 focus-visible:outline-none disabled:opacity-50">
                                <Icon path={X_PATH} className="size-3" />
                            </button>
                        </li>
                    ))}
                </ul>
            ) : null}
            {errors.length > 0 ? (
                <ul role="alert" className="text-destructive flex flex-col gap-0.5 text-xs">
                    {errors.map((message, index) => (
                        <li key={index} className="break-words">
                            {message}
                        </li>
                    ))}
                </ul>
            ) : null}
        </div>
    );
}
