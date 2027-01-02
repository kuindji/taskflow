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

interface ComposerImage {
    id: string;
    file: File;
}

/** Keeps one session's unsent images, so that they outlive the composer. */
export interface ComposerImageStore {
    /** In the order they were added. */
    list(scope: string): ComposerImage[];
    add(scope: string, files: File[]): void;
    remove(ids: string[]): void;
    move(fromScope: string, toScope: string): void;
    /** `listener` runs after every change, also one made by another composer. */
    subscribe(listener: () => void): () => void;
    /** False while the images of an earlier run are still being loaded. */
    isLoaded(): boolean;
}

export const DRAFT_IMAGE_SCOPE = "draft";

/** The images added while editing a queued message. */
export function queuedEditImageScope(promptId: string): string {
    return `edit:${promptId}`;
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
    scopeKey: string | undefined;
    scope: string;
    /** Object URLs made for previews and not yet revoked. */
    urls: Set<string>;
    /** The stored images shown here, by stored id: the draft's `localId`, null until prepared. */
    stored: Map<string, string | null>;
    /** Stored images that didn't fit; tried again when there is room. */
    waiting: Set<string>;
    /** The stored images of the drafts that were sent, by attachment id. */
    submitted: Map<string, string>;
    /** The files still being prepared: added in the order they came. */
    adding: Promise<void>;
    closed: boolean;
}

const EMPTY_DRAFTS: AttachmentDraft[] = [];
const noSubscription = () => () => {};
const alwaysLoaded = () => true;

/**
 * The composer's image drafts for `target`; none when it is null. A new session, transport,
 * origin (a reattach at a new port) or uploader disposes the drafts and starts over. Preview
 * object URLs are revoked when their draft goes (removed, sent, disposed), each batch after
 * `beforeRevoke` is told about it. With `images`, the drafts follow what it holds for `scope`.
 */
export function useComposerAttachments(
    target: ComposerAttachmentTarget | null,
    upload: UploadFn,
    beforeRevoke?: (urls: ReadonlySet<string>) => void,
    reservedBudget?: AttachmentReservedBudget,
    scopeKey?: string,
    images?: ComposerImageStore,
    scope: string = DRAFT_IMAGE_SCOPE,
) {
    const transport = target?.transport;
    const sessionId = target?.sessionId;
    const origin = target?.origin;
    const reservedCount = reservedBudget?.count ?? 0;
    const reservedBytes = reservedBudget?.bytes ?? 0;
    const [held, setHeld] = useState<HeldDrafts | null>(null);
    const [errors, setErrors] = useState<string[]>([]);
    /** One entry per add still being prepared, for the drafts it will join. */
    const [preparing, setPreparing] = useState<HeldDrafts[]>([]);
    /** The images being stored were just picked here. */
    const pickingRef = useRef(false);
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

    /**
     * Downscales and adds each file; validation errors replace the shown ones. Until they are
     * prepared, `preparing` holds the send back.
     */
    const addTo = useCallback(
        (entry: HeldDrafts, added: Array<{ file: File; id?: string }>, picked: boolean) => {
            for (const { id } of added) if (id !== undefined) entry.stored.set(id, null);
            const addAll = async () => {
                const messages: string[] = [];
                const refused: string[] = [];
                for (const { file, id } of added) {
                    if (entry.closed) return;
                    const prepared = await prepareAttachmentImage(file);
                    if (entry.closed) return;
                    // Removed meanwhile.
                    if (id !== undefined && !entry.stored.has(id)) continue;
                    const previewUri = URL.createObjectURL(prepared);
                    entry.urls.add(previewUri);
                    const result = entry.drafts.add({
                        name: prepared.name,
                        mimeType: prepared.type,
                        sizeBytes: prepared.size,
                        body: prepared,
                        previewUri,
                    });
                    if ("error" in result) {
                        entry.urls.delete(previewUri);
                        URL.revokeObjectURL(previewUri);
                        messages.push(`${file.name || "Image"}: ${result.error}`);
                        if (id === undefined) continue;
                        // One from an earlier draft is kept: it may fit the next message.
                        if (picked) refused.push(id);
                        else entry.waiting.add(id);
                    } else if (id !== undefined) {
                        entry.stored.set(id, result.localId);
                    }
                }
                if (refused.length > 0) images?.remove(refused);
                setErrors(messages);
            };
            setPreparing((list) => [...list, entry]);
            const done = entry.adding.then(addAll).finally(() => {
                setPreparing((list) => {
                    const index = list.indexOf(entry);
                    return index === -1 ? list : list.filter((_, i) => i !== index);
                });
            });
            entry.adding = done.catch(() => {});
            return done;
        },
        [images],
    );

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
            scopeKey,
            scope,
            urls: new Set(),
            stored: new Map(),
            waiting: new Set(),
            submitted: new Map(),
            adding: Promise.resolve(),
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
        const followStored = () => {
            const stored = images?.list(scope) ?? [];
            const ids = new Set(stored.map(({ id }) => id));
            for (const [id, localId] of [...entry.stored]) {
                if (ids.has(id)) continue;
                entry.stored.delete(id);
                entry.waiting.delete(id);
                if (localId !== null) drafts.remove(localId);
            }
            const added = stored.filter(({ id }) => !entry.stored.has(id));
            if (added.length > 0) void addTo(entry, added, pickingRef.current);
        };
        setHeld(entry);
        setErrors([]);
        followStored();
        const offStored = images?.subscribe(followStored);
        return () => {
            entry.closed = true;
            offStored?.();
            off();
            drafts.dispose();
            revoke(new Set(entry.urls));
            setHeld((current) => (current === entry ? null : current));
        };
    }, [transport, sessionId, origin, upload, scopeKey, images, scope, addTo]);

    // Until the effect swaps them, drafts for another target are not shown.
    const current =
        held &&
        held.target.transport === transport &&
        held.target.sessionId === sessionId &&
        held.target.origin === origin &&
        held.upload === upload &&
        held.scopeKey === scopeKey &&
        held.scope === scope
            ? held
            : null;

    useEffect(() => {
        current?.drafts.setReservedBudget({ count: reservedCount, bytes: reservedBytes });
    }, [current, reservedCount, reservedBytes]);

    const drafts = useSyncExternalStore(current ? current.drafts.subscribe : noSubscription, () =>
        current ? current.drafts.list() : EMPTY_DRAFTS,
    );

    const addFiles = useCallback(
        async (files: File[]) => {
            if (files.length === 0) return;
            if (!current) {
                setErrors(files.map((file) => `${file.name || "File"}: can't be attached here`));
                return;
            }
            // Stored before they are prepared: the composer may close meanwhile.
            if (!images) {
                await addTo(
                    current,
                    files.map((file) => ({ file })),
                    true,
                );
                return;
            }
            pickingRef.current = true;
            images.add(scope, files);
            pickingRef.current = false;
        },
        [current, images, scope, addTo],
    );

    const addWaiting = useCallback(() => {
        if (!current || !images || current.waiting.size === 0) return;
        const added = images.list(scope).filter(({ id }) => current.waiting.has(id));
        current.waiting.clear();
        void addTo(current, added, false);
    }, [current, images, scope, addTo]);
    const remove = useCallback(
        (localId: string) => {
            if (!current) return;
            const stored = [...current.stored].find(([, shown]) => shown === localId);
            current.drafts.remove(localId);
            if (stored) images?.remove([stored[0]]);
            addWaiting();
        },
        [current, images, addWaiting],
    );
    const retry = useCallback((localId: string) => current?.drafts.retry(localId), [current]);
    /**
     * After a successful send: drops the drafts it claimed. Shown errors stay: `submit` cleared
     * the earlier ones, so they belong to an add since then.
     */
    const clearSent = useCallback(
        (attachmentIds: string[]) => {
            if (!current) return;
            current.drafts.clear(attachmentIds);
            const sent = attachmentIds.flatMap((id) => current.submitted.get(id) ?? []);
            for (const id of sent) current.stored.delete(id);
            if (sent.length > 0) images?.remove(sent);
            addWaiting();
        },
        [current, images, addWaiting],
    );
    /** A send went out with these ids: dispose won't discard them until the release runs. */
    const submit = useCallback(
        (attachmentIds: string[]): (() => void) => {
            setErrors([]);
            if (!current) return () => {};
            const storedIds = new Map([...current.stored].map(([id, localId]) => [localId, id]));
            for (const { localId, attachmentId } of current.drafts.list()) {
                const stored = storedIds.get(localId);
                if (attachmentId === undefined || stored === undefined) continue;
                if (attachmentIds.includes(attachmentId)) {
                    current.submitted.set(attachmentId, stored);
                }
            }
            return current.drafts.submit(attachmentIds);
        },
        [current],
    );
    /** The stored images behind these attachment ids of a submitted message. */
    const storedIds = useCallback(
        (attachmentIds: string[]): string[] =>
            attachmentIds.flatMap((id) => current?.submitted.get(id) ?? []),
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

    // Sent before they are there, the message would go out without its images.
    const loaded = useSyncExternalStore(
        images?.subscribe ?? noSubscription,
        images?.isLoaded ?? alwaysLoaded,
    );

    return {
        enabled: current !== null,
        drafts,
        preparing: !loaded || (current !== null && preparing.includes(current)),
        errors,
        addFiles,
        remove,
        retry,
        clearSent,
        submit,
        storedIds,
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

function isImageFile(file: File): boolean {
    return file.type.startsWith("image/");
}

/**
 * Pastes of image files (of any files with `anyFile`) anywhere in the chat pane (the closest
 * `[data-sdk-chat-pane]` around `anchor`) go to `onFiles`, so a paste works while the composer
 * is blurred. Pastes into another editable field (an answer form) are left alone; text pastes
 * are never taken, and a paste that carries plain text beside its images still pastes the text.
 */
export function useChatPaneFilePaste(
    anchor: RefObject<HTMLElement | null>,
    composerInput: RefObject<HTMLElement | null>,
    onFiles: ((files: File[]) => void) | null,
    anyFile: boolean,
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
            const pasted = Array.from(event.clipboardData?.files ?? []);
            const files = anyFile ? pasted : pasted.filter(isImageFile);
            if (files.length === 0) return;
            const types = Array.from(event.clipboardData?.types ?? []);
            // The text beside a copied file is only its name.
            if (!types.includes("text/plain") || !files.every(isImageFile)) event.preventDefault();
            onFiles(files);
        };
        scope.addEventListener("paste", handlePaste);
        return () => scope.removeEventListener("paste", handlePaste);
    }, [anchor, composerInput, onFiles, anyFile]);
}
