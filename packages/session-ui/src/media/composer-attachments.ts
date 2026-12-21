// Ported from t3code (MIT): apps/web/src/components/chat/usePasteToFocusComposer.ts at 9fee7d719e (a paste while the composer is blurred is routed to it, 8ffcbbac6a; here only its image files).
import {
    useCallback,
    useEffect,
    useRef,
    useState,
    useSyncExternalStore,
    type RefObject,
} from "react";
import type { SdkTransport } from "../types";
import {
    createAttachmentDrafts,
    uploadErrorMessage,
    type AttachmentDraft,
    type AttachmentReservedBudget,
    type UploadFn,
} from "./attachment-drafts";
import { prepareAttachmentImage } from "./image-downscale";

/** Where a composer's images go: the session, over its backend's transport and HTTP origin. */
export interface ComposerAttachmentTarget {
    transport: SdkTransport;
    sessionId: string;
    origin: string;
}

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
        throw new Error(uploadErrorMessage(response.status));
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
 * object URLs are revoked when their draft goes (removed, sent, disposed), each batch after
 * `beforeRevoke` is told about it.
 */
export function useComposerAttachments(
    target: ComposerAttachmentTarget | null,
    upload: UploadFn,
    beforeRevoke?: (urls: ReadonlySet<string>) => void,
    reservedBudget?: AttachmentReservedBudget,
    scopeKey?: string,
) {
    const transport = target?.transport;
    const sessionId = target?.sessionId;
    const origin = target?.origin;
    const reservedCount = reservedBudget?.count ?? 0;
    const reservedBytes = reservedBudget?.bytes ?? 0;
    const [held, setHeld] = useState<HeldDrafts | null>(null);
    const [errors, setErrors] = useState<string[]>([]);
    /** One entry per file still being prepared, for the drafts it will join. */
    const [preparing, setPreparing] = useState<HeldDrafts[]>([]);
    const beforeRevokeRef = useRef(beforeRevoke);
    useEffect(() => {
        beforeRevokeRef.current = beforeRevoke;
    }, [beforeRevoke]);
    const reservedBudgetRef = useRef<AttachmentReservedBudget>({
        count: reservedCount,
        bytes: reservedBytes,
    });
    useEffect(() => {
        reservedBudgetRef.current = { count: reservedCount, bytes: reservedBytes };
    }, [reservedCount, reservedBytes]);

    useEffect(() => {
        if (transport === undefined || sessionId === undefined || origin === undefined) {
            return undefined;
        }
        const drafts = createAttachmentDrafts({
            transport,
            origin,
            sessionId,
            upload,
            reservedBudget: reservedBudgetRef.current,
        });
        const entry: HeldDrafts = {
            drafts,
            target: { transport, sessionId, origin },
            upload,
            urls: new Set(),
            closed: false,
        };
        const revoke = (urls: Set<string>) => {
            if (urls.size === 0) return;
            beforeRevokeRef.current?.(urls);
            for (const url of urls) {
                URL.revokeObjectURL(url);
                entry.urls.delete(url);
            }
        };
        const off = drafts.subscribe(() => {
            const live = new Set(drafts.list().map((draft) => draft.previewUri));
            revoke(new Set([...entry.urls].filter((url) => !live.has(url))));
        });
        setHeld(entry);
        setErrors([]);
        return () => {
            entry.closed = true;
            off();
            drafts.dispose();
            revoke(new Set(entry.urls));
            setHeld((current) => (current === entry ? null : current));
        };
    }, [transport, sessionId, origin, upload, scopeKey]);

    // Until the effect swaps them, drafts for another target are not shown.
    const current =
        held &&
        held.target.transport === transport &&
        held.target.sessionId === sessionId &&
        held.target.origin === origin &&
        held.upload === upload
            ? held
            : null;

    useEffect(() => {
        current?.drafts.setReservedBudget({ count: reservedCount, bytes: reservedBytes });
    }, [current, reservedCount, reservedBytes]);

    const drafts = useSyncExternalStore(current ? current.drafts.subscribe : noSubscription, () =>
        current ? current.drafts.list() : EMPTY_DRAFTS,
    );

    /**
     * Downscales and adds each file; validation errors replace the shown ones. Until a file is
     * prepared, `preparing` holds the send back.
     */
    const addFiles = useCallback(
        async (files: File[]) => {
            if (!current || files.length === 0) return;
            const messages: string[] = [];
            for (const file of files) {
                setPreparing((list) => [...list, current]);
                let prepared: File;
                try {
                    prepared = await prepareAttachmentImage(file);
                } finally {
                    setPreparing((list) => {
                        const index = list.indexOf(current);
                        return index === -1 ? list : list.filter((_, i) => i !== index);
                    });
                }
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
    /**
     * After a successful send: drops the drafts it claimed. Shown errors stay: they belong to the
     * last add, which may have come after the send.
     */
    const clearSent = useCallback(
        (attachmentIds: string[]) => current?.drafts.clear(attachmentIds),
        [current],
    );
    /** A send went out with these ids: dispose won't discard them until the release runs. */
    const submit = useCallback(
        (attachmentIds: string[]): (() => void) =>
            current ? current.drafts.submit(attachmentIds) : () => {},
        [current],
    );
    /** The drafts' attachment ids; null while any isn't ready. */
    const readyIds = useCallback(
        (): string[] | null => (current ? current.drafts.readyIds() : []),
        [current],
    );
    const snapshotPreviews = useCallback(
        (attachmentIds: readonly string[]) =>
            current ? current.drafts.snapshotPreviews(attachmentIds) : [],
        [current],
    );

    return {
        enabled: current !== null,
        drafts,
        preparing: current !== null && preparing.includes(current),
        errors,
        addFiles,
        remove,
        retry,
        clearSent,
        submit,
        readyIds,
        snapshotPreviews,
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
 * another editable field (an answer form) are left alone; text pastes are never taken, and a
 * paste that carries plain text beside its images still pastes the text.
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
            const types = Array.from(event.clipboardData?.types ?? []);
            if (!types.includes("text/plain")) event.preventDefault();
            onFiles(files);
        };
        scope.addEventListener("paste", handlePaste);
        return () => scope.removeEventListener("paste", handlePaste);
    }, [anchor, composerInput, onFiles]);
}
