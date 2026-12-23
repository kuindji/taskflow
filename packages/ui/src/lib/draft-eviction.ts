/**
 * Detaching a machine drops its chats from memory. That looks like emptying their drafts, but
 * the stored ones must stay.
 */

let evicting = false;
const beforeEviction = new Set<() => void>();

export function evictKeepingDrafts(evict: () => void): void {
    for (const handler of beforeEviction) handler();
    evicting = true;
    try {
        evict();
    } finally {
        evicting = false;
    }
}

export function isEvictingDrafts(): boolean {
    return evicting;
}

export function onBeforeDraftEviction(handler: () => void): () => void {
    beforeEviction.add(handler);
    return () => beforeEviction.delete(handler);
}
