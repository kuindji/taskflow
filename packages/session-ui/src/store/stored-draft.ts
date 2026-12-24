import type { DraftSyncRecord } from "./draft-merge";
import type { SdkSessionStoreState } from "./sdk-session-store";

// What the apps keep of an unsent text on the device. Each has its own storage.

/** False once a text is gone and nobody has to learn that any more. */
export function isWorthStoring(text: string, sync: DraftSyncRecord | null): boolean {
    // The backend has to learn that the text was cleared, also after a relaunch.
    return text !== "" || (sync !== null && (sync.confirmedText !== "" || sync.pending !== null));
}

/**
 * Whether the change can't wait for a pause in the typing: a sent text must not come back, and a
 * save on its way must be known as this device's own.
 */
export function isUrgentToStore(
    state: SdkSessionStoreState,
    before: SdkSessionStoreState,
    sessionKey: string,
): boolean {
    const saveId = state.draftSyncBySession[sessionKey]?.pending?.saveId;
    return (
        !state.draftsBySession[sessionKey] ||
        (saveId !== undefined && saveId !== before.draftSyncBySession[sessionKey]?.pending?.saveId)
    );
}

export function isDraftSyncRecord(value: unknown): value is DraftSyncRecord {
    if (typeof value !== "object" || value === null) return false;
    const { draftId, revision, confirmedText, pending }: Partial<DraftSyncRecord> = value;
    return (
        (draftId === null || typeof draftId === "string") &&
        typeof revision === "number" &&
        typeof confirmedText === "string" &&
        (pending === null ||
            (typeof pending?.saveId === "string" && typeof pending.text === "string"))
    );
}

/** The keys that differ in at least one pair of records. */
export function changedKeys(
    now: Record<string, unknown>[],
    then: Record<string, unknown>[],
): Set<string> {
    const keys = new Set<string>();
    now.forEach((record, index) => {
        const before = then[index];
        if (!before || record === before) return;
        for (const key of [...Object.keys(before), ...Object.keys(record)]) {
            if (record[key] !== before[key]) keys.add(key);
        }
    });
    return keys;
}
