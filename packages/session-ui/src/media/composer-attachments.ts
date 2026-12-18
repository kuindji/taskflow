// Ported from t3code (MIT): apps/web/src/components/chat/usePasteToFocusComposer.ts at 9fee7d719e (a paste while the composer is blurred is routed to it, 8ffcbbac6a; here only its image files).
import { useCallback, useEffect, useState, useSyncExternalStore, type RefObject } from "react";
import type { SdkTransport } from "../types";
import { createAttachmentDrafts, type AttachmentDraft, type UploadFn } from "./attachment-drafts";
import { prepareAttachmentImage } from "./image-downscale";

/** Where a composer's images go: the session, over its backend's transport and HTTP origin. */
export interface ComposerAttachmentTarget {
    transport: SdkTransport;
    sessionId: string;
    origin: string;
}

const UPLOAD_ERRORS: Record<number, string> = {
    404: "Upload expired, retry",
    409: "Upload expired, retry",
    413: "Image is too large",
    503: "Backend is busy, retry",
    507: "Backend disk is full",
};

/** POSTs the file to the reservation's URL (the route answers the CORS preflight). */
export const fetchUpload: UploadFn = async (url, body, mimeType, _sizeBytes, signal) => {
    if (!(body instanceof Blob)) throw new Error("Nothing to upload");
    const response = await fetch(url, {
        method: "POST",
        body,
        headers: { "Content-Type": mimeType },
        signal,
    });
    if (!response.ok) {
        throw new Error(UPLOAD_ERRORS[response.status] ?? `Upload failed (${response.status})`);
    }
};

interface HeldDrafts {
    drafts: ReturnType<typeof createAttachmentDrafts>;
    target: ComposerAttachmentTarget;
    upload: UploadFn;
    /** Object URLs made for previews and not yet revoked. */
    urls: Set<string>;
    closed: boolean;
}

const EMPTY_DRAFTS: AttachmentDraft[] = [];
const noSubscription = () => () => {};

/**
 * The composer's image drafts for `target`; none when it is null. A new session, transport,
 * origin (a reattach at a new port) or uploader disposes the drafts and starts over. Preview
 * object URLs are revoked when their draft goes (removed, sent, disposed).
 */
export function useComposerAttachments(target: ComposerAttachmentTarget | null, upload: UploadFn) {
    const transport = target?.transport;
    const sessionId = target?.sessionId;
    const origin = target?.origin;
    const [held, setHeld] = useState<HeldDrafts | null>(null);
    const [errors, setErrors] = useState<string[]>([]);

    useEffect(() => {
        if (transport === undefined || sessionId === undefined || origin === undefined) {
            return undefined;
        }
        const drafts = createAttachmentDrafts({ transport, origin, sessionId, upload });
        const entry: HeldDrafts = {
            drafts,
            target: { transport, sessionId, origin },
            upload,
            urls: new Set(),
            closed: false,
        };
        const off = drafts.subscribe(() => {
            const live = new Set(drafts.list().map((draft) => draft.previewUri));
            for (const url of entry.urls) {
                if (live.has(url)) continue;
                URL.revokeObjectURL(url);
                entry.urls.delete(url);
            }
        });
        setHeld(entry);
        setErrors([]);
        return () => {
            entry.closed = true;
            off();
            drafts.dispose();
            for (const url of entry.urls) URL.revokeObjectURL(url);
            entry.urls.clear();
            setHeld((current) => (current === entry ? null : current));
        };
    }, [transport, sessionId, origin, upload]);

    // Until the effect swaps them, drafts for another target are not shown.
    const current =
        held &&
        held.target.transport === transport &&
        held.target.sessionId === sessionId &&
        held.target.origin === origin &&
        held.upload === upload
            ? held
            : null;

    const drafts = useSyncExternalStore(current ? current.drafts.subscribe : noSubscription, () =>
        current ? current.drafts.list() : EMPTY_DRAFTS,
    );

    /** Downscales and adds each file; validation errors replace the shown ones. */
    const addFiles = useCallback(
        async (files: File[]) => {
            if (!current || files.length === 0) return;
            const messages: string[] = [];
            for (const file of files) {
                const prepared = await prepareAttachmentImage(file);
                if (current.closed) return;
                const previewUri = URL.createObjectURL(prepared);
                current.urls.add(previewUri);
                const result = current.drafts.add({
                    name: prepared.name,
                    mimeType: prepared.type,
                    sizeBytes: prepared.size,
                    body: prepared,
                    previewUri,
                });
                if ("error" in result) {
                    current.urls.delete(previewUri);
                    URL.revokeObjectURL(previewUri);
                    messages.push(`${file.name || "Image"}: ${result.error}`);
                }
            }
            setErrors(messages);
        },
        [current],
    );

    const remove = useCallback((localId: string) => current?.drafts.remove(localId), [current]);
    const retry = useCallback((localId: string) => current?.drafts.retry(localId), [current]);
    /** After a successful send: drops the drafts it claimed and the shown errors. */
    const clearSent = useCallback(
        (attachmentIds: string[]) => {
            current?.drafts.clear(attachmentIds);
            setErrors([]);
        },
        [current],
    );
    const readyIds = useCallback(() => current?.drafts.readyIds() ?? [], [current]);

    return {
        enabled: current !== null,
        drafts,
        errors,
        addFiles,
        remove,
        retry,
        clearSent,
        readyIds,
    };
}

function isEditable(element: Element): boolean {
    return (
        element instanceof HTMLInputElement ||
        element instanceof HTMLTextAreaElement ||
        element instanceof HTMLSelectElement ||
        (element instanceof HTMLElement && element.isContentEditable)
    );
}

/** The image files a paste or drop carries. */
function imageFiles(data: DataTransfer | null): File[] {
    if (!data) return [];
    return Array.from(data.files).filter((file) => file.type.startsWith("image/"));
}

/**
 * Pastes of image files anywhere in the chat pane (the closest `[data-sdk-chat-pane]` around
 * `anchor`) go to `onFiles`, so a paste works while the composer is blurred. Pastes into
 * another editable field (an answer form) are left alone; text pastes are never taken.
 */
export function useChatPaneImagePaste(
    anchor: RefObject<HTMLElement | null>,
    composerInput: RefObject<HTMLElement | null>,
    onFiles: ((files: File[]) => void) | null,
): void {
    useEffect(() => {
        const element = anchor.current;
        if (!element || !onFiles) return undefined;
        const scope = element.closest<HTMLElement>("[data-sdk-chat-pane]") ?? element;
        const handlePaste = (event: ClipboardEvent) => {
            const target = event.target;
            if (
                target instanceof Element &&
                target !== composerInput.current &&
                isEditable(target)
            ) {
                return;
            }
            const files = imageFiles(event.clipboardData);
            if (files.length === 0) return;
            event.preventDefault();
            onFiles(files);
        };
        scope.addEventListener("paste", handlePaste);
        return () => scope.removeEventListener("paste", handlePaste);
    }, [anchor, composerInput, onFiles]);
}
