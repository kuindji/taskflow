import { findSessionTab } from "@/stores/session-store";
import { setUnsavedWork, unsavedId } from "./unsaved-work";

/**
 * Whether the parts of each chat's unsent message, its text and its images, are stored. A part
 * that isn't holds a restart.
 */

interface PendingWrite {
    settled: Promise<void>;
}

/** By chat, then by part. */
const pending = new Map<string, Map<string, PendingWrite>>();
/** With the write that failed, to try it again. */
const unsaved = new Map<string, Map<string, (() => Promise<void>) | null>>();
const flushers = new Set<() => void>();

const DRAFT_LIMIT_MS = 4_000;
/** A disk that was full may have room again. */
const RETRY_MS = 30_000;
let retryTimer: ReturnType<typeof setTimeout> | null = null;

export function draftOwner(sessionKey: string): { backendId: string; sessionId: string } {
    const colon = sessionKey.lastIndexOf(":");
    return { backendId: sessionKey.slice(0, colon), sessionId: sessionKey.slice(colon + 1) };
}

function report(sessionKey: string): void {
    const { backendId, sessionId } = draftOwner(sessionKey);
    const label = findSessionTab(sessionId)?.tab.label ?? "a chat";
    setUnsavedWork(
        unsavedId({ kind: "draft", backendId, sessionId }),
        unsaved.has(sessionKey) ? `Unsent message in ${label}` : null,
    );
}

function markSaved(sessionKey: string, part: string): void {
    const parts = unsaved.get(sessionKey);
    if (!parts?.delete(part)) return;
    if (parts.size === 0) unsaved.delete(sessionKey);
    report(sessionKey);
}

function markUnsaved(sessionKey: string, part: string, write: (() => Promise<void>) | null): void {
    const parts = unsaved.get(sessionKey) ?? new Map<string, (() => Promise<void>) | null>();
    unsaved.set(sessionKey, parts.set(part, write));
    report(sessionKey);
}

function retryFailed(): void {
    if (retryTimer) clearTimeout(retryTimer);
    retryTimer = null;
    for (const [sessionKey, parts] of unsaved) {
        for (const [part, write] of parts) {
            if (write && !pending.get(sessionKey)?.has(part)) {
                void saveDraftPart(sessionKey, part, write, { retry: true });
            }
        }
    }
}

/** Stores one part. Settles in any case; a newer write of the same part takes its place. */
export function saveDraftPart(
    sessionKey: string,
    part: string,
    write: () => Promise<void>,
    { retry }: { retry: boolean } = { retry: false },
): Promise<void> {
    const parts = pending.get(sessionKey) ?? new Map<string, PendingWrite>();
    pending.set(sessionKey, parts);
    const settle = (saved: boolean) => {
        if (parts.get(part) !== entry) return;
        parts.delete(part);
        if (parts.size === 0 && pending.get(sessionKey) === parts) pending.delete(sessionKey);
        if (saved) {
            markSaved(sessionKey, part);
            return;
        }
        // A new edit raises the revision: an agreement to lose the message no longer counts. A
        // failed retry is no new loss.
        if (!retry) markUnsaved(sessionKey, part, write);
        retryTimer ??= setTimeout(retryFailed, RETRY_MS);
    };
    const entry: PendingWrite = { settled: Promise.resolve() };
    parts.set(part, entry);
    entry.settled = write().then(
        () => settle(true),
        (error: unknown) => {
            console.error("[drafts] Couldn't store an unsent message:", error);
            settle(false);
        },
    );
    return entry.settled;
}

/** The part is gone on purpose: sent, removed or emptied. */
export function forgetDraftPart(sessionKey: string, part: string): void {
    pending.get(sessionKey)?.delete(part);
    markSaved(sessionKey, part);
}

/** `flush` starts the writes that wait for a pause in the typing. */
export function onFlushDrafts(flush: () => void): () => void {
    flushers.add(flush);
    return () => flushers.delete(flush);
}

/** Settles when every unsent message is stored, or couldn't be. */
export async function flushDrafts(): Promise<void> {
    for (const flush of flushers) flush();
    retryFailed();
    const writes = () => [...pending.values()].flatMap((parts) => [...parts.values()]);
    while (writes().length > 0) await Promise.all(writes().map(({ settled }) => settled));
}

/** Gives the writes a moment. What isn't stored by then counts as unsaved until it is. */
export async function settleDrafts(limitMs = DRAFT_LIMIT_MS): Promise<{ allSaved: boolean }> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const limit = new Promise<void>((resolve) => {
        timer = setTimeout(resolve, limitMs);
    });
    await Promise.race([flushDrafts(), limit]);
    clearTimeout(timer);
    for (const [sessionKey, parts] of pending) {
        for (const part of parts.keys()) {
            // Marked before, it is no new loss: an agreement to lose it still counts.
            if (!unsaved.get(sessionKey)?.has(part)) markUnsaved(sessionKey, part, null);
        }
    }
    return { allSaved: unsaved.size === 0 };
}
