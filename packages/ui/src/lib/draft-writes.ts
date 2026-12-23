import { findSessionTab } from "@/stores/session-store";
import { registerBackendReset } from "@/stores/store-reset";
import { setUnsavedWork, unsavedId } from "./unsaved-work";

/**
 * Whether the parts of each chat's unsent message, its text and its images, are stored. A part
 * that isn't holds a restart.
 */

interface PendingWrite {
    settled: Promise<void>;
    /** Nobody can do anything about a failure once the chat is gone. */
    abandoned: boolean;
}

/** By chat, then by part. */
const pending = new Map<string, Map<string, PendingWrite>>();
const unsaved = new Map<string, Set<string>>();
const flushers = new Set<() => void>();

const DRAFT_LIMIT_MS = 4_000;

export function draftOwner(sessionKey: string): { backendId: string; sessionId: string } {
    const colon = sessionKey.lastIndexOf(":");
    return { backendId: sessionKey.slice(0, colon), sessionId: sessionKey.slice(colon + 1) };
}

/** Not saved: call it on every edit, so that an agreement to lose the message no longer counts. */
export function markDraftPart(sessionKey: string, part: string, saved: boolean): void {
    const parts = unsaved.get(sessionKey) ?? new Set<string>();
    if (saved && !parts.delete(part)) return;
    if (!saved) parts.add(part);
    const { backendId, sessionId } = draftOwner(sessionKey);
    const id = unsavedId({ kind: "draft", backendId, sessionId });
    if (parts.size === 0) {
        unsaved.delete(sessionKey);
        setUnsavedWork(id, null);
        return;
    }
    unsaved.set(sessionKey, parts);
    const label = findSessionTab(sessionId)?.tab.label ?? "a chat";
    setUnsavedWork(id, `Unsent message in ${label}`);
}

/** Stores one part. Settles in any case; a newer write of the same part takes its place. */
export function saveDraftPart(
    sessionKey: string,
    part: string,
    write: () => Promise<void>,
): Promise<void> {
    const parts = pending.get(sessionKey) ?? new Map<string, PendingWrite>();
    pending.set(sessionKey, parts);
    const settle = (saved: boolean) => {
        if (parts.get(part) !== entry) return;
        parts.delete(part);
        if (parts.size === 0 && pending.get(sessionKey) === parts) pending.delete(sessionKey);
        markDraftPart(sessionKey, part, saved || entry.abandoned);
    };
    const entry: PendingWrite = { settled: Promise.resolve(), abandoned: false };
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
    markDraftPart(sessionKey, part, true);
}

/** For a chat that is closed or whose machine is detached. Its writes still finish. */
export function forgetDraftParts(matches: (sessionKey: string) => boolean): void {
    for (const [sessionKey, parts] of pending) {
        if (!matches(sessionKey)) continue;
        for (const entry of parts.values()) entry.abandoned = true;
    }
    for (const [sessionKey, parts] of [...unsaved]) {
        if (!matches(sessionKey)) continue;
        for (const part of [...parts]) markDraftPart(sessionKey, part, true);
    }
}

registerBackendReset("draft-writes", (backendId) => {
    forgetDraftParts((sessionKey) => draftOwner(sessionKey).backendId === backendId);
});

/** `flush` starts the writes that wait for a pause in the typing. */
export function onFlushDrafts(flush: () => void): () => void {
    flushers.add(flush);
    return () => flushers.delete(flush);
}

/** Settles when every unsent message is stored, or couldn't be. */
export async function flushDrafts(): Promise<void> {
    for (const flush of flushers) flush();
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
            if (!unsaved.get(sessionKey)?.has(part)) markDraftPart(sessionKey, part, false);
        }
    }
    return { allSaved: unsaved.size === 0 };
}
