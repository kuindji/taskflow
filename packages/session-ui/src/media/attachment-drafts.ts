// Ported from t3code (MIT): packages/client-runtime/src/state/attachments.ts at 9fee7d719e
// (the reserve-then-transfer upload cycle, and releasing a reservation the draft no longer wants).
import {
    MEDIA_LIMITS,
    MSG,
    RequestRefusedError,
    isSendableImageMime,
    type AttachmentUploadCreatePayload,
    type AttachmentUploadCreateResponse,
} from "@taskflow/shared";
import type { SdkTransport } from "../types";

export interface AttachmentDraft {
    localId: string;
    name: string;
    mimeType: string;
    sizeBytes: number;
    previewUri: string;
    state: "uploading" | "ready" | "failed";
    attachmentId?: string;
    error?: string;
}

/** Sends `sizeBytes` bytes of `body` to `url` (absolute) with `Content-Type: mimeType`. */
export type UploadFn = (
    url: string,
    body: unknown,
    mimeType: string,
    sizeBytes: number,
    signal: AbortSignal,
) => Promise<void>;

interface AttachmentFile {
    name: string;
    mimeType: string;
    sizeBytes: number;
    body: unknown;
    previewUri: string;
}

interface DraftEntry {
    draft: AttachmentDraft;
    body: unknown;
    /** Bumped on every upload attempt and on removal, so results of an older attempt are ignored. */
    attempt: number;
    removed: boolean;
    controller: AbortController | null;
    /** The reservation of the current attempt, until it is ready or released. */
    pendingId: string | null;
}

const UPLOAD_ERRORS: Record<number, string> = {
    404: "Upload expired, retry",
    409: "Upload expired, retry",
    413: "Image is too large",
    503: "Backend is busy, retry",
    507: "Backend disk is full",
};

/** What a failed upload's HTTP status means to the user. */
export function uploadErrorMessage(status: number): string {
    return UPLOAD_ERRORS[status] ?? `Upload failed (${status})`;
}

function errorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

interface DiscardRetries {
    /** Reservations whose discard failed, by session. */
    bySession: Map<string, Set<string>>;
    offReconnect: () => void;
}

/**
 * Discards that failed, per transport, retried when it reconnects. Module-level so a disposed
 * drafts controller still releases its reservations; discarding is idempotent on the backend.
 */
const discardRetries = new WeakMap<SdkTransport, DiscardRetries>();

function retryDiscards(transport: SdkTransport): void {
    const retries = discardRetries.get(transport);
    if (!retries) return;
    discardRetries.delete(transport);
    retries.offReconnect();
    for (const [sessionId, ids] of retries.bySession) sendDiscard(transport, sessionId, [...ids]);
}

function queueDiscardRetry(transport: SdkTransport, sessionId: string, attachmentIds: string[]) {
    let retries = discardRetries.get(transport);
    if (!retries) {
        // Without reconnect events nothing would ever retry; the 24-hour sweep reclaims them.
        const offReconnect = transport.onReconnect?.(() => retryDiscards(transport));
        if (!offReconnect) return;
        retries = { bySession: new Map(), offReconnect };
        discardRetries.set(transport, retries);
    }
    let ids = retries.bySession.get(sessionId);
    if (!ids) {
        ids = new Set();
        retries.bySession.set(sessionId, ids);
    }
    for (const id of attachmentIds) ids.add(id);
}

function sendDiscard(transport: SdkTransport, sessionId: string, attachmentIds: string[]): void {
    if (attachmentIds.length === 0) return;
    transport
        .sendRequest(MSG.ATTACHMENT_DISCARD, { sessionId, attachmentIds })
        .catch((error: unknown) => {
            if (error instanceof RequestRefusedError) return;
            queueDiscardRetry(transport, sessionId, attachmentIds);
        });
}

export interface AttachmentReservedBudget {
    count: number;
    bytes: number;
}

export function createAttachmentDrafts(opts: {
    transport: SdkTransport;
    origin: string;
    sessionId: string;
    upload: UploadFn;
    reservedBudget?: AttachmentReservedBudget;
}) {
    const { transport, sessionId, upload } = opts;
    const origin = opts.origin.replace(/\/+$/, "");
    const entries: DraftEntry[] = [];
    const listeners = new Set<() => void>();
    let snapshot: AttachmentDraft[] = [];
    let nextLocalId = 0;
    let disposed = false;
    let reservedCount = opts.reservedBudget?.count ?? 0;
    let reservedBytes = opts.reservedBudget?.bytes ?? 0;
    /**
     * Attachment ids a pending send submitted, with how many sends hold each. The backend claims
     * them in the session's queue, so a discard sent meanwhile would delete them first.
     */
    const submitted = new Map<string, number>();

    const emit = () => {
        snapshot = entries.map((entry) => entry.draft);
        for (const listener of listeners) listener();
    };

    const discard = (attachmentIds: string[]) => sendDiscard(transport, sessionId, attachmentIds);
    /** Discards the ids no pending send submitted. */
    const discardUnsubmitted = (attachmentIds: string[]) =>
        discard(attachmentIds.filter((id) => !submitted.has(id)));

    const isCurrent = (entry: DraftEntry, attempt: number) =>
        !disposed && !entry.removed && entry.attempt === attempt;

    const setDraft = (entry: DraftEntry, patch: Partial<AttachmentDraft>) => {
        const next: AttachmentDraft = { ...entry.draft, ...patch };
        if (next.error === undefined) delete next.error;
        if (next.attachmentId === undefined) delete next.attachmentId;
        entry.draft = next;
        emit();
    };

    /** Aborts the entry's attempt and returns the reservation it held, if any. */
    const release = (entry: DraftEntry): string | null => {
        entry.attempt++;
        entry.controller?.abort();
        entry.controller = null;
        const id = entry.pendingId ?? entry.draft.attachmentId ?? null;
        entry.pendingId = null;
        return id;
    };

    const fail = (entry: DraftEntry, error: unknown) => {
        const id = release(entry);
        if (id) discard([id]);
        setDraft(entry, { state: "failed", error: errorMessage(error), attachmentId: undefined });
    };

    const startUpload = async (entry: DraftEntry) => {
        const attempt = ++entry.attempt;
        const controller = new AbortController();
        entry.controller = controller;
        setDraft(entry, { state: "uploading", error: undefined, attachmentId: undefined });
        const { name, mimeType, sizeBytes } = entry.draft;

        let reservation: AttachmentUploadCreateResponse;
        try {
            const payload: AttachmentUploadCreatePayload = { sessionId, name, mimeType, sizeBytes };
            reservation = await transport.sendRequest<AttachmentUploadCreateResponse>(
                MSG.ATTACHMENT_UPLOAD_CREATE,
                payload,
            );
        } catch (error) {
            if (isCurrent(entry, attempt)) fail(entry, error);
            return;
        }
        if (!isCurrent(entry, attempt)) {
            discard([reservation.attachmentId]);
            return;
        }
        entry.pendingId = reservation.attachmentId;

        try {
            await upload(
                origin + reservation.url,
                entry.body,
                mimeType,
                sizeBytes,
                controller.signal,
            );
        } catch (error) {
            if (isCurrent(entry, attempt)) fail(entry, error);
            return;
        }
        if (!isCurrent(entry, attempt)) return;
        entry.controller = null;
        entry.pendingId = null;
        setDraft(entry, { state: "ready", attachmentId: reservation.attachmentId });
    };

    const add = (file: AttachmentFile): { localId: string } | { error: string } => {
        if (disposed) return { error: "Attachments are closed" };
        if (reservedCount + entries.length >= MEDIA_LIMITS.maxAttachments) {
            return { error: `Up to ${MEDIA_LIMITS.maxAttachments} images per message` };
        }
        if (!isSendableImageMime(file.mimeType)) {
            return { error: "PNG, JPEG, GIF or WebP only" };
        }
        if (file.sizeBytes > MEDIA_LIMITS.maxAttachmentBytes) {
            return { error: "Images must be 3.75 MB or smaller" };
        }
        const total = entries.reduce(
            (sum, entry) => sum + entry.draft.sizeBytes,
            reservedBytes + file.sizeBytes,
        );
        if (total > MEDIA_LIMITS.maxAttachmentBytesPerMessage) {
            return { error: "Too much image data for one message" };
        }
        const localId = `draft-${++nextLocalId}`;
        const entry: DraftEntry = {
            draft: {
                localId,
                name: file.name,
                mimeType: file.mimeType,
                sizeBytes: file.sizeBytes,
                previewUri: file.previewUri,
                state: "uploading",
            },
            body: file.body,
            attempt: 0,
            removed: false,
            controller: null,
            pendingId: null,
        };
        entries.push(entry);
        void startUpload(entry);
        return { localId };
    };

    /** Takes entries out of the list; returns the reservations they held. */
    const drop = (dropped: DraftEntry[]): string[] => {
        const ids: string[] = [];
        for (const entry of dropped) {
            entry.removed = true;
            const id = release(entry);
            if (id) ids.push(id);
            const index = entries.indexOf(entry);
            if (index >= 0) entries.splice(index, 1);
        }
        return ids;
    };

    return {
        add,
        setReservedBudget(budget: AttachmentReservedBudget): void {
            reservedCount = Math.max(0, budget.count);
            reservedBytes = Math.max(0, budget.bytes);
        },
        /** Clones blob previews for ready attachments so optimistic UI outlives `clear()`. */
        snapshotPreviews(
            attachmentIds: readonly string[],
        ): Array<{ id: string; name: string; previewUrl: string }> {
            const idSet = new Set(attachmentIds);
            const result: Array<{ id: string; name: string; previewUrl: string }> = [];
            for (const entry of entries) {
                const attId = entry.draft.attachmentId;
                if (!attId || !idSet.has(attId)) continue;
                if (entry.body instanceof Blob && typeof URL.createObjectURL === "function") {
                    result.push({
                        id: attId,
                        name: entry.draft.name,
                        previewUrl: URL.createObjectURL(entry.body),
                    });
                }
            }
            return result;
        },
        remove(localId: string): void {
            const entry = entries.find((e) => e.draft.localId === localId);
            if (!entry) return;
            discardUnsubmitted(drop([entry]));
            emit();
        },
        retry(localId: string): void {
            const entry = entries.find((e) => e.draft.localId === localId);
            if (!entry || disposed || entry.draft.state !== "failed") return;
            void startUpload(entry);
        },
        list(): AttachmentDraft[] {
            return snapshot;
        },
        subscribe(listener: () => void): () => void {
            listeners.add(listener);
            return () => {
                listeners.delete(listener);
            };
        },
        readyIds(): string[] | null {
            const ids: string[] = [];
            for (const { draft } of entries) {
                if (draft.state !== "ready" || !draft.attachmentId) return null;
                ids.push(draft.attachmentId);
            }
            return ids;
        },
        /**
         * A send went out with these attachment ids: until the returned release (idempotent) runs,
         * remove and dispose drop their drafts without discarding them. Release after the send
         * settles; on success `clear` first.
         */
        submit(attachmentIds: string[]): () => void {
            for (const id of attachmentIds) submitted.set(id, (submitted.get(id) ?? 0) + 1);
            let released = false;
            return () => {
                if (released) return;
                released = true;
                for (const id of attachmentIds) {
                    const count = (submitted.get(id) ?? 1) - 1;
                    if (count > 0) submitted.set(id, count);
                    else submitted.delete(id);
                }
            };
        },
        /** After a successful send: forgets the drafts it claimed. Drafts added meanwhile stay. */
        clear(sentAttachmentIds: string[]): void {
            const sent = new Set(sentAttachmentIds);
            const claimed = entries.filter(
                ({ draft }) =>
                    draft.state === "ready" &&
                    draft.attachmentId !== undefined &&
                    sent.has(draft.attachmentId),
            );
            if (claimed.length === 0) return;
            // The send claimed these reservations: nothing to discard.
            drop(claimed);
            emit();
        },
        dispose(): void {
            if (disposed) return;
            discardUnsubmitted(drop([...entries]));
            disposed = true;
            emit();
            listeners.clear();
        },
    };
}

/** Text that isn't blank, or at least one draft; either way every draft must be ready. */
export function canSendPrompt(text: string, drafts: AttachmentDraft[]): boolean {
    if (!drafts.every((draft) => draft.state === "ready")) return false;
    return text.trim() !== "" || drafts.length > 0;
}
